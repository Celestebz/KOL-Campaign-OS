const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MailAddressIndexStore } = require('./mailAddressIndexStore');
const { queryLocalMail } = require('./localMailAddressIndex');

const mailbox = 'marketing@example.test', peer = 'creator@example.test';
const scope = { ownerUserId: 1, mailboxId: 2, mailbox, host: 'imap.example.test', port: 993 };
function record(uid, { from = peer, to = mailbox, id = `<m${uid}>`, day = '02' } = {}) {
  return { uid, internalDate: new Date(`2026-01-${day}T10:00:00Z`), envelope: {
    from: [{ address: from }], to: [{ address: to }], subject: 'Cooperation', messageId: id,
    date: new Date(`2026-01-${day}T09:00:00Z`)
  } };
}
function world() {
  const state = {
    INBOX: { validity: 7, next: 51, messages: [record(10), record(30, { from: 'other@example.test' }),
      record(50, { to: 'undisclosed@example.test', day: '03' })] },
    Sent: { validity: 8, next: 13, specialUse: '\\Sent', messages: [record(11, { from: mailbox, to: peer }),
      record(12, { from: mailbox, to: 'other@example.test' })] },
    Archive: { validity: 9, next: 2, messages: [record(1, { id: '<m10>' })] },
    Drafts: { validity: 10, next: 2, specialUse: '\\Drafts', messages: [record(1, { from: mailbox, to: peer })] }
  };
  const calls = { metadata: [], searches: [], bodies: [], closed: 0 };
  let failBatchOnce = false, failAll = false, discoveryEmpty = false, afterMetadata = null;
  const factory = () => ({
    async connect() { if (failAll) throw new Error('secret auth error'); },
    close() { calls.closed++; },
    async list() { return discoveryEmpty ? [] : Object.entries(state).map(([name, folder]) => ({ path: name, specialUse: folder.specialUse, flags: new Set() })); },
    async mailboxOpen(name, options) {
      assert.deepEqual(options, { readOnly: true });
      this.name = name;
      const box = state[name];
      if (!box) throw new Error('folder gone');
      this.mailbox = { path: name, uidValidity: BigInt(box.validity), uidNext: box.next, exists: box.messages.length, readOnly: true };
    },
    async search(query, options) {
      assert.deepEqual(query, { all: true }); assert.deepEqual(options, { uid: true });
      calls.searches.push(this.name);
      return state[this.name].messages.map(row => row.uid);
    },
    async *fetch(uids, query, options) {
      assert.deepEqual(options, { uid: true });
      assert.equal(query.source, undefined); assert.equal(query.bodyParts, undefined);
      for (const uid of uids) {
        calls.metadata.push([this.name, uid]);
        const row = state[this.name].messages.find(row => row.uid === uid);
        if (row) yield structuredClone(row);
        if (failBatchOnce) { failBatchOnce = false; throw new Error('connection lost'); }
      }
      if (afterMetadata) { const action = afterMetadata; afterMetadata = null; action(); }
    },
    async fetchOne(uid, query, options) {
      assert.deepEqual(options, { uid: true });
      const row = state[this.name].messages.find(row => row.uid === uid);
      if (!row) return false;
      if (query.bodyStructure) return { ...structuredClone(row), flags: new Set(['\\Seen']),
        bodyStructure: { type: 'text/plain', part: '1', encoding: '8bit', size: 4 } };
      if (query.bodyParts) { calls.bodies.push([this.name, uid]); return { bodyParts: new Map([['1', Buffer.from('Body')]]) }; }
      return { flags: new Set(['\\Seen']) };
    }
  });
  return { state, calls, factory,
    failBatch() { failBatchOnce = true; }, failAll(value) { failAll = value; }, emptyDiscovery(value) { discoveryEmpty = value; },
    afterMetadata(action) { afterMetadata = action; } };
}
function setup(t, w = world()) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kol-local-mail-index-'));
  let store = new MailAddressIndexStore({ directory, scope });
  t.after(() => {
    store.close();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.match(path.basename(directory), /^kol-local-mail-index-/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const query = request => queryLocalMail({ store, createClient: w.factory, request: { peer, ...request }, concurrency: 1 });
  return { w, query, directory, get store() { return store; }, reopen() { store.close(); store = new MailAddressIndexStore({ directory, scope }); } };
}

test('first query indexes all peers, persists only metadata, and reads only matched bodies', async t => {
  const env = setup(t), result = await env.query();
  assert.equal(result.sync.metadataFetched, 6);
  assert.equal(result.sync.indexedMessages, 6);
  assert.equal(result.total, 3); // Archive copy deduplicates; BCC delivery is included.
  assert.equal(result.messages[0].locations.length, 2);
  assert.equal(env.w.calls.bodies.length, 3);
  assert.ok(result.messages.every(message => message.body === 'Body' && message.seenUnchanged));
  assert.equal(result.complete, true);
  const columns = env.store.db.prepare('PRAGMA table_info(messages)').all().map(column => column.name);
  assert.equal(columns.some(name => /body|password|token|flags/i.test(name)), false);
  assert.equal(env.w.calls.metadata.some(([folder]) => folder === 'Drafts'), false);
  env.reopen();
  const repeated = await env.query();
  assert.equal(repeated.sync.metadataFetched, 0);
  assert.equal(repeated.sync.uidListsFetched, 0);
  assert.equal(repeated.total, 3);
});

test('querying another creator shares the index and fetches no old metadata', async t => {
  const env = setup(t);
  await env.query();
  const result = await env.query({ peer: 'other@example.test' });
  assert.equal(result.sync.metadataFetched, 0);
  assert.equal(result.total, 2);
});

test('new UID fetches only the new envelope; deleted UID is pruned without refetching old rows', async t => {
  const env = setup(t);
  await env.query();
  env.w.state.INBOX.messages.push(record(90, { day: '04' })); env.w.state.INBOX.next = 91;
  const updated = await env.query();
  assert.equal(updated.sync.metadataFetched, 1);
  assert.equal(updated.total, 4);
  env.w.state.INBOX.messages = env.w.state.INBOX.messages.filter(row => row.uid !== 50);
  const deleted = await env.query();
  assert.equal(deleted.sync.metadataFetched, 0);
  assert.equal(deleted.sync.removed, 1);
  assert.equal(deleted.total, 3);
});

test('delete plus append with unchanged count, and move to another folder, are reconciled', async t => {
  const env = setup(t); await env.query();
  env.w.state.INBOX.messages = env.w.state.INBOX.messages.filter(row => row.uid !== 50);
  env.w.state.INBOX.messages.push(record(70, { from: 'new@example.test' })); env.w.state.INBOX.next = 71;
  const swapped = await env.query();
  assert.equal(swapped.sync.metadataFetched, 1); assert.equal(swapped.sync.removed, 1);
  const moving = env.w.state.Sent.messages.shift();
  env.w.state.Archive.messages.push({ ...moving, uid: 6 }); env.w.state.Archive.next = 7;
  const moved = await env.query();
  assert.equal(moved.sync.metadataFetched, 1); assert.equal(moved.sync.removed, 1);
  assert.ok(moved.messages.some(message => message.locations.some(location => location.folder === 'Archive' && location.uid === 6)));
});

test('UIDVALIDITY reset rebuilds only that folder and prevents stale UID content', async t => {
  const env = setup(t); await env.query();
  env.w.state.INBOX = { validity: 99, next: 2, messages: [record(1, { from: 'replacement@example.test' })] };
  const result = await env.query();
  assert.equal(result.sync.metadataFetched, 1);
  assert.equal(result.sync.folders.find(folder => folder.path === 'INBOX').mode, 'uidvalidity-reset');
  assert.equal(result.sync.removed, 3);
  assert.equal(result.total, 2);
  assert.deepEqual(env.store.uids('INBOX'), [1]);
});

test('interrupted batch resumes from committed UIDs instead of starting from zero', async t => {
  const env = setup(t); env.w.failBatch();
  const result = await env.query();
  assert.equal(result.total, 3);
  assert.equal(result.sync.metadataFetched, 6);
  assert.ok(result.sync.folders.find(folder => folder.path === 'INBOX').attempts > 1);
  assert.equal(env.w.calls.metadata.filter(([folder, uid]) => folder === 'INBOX' && uid === 10).length, 1);
});

test('new delivery during first synchronization is caught before returning', async t => {
  const env = setup(t);
  env.w.afterMetadata(() => { env.w.state.INBOX.messages.push(record(80)); env.w.state.INBOX.next = 81; });
  const result = await env.query();
  assert.equal(result.total, 4); assert.equal(result.sync.metadataFetched, 7);
  assert.equal(env.store.count('INBOX'), 4);
});

test('failure never returns stale cache as fresh, and empty discovery never deletes cached rows', async t => {
  const env = setup(t); await env.query();
  env.w.failAll(true);
  await assert.rejects(env.query());
  assert.equal(env.store.count(), 6);
  env.w.failAll(false); env.w.emptyDiscovery(true);
  await assert.rejects(env.query(), { code: 'IMAP_FOLDER_DISCOVERY_FAILED' });
  assert.equal(env.store.count(), 6);
});

test('new/deleted folders are reconciled, local index loss rebuilds cleanly, and dates/page work', async t => {
  const env = setup(t); await env.query();
  delete env.w.state.Archive;
  env.w.state.Custom = { validity: 30, next: 4, messages: [record(3, { day: '04' })] };
  const result = await env.query({ since: '2026-01-03', until: '2026-01-04', limit: 1 });
  assert.equal(result.total, 2); assert.equal(result.nextOffset, 1); assert.equal(result.complete, false);
  assert.deepEqual(result.sync.deletedFolders, ['Archive']);
  env.store.acquire(); try { for (const folder of env.store.folderNames()) env.store.removeFolder(folder); } finally { env.store.release(); }
  const rebuilt = await env.query(); assert.equal(rebuilt.sync.metadataFetched, 6);
});

test('same account cannot be concurrently synchronized; scopes are isolated; crash lease can recover', async t => {
  const env = setup(t);
  const second = new MailAddressIndexStore({ directory: env.directory, scope });
  const other = new MailAddressIndexStore({ directory: env.directory, scope: { ...scope, ownerUserId: 88 } });
  try {
    env.store.acquire();
    assert.throws(() => second.acquire(), { code: 'INDEX_BUSY' });
    other.acquire(); other.release();
    assert.notEqual(other.path, env.store.path);
    env.store.release();
    // No child process is spawned: PID - not a live process on Windows/Linux.
    second.db.prepare('INSERT OR REPLACE INTO lease(id,pid,token) VALUES(1,?,?)').run(2147483647, 'dead');
    second.acquire(); second.release();
  } finally { second.close(); other.close(); }
});

test('empty folders are indexed without FETCH and remain cheap on repeated queries', async t => {
  const env = setup(t);
  env.w.state.Empty = { validity: 50, next: 1, messages: [] };
  const first = await env.query();
  assert.equal(first.sync.folders.find(folder => folder.path === 'Empty').indexed, 0);
  assert.equal(env.w.calls.metadata.some(([folder]) => folder === 'Empty'), false);
  const next = await env.query();
  assert.equal(next.sync.metadataFetched, 0); assert.equal(next.sync.uidListsFetched, 0);
});

test('a message deleted after synchronization is not served as a cached body', async t => {
  const env = setup(t);
  let deleted = false;
  const factory = () => {
    const client = env.w.factory(), fetchOne = client.fetchOne;
    client.fetchOne = async function(uid, query, options) {
      if (query.bodyStructure && this.name === 'INBOX' && uid === 50 && !deleted) {
        deleted = true;
        env.w.state.INBOX.messages = env.w.state.INBOX.messages.filter(row => row.uid !== uid);
      }
      return fetchOne.call(this, uid, query, options);
    };
    return client;
  };
  const result = await queryLocalMail({ store: env.store, createClient: factory, request: { peer }, concurrency: 1 });
  assert.equal(result.complete, false);
  assert.ok(result.messages.some(message => message.evidenceId.endsWith(':50') && message.bodyUnavailable));
  assert.ok(result.warnings.some(warning => warning.code === 'MESSAGE_READ_FAILED'));
  const reconciled = await env.query();
  assert.equal(reconciled.complete, true);
  assert.equal(reconciled.total, 2);
});
