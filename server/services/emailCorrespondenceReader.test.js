const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { validateRequest, readCorrespondence, readText, textParts } = require('./emailCorrespondenceReader');
const { readInput, loadMailbox, loadArchive } = require('../tools/read-email-correspondence.cjs');

const mailbox = 'marketing@bilthardusa.com';
const peer = 'thekraemerlife@outlook.com';
const envelope = (from = peer, to = mailbox, id = '<one>') => ({
  from: [{ address: from }], to: [{ address: to }], subject: 'Cooperation',
  messageId: id, date: new Date('2026-01-02T12:00:00Z')
});
function fakeClient() {
  const calls = [];
  const folders = [{ path: 'INBOX' }, { path: 'Sent', specialUse: '\\Sent' },
    { path: 'Archive' }, { path: 'Drafts', specialUse: '\\Drafts' }];
  const records = {
    INBOX: [{ uid: 1, envelope: envelope() }, { uid: 2, envelope: envelope(`prefix${peer}`) },
      { uid: 3, envelope: envelope(peer, 'someone@else.com', '<other-mailbox>') }],
    Sent: [{ uid: 4, envelope: envelope(mailbox, peer, '<two>') }],
    Archive: [{ uid: 5, envelope: envelope() }]
  };
  return {
    calls, records, folders,
    async list() { return folders; },
    async mailboxOpen(path, options) {
      assert.deepEqual(options, { readOnly: true });
      calls.push(['open', path]);
      this.mailbox = { path, uidValidity: 10n, exists: records[path].length };
    },
    async search(query, options) {
      calls.push(['search', query, options]);
      return records[this.mailbox.path].map(item => item.uid);
    },
    async *fetch(uids, query, options) {
      assert.deepEqual(options, { uid: true });
      assert.equal(query.source, undefined);
      for (const uid of uids) yield { internalDate: new Date('2026-01-02T12:00:00Z'),
        ...records[this.mailbox.path].find(item => item.uid === uid) };
    },
    async fetchOne(uid, query, options) {
      assert.deepEqual(options, { uid: true });
      calls.push(['fetchOne', uid, query]);
      const record = records[this.mailbox.path].find(item => item.uid === uid);
      if (query.bodyStructure) return { ...record, bodyStructure: {
        type: 'multipart/mixed', childNodes: [
          { type: 'text/plain', part: '1', encoding: 'base64', size: 8 },
          { type: 'application/pdf', part: '2', disposition: 'attachment' }
        ]
      } };
      return { bodyParts: new Map([['1', Buffer.from('SGVsbG8=')]]) };
    }
  };
}

test('input is bounded, validates dates/pages, and cannot override operator scope', async () => {
  assert.equal(validateRequest({ peer: peer.toUpperCase() }).peer, peer);
  assert.equal(validateRequest({ peer, source: 'imap' }).source, 'imap');
  assert.throws(() => validateRequest({ peer, source: 'smtp' }), { code: 'INVALID_SOURCE' });
  for (const input of [null, [], { peer, mailbox }, { peer, ownerUserId: 1 }, { peer: 'a\r\nb@x.com' },
    { peer, since: '2026-02-30' }, { peer, since: '2026-02-02', until: '2026-01-01' },
    { peer, limit: 101 }, { peer, offset: -1 }, { peer, limit: '2' }]) {
    assert.throws(() => validateRequest(input));
  }
  await assert.rejects(readInput(Readable.from(['x'.repeat(4097)])), { code: 'INPUT_TOO_LARGE' });
  await assert.rejects(readInput(Readable.from(['{'])), { code: 'INVALID_JSON' });
  assert.equal((await readInput(Readable.from([JSON.stringify({ peer })]))).peer, peer);
});

