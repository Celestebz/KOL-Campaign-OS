const express = require('express');
const { dbOperations, sequelize } = require('../database');

const router = express.Router();
const requestOwnerId = (req) => Number(req.user?.id) || 1;
async function mailboxExists(id, ownerUserId) {
  if (!id) return true;
  const row = await dbOperations.get('SELECT id FROM email_settings WHERE id = ? AND owner_user_id = ?', [id, ownerUserId]);
  return Boolean(row);
}


const CAMPAIGN_PRODUCT_ROLES = new Set(['hero', 'secondary', 'test']);
const CAMPAIGN_PRODUCT_STATUSES = new Set(['planned', 'active', 'paused', 'completed', 'archived']);
const MYSQL_SIGNED_INT_MAX = 2147483647;

function duplicateCampaignError(campaign) {
  return campaign.status === 'archived' || campaign.campaign_type === 'historical_archive'
    ? '同名项目已归档，请在管理项目中恢复原项目或更换名称'
    : '已存在同名项目，请使用其他项目名称';
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function parsePathId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseBodyId(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  return parsePathId(value);
}

function isNonNegativeIntegerNumber(value) {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= MYSQL_SIGNED_INT_MAX;
}

function isForeignKeyConstraintError(error) {
  const code = error?.original?.code || error?.parent?.code || error?.code;
  return error?.name === 'SequelizeForeignKeyConstraintError'
    || code === 'ER_NO_REFERENCED_ROW_2'
    || code === 'ER_ROW_IS_REFERENCED_2';
}

function toCampaignProduct(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaign_id: row.campaign_id,
    product_id: row.product_id,
    product: {
      id: row.product_id,
      brand: row.product_brand,
      name: row.product_name,
      sku: row.product_sku,
      category: row.product_category,
      product_url: row.product_url,
      price: row.product_price,
      currency: row.product_currency,
      description: row.product_description,
      selling_points: row.product_selling_points,
      status: row.product_status
    },
    role: row.role,
    priority: row.priority,
    campaign_brief: row.campaign_brief,
    status: row.status
  };
}

async function getCampaignProduct(campaignId, campaignProductId) {
  return dbOperations.get(
    `SELECT cp.id, cp.campaign_id, cp.product_id, cp.role, cp.priority, cp.campaign_brief, cp.status,
       p.brand AS product_brand, p.name AS product_name, p.sku AS product_sku,
       p.category AS product_category, p.product_url, p.price AS product_price, p.currency AS product_currency,
       p.description AS product_description,
       p.selling_points AS product_selling_points, p.status AS product_status
     FROM campaign_products cp
     JOIN products p ON p.id = cp.product_id
     WHERE cp.campaign_id = ? AND cp.id = ?`,
    [campaignId, campaignProductId]
  );
}

function validateCampaignProductValues(role, status) {
  if (!CAMPAIGN_PRODUCT_ROLES.has(role)) return 'Invalid Campaign Product role';
  if (!CAMPAIGN_PRODUCT_STATUSES.has(status)) return 'Invalid Campaign Product status';
  return null;
}

