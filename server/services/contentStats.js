const { videoKey } = require('./contentRefresh');
const { getSetting, providerKey, legacyKeysFor } = require('./aiClient');

function detectPlatform(url) {
  let host;
  try { host = new URL(url).hostname.replace(/^(www|m|music|vm|vt)\./, ''); }
  catch { return 'unknown'; }
  return ({ 'youtube.com': 'youtube', 'youtu.be': 'youtube', 'instagram.com': 'instagram',
    'tiktok.com': 'tiktok', 'facebook.com': 'facebook', 'web.facebook.com': 'facebook', 'fb.watch': 'facebook' })[host] || 'unknown';
}

function findFirst(obj, keys) {
  for (const key of keys) {
    if (obj[key] != null) return obj[key];
  }
  return null;
}

function normalizeCount(v) {
  const raw = String(v?.count ?? v ?? '').trim().replace(/,/g, '');
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

function normalizeDate(v) {
  if (!v) return '';
  const raw = String(v).trim();
  const date = new Date(/^\d{10}$/.test(raw) ? Number(raw) * 1000 : /^\d{13}$/.test(raw) ? Number(raw) : raw);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
}

async function getScrapeCreatorsSetting() {
  for (const scope of ['instagram', 'tiktok', 'youtube']) {
    const s = await getSetting(providerKey(scope, 'scrapecreators'), legacyKeysFor(scope, 'scrapecreators'));
    if (s?.api_key) return s;
  }
  return null;
}

const ENDPOINTS = {
  facebook: ['/v1/facebook/post'],
  instagram: ['/v1/instagram/post'],
  tiktok: ['/v2/tiktok/video', '/v1/tiktok/video'],
  youtube: ['/v1/youtube/video']
};

const FIELD_MAP = {
  play_count: ['video_play_count', 'play_count', 'playCount', 'view_count', 'video_view_count', 'videoViewCount', 'viewCountInt', 'views', 'viewCount'],
  like_count: ['likeCountInt', 'edge_media_preview_like', 'edge_liked_by', 'like_count', 'likeCount', 'likes', 'digg_count', 'diggCount'],
  comment_count: ['commentCountInt', 'comment_count', 'commentCount', 'comments_count', 'edge_media_to_parent_comment', 'edge_media_to_comment'],
  published_at: ['creation_time', 'taken_at_timestamp', 'taken_at', 'create_time', 'createTime', 'created_at', 'createdAt', 'publishDate', 'publishedTime', 'published_at']
};

// Resolve public shares without forwarding credentials, cookies or off-site redirects.
async function resolveFacebook(link, request = fetch) {
  if (!videoKey(link)?.startsWith('fb:short:')) return link;
  const signal = AbortSignal.timeout(7000);
  try {
    let url = new URL(link);
    url.protocol = 'https:';
    for (let hop = 0; hop < 3; hop++) {
      const response = await request(url.href, { redirect: 'manual', signal });
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location || response.status < 300 || response.status >= 400) break;
      const next = new URL(location, url);
      const key = videoKey(next.href);
      if (next.protocol !== 'https:' || !key?.startsWith('fb:')) break;
      if (!key.startsWith('fb:short:')) return next.href;
      url = next;
    }
  } catch { /* The provider may still resolve the original share. */ }
  return link;
}

async function fetchContentStats(url) {
  const platform = detectPlatform(url);
  if (!Object.hasOwn(ENDPOINTS, platform)) {
    throw new Error(`不支持的链接平台：${platform || '未知'}`);
  }

  const setting = await getScrapeCreatorsSetting();
  if (!setting?.api_key) throw new Error('ScrapeCreators API Key 未配置');

  const baseUrl = (setting.base_url || 'https://api.scrapecreators.com').replace(/\/+$/, '').replace(/\/v1$/, '');
  const headers = { 'x-api-key': setting.api_key, Authorization: `Bearer ${setting.api_key}` };

  const target = platform === 'facebook' ? await resolveFacebook(url) : url;
  const endpoints = ENDPOINTS[platform];
  let data = null;
  let lastError = null;

  for (const ep of endpoints) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(`${baseUrl}${ep}?url=${encodeURIComponent(target)}`, { headers, signal: ctrl.signal });
      const json = await res.json().catch(() => ({}));
      if (res.status === 402) throw Object.assign(new Error('ScrapeCreators 额度耗尽（402），请充值后重试'), { noRetry: true });
      if (res.status === 401) throw Object.assign(new Error('ScrapeCreators API Key 无效（401）'), { noRetry: true });
      if (!res.ok || json.success === false) {
        lastError = new Error(`ScrapeCreators HTTP ${res.status}${json.message || json.error ? `: ${json.message || json.error}` : ''}`);
        continue;
      }
      data = json;
      break;
    } catch (error) {
      if (error.noRetry) throw error;
      lastError = error.name === 'AbortError' ? new Error('ScrapeCreators 请求超时（30s）') : error;
    } finally {
      clearTimeout(timer);
    }
  }

  if (!data) throw lastError || new Error('ScrapeCreators 请求失败');

  return parseStats(platform, data);
}

function parseStats(platform, data) {
  const root = data?.data?.xdt_shortcode_media || data?.aweme_detail || data?.data || data || {};
  const media = platform === 'tiktok' ? { ...root, ...root.stats, ...root.statistics } : root;

  return {
    platform,
    published_at: normalizeDate(findFirst(media, FIELD_MAP.published_at)),
    play_count: normalizeCount(findFirst(media, FIELD_MAP.play_count)),
    like_count: normalizeCount(findFirst(media, FIELD_MAP.like_count)),
    comment_count: normalizeCount(findFirst(media, FIELD_MAP.comment_count))
  };
}

module.exports = { resolveFacebook, detectPlatform, fetchContentStats, parseStats };
