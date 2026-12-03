const assert = require('node:assert/strict');
const test = require('node:test');
const { dbOperations } = require('../database');

function findHandler(router, method, path) {
  const layer = router.stack.find((item) => (
    item.route?.path === path && item.route?.methods?.[method]
  ));
  assert.ok(layer, `Missing ${method.toUpperCase()} ${path} handler`);
  return layer.route.stack[0].handle;
}

function callHandler(handler, { body = {}, params = {}, query = {} } = {}) {
  return new Promise((resolve, reject) => {
    const response = {
      statusCode: 200,
      payload: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; resolve(this); return this; }
    };
    Promise.resolve(handler({ body, params, query }, response, reject)).catch(reject);
  });
}

function withPatchedDb(patch, fn) {
  const originals = {};
  for (const key of Object.keys(patch)) {
    originals[key] = dbOperations[key];
    dbOperations[key] = patch[key];
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const key of Object.keys(originals)) dbOperations[key] = originals[key];
  });
}

// 按 SQL 分发到可覆盖的场景数据，模拟 detail 聚合的全部查询
function makeDetailDb(overrides = {}) {
  const state = {
    campaign: { id: 5, name: '龙虾路演', brand: 'Lobster', product: '小龙虾' },
    products: [],
    strategy: null,
    kolAgg: { kols_total: 0, contacted: 0, replied: 0, candidates: 0 },
    contactedTotal: 0,
    repliedKols: 0,
    statusRows: [],
    draftsPending: 0,
    highRiskDrafts: 0,
    repliesPending: 0,
    finderRunning: 0,
    finderFailed: 0,
    runsFailed: 0,
    ...overrides
  };
  return {
    get: async (sql) => {
      if (/FROM campaigns WHERE id/.test(sql)) return state.campaign;
      if (/FROM kol_strategies/.test(sql)) return state.strategy;
      if (/COUNT\(DISTINCT touched\.customer_id\)/.test(sql)) return { count: state.contactedTotal };
      if (/COUNT\(DISTINCT customer_id\)/.test(sql) && /FROM email_replies/.test(sql)) return { count: state.repliedKols };
      if (/FROM campaign_kols/.test(sql)) return state.kolAgg;
      if (/automation_runs/.test(sql)) {
        return { finder_failed: state.finderFailed, runs_failed: state.runsFailed };
      }
      if (/risk_level = 'high'/.test(sql)) return { count: state.highRiskDrafts };
      if (/FROM email_drafts/.test(sql)) return { count: state.draftsPending };
      if (/FROM email_replies/.test(sql)) return { count: state.repliesPending };
      if (/FROM finder_tasks/.test(sql) && /status = 'running'/.test(sql)) {
        return { count: state.finderRunning };
      }
      throw new Error(`unexpected get: ${sql}`);
    },
    query: async (sql) => {
      if (/FROM campaign_products/.test(sql)) return state.products;
      if (/GROUP BY project_status/.test(sql)) return state.statusRows;
      throw new Error(`unexpected query: ${sql}`);
    }
  };
}

async function callDetail(db, id = '5') {
  const handler = findHandler(require('./campaigns'), 'get', '/:id/detail');
  return withPatchedDb(db, () => callHandler(handler, { params: { id } }));
}

test('GET /:id/detail 项目不存在返回 404', async () => {
  const response = await callDetail(makeDetailDb({ campaign: null }));
  assert.equal(response.statusCode, 404);
  assert.equal(response.payload.success, false);
  assert.match(response.payload.error, /not found/);
});

test('GET /:id/detail 非法 id 返回 400', async () => {
  const response = await callDetail(makeDetailDb(), 'abc');
  assert.equal(response.statusCode, 400);
  assert.equal(response.payload.success, false);
});

