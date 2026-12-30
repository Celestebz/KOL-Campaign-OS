const test = require('node:test');
const assert = require('node:assert/strict');
const { profileKey, mapSystemRow, mapRawCandidateRow, buildPreview, applyFieldPolicies } = require('./feishuSheetSync');

test('profileKey normalizes platform profile URLs', () => {
  assert.equal(profileKey('TikTok', 'https://www.tiktok.com/@Demo.Creator/'), 'tiktok|demo.creator');
  assert.equal(profileKey('Instagram', [{ type: 'url', text: 'demo', link: 'https://instagram.com/demo/' }]), 'instagram|demo');
});

test('mapSystemRow maps system columns and leaves manual columns blank on append', () => {
  const mapped = mapSystemRow({
    id: 7,
    customer_id: 42,
    kol_name: 'Demo Creator',
    platform_account_platform: 'TikTok',
    platform_account_username: 'demo',
    platform_account_url: 'https://www.tiktok.com/@demo',
    platform_account_followers: 12000,
    owner: 'Celeste',
    email: 'demo@example.com',
    priority_level: 't2',
    cooperation_type: 'product_exchange',
    project_status: 'shipped'
  });
  assert.equal(mapped.systemId, 'KOL-42');
  assert.equal(mapped.values.append.length, 25);
  assert.equal(mapped.values.append[3], 'Celeste');
  assert.equal(mapped.values.append[8], '');
  assert.equal(mapped.values.append[19], '');
  assert.equal(mapped.values.append[22], 'KOL-42');
});

test('buildPreview prefers stable system id and otherwise matches platform profile', () => {
  const row = mapSystemRow({
    id: 7,
    customer_id: 42,
    kol_name: 'Demo Creator',
    platform_account_platform: 'TikTok',
    platform_account_username: 'demo',
    platform_account_url: 'https://www.tiktok.com/@demo'
  });
  const sheet = [
    ['达人名称', '平台'],
    [[{ type: 'url', text: 'Demo', link: 'https://www.tiktok.com/@demo' }], 'TikTok']
  ];
  const preview = buildPreview([row], sheet);
  assert.equal(preview.updated, 1);
  assert.equal(preview.created, 0);
  assert.equal(preview.plan[0].sheetRow, 2);
});

test('applyFieldPolicies changes only explicitly requested columns', () => {
  const system = Array(25).fill('');
  const sheet = Array(25).fill('');
  system[8] = 500;
  system[9] = 'New address';
  system[23] = 'TRACK-1';
  sheet[8] = 400;
  sheet[9] = 'Existing address';
  sheet[19] = 'Keep this note';

  const result = applyFieldPolicies(system, sheet, {
    I: 'overwrite',
    J: 'fill_empty',
    X: 'overwrite_nonempty'
  });

  assert.equal(result[8], 500);
  assert.equal(result[9], 'Existing address');
  assert.equal(result[19], 'Keep this note');
  assert.equal(result[23], 'TRACK-1');
});

test('mapRawCandidateRow maps finder metrics without changing approval state', () => {
  const mapped = mapRawCandidateRow({
    id: 202,
    platform: 'Instagram',
    kol_name: 'Vita Student',
    profile_url: 'https://www.instagram.com/vitastudent/',
    followers: 19209,
    avg_views: 5715,
    status: 'new'
  });

  assert.equal(mapped.key, 'instagram|vitastudent');
  assert.equal(mapped.values.append.length, 10);
  assert.equal(mapped.values.append[0], 'instagram');
  assert.equal(mapped.values.append[5], 19209);
  assert.equal(mapped.values.append[6], 5715);
  assert.equal(mapped.values.append[9], '未触达');
});

test('mapRawCandidateRow can set an owner for newly appended rows', () => {
  const mapped = mapRawCandidateRow({
    id: 137,
    platform: 'instagram',
    kol_name: 'Jessica',
    profile_url: 'https://www.instagram.com/jessicasaramorris/'
  }, { create_owner: 'Celeste' });

  assert.equal(mapped.values.append[8], 'Celeste');
});

test('buildPreview exposes the matched row needed by preview responses', () => {
  const mapped = mapRawCandidateRow({
    id: 202,
    platform: 'instagram',
    kol_name: 'Vita Student',
    profile_url: 'https://www.instagram.com/vitastudent/'
  });
  const sheet = [
    ['平台', '达人名称', '主页'],
    ['instagram', 'Vita Student', [{ type: 'url', text: 'https://www.instagram.com/vitastudent/', link: 'https://www.instagram.com/vitastudent/' }]]
  ];
  const preview = buildPreview([mapped], sheet, 'candidate_pool');

  assert.equal(preview.plan[0].sheetRow, 2);
});

test('native edit endpoint rejects remote, unauthenticated and malformed signals', () => {
  const { receivePilotEvent } = require('./feishuSheetSync');
  const previous = process.env.KOL_SHEET_EVENT_KEY;
  process.env.KOL_SHEET_EVENT_KEY = 'test-only';
  try {
    const res = { sendStatus: code => code };
    const req = { socket: { remoteAddress: '203.0.113.8' }, get: () => 'Bearer test-only', body: {} };
    assert.equal(receivePilotEvent(req, res), 403);
    req.socket.remoteAddress = '127.0.0.1';
    assert.equal(receivePilotEvent({ ...req, get: () => '' }, res), 403);
    assert.equal(receivePilotEvent(req, res), 400);
  } finally {
    if (previous === undefined) delete process.env.KOL_SHEET_EVENT_KEY;
    else process.env.KOL_SHEET_EVENT_KEY = previous;
  }
});
