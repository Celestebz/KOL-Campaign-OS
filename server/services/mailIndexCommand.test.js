const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { runMailIndexCommand, SERVER_ENV, SERVER_INDEX } = require('./mailIndexCommand');
const mailbox = 'marketing@example.test', peer = 'creator@example.test';
function fixture(mode = 'server') {
  const calls = [], output = [], errors = [];
  const dependencies = {
    environment: { NODE_ENV: mode === 'server' ? 'production' : 'development', KOL_LOCAL_MAIL_INDEX_DIR: '/untrusted-local-override' },
    loadEnvironment(file) { calls.push(['env', file]); return { parsed: {} }; },
    async loadMailbox(owner, email) { calls.push(['scope', owner, email]); return {
      id: 4, username: mailbox, password: 'AUTH_MUST_STAY_IN_MEMORY', imap_host: 'imap.example.test', imap_secure: 1, imap_port: 993
    }; },
    Store: class {
      constructor(options) { calls.push(['store', options]); }
      close() { calls.push(['closed']); }
    },
    ImapFlow: class {
      constructor(options) { calls.push(['imap', options]); }
      on(event) { assert.equal(event, 'error'); }
    },
    async query({ request, createClient, onProgress }) {
      assert.equal(request.peer, peer); createClient(); onProgress({ event: 'folder-complete', path: 'INBOX' });
      return { total: 1, source: 'imap-local-index' };
    }
  };
  const options = { mode, argv: ['9', mailbox], input: Readable.from([JSON.stringify({ peer })]),
    stdout: { write(s) { output.push(s); } }, stderr: { write(s) { errors.push(s); } } };
  return { calls, output, errors, dependencies, options };
}

test('server mode loads fixed environment and uses persistent directory, ignoring local override', async () => {
  const f = fixture(); await runMailIndexCommand(f.options, f.dependencies);
  assert.deepEqual(f.calls.slice(0, 2), [['env', SERVER_ENV], ['scope', 9, mailbox]]);
  const options = f.calls.find(call => call[0] === 'store')[1];
  assert.equal(options.directory, SERVER_INDEX);
  assert.deepEqual(options.scope, { ownerUserId: 9, mailboxId: 4, mailbox, host: 'imap.example.test', port: 993 });
  assert.equal(JSON.stringify(options).includes('AUTH_MUST_STAY_IN_MEMORY'), false);
  const client = f.calls.find(call => call[0] === 'imap')[1];
  assert.equal(client.secure, true); assert.equal(client.logger, false); assert.equal(client.disableBinary, true);
  assert.equal(f.output.join('').includes('AUTH_MUST_STAY_IN_MEMORY'), false);
  assert.equal(f.errors.join('').includes('AUTH_MUST_STAY_IN_MEMORY'), false);
  assert.equal(f.calls.at(-1)[0], 'closed');
});

test('local mode preserves local behavior and does not load production environment', async () => {
  const f = fixture('local'); await runMailIndexCommand(f.options, f.dependencies);
  assert.equal(f.calls.some(call => call[0] === 'env'), false);
  assert.equal(f.calls.find(call => call[0] === 'store')[1].directory, '/untrusted-local-override');
});

test('server startup fails closed for missing environment or unapproved input scope', async () => {
  const missing = fixture(); missing.dependencies.loadEnvironment = () => ({ error: new Error('missing') });
  await assert.rejects(runMailIndexCommand(missing.options, missing.dependencies), { code: 'SERVER_ENVIRONMENT_UNAVAILABLE' });
  assert.equal(missing.calls.some(call => call[0] === 'store'), false);
  const override = fixture(); override.options.input = Readable.from([JSON.stringify({ peer, mailbox: 'other@example.test' })]);
  await assert.rejects(runMailIndexCommand(override.options, override.dependencies), { code: 'INVALID_REQUEST' });
  assert.equal(override.calls.length, 0);
  const extra = fixture(); extra.options.argv.push('other@example.test');
  await assert.rejects(runMailIndexCommand(extra.options, extra.dependencies), { code: 'INVALID_OPERATOR_SCOPE' });
});

test('entry modes are explicit and caches close after query failure', async () => {
  const local = fixture('local'); local.dependencies.environment.NODE_ENV = 'production';
  await assert.rejects(runMailIndexCommand(local.options, local.dependencies), { code: 'LOCAL_TOOL_ONLY' });
  const server = fixture(); server.dependencies.environment.NODE_ENV = 'development';
  await assert.rejects(runMailIndexCommand(server.options, server.dependencies), { code: 'SERVER_ENVIRONMENT_REQUIRED' });
  const failing = fixture(); failing.dependencies.query = async () => { throw new Error('query failed'); };
  await assert.rejects(runMailIndexCommand(failing.options, failing.dependencies));
  assert.equal(failing.calls.at(-1)[0], 'closed');
});