test('GET /:id/detail 空项目（无产品无策略无 KOL）不报错且全零', async () => {
  const response = await callDetail(makeDetailDb());
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.success, true);
  const { data } = response.payload;
  assert.equal(data.campaign.id, 5);
  assert.deepEqual(data.products, []);
  assert.equal(data.strategy, null);
  assert.deepEqual(data.summary, {
    kols_total: 0,
    kols_candidate: 0,
    kols_confirmed: 0,
    candidates_pending_review: 0,
    by_project_status: {
      pending_confirmation: 0, pending_shipping: 0, shipped: 0, delivered: 0,
      content_preparation: 0, pending_publish: 0, partially_published: 0, completed: 0, cancelled: 0
    },
    contacted: 0,
    replied: 0,
    drafts_pending: 0,
    replies_pending: 0,
    finder_tasks_running: 0,
    exceptions: 0
  });
  assert.deepEqual(data.risks, []);
  assert.match(data.next_step, /尚无达人策略/);
});

test('GET /:id/detail summary 各计数口径正确', async () => {
  const response = await callDetail(makeDetailDb({
    products: [{
      id: 9, campaign_id: 5, product_id: 3, role: 'hero', priority: 10,
      campaign_brief: '主推', status: 'active',
      product_brand: 'Lobster', product_name: '麻辣小龙虾', product_sku: 'SKU-1',
      product_category: '食品', product_url: 'https://x.com/p',
      product_price: '88.00', product_currency: 'USD',
      product_description: 'desc', product_selling_points: '辣', product_status: 'active'
    }],
    strategy: { id: 1, status: 'ready', target_market: 'US', campaign_goal: 'g', product_context: 'c' },
    kolAgg: { kols_total: 25, candidates: 0, kols_candidate: 20, kols_confirmed: 5 },
    contactedTotal: 3,
    repliedKols: 1,
    statusRows: [
      { project_status: 'pending_confirmation', count: 24 },
      { project_status: 'published', count: 1 }
    ],
    draftsPending: 2,
    repliesPending: 1,
    finderRunning: 0,
    finderFailed: 1,
    runsFailed: 0
  }));
  const { data } = response.payload;
  assert.equal(data.products.length, 1);
  assert.equal(data.products[0].product.name, '麻辣小龙虾');
  assert.equal(data.products[0].product.sku, 'SKU-1');
  assert.equal(data.products[0].product.price, '88.00');
  assert.equal(data.products[0].product.currency, 'USD');
  assert.equal(data.strategy.status, 'ready');
  assert.equal(data.summary.kols_total, 25);
  assert.equal(data.summary.kols_candidate, 20);
  assert.equal(data.summary.kols_confirmed, 5);
  assert.equal(data.summary.candidates_pending_review, 0);
  assert.equal(data.summary.by_project_status.pending_confirmation, 24);
  assert.equal(data.summary.by_project_status.completed, 1);
  assert.equal(data.summary.by_project_status.shipped, 0);
  assert.equal(data.summary.contacted, 3);
  assert.equal(data.summary.replied, 1);
  assert.equal(data.summary.drafts_pending, 2);
  assert.equal(data.summary.replies_pending, 1);
  assert.equal(data.summary.finder_tasks_running, 0);
  assert.equal(data.summary.exceptions, 1);
});

test('GET /:id/detail 已联系和已回复使用累计达人去重事实口径', async () => {
  const captured = [];
  const db = makeDetailDb({
    strategy: { id: 1, status: 'ready' },
    kolAgg: { kols_total: 237, candidates: 0, kols_candidate: 237, kols_confirmed: 0 },
    contactedTotal: 188,
    repliedKols: 11,
    repliesPending: 14
  });
  const originalGet = db.get;
  db.get = async (sql) => { captured.push(String(sql)); return originalGet(sql); };
  const response = await callDetail(db);
  const { summary } = response.payload.data;
  assert.equal(summary.contacted, 188);
  assert.equal(summary.replied, 11, '同一达人多封回复只按一位累计');
  assert.equal(summary.replies_pending, 14, '待确认继续按邮件条数统计');
  assert.ok(captured.some((sql) => /COUNT\(DISTINCT customer_id\)/.test(sql) && /classification/.test(sql)));
  assert.ok(captured.some((sql) => /email_records/.test(sql) && /status = 'success'/.test(sql)));
});

