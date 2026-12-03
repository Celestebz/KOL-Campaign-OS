const test = require('node:test');
const assert = require('node:assert/strict');

const customersRoute = require('./customers');

test('smart import link headers map without breaking legacy columns', () => {
  assert.deepEqual(customersRoute.mapRow({
    链接: 'https://instagram.com/demo',
    分组: 'Lifestyle',
    备注: 'priority'
  }), {
    source_url: 'https://instagram.com/demo',
    group_name: 'Lifestyle',
    notes: 'priority'
  });
  assert.deepEqual(customersRoute.mapRow({ KOL: 'Legacy', YouTube: 'https://youtube.com/@legacy' }), {
    name: 'Legacy',
    youtube_url: 'https://youtube.com/@legacy'
  });
});

test('normalized platform accounts take precedence and legacy fills missing platforms', () => {
  const customer = {
    id: 7,
    youtube_url: 'https://youtube.com/legacy',
    youtube_followers: '10K',
    instagram_url: 'https://instagram.com/legacy',
    instagram_followers: '5K'
  };
  const normalized = [{
    id: 11,
    customer_id: 7,
    platform: 'youtube',
    username: '@new',
    profile_url: 'https://youtube.com/new',
    followers_text: '20K'
  }];

  assert.deepEqual(customersRoute.mergePlatformAccounts(customer, normalized), [
    {
      id: 11, platform: 'youtube', username: '@new',
      profile_url: 'https://youtube.com/new', followers_text: '20K',
      followers_count: null, source: 'normalized'
    },
    {
      id: null, platform: 'instagram', username: null,
      profile_url: 'https://instagram.com/legacy', followers_text: '5K',
      followers_count: null, source: 'legacy'
    }
  ]);
});

test('project history uses compatibility fields when v2 fields are empty', () => {
  assert.deepEqual(customersRoute.toProjectHistory({
    id: 3,
    campaign_id: 4,
    campaign_name: 'Launch',
    project_status: 'contacted',
    quoted_fee: null,
    quoted_price: '$500',
    final_fee: null,
    price_rmb: '3600',
    project_notes: null,
    notes: 'legacy note'
  }), {
    id: 3,
    campaign_id: 4,
    campaign_name: 'Launch',
    project_status: 'contacted',
    quoted_fee: '$500',
    final_fee: '3600',
    currency: null,
    owner: null,
    best_evidence_url: null,
    youtube_video_link: null,
    instagram_video_link: null,
    tiktok_video_link: null,
    project_notes: 'legacy note',
    created_at: null,
    updated_at: null
  });
});

test('evidence summaries and completed cooperation statuses are normalized for the KOL view', () => {
  assert.equal(
    customersRoute.parseEvidenceSummary(JSON.stringify({ summary: 'Relevant workshop evidence' })),
    'Relevant workshop evidence'
  );
  assert.equal(customersRoute.isHistoricalCooperation({ project_status: 'confirmed' }), true);
  assert.equal(customersRoute.isHistoricalCooperation({ content_status: 'published' }), true);
  assert.equal(customersRoute.isHistoricalCooperation({ project_status: 'candidate' }), false);
  assert.equal(customersRoute.isActiveProject({ project_status: 'negotiating' }), true);
  assert.equal(customersRoute.isActiveProject({ project_status: 'published' }), false);
  assert.equal(customersRoute.projectStatusLabel('confirmed'), '已确认');
});

test('best SKU fit is selected by approval and score instead of recency', () => {
  const selected = customersRoute.selectBestFit([
    { product_sku: 'TRA-0429', fit_score: 72, decision_status: 'approved', updated_at: '2026-07-23' },
    { product_sku: 'TMB-1401', fit_score: 88, decision_status: 'approved', updated_at: '2026-07-20' }
  ]);
  assert.equal(selected.product_sku, 'TMB-1401');
});

