const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, LABEL, START, IDLE } = require('./sheetCommand');

function fixture(extra = {}) {
  const cells = [LABEL, START, ''];
  let runs = 0;
  const check = createHandler({
    read: async () => cells,
    update: async (cmd, status) => { cells[1] = cmd; cells[2] = status; },
    busy: () => false,
    run: async () => {
      runs++;
      assert.equal(cells[1], IDLE);
      return { updated: 2, pending: 3, partial: [2], failed: [4] };
    },
    ...extra
  });
  return { cells, check, runs: () => runs };
}

test('idle, ordinary edits and missing marker never fetch', async () => {
  const f = fixture();
  f.cells[1] = IDLE;
  await f.check();
  f.cells[1] = '其他操作';
  await f.check();
  f.cells[0] = '';
  f.cells[1] = START;
  await f.check();
  assert.equal(f.runs(), 0);
});

test('rich selection, simultaneous signals and status updates start one job', async () => {
  const f = fixture();
  f.cells[1] = [{ text: START }];
  await Promise.all([f.check(), f.check()]);
  await f.check();
  assert.equal(f.runs(), 1);
  assert.match(f.cells[2], /2\/3 行，失败 1，部分保留 1/);
});

test('failed or unconfirmed reset never starts a job', async () => {
  const f = fixture({update: async () => {}});
  await f.check();
  assert.equal(f.runs(), 0);
  const g = fixture({update: async () => { throw Error('permission'); }});
  await assert.rejects(g.check(), /permission/);
  assert.equal(g.runs(), 0);
});

test('existing job consumes click without queuing another refresh', async () => {
  const f = fixture({busy: () => true});
  await f.check();
  assert.equal(f.runs(), 0);
  assert.equal(f.cells[1], IDLE);
});

test('failure status never leaks provider details or retries automatically', async () => {
  let count = 0;
  const f = fixture({run: async () => { count++; throw Error('private'); }});
  await f.check();
  await f.check();
  assert.equal(count, 1);
  assert.match(f.cells[2], /中断/);
  assert.doesNotMatch(f.cells[2], /private/);
});

test('each command dispatches its own mode exactly once', async () => {
  for (const [cmd, mode] of [[START,'all'],['刷新已勾选','selected'],['刷新未获取','missing']]) {
    const calls = [];
    const f = fixture({run: async value => {
      calls.push(value);
      return {pending:0, updated:0, failed:[], partial:[]};
    }});
    f.cells[1] = cmd;
    await f.check();
    await f.check();
    assert.deepEqual(calls,[mode]);
    assert.match(f.cells[2], /没有符合/);
  }
});