test('GET /:id/detail exceptions = finder 失败 + automation_runs 失败', async () => {
  const response = await callDetail(makeDetailDb({
    strategy: { id: 1, status: 'ready' },
    kolAgg: { kols_total: 2, contacted: 0, replied: 0, candidates: 0 },
    finderFailed: 1,
    runsFailed: 2
  }));
  assert.equal(response.payload.data.summary.exceptions, 3);
  assert.ok(response.payload.data.risks.some((r) => /达人寻找任务执行失败/.test(r)));
  assert.ok(response.payload.data.risks.some((r) => /自动化任务执行失败/.test(r)));
});

test('GET /:id/detail risks 覆盖高风险草稿与 candidate 积压', async () => {
  const response = await callDetail(makeDetailDb({
    strategy: { id: 1, status: 'ready' },
    kolAgg: { kols_total: 3, contacted: 0, replied: 0, candidates: 2 },
    highRiskDrafts: 1,
    draftsPending: 1
  }));
  const { risks } = response.payload.data;
  assert.ok(risks.some((r) => /高风险邮件草稿/.test(r)));
  // drafts_pending > 0 时不报 candidate 积压（有别的待处理事项）
  assert.ok(!risks.some((r) => /积压/.test(r)));

  const backlog = await callDetail(makeDetailDb({
    strategy: { id: 1, status: 'ready' },
    kolAgg: { kols_total: 3, contacted: 0, replied: 0, candidates: 2 }
  }));
  assert.ok(backlog.payload.data.risks.some((r) => /候选达人积压/.test(r)));
});

test('GET /:id/detail next_step 推导分支', async () => {
  const base = { strategy: { id: 1, status: 'ready' } };

  // 有待批准策略 → 去批准策略
  let response = await callDetail(makeDetailDb({
    strategy: { id: 1, status: 'draft' },
    kolAgg: { kols_total: 5, contacted: 0, replied: 0, candidates: 3 },
    draftsPending: 1
  }));
  assert.match(response.payload.data.next_step, /达人策略页面处理/);

  // 有 candidate → 去审核达人（优先于草稿/回复）
  response = await callDetail(makeDetailDb({
    ...base,
    kolAgg: { kols_total: 5, contacted: 0, replied: 0, candidates: 3 },
    draftsPending: 1,
    repliesPending: 1
  }));
  assert.match(response.payload.data.next_step, /KOL 寻找页面处理/);

  // 无 candidate 有待审草稿 → 去审批台
  response = await callDetail(makeDetailDb({
    ...base,
    kolAgg: { kols_total: 5, contacted: 0, replied: 0, candidates: 0 },
    draftsPending: 2,
    repliesPending: 1
  }));
  assert.match(response.payload.data.next_step, /邮件中心处理/);

  // 只剩回复 → 去确认
  response = await callDetail(makeDetailDb({
    ...base,
    kolAgg: { kols_total: 5, contacted: 0, replied: 0, candidates: 0 },
    repliesPending: 1
  }));
  assert.match(response.payload.data.next_step, /邮件中心处理/);

  // 都没有且无达人 → 提示先找达人
  response = await callDetail(makeDetailDb({ ...base }));
  assert.match(response.payload.data.next_step, /开始寻找达人/);

  // 都没有但有达人 → 持续跟进
  response = await callDetail(makeDetailDb({
    ...base,
    kolAgg: { kols_total: 4, contacted: 1, replied: 0, candidates: 0 }
  }));
  assert.match(response.payload.data.next_step, /持续跟进/);

  // finder 运行中 → 提示稍后查看新候选
  response = await callDetail(makeDetailDb({
    ...base,
    kolAgg: { kols_total: 4, contacted: 1, replied: 0, candidates: 0 },
    finderRunning: 1
  }));
  assert.match(response.payload.data.next_step, /达人寻找任务运行中/);
});

