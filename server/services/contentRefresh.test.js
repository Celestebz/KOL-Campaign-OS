const test = require('node:test');
const assert = require('node:assert/strict');
const { refresh, layout } = require('./contentRefresh');

const header = '达人名称 SKU 平台 内容类型 内容链接 内容状态 授权 可用时间段 授权范围 发布时间 播放量 点赞 评论 发货成本'.split(' ');
const link = 'https://www.youtube.com/watch?v=ABCDEFGHIJK';
const row = url => ['', '', '', '', url, '', '', '', '', '', 99, 4, 2, 32];
const stats = { published_at: '2026-12-01', play_count: 100, like_count: 0, comment_count: 5 };
function setup(...rows) {
  const writes = [];
  const calls = [];
  const opts = {
    job: { done: 0, updated: 0, failed: [], partial: [] },
    read: async () => [header, ...rows],
    write: async updates => writes.push(...updates),
    fetchStats: async url => { calls.push(url); return stats; }
  };
  return { writes, calls, opts };
}

test('refreshes existing rows, resolving rich URLs and duplicates, only J-M', async () => {
  const { writes, calls, opts } = setup(row([{ text: '打开', link }]), row(''), row('https://youtu.be/ABCDEFGHIJK'));
  const job = await refresh(opts);
  assert.equal(job.updated, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(writes.map(w => w.cell), ['J2','K2','L2','M2','J4','K4','L4','M4']);
  assert.equal(writes[2].value, 0);
});

test('skips moved links, invalid URLs and failed fetches', async () => {
  const { writes, opts } = setup(row(link), row('https://youtube.com.example/watch?v=ABCDEFGHIJK'), row('https://instagram.com/p/test'));
  const read = opts.read;
  let moved = false;
  opts.read = () => moved ? [header, row('changed')] : read();
  opts.fetchStats = async url => {
    if (url !== link) throw Error();
    moved = true;
    return stats;
  };
  assert.deepEqual((await refresh(opts)).failed, [2,3,4]);
  assert.equal(writes.length, 0);
});

test('protects formulas and unavailable metrics', async () => {
  const input = row(link);
  input[10] = '=SUM(A1)';
  const { writes, opts } = setup(input);
  opts.fetchStats = async () => ({ ...stats, comment_count: null, published_at: '' });
  assert.deepEqual((await refresh(opts)).partial, [2]);
  assert.deepEqual(writes, [{ cell: 'L2', value: 0 }]);
});

test('ambiguous, missing or changed headers prevent writes', async () => {
  assert.throws(() => layout([...header, '点赞量']));
  assert.throws(() => layout([]));
  const { opts, writes } = setup(row(link));
  const read = opts.read;
  opts.read = selected => selected ? [[...header].reverse()] : read();
  await assert.rejects(refresh(opts), /表头已变化/);
  assert.equal(writes.length, 0);
});

test('preview does not fetch, write or replace existing views in missing-only mode', async () => {
  const { opts, calls, writes } = setup(row(link));
  assert.equal((await refresh({...opts, dryRun: true, force: false})).pending, 0);
  assert.equal((await refresh({...opts, dryRun: true})).pending, 1);
  assert.equal(calls.length + writes.length, 0);
});

test('only counts acknowledged batches', async () => {
  const { opts } = setup(...Array.from({length: 26}, () => row(link)));
  opts.write = async updates => { if (updates.length !== 100) throw Error('write'); };
  await assert.rejects(refresh(opts), /write/);
  assert.equal(opts.job.updated, 25);
});

test('Facebook reel preserves missing views and excludes nested recommendations', () => {
  const { videoKey } = require('./contentRefresh');
  const { parseStats, detectPlatform } = require('./contentStats');
  const link = 'https://www.facebook.com/reel/123456789/?ref=youtube.com';
  assert.equal(videoKey(link), 'fb:123456789');
  assert.equal(detectPlatform(link), 'facebook');
  const data = { creation_time: '2025-09-18T06:30:18.000Z', view_count: null,
    like_count: 0, comment_count: 12, other: { view_count: 100 } };
  assert.deepEqual(parseStats('facebook', data), { platform: 'facebook', published_at: '2025-09-18',
    play_count: null, like_count: 0, comment_count: 12 });
});

test('extracts platform metrics from the media itself', () => {
  const { parseStats } = require('./contentStats');
  assert.equal(parseStats('instagram', { data: { xdt_shortcode_media: {
    edge_media_to_parent_comment: { count: 13 } } } }).comment_count, 13);
  assert.equal(parseStats('youtube', { viewCountInt: 201 }).play_count, 201);
  assert.equal(parseStats('tiktok', { aweme_detail: { statistics: { digg_count: 22 } } }).like_count, 22);
});

test('maintains numeric publication dates when refreshing Feishu date cells', async () => {
  const input = row(link);
  input[9] = 46385;
  const { writes, opts } = setup(input);
  opts.fetchStats = async () => ({ ...stats, published_at: '2026-12-29' });
  await refresh(opts);
  assert.deepEqual(writes[0], {cell: 'J2', value: 46385});
});

function pilot(mode, ...data) {
  const sheet = [header.slice(), ...data];
  sheet[0][21] = '选择刷新';
  const t = setup(...data);
  t.opts.mode = mode;
  t.opts.read = async () => sheet;
  t.opts.write = async changes => {
    for (const {cell, value} of changes) sheet[Number(cell.slice(1))-1][cell.charCodeAt(0)-65] = value;
    t.writes.push(...changes);
  };
  return t;
}

test('selected only, duplicate link on unchecked row, failed selection retained', async () => {
  const a = row(link), b = row(link), c = row('bad');
  a[21] = c[21] = '☑';
  const t = pilot('selected', a,b,c);
  const job = await refresh(t.opts);
  assert.deepEqual(job.failed, [4]);
  assert.equal(a[21], '☐');
  assert.equal(b[10], 99);
  assert.equal(c[21], '☑');
  assert.deepEqual(t.calls, [link]);
});

test('missing never overwrites zero, formula or concurrent edit', async () => {
  const a = row(link), b = row(link), c = row(link);
  a[10] = 0; b[10] = '=A3'; c[10] = '';
  const t = pilot('missing', a,b,c);
  t.opts.fetchStats = async () => { c[10] = 8; return stats; };
  assert.equal((await refresh(t.opts)).pending, 1);
  assert.deepEqual(t.writes, []);
  c[10] = '';
  await refresh(pilot('missing',a,b,c).opts);
  assert.equal(c[10], 100);
});

test('partial, failed, unconfirmed and deselected rows never receive a reset', async () => {
  for (const kind of ['partial','failed','lost','deselected']) {
    const a = row(link);
    a[21] = '☑';
    const t = pilot('selected', a);
    if (kind === 'lost') t.opts.write = async changes => t.writes.push(...changes);
    t.opts.fetchStats = async () => {
      if (kind === 'failed') throw Error();
      if (kind === 'deselected') a[21] = '☐';
      return kind === 'partial' ? {...stats, like_count:null} : stats;
    };
    await refresh(t.opts);
    assert.ok(!t.writes.some(w => w.cell === 'V2'));
    if (kind === 'deselected') assert.equal(t.writes.length,0);
  }
});

test('all includes unchecked and blank selection fetches nothing', async () => {
  const a = row(link);
  assert.equal((await refresh(pilot('selected',a).opts)).total, 0);
  assert.equal((await refresh(pilot('all',a).opts)).updated, 1);
  const t = pilot('selected',a);
  delete (await t.opts.read())[0][21];
  await assert.rejects(refresh(t.opts), /表头/);
});

test('Facebook videos, posts and shares have stable platform-scoped keys', () => {
  const {videoKey} = require('./contentRefresh');
  const {detectPlatform} = require('./contentStats');
  for (const path of ['reel/123', 'user/videos/123/', 'videos/123','watch/?v=123','video.php?v=123']) {
    assert.equal(videoKey('https://www.facebook.com/'+path), 'fb:123');
  }
  for (const path of ['share/v/AbCd/', 'share/r/abc', 'share/p/Xyz','user/posts/pfbid123']) {
    const url = 'https://m.facebook.com/'+path;
    assert.ok(videoKey(url)?.startsWith('fb:'));
    assert.equal(videoKey(url+'?ref=x'),videoKey(url));
  }
  assert.equal(detectPlatform('https://fb.watch/AbC/'),'facebook');
  for (const path of ['share/v/', 'share/v/a/x','watch?v=12&v=23','reel/13/comments','user']) {
    assert.equal(videoKey('https://facebook.com/'+path), null);
  }
});

test('share resolution follows only known Facebook video paths without credentials',async()=>{
  const {resolveFacebook} = require('./contentStats');
  const src = 'https://www.facebook.com/share/v/ABC/';
  for (const location of ['https://example.com/reel/10','https://facebook.com.evil.test/reel/1','/login','/reel/15']) {
    const calls=[];
    const target=await resolveFacebook(src,async (url,opts)=>{
      calls.push([url,opts.redirect,opts.headers]);
      return new Response(null,{status:302,headers:{location}});
    });
    assert.equal(target,location==='/reel/15'?'https://www.facebook.com/reel/15':src);
    assert.deepEqual(calls,[[src,'manual',undefined]]);
  }
});
