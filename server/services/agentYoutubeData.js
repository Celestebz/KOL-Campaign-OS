// Read-only data access: no Finder tasks, AI calls, creator writes or fallback billing.
const resources = {
  search: { part: 'snippet', allowed: ['q', 'pageToken', 'maxResults', 'order', 'regionCode', 'relevanceLanguage', 'publishedAfter', 'channelId'], required: ['q'], defaults: { type: 'video' } },
  channels: { part: 'snippet,statistics,contentDetails', allowed: ['id', 'forHandle', 'forUsername', 'maxResults'], oneOf: ['id', 'forHandle', 'forUsername'] },
  videos: { part: 'snippet,statistics,contentDetails', allowed: ['id'], required: ['id'] },
  'playlist-items': { upstream: 'playlistItems', part: 'snippet,contentDetails', allowed: ['playlistId', 'pageToken', 'maxResults'], required: ['playlistId'] }
};
const fail = (status, message) => Object.assign(new Error(message), { status });

function parameters(resource, input) {
  const spec = resources[resource];
  if (!spec) throw fail(404, 'Unknown YouTube data resource');
  const params = new URLSearchParams({ part: spec.part, ...spec.defaults });
  for (const [key, value] of Object.entries(input)) {
    if (!spec.allowed.includes(key) || typeof value !== 'string' || !value.trim() || value.length > 4096) throw fail(400, `Invalid parameter: ${key}`);
    params.set(key, value.trim());
  }
  for (const key of spec.required || []) if (!params.has(key)) throw fail(400, `Missing parameter: ${key}`);
  if (spec.oneOf && spec.oneOf.filter(key => params.has(key)).length !== 1) throw fail(400, 'Supply exactly one channel lookup');
  if (params.has('maxResults') && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(params.get('maxResults'))) throw fail(400, 'maxResults must be 1–50');
  if (spec.allowed.includes('maxResults') && !params.has('maxResults')) params.set('maxResults', '10');
  if (params.has('id') && (params.get('id').split(',').length > 50 || !/^[A-Za-z0-9_,\-]+$/.test(params.get('id')))) throw fail(400, 'Invalid IDs (maximum 50)');
  if (params.has('order') && !['date', 'rating', 'relevance', 'title', 'viewCount'].includes(params.get('order'))) throw fail(400, 'Invalid search order');
  if (params.has('publishedAfter') && !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(params.get('publishedAfter'))) throw fail(400, 'publishedAfter must be a UTC timestamp');
  return { path: spec.upstream || resource, params };
}

function createService({ getSetting, fetchImpl = global.fetch } = {}) {
  return async function query(ownerId, resource, input) {
    if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw fail(401, 'Active owner required');
    const { path, params } = parameters(resource, input);
    // Deliberately no system-wide/other-owner credential fallback.
    const setting = await getSetting(ownerId);
    if (!setting?.api_key) throw fail(409, 'Maton Gateway is not configured for this account');
    let base;
    try { base = new URL(setting.base_url || 'https://api.maton.ai'); } catch { throw fail(409, 'Invalid Maton base URL'); }
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw fail(409, 'Maton base URL must be an HTTPS origin');
    let extra = {};
    try { extra = JSON.parse(setting.extra_config || '{}'); } catch { throw fail(409, 'Invalid Maton connection configuration'); }
    const headers = { Authorization: `Bearer ${setting.api_key}` };
    if (extra.connection_id) headers['Maton-Connection'] = extra.connection_id;
    let response, data;
    try {
      response = await fetchImpl(`${base.origin}/youtube/youtube/v3/${path}?${params}`, { headers, redirect: 'error', signal: AbortSignal.timeout(30000) });
      data = await response.json();
    } catch { throw fail(502, 'Maton YouTube request failed; no provider fallback was attempted'); }
    if (!response.ok || data.error) {
      const status = response.status === 429 ? 429 : response.status === 402 ? 402 : 502;
      // Never echo raw provider errors, which can contain request credentials.
      throw fail(status, `Maton YouTube returned HTTP ${response.status}; check connection or quota`);
    }
    // Return only documented YouTube response fields, never settings or transport metadata.
    return { provider: 'maton_gateway', fetched_at: new Date().toISOString(), data: {
      kind: data.kind, items: data.items || [], pageInfo: data.pageInfo,
      nextPageToken: data.nextPageToken, prevPageToken: data.prevPageToken
    } };
  };
}

module.exports = { createService, parameters };