test('KOL insight includes all evidence-based recommendations without promoting project membership', async () => {
  const original = dbOperations.query;
  dbOperations.query = async (sql) => String(sql).includes('FROM raw_candidate_product_fits') ? [
    { customer_id: 7, id: 1, product_id: 10, campaign_product_id: 20, product_sku: 'A', product_category: '汽车', decision_status: 'pending' },
    { customer_id: 7, id: 2, product_id: 11, campaign_product_id: 21, product_sku: 'B', product_category: '林业', decision_status: 'approved' }
  ] : [{ customer_id: 7, product_sku: 'C', project_status: 'candidate' }];
  try {
    const [customer] = await customersRoute.attachKolInsights([{ id: 7 }]);
    assert.deepEqual(customer.product_recommendations.map((fit) => fit.sku), ['A', 'B']);
    assert.deepEqual(customer.product_recommendations.map((fit) => fit.decision), ['pending', 'approved']);
  } finally {
    dbOperations.query = original;
  }
});

test('creator grade follows the approved median-view and engagement thresholds', () => {
  assert.equal(customersRoute.creatorGrade(5, 50000, 0.03), 'A');
  assert.equal(customersRoute.creatorGrade(3, 15000, 0.015), 'B');
  assert.equal(customersRoute.creatorGrade(8, 14999, 0.2), 'C');
  assert.equal(customersRoute.creatorGrade(2, 100000, 0.1), '待评估');
});

// ---- POST /:id/candidate-pool（KOL 总表加入项目候选池）----
const { dbOperations } = require('../database');

function findRouteHandler(router, method, path) {
  const layer = router.stack.find((item) => (
    item.route?.path === path && item.route?.methods?.[method]
  ));
  assert.ok(layer, `Missing ${method.toUpperCase()} ${path} handler`);
  return layer.route.stack[0].handle;
}

function invoke(handler, { body = {}, params = {} } = {}) {
  return new Promise((resolve, reject) => {
    const response = {
      statusCode: 200,
      payload: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; resolve(this); return this; }
    };
    Promise.resolve(handler({ body, params }, response, reject)).catch(reject);
  });
}

async function runCandidatePool({
  customer = { id: 7, name: 'Alice', youtube_url: 'https://youtube.com/@alice' },
  campaign = { id: 2, name: 'TMB-1401｜Finishing Mower', campaign_type: 'active_project', status: 'active' },
  existing = null,
  body = { campaign_id: 2, cooperation_platforms: ['YouTube'], priority_level: 'T1', notes: '适合农场设备内容' },
  accounts = [],
  customerId = 7,
  confirmImmediately = false,
  campaignProduct = { id: 21 }
} = {}) {
  const writes = [];
  const createdRow = { id: 501, campaign_id: 2, customer_id: 7, pipeline_stage: 'candidate' };
  const originalGet = dbOperations.get;
  const originalQuery = dbOperations.query;
  const originalRun = dbOperations.run;
  const syncService = require('../services/confirmCooperationSync');
  const originalSync = syncService.syncConfirmedToFeishu;
  const productService = require('./campaignKols');
  const originalAssign = productService.switchCommunicationProduct;
  const productCalls = [];
  productService.switchCommunicationProduct = async (...args) => { productCalls.push(args); };
  const syncCalls = [];
  syncService.syncConfirmedToFeishu = async (id) => { syncCalls.push(id); return { targets: [] }; };

  dbOperations.get = async (sql) => {
    const text = String(sql);
    if (text.includes('FROM campaign_products cp JOIN products')) return campaignProduct;
    if (text.includes('FROM customers WHERE id = ?')) return customer;
    if (text.includes('FROM campaigns WHERE id = ?')) return campaign;
    if (text.includes('FROM campaign_kols WHERE campaign_id = ? AND customer_id = ?')) return existing;
    if (text.includes('FROM campaign_kols WHERE id = ?')) return createdRow;
    return null;
  };
  dbOperations.query = async (sql) => {
    if (String(sql).includes('FROM kol_platform_accounts')) return accounts;
    return [];
  };
  dbOperations.run = async (sql, params = []) => {
    writes.push({ sql: String(sql), params });
    if (String(sql).startsWith('INSERT INTO campaign_kols')) return { id: 501, changes: 1 };
    return { changes: 1 };
  };

  try {
    const handler = findRouteHandler(customersRoute, 'post', confirmImmediately ? '/:id/projects' : '/:id/candidate-pool');
    const response = await invoke(handler, { body: { ...(confirmImmediately ? { cooperation_type: 'product_exchange' } : {}), ...body }, params: { id: String(customerId) } });
    return { response, writes, createdRow, syncCalls, productCalls };
  } finally {
    dbOperations.get = originalGet;
    dbOperations.query = originalQuery;
    dbOperations.run = originalRun;
    syncService.syncConfirmedToFeishu = originalSync;
    productService.switchCommunicationProduct = originalAssign;
  }
}