router.get('/', async (req, res) => {
  try {
    // 默认只返回当前业务项目（active_project + active）；历史归档与系统默认
    // 项目通过 ?scope=historical / ?scope=all 显式查询。
    const scope = ['active', 'historical', 'all'].includes(req.query.scope) ? req.query.scope : 'active';
    let where = "c.campaign_type = 'active_project' AND c.status = 'active'";
    if (scope === 'historical') {
      where = "c.campaign_type = 'historical_archive' OR (c.campaign_type = 'active_project' AND c.status = 'archived')";
    }
    if (scope === 'all') where = '1=1';
    const rows = await dbOperations.query(`
      SELECT c.*,
        COUNT(cp.id) AS associated_product_count,
        COALESCE(SUM(CASE WHEN cp.status = 'active' THEN 1 ELSE 0 END), 0) AS active_product_count
      FROM campaigns c
      LEFT JOIN campaign_products cp ON cp.campaign_id = c.id
      WHERE ${where}
      GROUP BY c.id
      ORDER BY CASE WHEN c.id = 1 THEN 0 ELSE 1 END, c.created_at DESC, c.id DESC
    `);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ---- 项目详情聚合（老板工作台方案 18.2）----
// 全部取数自现成表：campaigns / campaign_products+products / kol_strategies /
// campaign_kols / email_drafts / email_replies / finder_tasks / automation_runs。

const PROJECT_STATUS_KEYS = [
  'pending_confirmation', 'pending_shipping', 'shipped', 'delivered',
  'content_preparation', 'pending_publish', 'partially_published', 'completed', 'cancelled'
];

function toCount(value) {
  return Number(value || 0);
}

// risks：可由现有数据推导的关键风险
function buildDetailRisks({ candidates, highRiskDrafts, finderFailed, runsFailed, summary }) {
  const risks = [];
  if (highRiskDrafts > 0) {
    risks.push(`有 ${highRiskDrafts} 封高风险邮件草稿待审批`);
  }
  if (finderFailed > 0) {
    risks.push(`有 ${finderFailed} 个达人寻找任务执行失败`);
  }
  if (runsFailed > 0) {
    risks.push(`有 ${runsFailed} 个自动化任务执行失败`);
  }
  const noPendingWork = summary.drafts_pending === 0 && summary.replies_pending === 0;
  if (noPendingWork && candidates > 0) {
    risks.push(`无待处理事项，但 ${candidates} 位候选达人积压待审核`);
  }
  return risks;
}

// next_step：按当前阶段推导下一步建议
function buildDetailNextStep({ strategy, candidates, summary }) {
  if (!strategy) {
    return '尚无达人策略，请先生成并完善达人策略';
  }
  if (strategy.status === 'draft') {
    return '达人策略草案待完善，请到项目的达人策略页面处理';
  }
  if (candidates > 0) {
    return `有 ${candidates} 位候选达人待处理，请到 KOL 寻找页面处理`;
  }
  if (summary.drafts_pending > 0) {
    return `有 ${summary.drafts_pending} 封邮件草稿待审批，请到邮件中心处理`;
  }
  if (summary.replies_pending > 0) {
    return `有 ${summary.replies_pending} 条达人回复待确认，请到邮件中心处理`;
  }
  if (summary.kols_total === 0) {
    return '项目下还没有达人，请先开始寻找达人';
  }
  if (summary.finder_tasks_running > 0) {
    return '达人寻找任务运行中，可稍后在项目页查看新候选';
  }
  return '当前无待处理事项，可持续跟进达人合作进度';
}

router.get('/:id/detail', async (req, res) => {
  try {
    const campaignId = parsePathId(req.params.id);
    if (campaignId === null) {
      return res.status(400).json({ success: false, error: 'Campaign id must be a positive integer' });
    }
    const campaign = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
    if (!campaign) {
      return res.status(404).json({ success: false, error: 'Campaign not found' });
    }

    const productRowsPromise = dbOperations.query(
      `SELECT cp.id, cp.campaign_id, cp.product_id, cp.role, cp.priority, cp.campaign_brief, cp.status,
         p.brand AS product_brand, p.name AS product_name, p.sku AS product_sku,
         p.category AS product_category, p.product_url, p.price AS product_price, p.currency AS product_currency,
         p.description AS product_description,
         p.selling_points AS product_selling_points, p.status AS product_status
       FROM campaign_products cp
       JOIN products p ON p.id = cp.product_id
       WHERE cp.campaign_id = ?
       ORDER BY cp.priority DESC, cp.created_at ASC, cp.id ASC`,
      [campaignId]
    );

    // 最新一条策略（没有则 null）
    const strategyPromise = dbOperations.get(
      'SELECT * FROM kol_strategies WHERE campaign_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1',
      [campaignId]
    );

    const kolAggPromise = dbOperations.get(
      `SELECT COUNT(DISTINCT ck.customer_id) AS kols_total,
         COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM campaign_kol_tasks kt WHERE kt.campaign_kol_id=ck.id AND kt.review_status='pending')
           OR (NOT EXISTS (SELECT 1 FROM campaign_kol_tasks kt WHERE kt.campaign_kol_id=ck.id) AND ck.status='candidate') THEN ck.customer_id END) AS candidates,
         COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM campaign_kol_tasks kt WHERE kt.campaign_kol_id=ck.id AND kt.cooperation_status IN ('candidate','negotiating','cancelled'))
           OR (NOT EXISTS (SELECT 1 FROM campaign_kol_tasks kt WHERE kt.campaign_kol_id=ck.id) AND ck.pipeline_stage='candidate') THEN ck.customer_id END) AS kols_candidate,
         COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM campaign_kol_tasks kt WHERE kt.campaign_kol_id=ck.id AND kt.cooperation_status IN ('confirmed','shipped','producing','published','completed'))
           OR (NOT EXISTS (SELECT 1 FROM campaign_kol_tasks kt WHERE kt.campaign_kol_id=ck.id) AND ck.pipeline_stage='confirmed') THEN ck.customer_id END) AS kols_confirmed
       FROM campaign_kols ck WHERE ck.campaign_id = ?`,
      [campaignId]
    );
    // 漏斗使用累计事实口径，而不是互斥的当前状态：状态继续推进后，已联系/已回复不能减少。
    const contactedRowPromise = dbOperations.get(
      `SELECT COUNT(DISTINCT touched.customer_id) AS count FROM (
         SELECT customer_id FROM campaign_kols
         WHERE campaign_id = ? AND customer_id IS NOT NULL AND (
           last_outreach_at IS NOT NULL
           OR outreach_status IN ('contacted', 'waiting_reply', 'replied', 'negotiating', 'interested', 'confirmed', 'rejected', 'terminated')
         )
         UNION ALL
         SELECT customer_id FROM email_records
         WHERE campaign_id = ? AND customer_id IS NOT NULL AND status = 'success'
         UNION ALL
         SELECT customer_id FROM email_replies
         WHERE campaign_id = ? AND customer_id IS NOT NULL
           AND COALESCE(classification, 'kol_reply') <> 'spam'
           AND confirm_status <> 'ignored'
         UNION ALL
         SELECT ck.customer_id FROM campaign_task_events e
         JOIN campaign_kol_tasks kt ON kt.id=e.kol_task_id JOIN campaign_kols ck ON ck.id=kt.campaign_kol_id
         WHERE ck.campaign_id=? AND e.event_type='manual_contact'
       ) touched`,
      [campaignId, campaignId, campaignId, campaignId]
    );
    const repliedKolsRowPromise = dbOperations.get(
      `SELECT COUNT(DISTINCT customer_id) AS count
       FROM email_replies
       WHERE campaign_id = ? AND customer_id IS NOT NULL
         AND COALESCE(classification, 'kol_reply') <> 'spam'
         AND confirm_status <> 'ignored'`,
      [campaignId]
    );
    const statusRowsPromise = dbOperations.query(
      'SELECT project_status, COUNT(*) AS count FROM campaign_kols WHERE campaign_id = ? GROUP BY project_status',
      [campaignId]
    );
    const draftsPendingRowPromise = dbOperations.get(
      "SELECT COUNT(*) AS count FROM email_drafts WHERE campaign_id = ? AND owner_user_id = ? AND status = 'pending_review'",
      [campaignId, requestOwnerId(req)]
    );
    const highRiskDraftsRowPromise = dbOperations.get(
      "SELECT COUNT(*) AS count FROM email_drafts WHERE campaign_id = ? AND owner_user_id = ? AND status = 'pending_review' AND risk_level = 'high'",
      [campaignId, requestOwnerId(req)]
    );
    const repliesPendingRowPromise = dbOperations.get(
      "SELECT COUNT(*) AS count FROM email_replies WHERE campaign_id = ? AND owner_user_id = ? AND confirm_status = 'pending'",
      [campaignId, requestOwnerId(req)]
    );
    const finderRunningRowPromise = dbOperations.get(
      "SELECT COUNT(*) AS count FROM finder_tasks WHERE campaign_id = ? AND status = 'running'",
      [campaignId]
    );
    // exceptions = 该 campaign 的 finder 失败数 + automation_runs 失败数
    const exceptionRowPromise = dbOperations.get(
      `SELECT
         (SELECT COUNT(*) FROM finder_tasks WHERE campaign_id = ? AND status IN ('failed', 'partial_failed')) AS finder_failed,
         (SELECT COUNT(*) FROM automation_runs WHERE campaign_id = ? AND status IN ('failed', 'partial_failed')) AS runs_failed`,
      [campaignId, campaignId]
    );

    const [
      productRows, strategy, kolAgg, contactedRow, repliedKolsRow, statusRows,
      draftsPendingRow, highRiskDraftsRow, repliesPendingRow, finderRunningRow, exceptionRow
    ] = await Promise.all([
      productRowsPromise, strategyPromise, kolAggPromise, contactedRowPromise, repliedKolsRowPromise,
      statusRowsPromise, draftsPendingRowPromise, highRiskDraftsRowPromise, repliesPendingRowPromise,
      finderRunningRowPromise, exceptionRowPromise
    ]);

    const byProjectStatus = Object.fromEntries(PROJECT_STATUS_KEYS.map((key) => [key, 0]));
    for (const row of statusRows) {
      if (row.project_status) {
        const status = row.project_status === 'published' ? 'completed' : row.project_status;
        byProjectStatus[status] = (byProjectStatus[status] || 0) + toCount(row.count);
      }
    }

    const candidates = toCount(kolAgg?.candidates);
    const highRiskDrafts = toCount(highRiskDraftsRow?.count);
    const finderFailed = toCount(exceptionRow?.finder_failed);
    const runsFailed = toCount(exceptionRow?.runs_failed);
    const summary = {
      kols_total: toCount(kolAgg?.kols_total),
      kols_candidate: toCount(kolAgg?.kols_candidate),
      kols_confirmed: toCount(kolAgg?.kols_confirmed),
      candidates_pending_review: candidates,
      by_project_status: byProjectStatus,
      contacted: toCount(contactedRow?.count),
      replied: toCount(repliedKolsRow?.count),
      drafts_pending: toCount(draftsPendingRow?.count),
      replies_pending: toCount(repliesPendingRow?.count),
      finder_tasks_running: toCount(finderRunningRow?.count),
      exceptions: finderFailed + runsFailed
    };

    res.json({
      success: true,
      data: {
        campaign,
        products: productRows.map(toCampaignProduct),
        strategy: strategy || null,
        summary,
        risks: buildDetailRisks({ candidates, highRiskDrafts, finderFailed, runsFailed, summary }),
        next_step: buildDetailNextStep({ strategy, candidates, summary })
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.get('/:id/products', async (req, res) => {
  try {
    const campaignId = parsePathId(req.params.id);
    if (campaignId === null) {
      return res.status(400).json({ success: false, error: 'Campaign id must be a positive integer' });
    }
    const campaign = await dbOperations.get('SELECT id FROM campaigns WHERE id = ?', [campaignId]);
    if (!campaign) {
      return res.status(404).json({ success: false, error: 'Campaign not found' });
    }

    const rows = await dbOperations.query(
      `SELECT cp.id, cp.campaign_id, cp.product_id, cp.role, cp.priority, cp.campaign_brief, cp.status,
         p.brand AS product_brand, p.name AS product_name, p.sku AS product_sku,
         p.category AS product_category, p.product_url, p.price AS product_price, p.currency AS product_currency,
         p.description AS product_description,
         p.selling_points AS product_selling_points, p.status AS product_status
       FROM campaign_products cp
       JOIN products p ON p.id = cp.product_id
       WHERE cp.campaign_id = ?
       ORDER BY cp.priority DESC, cp.created_at ASC, cp.id ASC`,
      [campaignId]
    );
    res.json({ success: true, data: rows.map(toCampaignProduct) });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:id/products', async (req, res) => {
  let campaignId = null;
  let productId = null;
  try {
    campaignId = parsePathId(req.params.id);
    productId = parseBodyId(req.body.product_id);
    if (campaignId === null) {
      return res.status(400).json({ success: false, error: 'Campaign id must be a positive integer' });
    }
    if (productId === null) {
      return res.status(400).json({ success: false, error: 'Product id must be a positive integer' });
    }

    const role = req.body.role === undefined ? 'hero' : req.body.role;
    const status = req.body.status === undefined ? 'active' : req.body.status;
    const priority = req.body.priority === undefined ? 0 : req.body.priority;
    if (hasOwn(req.body, 'campaign_brief') && typeof req.body.campaign_brief !== 'string') {
      return res.status(400).json({ success: false, error: 'Campaign Product campaign_brief must be a string' });
    }
    const campaignBrief = hasOwn(req.body, 'campaign_brief') ? req.body.campaign_brief.trim() : null;
    const validationError = validateCampaignProductValues(role, status);
    if (validationError) {
      return res.status(400).json({ success: false, error: validationError });
    }
    if (!isNonNegativeIntegerNumber(priority)) {
      return res.status(400).json({ success: false, error: 'Campaign Product priority must be a non-negative integer number' });
    }

    const campaign = await dbOperations.get('SELECT id FROM campaigns WHERE id = ?', [campaignId]);
    if (!campaign) {
      return res.status(404).json({ success: false, error: 'Campaign not found' });
    }
    const product = await dbOperations.get('SELECT id, status FROM products WHERE id = ?', [productId]);
    if (!product) {
      return res.status(404).json({ success: false, error: 'Product not found' });
    }
    if (product.status === 'archived') {
      return res.status(409).json({ success: false, error: 'Archived Product cannot be attached to a Campaign' });
    }
    const duplicate = await dbOperations.get(
      'SELECT id FROM campaign_products WHERE campaign_id = ? AND product_id = ?',
      [campaignId, productId]
    );
    if (duplicate) {
      return res.status(409).json({ success: false, error: 'Product is already attached to this Campaign' });
    }

    const result = await dbOperations.run(
      `INSERT INTO campaign_products
        (campaign_id, product_id, role, priority, campaign_brief, status, created_at, updated_at)
       SELECT ?, p.id, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
       FROM products p
       WHERE p.id = ? AND p.status = 'active'`,
      [campaignId, role, priority, campaignBrief, status, productId]
    );
    const created = await getCampaignProduct(campaignId, result.id);
    if (!created) {
      const currentCampaign = await dbOperations.get('SELECT id FROM campaigns WHERE id = ?', [campaignId]);
      if (!currentCampaign) {
        return res.status(404).json({ success: false, error: 'Campaign not found' });
      }
      const currentProduct = await dbOperations.get('SELECT id, status FROM products WHERE id = ?', [productId]);
      if (!currentProduct) {
        return res.status(404).json({ success: false, error: 'Product not found' });
      }
      if (currentProduct.status === 'archived') {
        return res.status(409).json({ success: false, error: 'Archived Product cannot be attached to a Campaign' });
      }
      return res.status(409).json({ success: false, error: 'Campaign Product creation conflicted with another update' });
    }
    res.json({ success: true, data: toCampaignProduct(created), message: 'Product attached to Campaign' });
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ success: false, error: 'Product is already attached to this Campaign' });
    }
    if (isForeignKeyConstraintError(error)) {
      const campaign = campaignId === null
        ? null
        : await dbOperations.get('SELECT id FROM campaigns WHERE id = ?', [campaignId]);
      if (!campaign) {
        return res.status(404).json({ success: false, error: 'Campaign not found' });
      }
      const product = productId === null
        ? null
        : await dbOperations.get('SELECT id, status FROM products WHERE id = ?', [productId]);
      if (!product) {
        return res.status(404).json({ success: false, error: 'Product not found' });
      }
      return res.status(409).json({ success: false, error: 'Campaign Product creation conflicted with another update' });
    }
    res.status(500).json({ success: false, error: error.message });
  }
});

router.put('/:campaignId/products/:campaignProductId', async (req, res) => {
  try {
    const campaignId = parsePathId(req.params.campaignId);
    const campaignProductId = parsePathId(req.params.campaignProductId);
    if (campaignId === null || campaignProductId === null) {
      return res.status(400).json({ success: false, error: 'Campaign and Campaign Product ids must be positive integers' });
    }
    const current = await getCampaignProduct(campaignId, campaignProductId);
    if (!current) {
      return res.status(404).json({ success: false, error: 'Campaign Product not found' });
    }

    if (hasOwn(req.body, 'role') && !CAMPAIGN_PRODUCT_ROLES.has(req.body.role)) {
      return res.status(400).json({ success: false, error: 'Invalid Campaign Product role' });
    }
    if (hasOwn(req.body, 'status') && !CAMPAIGN_PRODUCT_STATUSES.has(req.body.status)) {
      return res.status(400).json({ success: false, error: 'Invalid Campaign Product status' });
    }
    if (hasOwn(req.body, 'priority') && !isNonNegativeIntegerNumber(req.body.priority)) {
      return res.status(400).json({ success: false, error: 'Campaign Product priority must be a non-negative integer number' });
    }
    if (hasOwn(req.body, 'campaign_brief') && typeof req.body.campaign_brief !== 'string') {
      return res.status(400).json({ success: false, error: 'Campaign Product campaign_brief must be a string' });
    }

    const assignments = [];
    const values = [];
    const requestedValues = {};
    for (const field of ['role', 'priority', 'campaign_brief', 'status']) {
      if (!hasOwn(req.body, field)) continue;
      const value = field === 'campaign_brief' ? req.body[field].trim() : req.body[field];
      assignments.push(`${field} = ?`);
      values.push(value);
      requestedValues[field] = value;
    }

    let result = { changes: 0 };
    if (assignments.length > 0) {
      result = await dbOperations.run(
        `UPDATE campaign_products SET
         ${assignments.join(', ')}, updated_at = CURRENT_TIMESTAMP
         WHERE campaign_id = ? AND id = ? AND status <> 'archived'`,
        [...values, campaignId, campaignProductId]
      );
    }
    const updated = await getCampaignProduct(campaignId, campaignProductId);
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Campaign Product not found' });
    }
    const matchesRequestedValues = Object.entries(requestedValues).every(([field, value]) => (
      field === 'priority' ? Number(updated[field]) === value : updated[field] === value
    ));
    if (result.changes === 0 && !matchesRequestedValues) {
      const error = updated.status === 'archived'
        ? 'Archived Campaign Product cannot be restored or changed'
        : 'Campaign Product changed concurrently before update';
      return res.status(409).json({ success: false, error });
    }
    res.json({ success: true, data: toCampaignProduct(updated), message: 'Campaign Product updated' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:campaignId/products/:campaignProductId/archive', async (req, res) => {
  try {
    const campaignId = parsePathId(req.params.campaignId);
    const campaignProductId = parsePathId(req.params.campaignProductId);
    if (campaignId === null || campaignProductId === null) {
      return res.status(400).json({ success: false, error: 'Campaign and Campaign Product ids must be positive integers' });
    }

    const result = await dbOperations.run(
      `UPDATE campaign_products
       SET status = 'archived', updated_at = CURRENT_TIMESTAMP
       WHERE campaign_id = ? AND id = ? AND status <> 'archived'`,
      [campaignId, campaignProductId]
    );
    const archived = await getCampaignProduct(campaignId, campaignProductId);
    if (!archived) {
      return res.status(404).json({ success: false, error: 'Campaign Product not found' });
    }
    if (archived.status !== 'archived') {
      return res.status(409).json({ success: false, error: 'Campaign Product archive conflicted with another update' });
    }
    res.json({
      success: true,
      data: toCampaignProduct(archived),
      message: result.changes === 0 ? 'Campaign Product already archived' : 'Campaign Product archived'
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/', async (req, res) => {
  try {
    const {
      name, brand, product, period, brand_keywords, purchase_keywords, negative_keywords, mailbox_id
    } = req.body;
    if (!name) {
      return res.status(400).json({ success: false, error: '产品/活动名称为必填字段' });
    }

    // The multi-product creation endpoint commits the project and all links together.
    if (hasOwn(req.body, 'product_ids')) {
      const ids = req.body.product_ids;
      if (!Array.isArray(ids) || !ids.length || ids.some((id) => parseBodyId(id) === null)) {
        return res.status(400).json({ success: false, error: '请选择有效的推广产品' });
      }
      if (typeof name !== 'string' || !name.trim()
        || (req.body.campaign_brief != null && typeof req.body.campaign_brief !== 'string')) {
        return res.status(400).json({ success: false, error: '项目名称或 Brief 格式无效' });
      }
      const productIds = [...new Set(ids.map(parseBodyId))];
      const created = await sequelize.transaction(async (transaction) => {
        const select = (sql, replacements) => sequelize.query(sql, {
          replacements, type: sequelize.QueryTypes.SELECT, transaction, logging: false
        });
        const reject = (message, status = 400) => {
          const error = new Error(message);
          error.status = status;
          throw error;
        };
        const existing = await select('SELECT id, status, campaign_type FROM campaigns WHERE name = ? FOR UPDATE', [name.trim()]);
        if (existing.length) reject(duplicateCampaignError(existing[0]), 409);
        const selected = await select(
          `SELECT id, name, brand, status FROM products WHERE id IN (${productIds.map(() => '?').join(',')}) FOR UPDATE`,
          productIds
        );
        if (selected.length !== productIds.length || selected.some((item) => item.status === 'archived')) {
          reject('所选产品不存在或已归档');
        }
        if (mailbox_id) {
          const mailboxes = await select('SELECT id FROM email_settings WHERE id = ? AND owner_user_id = ?', [mailbox_id, requestOwnerId(req)]);
          if (!mailboxes.length) reject('发件邮箱不存在');
        }
        const ordered = productIds.map((id) => selected.find((item) => Number(item.id) === id));
        const [id] = await sequelize.query(
          `INSERT INTO campaigns (name, brand, product, campaign_type, status, period,
           brand_keywords, purchase_keywords, negative_keywords, mailbox_id)
           VALUES (?, ?, ?, 'active_project', 'active', ?, ?, ?, ?, ?)`,
          { replacements: [name.trim(), [...new Set(ordered.map((item) => item.brand).filter(Boolean))].join(' / '),
            ordered.map((item) => item.name).join(' / '), period || '', brand_keywords || '',
            purchase_keywords || '', negative_keywords || '', mailbox_id || null],
            type: sequelize.QueryTypes.INSERT, transaction, logging: false }
        );
        for (const [priority, productId] of productIds.entries()) {
          await sequelize.query(
            `INSERT INTO campaign_products (campaign_id, product_id, role, priority, campaign_brief, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            { replacements: [id, productId, priority === 0 ? 'hero' : 'secondary', priority,
              req.body.campaign_brief?.trim() || ''], transaction, logging: false }
          );
        }
        return (await select('SELECT * FROM campaigns WHERE id = ?', [id]))[0];
      });
      return res.json({ success: true, data: created, message: '项目已创建并关联产品' });
    }

    const existing = await dbOperations.get('SELECT * FROM campaigns WHERE name = ?', [name.trim()]);
    if (existing) {
      return res.status(409).json({ success: false, error: duplicateCampaignError(existing) });
    }

    if (!(await mailboxExists(mailbox_id, requestOwnerId(req)))) {
      return res.status(400).json({ success: false, error: '发件邮箱不存在' });
    }

    const result = await dbOperations.run(
      `INSERT INTO campaigns
        (name, brand, product, campaign_type, status, period,
         brand_keywords, purchase_keywords, negative_keywords, mailbox_id)
       VALUES (?, ?, ?, 'active_project', 'active', ?, ?, ?, ?, ?)`,
      [
        name.trim(), brand || '', product || '', period || '',
        brand_keywords || '', purchase_keywords || '', negative_keywords || '',
        mailbox_id || null
      ]
    );
    const created = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [result.id]);
    res.json({ success: true, data: created, message: '产品/活动已创建' });
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

router.put('/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { name, brand, product, period, brand_keywords, purchase_keywords, negative_keywords, mailbox_id } = req.body;
    const cleanName = String(name || '').trim();

    if (!cleanName) {
      return res.status(400).json({ success: false, error: '产品/活动名称为必填字段' });
    }

    const campaign = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!campaign) {
      return res.status(404).json({ success: false, error: '产品/活动不存在' });
    }

    const duplicate = await dbOperations.get('SELECT id FROM campaigns WHERE name = ? AND id != ?', [cleanName, id]);
    if (duplicate) {
      return res.status(400).json({ success: false, error: '已存在同名产品/活动' });
    }

    if (!(await mailboxExists(mailbox_id, requestOwnerId(req)))) {
      return res.status(400).json({ success: false, error: '发件邮箱不存在' });
    }

    await dbOperations.run(
      `UPDATE campaigns SET
       name = ?,
       brand = COALESCE(?, brand),
       product = ?,
       period = COALESCE(?, period),
       brand_keywords = COALESCE(?, brand_keywords),
       purchase_keywords = COALESCE(?, purchase_keywords),
       negative_keywords = COALESCE(?, negative_keywords),
       mailbox_id = ?,
       updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        cleanName,
        brand ?? null,
        product !== undefined ? product : cleanName,
        period ?? null,
        brand_keywords ?? null,
        purchase_keywords ?? null,
        negative_keywords ?? null,
        mailbox_id === undefined ? campaign.mailbox_id : (mailbox_id || null),
        id
      ]
    );

    const updated = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    res.json({ success: true, data: updated, message: '产品/活动已重命名' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:id/restore', async (req, res) => {
  try {
    const id = parsePathId(req.params.id);
    if (id === null || id === 1) {
      return res.status(400).json({ success: false, error: '无效的项目 ID，默认项目不能恢复' });
    }
    const campaign = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!campaign) return res.status(404).json({ success: false, error: '项目不存在' });
    if (!['active_project', 'historical_archive'].includes(campaign.campaign_type)) {
      return res.status(409).json({ success: false, error: '该项目类型不支持恢复' });
    }
    await dbOperations.run(
      `UPDATE campaigns SET campaign_type = 'active_project', status = 'active', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND (campaign_type = 'historical_archive' OR (campaign_type = 'active_project' AND status = 'archived'))`,
      [id]
    );
    const restored = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!restored || restored.status !== 'active' || restored.campaign_type !== 'active_project') {
      return res.status(409).json({ success: false, error: '项目状态已变化，请刷新后重试' });
    }
    res.json({ success: true, data: restored, message: '项目已恢复为进行中' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/:id/archive', async (req, res) => {
  try {
    const id = parsePathId(req.params.id);
    if (id === null) {
      return res.status(400).json({ success: false, error: 'Campaign id must be a positive integer' });
    }
    if (id === 1) {
      return res.status(400).json({ success: false, error: 'Default Campaign 不能归档' });
    }

    const campaign = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!campaign) {
      return res.status(404).json({ success: false, error: '项目不存在' });
    }
    if (campaign.campaign_type !== 'active_project') {
      return res.status(400).json({ success: false, error: '只有当前业务项目可以归档' });
    }

    const result = await dbOperations.run(
      `UPDATE campaigns
       SET status = 'archived', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND campaign_type = 'active_project' AND status <> 'archived'`,
      [id]
    );
    const archived = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!archived) {
      return res.status(404).json({ success: false, error: '项目不存在' });
    }
    if (archived.status !== 'archived') {
      return res.status(409).json({ success: false, error: '项目归档与其他更新发生冲突' });
    }
    return res.json({
      success: true,
      data: archived,
      message: result.changes === 0 ? '项目已经归档' : '项目已归档'
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const id = parsePathId(req.params.id);
    if (id === null) {
      return res.status(400).json({ success: false, error: 'Campaign id must be a positive integer' });
    }
    if (id === 1) {
      return res.status(400).json({ success: false, error: 'Default Campaign 不能删除' });
    }

    const campaign = await dbOperations.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!campaign) {
      return res.status(404).json({ success: false, error: '产品/活动不存在' });
    }

    const campaignProductUsage = await dbOperations.get(
      'SELECT COUNT(*) as count FROM campaign_products WHERE campaign_id = ?',
      [id]
    );
    if (campaignProductUsage?.count > 0) {
      return res.status(400).json({
        success: false,
        error: `该产品/活动已有 ${campaignProductUsage.count} 条 Campaign Product 历史，不能删除。请保留活动以避免物理删除关联记录。`
      });
    }

    const usage = await dbOperations.get('SELECT COUNT(*) as count FROM campaign_videos WHERE campaign_id = ?', [id]);
    if (usage?.count > 0) {
      return res.status(400).json({ success: false, error: `该产品/活动已有 ${usage.count} 条视频，不能删除。请先把视频改到其他产品/活动。` });
    }

    const campaignKolUsage = await dbOperations.get('SELECT COUNT(*) as count FROM campaign_kols WHERE campaign_id = ?', [id]);
    if (campaignKolUsage?.count > 0) {
      return res.status(400).json({ success: false, error: `该产品/活动已有 ${campaignKolUsage.count} 条 Campaign KOL，不能删除。请先移除项目 KOL。` });
    }

    const rawUsage = await dbOperations.get('SELECT COUNT(*) as count FROM raw_candidates WHERE campaign_id = ?', [id]);
    if (rawUsage?.count > 0) {
      return res.status(400).json({ success: false, error: `该产品/活动已有 ${rawUsage.count} 条 Raw Candidate，不能删除。请先清理候选。` });
    }

    const strategyUsage = await dbOperations.get('SELECT COUNT(*) as count FROM kol_strategies WHERE campaign_id = ?', [id]);
    if (strategyUsage?.count > 0) {
      return res.status(400).json({ success: false, error: `该产品/活动已有 ${strategyUsage.count} 条 KOL Strategy，不能删除。请先归档或删除 Strategy。` });
    }

    await dbOperations.run(
      `DELETE FROM campaigns
       WHERE id = ?
         AND NOT EXISTS (
           SELECT 1 FROM campaign_products cp WHERE cp.campaign_id = campaigns.id
      )`,
      [id]
    );
    const current = await dbOperations.get('SELECT id FROM campaigns WHERE id = ?', [id]);
    if (!current) {
      return res.json({ success: true, message: '产品/活动已删除' });
    }
    const currentCampaignProductUsage = await dbOperations.get(
      'SELECT COUNT(*) as count FROM campaign_products WHERE campaign_id = ?',
      [id]
    );
    if (currentCampaignProductUsage?.count > 0) {
      return res.status(400).json({ success: false, error: '该产品/活动已有 Campaign Product 历史，不能删除' });
    }
    return res.status(409).json({ success: false, error: 'Campaign deletion conflicted with another update' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

function safeParseJson(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

router.get('/:campaignId/kols', async (req, res) => {
  try {
    const campaignId = Number(req.params.campaignId);
    const { status, search } = req.query;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.page_size, 10) || 50));
    const offset = (page - 1) * pageSize;
    let sql = `
      SELECT ck.id, ck.campaign_id, ck.customer_id, ck.platform_account_id,
        ck.pipeline_stage, ck.project_status, ck.outreach_status, ck.priority_level,
        ck.candidate_priority_score, ck.cooperation_type, ck.cooperation_platforms,
        ck.final_fee, ck.currency, ck.price_rmb, ck.owner, ck.tracking_number,
        ck.sync_status, ck.project_notes, ck.notes, ck.kol_name_snapshot,
        ck.email_snapshot, ck.country_region_snapshot, ck.youtube_url_snapshot,
        ck.youtube_followers_snapshot, ck.instagram_url_snapshot,
        ck.instagram_followers_snapshot, ck.tiktok_url_snapshot,
        ck.tiktok_followers_snapshot, ck.needs_reply, ck.last_inbound_at,
        ck.created_at, ck.updated_at,
        k.name as kol_name, k.contact_name, k.email, k.phone, k.country_region,
        k.cooperation_status as global_cooperation_status,
        k.cooperation_risk_category as global_cooperation_risk_category,
        k.cooperation_risk_reason as global_cooperation_risk_reason,
        k.youtube_url, k.youtube_followers, k.instagram_url, k.instagram_followers,
        k.tiktok_url, k.tiktok_followers, k.video_price as default_video_price,
        k.price_rmb as default_price_rmb, k.rating,
        kpa.platform as platform_account_platform, kpa.profile_url as platform_account_url,
        kpa.username as platform_account_username, kpa.followers_text as platform_account_followers
      FROM campaign_kols ck
      JOIN customers k ON k.id = ck.customer_id
      LEFT JOIN kol_platform_accounts kpa ON kpa.id = ck.platform_account_id
      WHERE ck.campaign_id = ?
    `;
    const params = [campaignId];

    if (status) {
      sql += ' AND ck.project_status = ?';
      params.push(status);
    }
    if (search) {
      sql += ` AND (
        k.name LIKE ? OR k.contact_name LIKE ? OR k.email LIKE ? OR k.country_region LIKE ?
        OR ck.kol_name_snapshot LIKE ? OR ck.project_notes LIKE ? OR ck.internal_notes LIKE ?
        OR kpa.username LIKE ? OR kpa.profile_url LIKE ?
      )`;
      const term = `%${search}%`;
      params.push(term, term, term, term, term, term, term, term, term);
    }

    const countSql = `SELECT COUNT(*) AS total ${sql.slice(sql.indexOf('FROM campaign_kols'))}`;
    sql += ' ORDER BY ck.candidate_priority_score DESC, ck.created_at DESC, ck.id DESC LIMIT ? OFFSET ?';
    const [rows, countRows] = await Promise.all([
      dbOperations.query(sql, [...params, pageSize, offset]),
      dbOperations.query(countSql, params)
    ]);
    const countRow = countRows[0];
    res.json({
      success: true,
      data: rows.map((row) => ({
        ...row,
        cooperation_platforms: row.cooperation_platforms
      })),
      pagination: { page, page_size: pageSize, total: Number(countRow?.total || 0) }
    });
  } catch (error) {
    console.error('[campaigns:kols-list]', {
      code: error.code,
      errno: error.errno,
      campaign_id: req.params.campaignId,
      page: req.query.page || 1,
      page_size: req.query.page_size || 50,
      message: error.message
    });
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