test('DB lookup is tenant scoped, read only, parameterized and always closes', async () => {
  const calls = [];
  const connection = {
    async query(sql) { calls.push(sql); },
    async execute(sql, params) { calls.push([sql, params]); return [[{ id: 1 }]]; },
    async end() { calls.push('closed'); }
  };
  const dependencies = { mysql: { async createConnection() { return connection; } }, config: {} };
  assert.deepEqual(await loadMailbox(42, mailbox, dependencies), { id: 1 });
  assert.equal(calls[0], 'START TRANSACTION READ ONLY');
  assert.match(calls[1][0], /owner_user_id = \? AND LOWER\(username\) = \? AND enabled = 1/);
  assert.deepEqual(calls[1][1], [42, mailbox]);
  assert.equal(calls.at(-1), 'closed');
  connection.execute = async () => { throw new Error('private DB failure'); };
  await assert.rejects(loadMailbox(42, mailbox, dependencies));
  assert.equal(calls.at(-1), 'closed');
  connection.execute = async () => [[{}, {}]];
  await assert.rejects(loadMailbox(42, mailbox, dependencies), { code: 'MAILBOX_MISSING_OR_AMBIGUOUS' });
});

test('archive includes only tenant/mailbox-scoped peer records and successful sends, with bounded pagination', async () => {
  const calls = [];
  const connection = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith('START')) return [];
      if (sql.startsWith('SELECT COUNT')) return [[{ total: 7 }]];
      return [[{ direction: 'outbound', source: 'email_records', id: 6, messageId: '<six>',
        subject: 'Agreement', date: new Date('2026-01-02'), fromAddress: mailbox, toAddress: peer, body: 'x'.repeat(40001) }]];
    },
    async end() { calls.push({ closed: true }); }
  };
  const dependencies = { mysql: { async createConnection() { return connection; } }, config: {} };
  const result = await loadArchive(42, 3, mailbox,
    { peer, since: '2026-01-01', until: '2026-01-31', limit: 1 }, dependencies);
  assert.equal(calls[0].sql, 'START TRANSACTION READ ONLY');
  assert.match(calls[1].sql, /status = 'success'/);
  assert.deepEqual(calls[1].params, [3, 42, peer, '2026-01-01 00:00:00', '2026-02-01 00:00:00',
    3, 42, peer, '2026-01-01 00:00:00', '2026-02-01 00:00:00']);
  assert.match(calls[2].sql, /LEFT\(COALESCE\(body_text, ''\), 40001\)/);
  assert.deepEqual(calls[2].params.slice(-2), [1, 0]);
  assert.equal(result.nextOffset, 1);
  assert.equal(result.messages[0].evidenceId, 'application-archive:email_records:6');
  assert.equal(result.messages[0].body.length, 40000);
  assert.equal(result.messages[0].bodyTruncated, true);
  assert.equal(calls.at(-1).closed, true);
});

test('retrieves both directions with exact addresses, deduplication and evidence; skips drafts/attachments', async () => {
  const client = fakeClient();
  const result = await readCorrespondence({ client, mailbox, request: { peer } });
  assert.equal(result.total, 2);
  assert.equal(result.complete, true);
  assert.deepEqual(result.messages.map(item => item.direction), ['inbound', 'outbound']);
  assert.deepEqual(result.messages.map(item => item.body), ['Hello', 'Hello']);
  assert.equal(result.messages[0].locations.length, 2);
  assert.equal(result.folders[0].scanned, 3);
  assert.equal(result.folders[0].peerAsSender, 2);
  assert.equal(result.folders[0].oldestInternalDate, '2026-01-02T12:00:00.000Z');
  assert.ok(result.messages[0].evidenceId);
  assert.equal(client.calls.some(call => call[1] === 'Drafts'), false);
  for (const call of client.calls.filter(call => call[0] === 'fetchOne' && call[2].bodyParts)) {
    assert.deepEqual(call[2].bodyParts, [{ key: '1', start: 0, maxLength: 131072 }]);
  }
});