test('GET / 默认只返回进行中的当前项目，历史项目需显式 scope 查询', async () => {
  const handler = findHandler(require('./campaigns'), 'get', '/');
  const captured = [];
  const db = {
    query: async (sql) => { captured.push(String(sql)); return []; }
  };

  await withPatchedDb(db, async () => {
    let response = await callHandler(handler, { query: {} });
    assert.equal(response.statusCode, 200);
    assert.match(captured[0], /c\.campaign_type = 'active_project' AND c\.status = 'active'/);

    response = await callHandler(handler, { query: { scope: 'historical' } });
    assert.equal(response.statusCode, 200);
    assert.match(captured[1], /c\.campaign_type = 'historical_archive'/);
    assert.match(captured[1], /c\.campaign_type = 'active_project' AND c\.status = 'archived'/);

    response = await callHandler(handler, { query: { scope: 'all' } });
    assert.equal(response.statusCode, 200);
    assert.doesNotMatch(captured[2], /campaign_type =/);

    response = await callHandler(handler, { query: { scope: 'bogus' } });
    assert.equal(response.statusCode, 200);
    assert.match(captured[3], /active_project/, 'unknown scope falls back to active projects');
  });
});

test('POST /:id/archive archives an active project without deleting history', async () => {
  const handler = findHandler(require('./campaigns'), 'post', '/:id/archive');
  const writes = [];
  let campaign = { id: 8, name: 'Summer Launch', campaign_type: 'active_project', status: 'active' };
  const response = await withPatchedDb({
    get: async (sql) => (/SELECT \* FROM campaigns WHERE id/.test(String(sql)) ? campaign : null),
    run: async (sql, params) => {
      writes.push({ sql: String(sql), params });
      campaign = { ...campaign, status: 'archived' };
      return { changes: 1 };
    }
  }, () => callHandler(handler, { params: { id: '8' } }));

  assert.equal(response.statusCode, 200);
  assert.equal(response.payload.data.status, 'archived');
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /^UPDATE campaigns/m);
  assert.doesNotMatch(writes[0].sql, /DELETE/i);
});

test('POST /:id/archive validates id, existence and campaign type', async () => {
  const handler = findHandler(require('./campaigns'), 'post', '/:id/archive');

  let response = await callHandler(handler, { params: { id: 'abc' } });
  assert.equal(response.statusCode, 400);

  response = await withPatchedDb({ get: async () => null }, () => (
    callHandler(handler, { params: { id: '9' } })
  ));
  assert.equal(response.statusCode, 404);

  response = await withPatchedDb({
    get: async () => ({ id: 9, campaign_type: 'historical_archive', status: 'archived' })
  }, () => callHandler(handler, { params: { id: '9' } }));
  assert.equal(response.statusCode, 400);
});

// ---- 多邮箱：Campaign 绑定发件邮箱 ----

test('POST /campaigns persists mailbox_id and rejects unknown mailbox', async () => {
  const writes = [];
  await withPatchedDb({
    get: async (sql) => {
      const text = String(sql);
      if (text.includes('FROM campaigns WHERE name = ?')) return null;
      if (text.includes('FROM email_settings WHERE id = ?')) return { id: 3 };
      if (text.includes('FROM campaigns WHERE id = ?')) return { id: 8, name: 'P', mailbox_id: 3 };
      return null;
    },
    run: async (sql, params) => { writes.push({ sql: String(sql), params }); return { id: 8, changes: 1 }; }
  }, async () => {
    const res = await callHandler(findHandler(require('./campaigns'), 'post', '/'), {
      body: { name: 'P', product: 'X', mailbox_id: 3 }
    });
    assert.equal(res.payload.success, true);
    const insert = writes.find(({ sql }) => sql.includes('INSERT INTO campaigns'));
    assert.ok(insert.sql.includes('mailbox_id'), 'INSERT should include mailbox_id column');
    assert.equal(insert.params.at(-1), 3, 'mailbox_id persisted');
  });

  await withPatchedDb({
    get: async (sql) => {
      const text = String(sql);
      if (text.includes('FROM campaigns WHERE name = ?')) return null;
      if (text.includes('FROM email_settings WHERE id = ?')) return null;
      return null;
    }
  }, async () => {
    const res = await callHandler(findHandler(require('./campaigns'), 'post', '/'), {
      body: { name: 'P2', product: 'X', mailbox_id: 999 }
    });
    assert.equal(res.statusCode, 400);
    assert.match(res.payload.error, new RegExp('\u53d1\u4ef6\u90ae\u7bb1\u4e0d\u5b58\u5728'));
  });
});