test('candidate-pool creates a candidate-stage row pending confirmation and sync', async () => {
  const { response, writes } = await runCandidatePool();

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.success, true);
  assert.equal(response.payload.message, '已加入项目候选池');
  assert.equal(response.payload.duplicate, undefined);
  assert.equal(response.payload.warning, null);

  const insert = writes.find((write) => write.sql.startsWith('INSERT INTO campaign_kols'));
  assert.ok(insert, 'expected an INSERT into campaign_kols');
  assert.ok(insert.sql.includes("'candidate'"));
  assert.ok(insert.sql.includes("'pending_confirmation'"));
  assert.ok(insert.sql.includes("'sync_pending'"));
  assert.equal(insert.params[0], 2);
  assert.equal(insert.params[1], 7);
  assert.equal(insert.params[2], 't1', 'priority is normalized to lowercase t-level');
  assert.equal(insert.params[3], JSON.stringify(['youtube']));
  assert.equal(insert.params[4], '适合农场设备内容');

  const customerSync = writes.find((write) => write.sql.includes('UPDATE customers'));
  assert.ok(customerSync, 'expected the KOL master sync_status to be marked pending');
});

test('candidate-pool returns the existing record without creating a duplicate', async () => {
  const existing = { id: 88, campaign_id: 2, customer_id: 7, pipeline_stage: 'candidate' };
  const { response, writes } = await runCandidatePool({ existing });

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.success, true);
  assert.equal(response.payload.duplicate, true);
  assert.equal(response.payload.message, '该 KOL 已在此项目候选池中');
  assert.equal(response.payload.data.id, 88);
  assert.equal(writes.filter((write) => write.sql.startsWith('INSERT INTO campaign_kols')).length, 0);
});

test('candidate-pool returns 404 for a missing KOL', async () => {
  const { response } = await runCandidatePool({ customer: null, customerId: 9999 });

  assert.equal(response.statusCode, 404);
  assert.equal(response.payload.success, false);
  assert.ok(response.payload.error.includes('not found'));
});

test('candidate-pool rejects non active_project campaigns', async () => {
  const historical = { id: 20, name: 'BILTHARD 历史合作｜TMA-0560', campaign_type: 'historical_archive', status: 'archived' };
  const { response, writes } = await runCandidatePool({ campaign: historical, body: { campaign_id: 20 } });

  assert.equal(response.statusCode, 400);
  assert.ok(response.payload.error.includes('只有进行中的当前项目才能加入候选池'));
  assert.equal(writes.filter((write) => write.sql.startsWith('INSERT INTO campaign_kols')).length, 0);

  const archived = { id: 1, name: 'Default Campaign', campaign_type: 'system_default', status: 'archived' };
  const { response: response2 } = await runCandidatePool({ campaign: archived, body: { campaign_id: 1 } });
  assert.equal(response2.statusCode, 400);
});

