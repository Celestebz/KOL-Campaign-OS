const express = require('express');
const { dbOperations } = require('../database');
const { fetchContentStats } = require('../services/contentStats');
const { requireCurrentUserId } = require('../utils/requestContext');

const router = express.Router();
const FEISHU_PROVIDER_KEY = 'cloud.feishu_bitable';
const FEISHU_SHEET_PROVIDER_KEY = 'cloud.feishu_sheet';

function parseJson(value, fallback = {}) {
  if (!value) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (error) { return fallback; }
}

function compact(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

function parseCellText(value) {
  if (Array.isArray(value)) {
    return value.map((part) => part?.text || part?.link || '').join('').trim();
  }
  return compact(value);
}

function normalizePlatform(value) {
  const text = compact(value).toLowerCase();
  return ({ ig: 'instagram', tt: 'tiktok', yt: 'youtube' })[text] || text;
}

function normalizeHandle(value) {
  const text = parseCellText(value).toLowerCase().replace(/^@/, '').replace(/\/$/, '');
  const match = text.match(/(?:instagram\.com\/|tiktok\.com\/@|youtube\.com\/(?:@|channel\/))([^/?#]+)/);
  return (match?.[1] || text).replace(/^@/, '');
}

function profileKey(platform, value) {
  const normalizedPlatform = normalizePlatform(platform);
  const handle = normalizeHandle(value);
  return normalizedPlatform && handle ? `${normalizedPlatform}|${handle}` : '';
}

async function fetchJson(url, options = {}) {
  if (typeof fetch !== 'function') throw new Error('Node.js 18+ is required for Feishu Sheets sync');
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.code) {
    const error = new Error(data.msg || data.message || `HTTP ${response.status}`);
    error.code = data.code;
    throw error;
  }
  return data;
}

async function getConfig(purpose = 'cooperation_tracking', campaignId = 61) {
  const ownerUserId = requireCurrentUserId();
  let row = await dbOperations.get('SELECT * FROM api_settings WHERE provider = ? AND owner_user_id = ?', [FEISHU_SHEET_PROVIDER_KEY, ownerUserId]);
  if (!row) row = await dbOperations.get('SELECT * FROM api_settings WHERE provider = ? AND owner_user_id = ?', [FEISHU_PROVIDER_KEY, ownerUserId]);
  const extra = parseJson(row?.extra_config, {});
  const savedTargets = parseJson(extra.sheet_purpose_map, []);
  const target = Array.isArray(savedTargets)
    ? savedTargets.find((item) => Number(item?.campaign_id) === Number(campaignId) && compact(item?.purpose) === purpose)
    : null;
  const legacyMap = !Array.isArray(savedTargets) ? savedTargets : {};
  const defaultMap = { candidate_pool: '6nUDXq', cooperation_tracking: compact(extra.sheet_id) || 'uSIrMc', content_area: '1GtPUh' };
  const config = {
    baseUrl: compact(row?.base_url || extra.base_url || 'https://open.feishu.cn').replace(/\/$/, ''),
    appId: compact(extra.app_id),
    appSecret: compact(row?.api_key),
    wikiNodeToken: compact(extra.sheet_wiki_node_token),
    sheetId: compact(target?.sheet_id || legacyMap[purpose] || (Number(campaignId) === 61 ? defaultMap[purpose] : '')),
    sheetPurpose: purpose
  };
  const missing = Object.entries(config)
    .filter(([key, value]) => !['baseUrl', 'sheetPurpose'].includes(key) && !value)
    .map(([key]) => key);
  if (missing.length) throw new Error(`飞书普通表格配置不完整：${missing.join(', ')}`);
  return config;
}

async function getSheetContext(config) {
  const auth = await fetchJson(`${config.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret })
  });
  const headers = { Authorization: `Bearer ${auth.tenant_access_token}` };
  const wiki = await fetchJson(`${config.baseUrl}/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(config.wikiNodeToken)}`, { headers });
  const spreadsheetToken = wiki?.data?.node?.obj_token;
  if (!spreadsheetToken) throw new Error('无法从 Wiki 节点解析电子表格 token');
  return { headers, spreadsheetToken };
}

function tierLabel(value) {
  return ({ t1: 'S', t2: 'A', t3: 'B', t4: 'C' })[compact(value).toLowerCase()] || compact(value);
}

function cooperationTypeLabel(value) {
  return ({ paid_product: '付费合作', product_exchange: '样品置换', other: '其他' })[compact(value)] || compact(value);
}

function projectStatusLabel(value) {
  return ({
    candidate: '候选', pending_confirmation: '待确认', pending_shipping: '待发货',
    shipped: '已发货', delivered: '已签收', content_preparation: '待制作',
    pending_publish: '待上线', published: '已完成', partially_published: '部分发布', completed: '已完成', cancelled: '已取消'
  })[compact(value)] || compact(value);
}

function outreachStatusLabel(value) {
  const status = compact(value).toLowerCase();
  if (['contacted', 'waiting_reply', 'follow_up'].includes(status)) return '已触达未回复';
  if (['negotiating', 'interested', 'confirmed'].includes(status)) return '已回复';
  return '未触达';
}

function richLink(text, link) {
  const cleanLink = compact(link);
  if (!cleanLink) return compact(text);
  return [{ type: 'url', text: compact(text) || cleanLink, link: cleanLink }];
}

function mapSystemRow(row) {
  const platform = compact(row.platform_account_platform || row.target_platform || row.platform);
  const normalized = normalizePlatform(platform);
  const profileUrl = compact(row.platform_account_url
    || (normalized === 'instagram' ? row.instagram_url || row.instagram_url_snapshot : '')
    || (normalized === 'tiktok' ? row.tiktok_url || row.tiktok_url_snapshot : '')
    || row.youtube_url || row.youtube_url_snapshot);
  const name = compact(row.kol_name || row.kol_name_snapshot || row.platform_account_username);
  const followers = row.platform_account_followers
    || (normalized === 'instagram' ? row.instagram_followers || row.instagram_followers_snapshot : '')
    || (normalized === 'tiktok' ? row.tiktok_followers || row.tiktok_followers_snapshot : '')
    || row.youtube_followers || row.youtube_followers_snapshot || '';
  const email = compact(row.email || row.email_snapshot);
  const key = profileKey(platform, row.platform_account_username || profileUrl || name);
  const all = [
    richLink(name, profileUrl), platform, followers, compact(row.owner),
    email ? richLink(email, `mailto:${email}`) : '', tierLabel(row.priority_level),
    compact(row.product_sku || row.product_name), cooperationTypeLabel(row.cooperation_type),
    row.final_fee || row.quoted_fee || '', row.shipping_address || '',
    row.deliverables || row.content_format || '', row.expected_publish_at || '', '',
    row.estimated_total_cost_usd || '', row.median_views_30d_snapshot || '',
    row.expected_views || '', row.estimated_cpm || '', compact(row.budget_approval_status), '',
    row.project_notes || row.notes || '', projectStatusLabel(row.project_status),
    row.shipping_date || '', `KOL-${row.customer_id}`, row.tracking_number || '', ''
  ];
  return {
    id: row.id,
    customerId: row.customer_id,
    key,
    systemId: `KOL-${row.customer_id}`,
    values: {
      identity: all.slice(0, 8),
      finance: all.slice(13, 15),
      budget: all.slice(16, 18),
      progress: all.slice(20, 23),
      all,
      append: all
    }
  };
}

function mapCandidateRow(row) {
  const platform = compact(row.platform_account_platform || row.target_platform || row.platform);
  const normalized = normalizePlatform(platform);
  const profileUrl = compact(row.platform_account_url
    || (normalized === 'instagram' ? row.instagram_url || row.instagram_url_snapshot : '')
    || (normalized === 'tiktok' ? row.tiktok_url || row.tiktok_url_snapshot : '')
    || row.youtube_url || row.youtube_url_snapshot);
  const name = compact(row.kol_name || row.kol_name_snapshot || row.platform_account_username);
  const email = compact(row.email || row.email_snapshot);
  const followers = row.platform_account_followers
    || (normalized === 'instagram' ? row.instagram_followers || row.instagram_followers_snapshot : '')
    || (normalized === 'tiktok' ? row.tiktok_followers || row.tiktok_followers_snapshot : '')
    || row.youtube_followers || row.youtube_followers_snapshot || '';
  const all = [
    platform, name, richLink(profileUrl || name, profileUrl),
    email ? richLink(email, `mailto:${email}`) : '', compact(row.creator_type),
    followers, row.median_views_30d_snapshot || '',
    '', compact(row.owner),
    outreachStatusLabel(row.outreach_status)
  ];
  return {
    id: row.id,
    customerId: row.customer_id,
    key: profileKey(platform, row.platform_account_username || profileUrl || name),
    systemId: '',
    values: { all, append: all }
  };
}

function mapRawCandidateRow(row, options = {}) {
  const platform = normalizePlatform(row.platform || row.target_platform || '');
  const profileUrl = compact(row.profile_url);
  const name = compact(row.kol_name) || normalizeHandle(profileUrl);
  const email = compact(row.email);
  const all = [
    platform, name, richLink(profileUrl || name, profileUrl),
    email ? richLink(email, `mailto:${email}`) : '', '',
    row.followers || '', row.avg_views || '',
    '', compact(options.create_owner), '未触达'
  ];
  return {
    id: row.id,
    customerId: null,
    key: profileKey(platform, profileUrl || name),
    systemId: '',
    values: { all, append: all }
  };
}

function applyFieldPolicies(systemValues, sheetValues, policies = {}, columnCount = 25) {
  const output = Array.from({ length: columnCount }, (_, index) => sheetValues[index] ?? '');
  for (const [column, requestedMode] of Object.entries(policies || {})) {
    const letter = compact(column).toUpperCase();
    const index = letter.charCodeAt(0) - 65;
    if (!/^[A-Y]$/.test(letter) || index < 0 || index >= columnCount) continue;
    const mode = compact(requestedMode).toLowerCase();
    const source = systemValues[index] ?? '';
    const sourceHasValue = parseCellText(source) !== '';
    const targetHasValue = parseCellText(output[index]) !== '';
    if (mode === 'overwrite') output[index] = source;
    if (mode === 'overwrite_nonempty' && sourceHasValue) output[index] = source;
    if (mode === 'fill_empty' && sourceHasValue && !targetHasValue) output[index] = source;
  }
  return output;
}

async function loadRows(ids = [], campaignId = null, purpose = 'cooperation_tracking') {
  const params = [];
  const pipelineStage = purpose === 'candidate_pool' ? 'candidate' : 'confirmed';
  let where = 'WHERE ck.pipeline_stage = ?';
  params.push(pipelineStage);
  if (ids.length) {
    where += ` AND ck.id IN (${ids.map(() => '?').join(',')})`;
    params.push(...ids);
  } else if (campaignId) {
    where += ' AND ck.campaign_id = ?';
    params.push(campaignId);
  } else {
    throw new Error('请选择要同步的 KOL，或先选择项目');
  }
  const rows = await dbOperations.query(`
    SELECT ck.*, c.name kol_name, c.email, c.platform, c.creator_type, c.youtube_url, c.youtube_followers,
      c.instagram_url, c.instagram_followers, c.tiktok_url, c.tiktok_followers,
      kpa.platform platform_account_platform, kpa.username platform_account_username,
      kpa.profile_url platform_account_url,
      COALESCE(kpa.followers_count, kpa.followers_text) platform_account_followers,
      (SELECT p.sku FROM campaign_kol_products ckp
       JOIN campaign_products cp ON cp.id = ckp.campaign_product_id
       JOIN products p ON p.id = cp.product_id
       WHERE ckp.campaign_kol_id = ck.id
       ORDER BY (ckp.assignment_status = 'active') DESC, cp.priority DESC, ckp.id LIMIT 1) product_sku,
      (SELECT p.name FROM campaign_kol_products ckp
       JOIN campaign_products cp ON cp.id = ckp.campaign_product_id
       JOIN products p ON p.id = cp.product_id
       WHERE ckp.campaign_kol_id = ck.id
       ORDER BY (ckp.assignment_status = 'active') DESC, cp.priority DESC, ckp.id LIMIT 1) product_name
    FROM campaign_kols ck
    JOIN customers c ON c.id = ck.customer_id
    LEFT JOIN kol_platform_accounts kpa ON kpa.id = ck.platform_account_id
    ${where}
    ORDER BY ck.id
  `, params);
  return rows.map(purpose === 'candidate_pool' ? mapCandidateRow : mapSystemRow);
}

async function loadRawCandidateRows(ids = [], campaignId = null, options = {}) {
  const selectedIds = [...new Set(ids.map(Number).filter(Number.isFinite))];
  if (!campaignId) throw new Error('请先选择项目，再同步飞书普通表格');
  if (!selectedIds.length) throw new Error('Raw Candidates 同步必须提供明确的 raw_candidate_ids');
  const params = [campaignId, ...selectedIds];
  const rows = await dbOperations.query(`
    SELECT id, campaign_id, platform, target_platform, kol_name, profile_url,
      followers, avg_views, email, status
    FROM raw_candidates
    WHERE campaign_id = ? AND id IN (${selectedIds.map(() => '?').join(',')})
    ORDER BY id DESC
  `, params);
  const seen = new Set();
  return rows.map((row) => mapRawCandidateRow(row, options)).filter((row) => {
    if (!row.key || seen.has(row.key)) return false;
    seen.add(row.key);
    return true;
  });
}

async function readSheet(config, context) {
  const range = encodeURIComponent(`${config.sheetId}!A1:${config.endColumn || 'Y'}5000`);
  const data = await fetchJson(`${config.baseUrl}/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(context.spreadsheetToken)}/values/${range}`, { headers: context.headers });
  return data?.data?.valueRange?.values || [];
}

function indexSheet(rows, purpose = 'cooperation_tracking') {
  const bySystemId = new Map();
  const byKey = new Map();
  rows.slice(1).forEach((raw, index) => {
    const rowNumber = index + 2;
    const row = [...raw];
    const systemId = purpose === 'candidate_pool' ? '' : parseCellText(row[22]);
    const key = purpose === 'candidate_pool'
      ? profileKey(parseCellText(row[0]), row[2])
      : profileKey(parseCellText(row[1]), row[0]);
    if (systemId && !bySystemId.has(systemId)) bySystemId.set(systemId, rowNumber);
    if (key && !byKey.has(key)) byKey.set(key, rowNumber);
  });
  return { bySystemId, byKey };
}

function buildPreview(systemRows, sheetRows, purpose = 'cooperation_tracking') {
  const index = indexSheet(sheetRows, purpose);
  const plan = systemRows.map((row) => {
    const sheetRow = index.bySystemId.get(row.systemId) || (row.key ? index.byKey.get(row.key) : null) || null;
    return { row, sheetRow, sheetValues: sheetRow ? (sheetRows[sheetRow - 1] || []) : [] };
  });
  return {
    plan,
    created: plan.filter((item) => !item.sheetRow).length,
    updated: plan.filter((item) => item.sheetRow).length,
    skipped: plan.filter((item) => !item.row.key).length
  };
}

async function batchUpdate(config, context, valueRanges) {
  for (let i = 0; i < valueRanges.length; i += 100) {
    await fetchJson(`${config.baseUrl}/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(context.spreadsheetToken)}/values_batch_update`, {
      method: 'POST',
      headers: { ...context.headers, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ valueRanges: valueRanges.slice(i, i + 100) })
    });
  }
}

async function appendRows(config, context, values) {
  if (!values.length) return;
  await fetchJson(`${config.baseUrl}/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(context.spreadsheetToken)}/values_append?insertDataOption=INSERT_ROWS`, {
    method: 'POST',
    headers: { ...context.headers, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ valueRange: { range: `${config.sheetId}!A:${config.endColumn || 'Y'}`, values } })
  });
}

async function prepare(req) {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
  const rawCandidateIds = Array.isArray(req.body?.raw_candidate_ids)
    ? req.body.raw_candidate_ids.map(Number).filter(Number.isFinite)
    : [];
  const campaignId = Number(req.body?.campaign_id) || null;
  const purpose = compact(req.body?.sheet_purpose) || 'cooperation_tracking';
  const sourceType = compact(req.body?.source_type) || 'campaign_kols';
  if (!campaignId) throw new Error('请先选择项目，再同步飞书普通表格');
  if (!['campaign_kols', 'raw_candidates'].includes(sourceType)) throw new Error('不支持的飞书同步数据源');
  if (sourceType === 'raw_candidates' && purpose !== 'candidate_pool') {
    throw new Error('Raw Candidates 只能同步到候选池工作表');
  }
  const config = await getConfig(purpose, campaignId);
  config.endColumn = purpose === 'candidate_pool' ? 'J' : 'Y';
  const context = await getSheetContext(config);
  const sourceRowsPromise = sourceType === 'raw_candidates'
    ? loadRawCandidateRows(rawCandidateIds, campaignId, { create_owner: req.body?.create_owner })
    : loadRows(ids, campaignId, purpose);
  const [systemRows, sheetRows] = await Promise.all([sourceRowsPromise, readSheet(config, context)]);
  return { config, context, purpose, sourceType, preview: buildPreview(systemRows, sheetRows, purpose) };
}

async function pushToSheet(ids, campaignId, purpose = 'cooperation_tracking', fieldPolicies = null, options = {}) {
  const sourceType = compact(options.source_type) || 'campaign_kols';
  const rawCandidateIds = Array.isArray(options.raw_candidate_ids) ? options.raw_candidate_ids : [];
  const skipExisting = options.skip_existing === true;
  if (!['campaign_kols', 'raw_candidates'].includes(sourceType)) throw new Error('不支持的飞书同步数据源');
  if (sourceType === 'raw_candidates' && purpose !== 'candidate_pool') {
    throw new Error('Raw Candidates 只能同步到候选池工作表');
  }
  const config = await getConfig(purpose, campaignId);
  config.endColumn = purpose === 'candidate_pool' ? 'J' : 'Y';
  const context = await getSheetContext(config);
  const sourceRowsPromise = sourceType === 'raw_candidates'
    ? loadRawCandidateRows(rawCandidateIds, campaignId, { create_owner: options.create_owner })
    : loadRows(ids, campaignId, purpose);
  const [systemRows, sheetRows] = await Promise.all([sourceRowsPromise, readSheet(config, context)]);
  const preview = buildPreview(systemRows, sheetRows, purpose);
  const updates = [];
  const creates = [];
  const hasFieldPolicies = fieldPolicies && typeof fieldPolicies === 'object';
  for (const item of preview.plan) {
    if (!item.sheetRow) {
      creates.push(item.row.values.append);
      continue;
    }
    if (skipExisting) continue;
    const n = item.sheetRow;
    if (hasFieldPolicies) {
      const endColumn = purpose === 'candidate_pool' ? 'J' : 'Y';
      updates.push({
        range: `${config.sheetId}!A${n}:${endColumn}${n}`,
        values: [applyFieldPolicies(item.row.values.all, item.sheetValues, fieldPolicies, purpose === 'candidate_pool' ? 10 : 25)]
      });
      continue;
    }
    if (purpose === 'candidate_pool') {
      updates.push({ range: `${config.sheetId}!A${n}:J${n}`, values: [item.row.values.all] });
      continue;
    }
    updates.push(
      { range: `${config.sheetId}!A${n}:H${n}`, values: [item.row.values.identity] },
      { range: `${config.sheetId}!N${n}:O${n}`, values: [item.row.values.finance] },
      { range: `${config.sheetId}!Q${n}:R${n}`, values: [item.row.values.budget] },
      { range: `${config.sheetId}!U${n}:W${n}`, values: [item.row.values.progress] }
    );
  }
  await batchUpdate(config, context, updates);
  await appendRows(config, context, creates);
  return {
    created: creates.length,
    updated: skipExisting ? 0 : preview.updated,
    skipped: preview.skipped,
    skipped_existing: skipExisting ? preview.updated : 0
  };
}

router.post('/test', async (req, res) => {
  try {
    const config = await getConfig(compact(req.body?.sheet_purpose) || 'cooperation_tracking', Number(req.body?.campaign_id) || 61);
    const context = await getSheetContext(config);
    const rows = await readSheet(config, context);
    res.json({ success: true, data: { sheet_id: config.sheetId, rows: Math.max(0, rows.length - 1) } });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

router.post('/preview', async (req, res) => {
  try {
    const { preview, sourceType } = await prepare(req);
    const items = preview.plan.map((item) => ({
      id: item.row.id,
      key: item.row.key,
      sheet_row: item.sheetRow,
      action: item.sheetRow ? 'update' : 'create'
    }));
    res.json({ success: true, data: {
      source_type: sourceType,
      selected: preview.plan.length,
      created: preview.created,
      updated: preview.updated,
      skipped: preview.skipped,
      items
    } });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

router.post('/push', async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
    const campaignId = Number(req.body?.campaign_id) || null;
    const purpose = compact(req.body?.sheet_purpose) || 'cooperation_tracking';
    if (!campaignId) throw new Error('请先选择项目，再同步飞书普通表格');
    const data = await pushToSheet(ids, campaignId, purpose, req.body?.field_policies, {
      source_type: req.body?.source_type,
      raw_candidate_ids: req.body?.raw_candidate_ids,
      create_owner: req.body?.create_owner,
      skip_existing: req.body?.skip_existing
    });
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

const { refresh, letter } = require('../services/contentRefresh');
const jobs = new Map();
const locks = new Set();

async function runContent(config, job, options = {}) {
  const context = await getSheetContext(config);
  if (config.brand && context.spreadsheetToken !== config.brand.file) throw Error('目标已变化');
  const base = config.baseUrl + '/open-apis/sheets/';
  const token = encodeURIComponent(context.spreadsheetToken);
  const get = path => fetchJson(base + path, { headers: context.headers, signal: AbortSignal.timeout(30000) });
  async function read(selected) {
    const meta = await get('v3/spreadsheets/' + token + '/sheets/' + config.sheetId);
    const grid = meta.data?.sheet?.grid_properties;
    if (!grid?.row_count || !grid.column_count) throw Error('无法读取内容区大小');
    const end = letter((config.brand?.type==='updated'?grid.column_count:Math.min(grid.column_count,26))-1);
    const result = [];
    const pages = selected && new Set([0, ...selected.map(n => Math.floor((n - 1) / 1000))]);
    for (let start = 1; start <= grid.row_count; start += 1000) {
      if (pages && !pages.has((start - 1) / 1000)) continue;
      const last = Math.min(start + 999, grid.row_count);
      const range = config.sheetId + '!A' + start + ':' + end + last;
      const data = await get('v2/spreadsheets/' + token + '/values/' + encodeURIComponent(range) + '?valueRenderOption=Formula');
      const values = data.data?.valueRange?.values;
      if (!Array.isArray(values)) throw Error('读取内容区失败');
      values.forEach((row, i) => { result[start - 1 + i] = row; });
    }
    return result;
  }
  return refresh({
    read, fetchStats: fetchContentStats, job, brand:config.brand, ...options,
    write: updates => batchUpdate(config, context, updates.map(({cell, value}) => ({
      range: config.sheetId + '!' + cell + ':' + cell, values: [[value]]
    })))
  });
}

function newJob() {
  return { running: true, phase: '读取', done: 0, total: 0, updated: 0, failed: [], partial: [] };
}

router.get('/content-refresh', (req, res) => {
  res.set('Cache-Control', 'no-store').json(jobs.get(requireCurrentUserId()) || { running: false });
});

router.post('/content-refresh', async (req, res) => {
  const owner = requireCurrentUserId();
  if (req.get('X-Content-Refresh') !== 'manual') return res.sendStatus(400);
  let config;
  try { config = await getConfig('content_area', 61); }
  catch { return res.status(400).json({ error: '请先配置飞书普通表格连接' }); }
  if (config.wikiNodeToken !== 'YkCTwvL28ipFLEkrDwJcSzs3npU') {
    return res.status(400).json({ error: '当前账号未连接 BILTHARD 工具类达人汇总表' });
  }
  config.sheetId = '23RYqX';
  if (locks.has(config.sheetId)) return res.status(409).json({ error: '内容区正在刷新，请稍后查看' });
  const job = newJob();
  res.status(202).json(job);
  executeRefresh(owner, config, job).catch(() => {}); // recorded on the job
});

async function executeRefresh(owner, config, job = newJob(), mode) {
  if (locks.has(config.sheetId)) throw Error('已有任务运行中');
  locks.add(config.sheetId);
  if(!config.brand)jobs.set(owner, job);
  try {
    await runContent(config, job, { mode });
    job.phase = '完成';
    return job;
  } catch (err) {
    job.phase = '中断';
    job.error = /^(内容区表头|表头已变化|抓取服务额度)/.test(err.message)
      ? err.message : '请检查飞书权限、连接和工作表，已提交的批次可能已写入';
    throw err;
  } finally {
    job.running = false;
    locks.delete(config.sheetId);
  }
}

// Keep the existing selective/preview endpoint on the same header-safe writer.
router.post('/content-stats', async (req, res) => {
  let locked;
  try {
    const config = await getConfig('content_area', Number(req.body?.campaign_id) || 61);
    if (locks.has(config.sheetId)) return res.sendStatus(409);
    locked = config.sheetId;
    locks.add(locked);
    const data = await runContent(config, newJob(), {
      rows: Array.isArray(req.body?.rows) ? req.body.rows.map(Number) : null,
      dryRun: req.body?.dry_run === true, force: req.body?.force === true
    });
    res.json({ success: true, data: { ...data, running: false, failed: data.failed.length } });
  } catch {
    res.status(500).json({ success: false, error: '请检查内容区表头、连接和权限' });
  } finally {
    if (locked) locks.delete(locked);
  }
});

module.exports = router;
module.exports.profileKey = profileKey;
module.exports.mapSystemRow = mapSystemRow;
module.exports.mapCandidateRow = mapCandidateRow;
module.exports.mapRawCandidateRow = mapRawCandidateRow;
module.exports.buildPreview = buildPreview;
module.exports.applyFieldPolicies = applyFieldPolicies;
module.exports.getConfig = getConfig;
module.exports.getSheetContext = getSheetContext;
module.exports.readSheet = readSheet;
module.exports.batchUpdate = batchUpdate;
module.exports.loadRows = loadRows;
module.exports.loadRawCandidateRows = loadRawCandidateRows;
module.exports.pushToSheet = pushToSheet;

const brands = require('../services/sheetBrands');
const { createHandler, LABEL, IDLE, MODES } = require('../services/sheetCommand');
const { cell } = require('../services/contentRefresh');
const EVENT_AUTH = { app_id:process.env.FEISHU_EVENTS_ID, app_secret:process.env.FEISHU_EVENTS_SECRET };
delete process.env.FEISHU_EVENTS_ID;
delete process.env.FEISHU_EVENTS_SECRET;
const BRAND_PROVIDER = 'cloud.content_sheet_registry';
const admin = 1;
async function registry() {
  const row = await dbOperations.get('SELECT extra_config FROM api_settings WHERE owner_user_id=? AND provider=?',[admin,BRAND_PROVIDER]);
  if (!row) return [];
  const result=JSON.parse(row.extra_config);
  if(!Array.isArray(result)) throw Error('配置读取失败');
  return result;
}
async function saveRegistry(list) {
  const data=JSON.stringify(list);
  if(Buffer.byteLength(data)>60000) throw Error('表格数量已达上限');
  await dbOperations.run(
    "INSERT INTO api_settings (owner_user_id,provider,api_key,base_url,model,extra_config,updated_at) VALUES (?,?,'','','',?,CURRENT_TIMESTAMP) ON DUPLICATE KEY UPDATE extra_config=VALUES(extra_config),updated_at=CURRENT_TIMESTAMP",
    [admin,BRAND_PROVIDER,data]);
}
async function resolveBrand(name,url) {
  const info=brands.input(name,url);
  const config=await getConfig('content_area',61);
  if(config.baseUrl!=='https://open.feishu.cn') throw Error('普通表格地址异常');
  const pilot=await module.exports.pilotConnection();
  config.wikiNodeToken=info.wiki;
  const context=await getSheetContext(config);
  if(pilot.file===context.spreadsheetToken) throw Error('BILTHARD 已连接');
  const api=config.baseUrl+'/open-apis/sheets/';
  const file=encodeURIComponent(context.spreadsheetToken);
  const get=path=>fetchJson(api+path,{headers:context.headers,signal:AbortSignal.timeout(15000)});
  const sheets=await get('v3/spreadsheets/'+file+'/sheets/query');
  const sheet=brands.resolveSheet(sheets.data.sheets,info.sheetId);
  const grid=sheet.grid_properties;
  if(!(grid?.column_count>=22 && grid.row_count>=2)) throw Error('请先将工作表扩展到 V 列');
  const result=await get('v2/spreadsheets/'+file+'/values/'+sheet.sheet_id+'!A1:V1?valueRenderOption=Formula');
  const header=result.data.valueRange.values[0];
  return {...info, sheetId:sheet.sheet_id, file:context.spreadsheetToken, title:sheet.title,
    ...brands.mapping(header),enabled:true};
}
let managing=false;
async function register(name,url,expected) {
  const list=await registry();
  const b=await resolveBrand(name,url);
  if(expected && expected!==b.sheetId)throw Error('目标已变化');
  if([brands.PILOT,...list].some(item=>item.name.toLowerCase()===b.name.toLowerCase() ||
      item.file===b.file || item.sheetId===b.sheetId))throw Error('品牌或文档已连接');
  const conn=await module.exports.pilotConnection(b);
  await brands.subscribe(b,EVENT_AUTH,fetchJson);
  await conn.setup();
  await conn.verifyControls();
  await saveRegistry([...list,b]);
  return b;
}
module.exports.registerBrand=register;
module.exports.listBrands=registry;
router.get('/brands',async(req,res)=>{
  if(requireCurrentUserId()!==admin)return res.sendStatus(403);
  try{res.set('Cache-Control','no-store').json(await Promise.all([brands.PILOT,...await registry()].map(async b=>{
    if(b.type!=='updated')return brands.view(b);
    try {const c=await module.exports.pilotConnection(b);return brands.view({...b,...await c.positions()});}
    catch {return {...brands.view(b),mapping:'请检查表头和文档权限'};}
  })));}
  catch{res.status(500).json({error:'无法读取品牌配置'});}
});
router.post('/brands',async(req,res)=>{
  if(requireCurrentUserId()!==admin || req.get('X-Sheet-Management')!=='manual')return res.sendStatus(403);
  if(managing)return res.status(409).json({error:'正在处理另一项配置'});
  managing=true;
  const { action,name,url,id }=req.body||{};
  try{
    if(action==='inspect')return res.json(brands.view(await resolveBrand(name,url)));
    if(action==='connect' && id)return res.json(brands.view(await register(name,url,id)));
    const list=await registry();
    const b=[brands.PILOT,...list].find(x=>x.sheetId===id);
    if(!b)return res.sendStatus(404);
    const conn=await module.exports.pilotConnection(b.file?b:undefined);
    if(action==='preview'){
      await conn.verifyControls();
      const results=[];
      for(const [label,mode] of MODES){
        const {pending,total}=await conn.preview(mode);
        results.push({label,pending,total});
      }
      return res.json(results);
    }
    if(b.file && ['enable','disable'].includes(action)){
      if(conn.busy())throw Error('任务进行中');
      if(action==='enable')await conn.verifyControls();
      b.enabled=action==='enable';
      await saveRegistry(list);
      return res.json(brands.view(b));
    }
    return res.sendStatus(400);
  }catch(e){
    const reason=/^(请填写品牌|请打开「|请先将|仅支持 |请检查 A|品牌或文档|BILTHARD 已|T–V |T 列|U\/V |操作格非|任务进行|控件表头|表头已|表头不|长连接订阅)/.test(e.message);
    res.status(400).json({error:reason?e.message:'请核对两个应用的文档权限、表头和操作格是否待操作'});
  }finally{managing=false;}
});

module.exports.pilotConnection = async function pilotConnection(brand) {
  const owner = requireCurrentUserId();
  const config = await getConfig('content_area', 61);
  if ((!brand && config.wikiNodeToken !== brands.PILOT.wiki) ||
      config.baseUrl !== 'https://open.feishu.cn') throw Error('目标表不匹配');
  if (brand) {
    config.brand=brand;
    config.wikiNodeToken=brand.wiki;
  }
  config.sheetId = brand?.sheetId || brands.PILOT.sheetId;
  const context = await getSheetContext(config);
  if(brand && context.spreadsheetToken!==brand.file) throw Error('目标已变化');
  const base = config.baseUrl + '/open-apis/sheets/v2/spreadsheets/' + encodeURIComponent(context.spreadsheetToken);
  async function request(path, body) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...context.headers, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    if (!response.ok || data.code !== 0) throw Error('飞书表格请求失败 ' + Number(data.code || response.status));
    return data.data;
  }
  const range = address => config.sheetId + '!' + address;
  async function read(address = 'S1:U1') {
    const data = await request('/values/' + encodeURIComponent(range(address)) + '?valueRenderOption=Formula');
    if (!Array.isArray(data?.valueRange?.values)) throw Error('读取失败');
    return data.valueRange.values[0] || [];
  }
  const write = (address, values) => request('/values_batch_update', {
    valueRanges: [{ range: range(address), values: [values] }]
  });
  if(brand?.type==='updated'){
    async function positions(){
      const meta=await fetchJson(base.replace('/v2/','/v3/')+'/sheets/'+config.sheetId,
        {headers:context.headers,signal:AbortSignal.timeout(15000)});
      const end=letter(meta.data.sheet.grid_properties.column_count-1);
      return brands.locate(await read('A1:'+end+'1'));
    }
    const address=i=>letter(i)+'2:'+letter(i)+'2';
    const readControl=async()=>{
      const p=await positions();
      const [command]=await read(address(p.command));
      return [LABEL,command];
    };
    async function update(command,status){
      const p=await positions();
      await request('/values_batch_update',{valueRanges:[[p.command,command],[p.status,status]].map(([i,v])=>({
        range:range(address(i)),values:[[v]]
      }))});
    }
    async function rules(address) {
      const data=await request('/dataValidation?range='+encodeURIComponent(range(address))+'&dataValidationType=list');
      return data?.dataValidations || [];
    }
    const list=(address,conditionValues)=>request('/dataValidation',{
      range:range(address),dataValidationType:'list',
      dataValidation:{conditionValues,options:{multipleValues:false}}
    });
    return {
      file:context.spreadsheetToken,read:readControl,
      positions, update,
      busy:()=>locks.has(config.sheetId),
      run:mode=>executeRefresh(owner,config,newJob(),mode),
      preview:mode=>runContent(config,newJob(),{mode,dryRun:true}),
      async verifyControls(){
        if(cell((await readControl())[1])!==IDLE)throw Error('操作格非空闲');
        const p=await positions();
        for(const [address,options] of [[letter(p.command)+'2:'+letter(p.command)+'2',[IDLE,...MODES.keys()]],[letter(p.mark)+'2:'+letter(p.mark)+'2',['☑','☐']]]){
          if(!(await rules(address)).some(r=>options.every(x=>r.conditionValues?.includes(x)))) throw Error('控件校验失败');
        }
      },
      async setup(){
        const meta=await fetchJson(base.replace('/v2/','/v3/')+'/sheets/'+config.sheetId,
          {headers:context.headers,signal:AbortSignal.timeout(15000)});
        const n=meta.data.sheet.grid_properties.row_count;
        const header=await read('A1:V1');
        if(String(brands.mapping(header).columns)!==String(brand.columns))throw Error('表头已变化');
        const rows=[];
        for(let i=2;i<=n;i+=1000){
          const address='T'+i+':V'+Math.min(i+999,n);
          const data=await request('/values/'+encodeURIComponent(range(address))+'?valueRenderOption=Formula');
          if(!Array.isArray(data?.valueRange?.values))throw Error('读取失败');
          data.valueRange.values.forEach((r,j)=>{rows[i-2+j]=r;});
        }
        if(brand.columns.some(i=>i>=19))throw Error('T–V 已被数据占用');
        const fresh=brands.validateArea(header,rows);
        if(fresh)await write('T1:V1',brands.controls);
        const marks=rows.map(r=>r?.[0]);
        if(marks.length===n-1 && marks.every(x=>x===false)){
          // Excel import left literal FALSE in the entire column. Replace only known placeholders.
          for(let i=2;i<=n;i+=1000){
            const end=Math.min(n,i+999);
            await request('/values_batch_update',{valueRanges:[{range:range('T'+i+':T'+end),
              values:Array.from({length:end-i+1},()=>['☐'])}]});
          }
        }
        await list('T2:T'+n,['☑','☐']);
        await list('U2:U2',[IDLE,...MODES.keys()]);
        await write('U2:V2',[IDLE,'已连接 · 待操作']);
      }
    };
  }
  return {
    file: context.spreadsheetToken,
    read,
    update: (cmd, status) => write('T1:U1', [cmd, status]),
    busy: () => locks.has(config.sheetId),
    run: mode => executeRefresh(owner, config, newJob(), mode),
    preview: mode => runContent(config, newJob(), { mode, dryRun: true }),
    async verifyControls() {
      const { SELECT } = require('../services/contentRefresh');
      const header = await read('S1:V1');
      if (header[0] !== LABEL || header[1] !== IDLE || header[3] !== SELECT) throw Error('控件表头异常');
      for (const [address, options] of [['T1:T1', [IDLE, ...MODES.keys()]], ['V2:V2', ['☑','☐']]]) {
        const data = await request('/dataValidation?range=' + encodeURIComponent(range(address)) + '&dataValidationType=list');
        if (!options.every(v => JSON.stringify(data).includes(v))) throw Error('控件校验失败 ' + address);
      }
    },
    async setup() {
      const { layout, SELECT } = require('../services/contentRefresh');
      const header = await read('A1:V1');
      const fresh = header.slice(18, 21).every(v => v == null || v === '');
      if (String(layout(header)) !== '4,9,10,11,12' ||
          (!fresh && (header[18] !== LABEL || header[19] !== IDLE)) ||
          (header[21] != null && header[21] !== '' && header[21] !== SELECT)) throw Error('表头不匹配或区域已占用');
      const meta = await fetchJson(base.replace('/v2/', '/v3/') + '/sheets/' + config.sheetId,
        { headers: context.headers, signal: AbortSignal.timeout(15000) });
      const grid = meta.data?.sheet?.grid_properties;
      if (!(grid?.column_count >= 22 && grid.row_count >= 2)) throw Error('缺少选择列');
      for (let i = 2; i <= grid.row_count; i += 1000) {
        const address = 'V' + i + ':V' + Math.min(i + 999, grid.row_count);
        const data = await request('/values/' + encodeURIComponent(range(address)) + '?valueRenderOption=Formula');
        const values = data?.valueRange?.values;
        if (!Array.isArray(values) || values.some(r => r?.[0] != null && r[0] !== '' &&
            !(header[21] === SELECT && ['☑', '☐'].includes(r[0])))) throw Error('V列已占用');
      }
      const list = (address, conditionValues) => request('/dataValidation', {
        range: range(address), dataValidationType: 'list',
        dataValidation: { conditionValues, options: { multipleValues: false } }
      });
      await list('V2:V' + grid.row_count, ['☑', '☐']);
      await write('V1:V1', [SELECT]);
      await list('T1:T1', [IDLE, ...MODES.keys()]);
      if (fresh) await write('S1:U1', [LABEL, IDLE, '尚未刷新']);
    }
  };
};

// Resolve by document before reading commands. Keep BILTHARD independent of new brand jobs.
const enqueue=brands.queueByFile(file=>require('../utils/requestContext').runWithUser({id:admin},async()=>{
  let b;
  try { b=(await registry()).find(item=>item.file===file); }
  catch { console.warn('[sheet-command] registry unavailable, checking pilot only'); }
  if(b && !b.enabled)return;
  const connection=await module.exports.pilotConnection(b);
  if(file!==connection.file)return;
  await createHandler(connection)();
  console.info('[sheet-command] checked',b?.sheetId || brands.PILOT.sheetId);
}));

module.exports.receivePilotEvent = (req, res) => {
  const key = process.env.KOL_SHEET_EVENT_KEY;
  if (!key || !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      req.get('authorization') !== 'Bearer ' + key) return res.sendStatus(403);
  if (typeof req.body?.file !== 'string' || !req.body.file) return res.sendStatus(400);
  enqueue(req.body.file);
  res.sendStatus(202);
};