test('PUT /campaigns/:id can bind and clear mailbox_id', async () => {
  const writes = [];
  const existing = { id: 5, name: 'P', mailbox_id: 3 };
  await withPatchedDb({
    get: async (sql) => {
      const text = String(sql);
      if (text.includes('FROM campaigns WHERE id = ?')) return existing;
      if (text.includes('WHERE name = ? AND id != ?')) return null;
      if (text.includes('FROM email_settings WHERE id = ?')) return { id: 7 };
      return null;
    },
    run: async (sql, params) => { writes.push({ sql: String(sql), params }); return { id: 0, changes: 1 }; }
  }, async () => {
    await callHandler(findHandler(require('./campaigns'), 'put', '/:id'), {
      params: { id: '5' }, body: { name: 'P', mailbox_id: 7 }
    });
    let update = writes.find(({ sql }) => sql.includes('UPDATE campaigns SET'));
    assert.equal(update.sql.split('mailbox_id = ?').length - 1, 1, 'UPDATE should assign mailbox_id directly');
    assert.equal(update.params[7], 7, 'mailbox_id param sits after negative_keywords');

    writes.length = 0;
    await callHandler(findHandler(require('./campaigns'), 'put', '/:id'), {
      params: { id: '5' }, body: { name: 'P', mailbox_id: null }
    });
    update = writes.find(({ sql }) => sql.includes('UPDATE campaigns SET'));
    assert.equal(update.params[7], null, 'explicit null clears the binding');
  });
});
const { sequelize } = require('../database');

test('multi-product creation commits all links and rolls back invalid or failed requests', async () => {
  const originalQuery = sequelize.query;
  const originalTransaction = sequelize.transaction;
  try {
    const handler = findHandler(require('./campaigns'), 'post', '/');
    for (const scenario of ['success', 'archived', 'missing', 'duplicate', 'archivedDuplicate', 'linkFailure']) {
      const writes = [];
      let committed = false;
      let rolledBack = false;
      const transaction = {};
      sequelize.transaction = async (callback) => {
        try {
          const result = await callback(transaction);
          committed = true;
          return result;
        } catch (error) {
          rolledBack = true;
          throw error;
        }
      };
      sequelize.query = async (sql, options) => {
        assert.equal(options.transaction, transaction);
        if (sql.includes('FROM campaigns WHERE name')) return scenario === 'duplicate' ? [{ id: 1 }]
          : scenario === 'archivedDuplicate' ? [{ id: 9, campaign_type: 'historical_archive', status: 'active' }] : [];
        if (sql.includes('FROM products')) return scenario === 'missing' ? [{ id: 2 }] : [
          { id: 2, name: 'Second', brand: 'Brand', status: scenario === 'archived' ? 'archived' : 'active' },
          { id: 1, name: 'First', brand: 'Brand', status: 'active' }
        ];
        if (sql.includes('FROM campaigns WHERE id')) return [{ id: 8, name: 'Multi' }];
        writes.push({ sql, params: options.replacements });
        if (sql.includes('INSERT INTO campaigns')) return [8, 1];
        if (scenario === 'linkFailure' && options.replacements[1] === 2) throw new Error('link failed');
        return [0, 1];
      };
      const response = await callHandler(handler, { body: {
        name: 'Multi', product_ids: [1, 2, 1], campaign_brief: ' Shared brief '
      } });
      if (scenario === 'success') {
        assert.equal(response.payload.success, true);
        assert.equal(committed, true);
        assert.deepEqual(writes.slice(1).map((write) => write.params), [
          [8, 1, 'hero', 0, 'Shared brief'], [8, 2, 'secondary', 1, 'Shared brief']
        ]);
        assert.equal(writes[0].params[2], 'First / Second');
      } else {
        assert.equal(response.payload.success, false);
        assert.equal(committed, false);
        assert.equal(rolledBack, true);
        assert.equal(response.statusCode, scenario === 'linkFailure' ? 500 : ['duplicate', 'archivedDuplicate'].includes(scenario) ? 409 : 400);
        if (scenario === 'archivedDuplicate') assert.match(response.payload.error, /同名项目已归档/);
        if (scenario !== 'linkFailure') assert.equal(writes.length, 0);
      }
    }
    for (const product_ids of [[], null, '1', [0], ['bad']]) {
      const response = await callHandler(handler, { body: { name: 'Invalid', product_ids } });
      assert.equal(response.statusCode, 400);
    }
  } finally {
    sequelize.query = originalQuery;
    sequelize.transaction = originalTransaction;
  }
});