test('candidate-pool warns when the KOL has no primary platform profile', async () => {
  const { response } = await runCandidatePool({
    customer: { id: 678, name: 'K&H Tractors' },
    customerId: 678,
    accounts: []
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.success, true);
  assert.equal(response.payload.warning, '该 KOL 尚未填写主平台主页，飞书中的主页和粉丝数据将为空。');
});


test('projects confirms a new KOL and synchronizes cooperation tracking', async () => {
  const { response, writes, syncCalls } = await runCandidatePool({ confirmImmediately: true });
  assert.equal(response.payload.success, true);
  assert.equal(response.payload.message, '已加入项目');
  const confirmation = writes.find((write) => write.sql.includes("pipeline_stage = 'confirmed'"));
  assert.ok(confirmation.sql.includes('project_status = ?'));
  assert.ok(confirmation.sql.includes("outreach_status = 'confirmed'"));
  assert.ok(confirmation.sql.includes('confirmed_at = CURRENT_TIMESTAMP'));
  assert.equal(confirmation.params[0], 'pending_shipping');
  assert.deepEqual(syncCalls, [501]);
});

test('projects requires explicit cooperation type and validates paid cost before any writes', async () => {
  for (const fields of [
    { cooperation_type: undefined }, { cooperation_type: 'other' },
    { cooperation_type: 'paid_product', final_fee: -1, currency: 'USD' },
    { cooperation_type: 'paid_product', final_fee: '1.234', currency: 'USD' },
    { cooperation_type: 'paid_product', final_fee: 200 },
    { cooperation_type: 'paid_product', final_fee: 200, currency: 'INVALID' }
  ]) {
    const { response, writes } = await runCandidatePool({ confirmImmediately: true, body: { campaign_id: 2, ...fields } });
    assert.equal(response.statusCode, 400);
    assert.equal(writes.length, 0);
  }
});

test('projects persists paid and exchange terms on the project relationship', async () => {
  for (const [fields, expected] of [
    [{ cooperation_type: 'paid_product', final_fee: '200.50', currency: 'USD' }, ['paid_product', '200.50', 'USD']],
    [{ cooperation_type: 'paid_product' }, ['paid_product', null, null]],
    [{ cooperation_type: 'product_exchange', final_fee: 200, currency: 'USD' }, ['product_exchange', null, null]]
  ]) {
    const { response, writes } = await runCandidatePool({ confirmImmediately: true, body: { campaign_id: 2, ...fields } });
    assert.equal(response.statusCode, 200);
    const update = writes.find(w => w.sql.includes("pipeline_stage = 'confirmed'"));
    assert.deepEqual(update.params.slice(1, 4), expected);
    assert.match(update.sql, /cooperation_type = \?, final_fee = \?, currency = \?/);
  }
});

test('projects promotes existing candidates without creating duplicates', async () => {
  const { response, writes, syncCalls } = await runCandidatePool({ confirmImmediately: true,
    existing: { id: 88, pipeline_stage: 'candidate', outreach_status: 'not_contacted' } });
  assert.equal(response.payload.duplicate, false);
  assert.equal(writes.some((write) => write.sql.startsWith('INSERT')), false);
  assert.deepEqual(syncCalls, [88]);
});

test('projects preserves confirmed fulfillment progress and retries sync', async () => {
  const { response, writes, syncCalls } = await runCandidatePool({ confirmImmediately: true,
    existing: { id: 88, pipeline_stage: 'confirmed', project_status: 'shipped' } });
  assert.equal(response.payload.duplicate, true);
  assert.equal(writes.length, 0);
  assert.deepEqual(syncCalls, [88]);
});

test('projects rejects terminated candidates and historical rows', async () => {
  for (const existing of [{ id: 88, pipeline_stage: 'candidate', outreach_status: 'terminated' },
    { id: 88, pipeline_stage: 'historical' }]) {
    const { response, writes, syncCalls } = await runCandidatePool({ confirmImmediately: true, existing });
    assert.equal(response.statusCode, 409);
    assert.equal(writes.length, 0);
    assert.deepEqual(syncCalls, []);
  }
});


test('projects accepts selected cooperation stages and rejects invalid ones before writing', async () => {
  for (const project_status of ['pending_shipping', 'shipped', 'pending_publish', 'partially_published', 'completed']) {
    const { response, writes } = await runCandidatePool({ confirmImmediately: true, body: { campaign_id: 2, project_status } });
    assert.equal(response.statusCode, 200);
    const update = writes.find((write) => write.sql.includes("pipeline_stage = 'confirmed'"));
    assert.equal(update.params[0], project_status);
  }
  for (const project_status of ['invalid', 'delivered', 'content_preparation']) {
    const { response, writes } = await runCandidatePool({ confirmImmediately: true, body: { campaign_id: 2, project_status } });
    assert.equal(response.statusCode, 400);
    assert.equal(writes.length, 0);
  }
});


test('intake assigns the selected project product for candidate and confirmed paths', async () => {
  for (const confirmImmediately of [false, true]) {
    const { response, productCalls } = await runCandidatePool({ confirmImmediately, body: { campaign_id: 2, product_id: 10 } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(productCalls, [[501, 10]]);
  }
});

test('intake rejects products outside the project before creating any row', async () => {
  for (const confirmImmediately of [false, true]) {
    for (const product_id of [10, -1, 'invalid']) {
      const { response, writes, productCalls } = await runCandidatePool({ confirmImmediately, campaignProduct: null, body: { campaign_id: 2, product_id } });
      assert.equal(response.statusCode, 400);
      assert.equal(writes.length, 0);
      assert.deepEqual(productCalls, []);
    }
  }
});
