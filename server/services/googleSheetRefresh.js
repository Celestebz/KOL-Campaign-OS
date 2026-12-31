const crypto = require('node:crypto');
const { videoKey } = require('./contentRefresh');
const { runWithUser } = require('../utils/requestContext');

// Dedicated, per-spreadsheet credentials. No fallback to Feishu or session keys.
function createGoogleRefresh({ connections, fetchStats, now = Date.now }) {
  const seen = new Map();
  const active = new Set();
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { payload, signature } = req.body || {};
    if (typeof payload !== 'string' || payload.length > 32000 ||
        typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return res.sendStatus(400);
    let body;
    try { body = JSON.parse(payload); } catch { return res.sendStatus(400); }
    const config = connections.find(c => c.id === body?.id && c.gid === body?.gid);
    if (!config || !Number.isSafeInteger(config.owner) || config.owner < 1 ||
        typeof config.secret !== 'string' || config.secret.length < 32) return res.sendStatus(403);
    const digest = crypto.createHmac('sha256', config.secret).update(payload).digest();
    if (!crypto.timingSafeEqual(digest, Buffer.from(signature, 'hex')) ||
        !Number.isSafeInteger(body.time) || Math.abs(now() - body.time) > 90000 ||
        typeof body.nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(body.nonce)) return res.sendStatus(403);
    const { links, mode } = body;
    if (!['selected','all','missing','verify'].includes(mode) || !Array.isArray(links) ||
        links.length > 9 || links.some(s => typeof s !== 'string' || s.length > 2048) ||
        (mode === 'verify' && links.length)) return res.sendStatus(400);
    for (const [key, expiry] of seen) if (expiry < now()) seen.delete(key);
    if (seen.has(signature) || active.has(config.id)) return res.sendStatus(409);
    seen.set(signature, body.time + 90000);
    active.add(config.id);
    try {
      const results = await runWithUser({ id: config.owner }, async () => {
        const unique = new Map();
        for (const link of links) {
          const key = videoKey(link);
          if (key && !unique.has(key)) unique.set(key, link);
        }
        const queue = unique.entries();
        const values = new Map();
        let stop = false;
        async function worker() {
          for (const [key, link] of queue) {
            if (stop) break;
            try {
              const {play_count, like_count, comment_count} = await fetchStats(link);
              values.set(key, [play_count, like_count, comment_count]);
            } catch (error) {
              if (error.noRetry) stop = true;
            }
          }
        }
        await Promise.all([worker(), worker(), worker()]);
        return { stop, stats: links.map(link => values.get(videoKey(link)) || null) };
      });
      return res.json(results);
    } catch {
      return res.sendStatus(502);
    } finally { active.delete(config.id); }
  };
}

function install(app) {
  const raw = process.env.KOL_GOOGLE_SHEETS;
  if (!raw) return;
  let connections;
  try { connections = JSON.parse(raw); } catch { connections = null; }
  if (!Array.isArray(connections) || !connections.every(c => c && typeof c.id === 'string' &&
      Number.isSafeInteger(c.gid))) {
    console.warn('Google Sheets configuration invalid, refresh disabled');
    return;
  }
  app.post('/api/google-sheets/manual-stats', createGoogleRefresh({
    connections, fetchStats: require('./contentStats').fetchContentStats
  }));
}
module.exports = { createGoogleRefresh, install };