test('legacy creation rejects active and archived duplicates without writing', async () => {
  for (const campaign of [
    { campaign_type: 'active_project', status: 'active' },
    { campaign_type: 'active_project', status: 'archived' },
    { campaign_type: 'historical_archive', status: 'active' }
  ]) {
    await withPatchedDb({
      get: async (sql, params) => { assert.deepEqual(params, ['TSA-0512']); return campaign; },
      run: async () => assert.fail('duplicate must not write')
    }, async () => {
      const response = await callHandler(findHandler(require('./campaigns'), 'post', '/'), {
        body: { name: ' TSA-0512 ' }
      });
      assert.equal(response.statusCode, 409);
      assert.equal(response.payload.success, false);
      assert.match(response.payload.error, campaign.status === 'archived' || campaign.campaign_type === 'historical_archive'
        ? /同名项目已归档/ : /已存在同名项目/);
    });
  }
});

test('restore preserves project identity and only updates campaign state', async () => {
  const handler = findHandler(require('./campaigns'), 'post', '/:id/restore');
  for (const campaign_type of ['active_project', 'historical_archive']) {
    let campaign = { id: 9, name: 'TSA-0512', campaign_type, status: 'archived' };
    const writes = [];
    await withPatchedDb({
      get: async () => campaign,
      run: async (sql, params) => {
        assert.match(sql, /^UPDATE campaigns/);
        assert.deepEqual(params, [9]);
        writes.push(sql);
        campaign = { ...campaign, campaign_type: 'active_project', status: 'active' };
        return { changes: 1 };
      }
    }, async () => {
      const response = await callHandler(handler, { params: { id: '9' } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.payload.data.id, 9);
      assert.equal(response.payload.data.status, 'active');
      assert.equal(response.payload.data.campaign_type, 'active_project');
      assert.equal(writes.length, 1);
    });
  }
});

test('restore rejects invalid, missing, default and unsupported projects', async () => {
  const handler = findHandler(require('./campaigns'), 'post', '/:id/restore');
  await withPatchedDb({
    get: async () => assert.fail('invalid id must not query'),
    run: async () => assert.fail('invalid restore must not write')
  }, async () => {
    for (const id of ['bad', '0', '1']) assert.equal((await callHandler(handler, { params: { id } })).statusCode, 400);
  });
  for (const [campaign, status] of [[null, 404], [{ campaign_type: 'system_default' }, 409]]) {
    await withPatchedDb({ get: async () => campaign, run: async () => assert.fail('must not write') }, async () => {
      assert.equal((await callHandler(handler, { params: { id: '9' } })).statusCode, status);
    });
  }
});
