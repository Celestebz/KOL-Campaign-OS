const express = require('express');
const { createService } = require('../services/agentYoutubeData');

function createRouter({ query, now = Date.now } = {}) {
  const router = express.Router();
  const usage = new Map();
  const run = query || createService({ getSetting: async ownerId => require('../database').dbOperations.get(
    "SELECT api_key, base_url, extra_config FROM api_settings WHERE owner_user_id = ? AND provider IN ('youtube.maton_gateway', 'maton_gateway') ORDER BY (provider = 'youtube.maton_gateway') DESC, updated_at DESC LIMIT 1", [ownerId]
  ) });
  router.get('/:resource', async (req, res) => {
    if (req.method !== 'GET') return res.status(405).set('Allow', 'GET').end();
    const ownerId = Number(req.user?.id);
    if (!Number.isSafeInteger(ownerId) || ownerId < 1) return res.status(401).json({ success: false, error: 'Active owner required' });
    const time = now();
    for (const [id, stamps] of usage) if (!stamps.some(t => time - t < 60000)) usage.delete(id);
    const recent = (usage.get(ownerId) || []).filter(t => time - t < 60000);
    if (recent.length >= 30) return res.status(429).set('Retry-After', '60').json({ success: false, error: 'YouTube query limit: 30 requests per minute per account' });
    usage.set(ownerId, [...recent, time]);
    res.set('Cache-Control', 'no-store');
    try { res.json({ success: true, data: await run(ownerId, req.params.resource, req.query) }); }
    catch (error) { res.status(error.status || 500).json({ success: false, error: error.status ? error.message : 'YouTube query failed' }); }
  });
  return router;
}
module.exports = { createRouter };
