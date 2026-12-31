function letter(i) {
  if (!Number.isInteger(i) || i < 0) throw Error('无效列');
  return (i >= 26 ? letter(Math.floor(i/26)-1) : '') + String.fromCharCode(65+i%26);
}

function cell(value, link = false) {
  const parts = Array.isArray(value) ? value : [value];
  if (link) {
    const links = [...new Set(parts.map(p => typeof p?.link === 'string' && p.link).filter(Boolean))];
    if (links.length) return links.join(' ').trim();
  }
  return parts.map(p => p?.text ?? p ?? '').join('').trim();
}

function layout(header) {
  const names = Array.from(header || [], v => cell(v).replace(/\s/g, ''));
  const columns = [/^(视频|内容|作品|发布)(链接|地址)$|^链接$/, /^发布时间$/, /^播放量$/, /^点赞量?$/, /^评论量?$/]
    .map(re => {
      const found = names.flatMap((name, i) => re.test(name) ? [i] : []);
      if (found.length !== 1) throw Error('内容区表头缺失或重复，请检查视频链接、发布时间、播放量、点赞、评论');
      return found[0];
    });
  return columns;
}

function videoKey(link) {
  if (/\s/.test(link)) return null;
  let url;
  try { url = new URL(link); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const path = url.pathname.split('/').filter(Boolean);
  if (host === 'youtu.be' || host === 'youtube.com') {
    const id = host === 'youtu.be' ? path[0] : path[0] === 'watch' ? url.searchParams.get('v')
      : ['shorts','live','embed'].includes(path[0]) && path[1];
    if (id && /^[\w-]{11}$/.test(id)) return 'yt:' + id;
  }
  if (['facebook.com','www.facebook.com','m.facebook.com','web.facebook.com','fb.watch','www.fb.watch'].includes(url.hostname)) {
    const route = url.pathname.replace(/\/$/, '');
    if (url.hostname.endsWith('fb.watch')) return /^\/[\w-]+$/.test(route) ? 'fb:short:' + route.slice(1) : null;
    if (/^\/share\/[rvp]\/[\w-]+$/.test(route)) return 'fb:short:' + route;
    if (route === '/watch' || route === '/video.php') {
      const ids = url.searchParams.getAll('v');
      return ids.length === 1 && /^\d+$/.test(ids[0]) ? 'fb:' + ids[0] : null;
    }
    const video = route.match(/^\/(?:reels?|(?:[\w.-]+\/)?videos(?:\/[\w.-]+)?)\/(\d+)$/);
    if (video) return 'fb:' + video[1];
    const post = route.match(/^\/[\w.-]+\/posts\/(\d+|pfbid[\w-]+)$/);
    return post ? 'fb:post:' + post[1] : null;
  }
  if (host === 'instagram.com' && ['reel','reels','p','tv'].includes(path[0]) && path[1]) return 'ig:' + path[1];
  if (host === 'tiktok.com' && path[1] === 'video' && path[2]) return 'tt:' + path[2];
  if (['vm.tiktok.com','vt.tiktok.com'].includes(host) || (host === 'tiktok.com' && path[0] === 't')) return host + url.pathname;
  return null;
}

const SELECT = '选择刷新';


async function refresh({ read, write, fetchStats, job, rows, mode, brand, force = true, dryRun = false }) {
  const initial = await read();
  const updated = brand?.type === 'updated';
  const locate = updated && require('./sheetBrands').locate;
  const positions = updated && locate(initial[0]);
  const mark = updated ? positions.mark : 21;
  const checked = row => cell(row?.[mark]) === '☑' || (updated && row?.[mark] === true);
  const columns = updated ? positions.columns : brand ? brand.columns : layout(initial[0]);
  const [source,,views] = columns;
  const selected = mode === 'selected';
  const missing = mode === 'missing' || !force;
  function validate(header) {
    if (updated) {
      if (JSON.stringify(locate(header)) !== JSON.stringify(positions)) throw Error('表头已变化，已停止回填');
      return;
    }
    if (String(layout(header)) !== String(columns) ||
        (mode && (cell(header[21]) !== SELECT || String(columns) !== '4,9,10,11,12'))) {
      throw Error('表头已变化，已停止回填');
    }
  }
  validate(initial[0]);
  const items = [];
  const unique = new Map();
  initial.forEach((row, i) => {
    if (!i || (rows && !rows.includes(i + 1)) || (selected && !checked(row)) || (missing && cell(row?.[views]))) return;
    const link = cell(row?.[source], true);
    if (!link && !selected) return;
    const key = videoKey(link);
    items.push({ row: i + 1, link, key, marked: mode && checked(row) });
    if (key) unique.set(key, link);
  });
  job.total = unique.size;
  job.pending = items.length;
  job.scanned = initial.length - 1;
  if (dryRun) return { ...job, items };
  const stats = new Map();
  const queue = unique.entries();
  let fatal;
  async function worker() {
    for (const [key, link] of queue) {
      if (fatal) return;
      try {
        const s = await fetchStats(link);
        stats.set(key, [s.published_at, s.play_count, s.like_count, s.comment_count]);
      } catch (err) {
        if (err.noRetry) fatal = Error('抓取服务额度不足或授权无效');
      }
      job.done++;
    }
  }
  await Promise.all(Array.from({length: 3}, worker));
  if (fatal) throw fatal;
  job.phase = '回填';
  for (let offset = 0; offset < items.length; offset += 25) {
    const batch = items.slice(offset, offset + 25);
    const current = await read(batch.map(item => item.row));
    validate(current[0]);
    const clear = [];
    const updates = [];
    let count = 0;
    for (const { row, link, key, marked } of batch) {
      const values = stats.get(key)?.slice();
      const live = current[row - 1];
      if (!values || cell(live?.[source], true) !== link || (selected && !checked(live)) ||
          (missing && cell(live?.[views]))) {
        job.failed.push(row);
        continue;
      }
      const before = updates.length;
      if (updated) {
        // Update timestamp is local to the sheet. Never touch launch date or engagement.
        const metrics = values.slice(1);
        if (cell(live[columns[1]]).startsWith('=')) { job.failed.push(row); continue; }
        const complete = metrics.every((value,i) => value != null && value !== '' &&
          !cell(live[columns[i+2]]).startsWith('='));
        values[0] = complete ? Math.floor((Date.now()+8*3600000)/86400000)+25569 : null;
      }
      values.forEach((v, i) => {
        const col = columns[i + 1];
        if (v == null || v === '' || cell(live[col]).startsWith('=')) return;
        // Preserve spreadsheet date arithmetic when a column already holds date serials.
        const serial = i === 0 && typeof live[col] === 'number' && /^\d{4}-\d{2}-\d{2}$/.test(v)
          ? Date.parse(v) / 86400000 + 25569 : NaN;
        updates.push({ cell: letter(col) + row, value: Number.isInteger(serial) ? serial : v });
      });
      if (updates.length === before) job.failed.push(row);
      else {
        count++;
        if (updates.length - before < 4) job.partial.push(row);
        else if (marked && checked(live)) clear.push({ row, link, expected: updates.slice(before) });
      }
    }
    if (updates.length) await write(updates);
    job.updated += count;
    // Confirm all four values before acknowledging a selection in a separate write.
    if (clear.length) {
      const saved = await read(clear.map(item => item.row));
      validate(saved[0]);
      const resets = [];
      for (const { row, link, expected } of clear) {
        const live = saved[row - 1];
        if (!checked(live)) continue;
        if (cell(live[source], true) !== link ||
            !expected.every(({ value }, i) => cell(live[columns[i + 1]]) === String(value))) {
          job.updated--;
          job.failed.push(row);
          continue;
        }
        resets.push({ cell: letter(mark) + row, value: updated && live[mark] === true ? false : '☐' });
      }
      if (resets.length) await write(resets);
    }
  }
  return job;
}

module.exports = { refresh, videoKey, layout, SELECT, cell, letter };