test('inclusive date range and pagination report incomplete coverage', async () => {
  const client = fakeClient();
  const result = await readCorrespondence({ client, mailbox,
    request: { peer, since: '2026-01-01', until: '2026-01-31', limit: 1 } });
  const search = client.calls.find(call => call[0] === 'search')[1];
  assert.equal(search.since.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(search.before.toISOString(), '2026-02-01T00:00:00.000Z');
  assert.equal(result.nextOffset, 1);
  assert.equal(result.complete, false);
  const page2 = await readCorrespondence({ client: fakeClient(), mailbox, request: { peer, offset: 1, limit: 1 } });
  assert.equal(page2.messages[0].direction, 'outbound');
  assert.equal(page2.nextOffset, null);
  assert.equal(page2.complete, false);
});

test('folder failure is sanitized and cannot masquerade as complete history', async () => {
  const client = fakeClient();
  const open = client.mailboxOpen;
  client.mailboxOpen = async function(path, options) {
    if (path === 'Sent') throw new Error('password=secret');
    return open.call(this, path, options);
  };
  const result = await readCorrespondence({ client, mailbox, request: { peer } });
  assert.equal(result.complete, false);
  assert.ok(result.warnings.some(item => item.code === 'FOLDER_READ_FAILED'));
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('missing sent folder, missing body and changed UID validity are explicit', async () => {
  const client = fakeClient();
  client.folders.splice(1, 1);
  client.fetchOne = async () => false;
  const result = await readCorrespondence({ client, mailbox, request: { peer } });
  assert.ok(result.warnings.some(item => item.code === 'SENT_FOLDER_NOT_IDENTIFIED'));
  assert.equal(result.messages[0].bodyUnavailable, true);
  assert.equal(result.complete, false);
  const changed = fakeClient();
  const open = changed.mailboxOpen;
  changed.mailboxOpen = async function(path, options) {
    await open.call(this, path, options);
    if (this.calls.filter(call => call[0] === 'open').length > 3) this.mailbox.uidValidity = 11n;
  };
  const changedResult = await readCorrespondence({ client: changed, mailbox, request: { peer } });
  assert.ok(changedResult.messages.every(message => message.bodyUnavailable));
});

test('MIME selection excludes attached text and nested emails; prefers plain alternative', () => {
  const plain = { type: 'text/plain', part: '1' };
  assert.deepEqual(textParts({ type: 'multipart/mixed', childNodes: [
    { type: 'multipart/alternative', childNodes: [{ type: 'text/html' }, plain] },
    { type: 'text/plain', disposition: 'attachment' },
    { type: 'text/plain', parameters: { name: 'contract.txt' } },
    { type: 'message/rfc822', childNodes: [plain] }
  ] }), [plain]);
});

test('HTML-only text is readable and oversized body is marked truncated', async () => {
  const client = { async fetchOne() {
    return { bodyParts: new Map([['1', Buffer.from('<p>Agreed <b>$200</b></p>')]]) };
  } };
  const body = await readText(client, 1, { type: 'text/html', size: 999999 });
  assert.match(body.body, /Agreed \$200/);
  assert.equal(body.bodyTruncated, true);
  assert.equal((await readText(client, 1, { type: 'application/pdf' })).bodyUnavailable, true);
});

test('excessive search results require a narrower date range', async () => {
  const client = fakeClient();
  client.search = async () => new Array(2001).fill(1);
  await assert.rejects(readCorrespondence({ client, mailbox, request: { peer } }), { code: 'TOO_MANY_MATCHES' });
});

test('provider address search rejection falls back to bounded envelope scans', async () => {
  const client = fakeClient();
  client.search = async function(query) {
    if (query.or) return false;
    assert.equal(query.all, true);
    return this.records[this.mailbox.path].map(item => item.uid);
  };
  const result = await readCorrespondence({ client, mailbox, request: { peer } });
  assert.equal(result.total, 2);
  assert.equal(result.complete, true);
  assert.ok(result.folders.every(folder => folder.searchStrategy === 'envelope-scan'));
  const dated = await readCorrespondence({ client, mailbox, request: { peer, since: '2026-02-01' } });
  assert.equal(dated.total, 0);
  client.search = async query => query.or ? false : new Array(20001).fill(1);
  await assert.rejects(readCorrespondence({ client, mailbox, request: { peer } }), { code: 'TOO_MANY_MESSAGES_USE_DATE_RANGE' });
});

test('missing FETCH results are reported instead of claiming a complete zero match', async () => {
  const client = fakeClient();
  client.fetch = async function*() {};
  const result = await readCorrespondence({ client, mailbox, request: { peer, source: 'imap' } });
  assert.equal(result.total, 0);
  assert.equal(result.complete, false);
  assert.equal(result.folders[0].searchResultCount, 3);
  assert.equal(result.folders[0].scanned, 0);
  assert.ok(result.warnings.some(item => item.code === 'FETCH_INCOMPLETE'));
});

test('all-mail search count differing from EXAMINE count is explicit', async () => {
  const client = fakeClient();
  client.search = async () => [];
  const search = client.search;
  client.search = async query => query.or ? false : search();
  const result = await readCorrespondence({ client, mailbox, request: { peer } });
  assert.equal(result.complete, false);
  assert.ok(result.warnings.some(item => item.code === 'SEARCH_COUNT_MISMATCH'));
});

test('real ImapFlow uses EXAMINE and BODY.PEEK, with no mail mutation commands', { timeout: 15000 }, async t => {
  const net = require('node:net');
  const { ImapFlow } = require('imapflow');
  const commands = [];
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write('* OK [CAPABILITY IMAP4rev1] test server\r\n');
    let pending = '';
    socket.on('data', chunk => {
      pending += chunk.toString();
      while (pending.includes('\r\n')) {
        const end = pending.indexOf('\r\n');
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const space = line.indexOf(' ');
        const tag = line.slice(0, space);
        const command = line.slice(space + 1);
        commands.push(command);
        let response = '';
        if (command === 'CAPABILITY') response = '* CAPABILITY IMAP4rev1\r\n';
        else if (/^LOGIN /.test(command)) { /* test credentials only */ }
        else if (/^LIST /.test(command)) response = '* LIST () "/" "INBOX"\r\n* LIST (\\Sent) "/" "Sent"\r\n';
        else if (/^EXAMINE /.test(command)) response = '* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* OK [UIDVALIDITY 10] stable\r\n';
        else if (/^UID SEARCH /.test(command)) response = '* SEARCH 1\r\n';
        else if (/^UID FETCH /.test(command)) {
          if (command.includes('BODY.PEEK[')) response = '* 1 FETCH (UID 1 BODY[1]<0> {5}\r\nHello)\r\n';
          else response = '* 1 FETCH (UID 1 ENVELOPE ("Fri, 02 Jan 2026 12:00:00 +0000" "Cooperation" ((NIL NIL "thekraemerlife" "outlook.com")) NIL NIL ((NIL NIL "marketing" "bilthardusa.com")) NIL NIL NIL "<one>") INTERNALDATE "02-Jan-2026 12:00:00 +0000" BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 5 1))\r\n';
        } else {
          socket.write(`${tag} BAD unsupported test command\r\n`);
          continue;
        }
        socket.write(response + `${tag} OK completed\r\n`);
      }
    });
  });
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = new ImapFlow({ host: '127.0.0.1', port: server.address().port,
    secure: false, doSTARTTLS: false, auth: { user: 'test', pass: 'test' },
    logger: false, disableAutoIdle: true, disableBinary: true });
  client.on('error', () => {});
  t.after(() => client.close());
  await client.connect();
  const result = await readCorrespondence({ client, mailbox, request: { peer } });
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].body, 'Hello');
  assert.ok(commands.some(command => command.startsWith('EXAMINE ')));
  assert.ok(commands.some(command => command.includes('BODY.PEEK[1]<0.131072>')));
  assert.equal(commands.some(command => /^(SELECT|STORE|UID STORE|APPEND|EXPUNGE|UID EXPUNGE|MOVE|UID MOVE|COPY|UID COPY|CREATE|DELETE|RENAME)\b/.test(command)), false);
});
