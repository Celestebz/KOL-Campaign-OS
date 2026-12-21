// Local TCP IMAP fixture, using the real ImapFlow parser and command compiler.
// All addresses, messages and credentials in this file are synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { ImapFlow } = require('imapflow');
const { readCorrespondence } = require('./emailCorrespondenceReader');

const mailbox = 'marketing@example.test';
const peer = 'creator@example.test';
const imapAddress = email => {
  const [user, domain] = email.split('@');
  return `((NIL NIL "${user}" "${domain}"))`;
};
function expand(range, records) {
  return records.filter(message => range.split(',').some(token => {
    const [lo, hi = lo] = token.split(':').map(Number);
    return message.uid >= lo && message.uid <= hi;
  }));
}
async function fixture(t, { emptyAddressSearch = false, omitBatchRows = false } = {}) {
  const folders = { INBOX: [], Sent: [] };
  for (let i = 0; i < 205; i++) folders.INBOX.push({
    uid: 1001 + i * 3, from: [0, 100, 204].includes(i) ? peer : 'other@example.test',
    to: mailbox, id: `<inbound-${i}@example.test>`, day: i % 28 + 1
  });
  for (let i = 0; i < 206; i++) folders.Sent.push({
    uid: 4001 + i * 5, from: mailbox,
    to: i === 205 ? peer : 'someone@example.test', id: `<outbound-${i}@example.test>`, day: i % 28 + 1
  });
  const commands = [], sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.write('* OK [CAPABILITY IMAP4rev1] fixture\r\n');
    let pending = '', selected = null;
    socket.on('data', chunk => {
      pending += chunk.toString();
      while (pending.includes('\r\n')) {
        const end = pending.indexOf('\r\n'), line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const first = line.indexOf(' '), tag = line.slice(0, first), command = line.slice(first + 1);
        commands.push(command);
        let response = '';
        if (command === 'CAPABILITY') response = '* CAPABILITY IMAP4rev1\r\n';
        else if (/^LOGIN /.test(command)) { /* synthetic test credentials */ }
        else if (/^LIST /.test(command)) {
          const args = [...command.slice(5).matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]);
          if (args[1] === '') response = '* LIST (\\Noselect) "/" ""\r\n';
          else for (const folder of Object.keys(folders)) {
            if (['*', '%'].includes(args[1]) || args[0] + args[1] === folder) {
              response += `* LIST (${folder === 'Sent' ? '\\Sent' : ''}) "/" "${folder}"\r\n`;
            }
          }
        }
        else if (/^EXAMINE /.test(command)) {
          selected = command.slice(8).replaceAll('"', '');
          if (!folders[selected]) { socket.write(`${tag} NO missing\r\n`); continue; }
          response = `* FLAGS (\\Seen)\r\n* ${folders[selected].length} EXISTS\r\n* OK [UIDVALIDITY 30] stable\r\n`;
        } else if (/^UID SEARCH /.test(command)) {
          if (command !== 'UID SEARCH ALL') {
            // Reproduce the provider's observed rejection of address/OR search.
            socket.write(emptyAddressSearch ? `* SEARCH\r\n${tag} OK empty\r\n` : `${tag} BAD invalid command or parameters\r\n`);
            continue;
          }
          response = `* SEARCH ${folders[selected].map(row => row.uid).join(' ')}\r\n`;
        } else if (/^UID FETCH /.test(command)) {
          const range = command.match(/^UID FETCH ([0-9:,]+)/)?.[1];
          const rows = range ? expand(range, folders[selected]).reverse() : [];
          const isBody = command.includes('BODY.PEEK[');
          if (!(omitBatchRows && rows.length > 1)) for (const row of rows) {
            const seq = folders[selected].findIndex(item => item.uid === row.uid) + 1;
            if (isBody) {
              const encoded = Buffer.from(`Agreed message ${row.uid}`).toString('base64');
              response += `* ${seq} FETCH (UID ${row.uid} BODY[1]<0> {${Buffer.byteLength(encoded)}}\r\n${encoded})\r\n`;
            } else {
              const day = String(row.day).padStart(2, '0');
              const size = Buffer.byteLength(Buffer.from(`Agreed message ${row.uid}`).toString('base64'));
              response += `* ${seq} FETCH (UID ${row.uid} FLAGS (\\Seen) ENVELOPE ("${day} Jan 2026 12:00:00 +0000" "Cooperation" ${imapAddress(row.from)} NIL NIL ${imapAddress(row.to)} NIL NIL NIL "${row.id}") INTERNALDATE "${day}-Jan-2026 12:00:00 +0000" BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "BASE64" ${size} 1))\r\n`;
            }
          }
        } else { socket.write(`${tag} BAD unsupported fixture command\r\n`); continue; }
        socket.write(response + `${tag} OK completed\r\n`);
      }
    });
  });
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = new ImapFlow({ host: '127.0.0.1', port: server.address().port,
    secure: false, doSTARTTLS: false, auth: { user: 'fixture', pass: 'fixture' },
    logger: false, disableAutoIdle: true, disableBinary: true });
  client.on('error', () => {});
  t.after(() => client.close());
  await client.connect();
  return { client, commands };
}

test('real protocol: rejected address search, 411 sparse UIDs, reversed batches and both directions', { timeout: 15000 }, async t => {
  const { client, commands } = await fixture(t);
  const result = await readCorrespondence({ client, mailbox, request: { peer, source: 'imap', limit: 100 } });
  assert.equal(result.total, 4, JSON.stringify({ folders: result.folders, warnings: result.warnings,
    messageIds: result.messages.map(row => row.messageId), commands: commands.slice(-8) }));
  assert.equal(result.complete, true);
  assert.deepEqual(result.folders.map(row => row.scanned), [205, 206]);
  assert.deepEqual(result.folders.map(row => row.mailboxMessageCount), [205, 206]);
  assert.equal(result.messages.filter(row => row.direction === 'inbound').length, 3);
  assert.equal(result.messages.filter(row => row.direction === 'outbound').length, 1);
  assert.ok(result.messages.every(row => row.body.startsWith('Agreed message ') && !row.bodyUnavailable));
  assert.equal(new Set(result.messages.map(row => row.messageId)).size, 4);
  assert.equal(result.folders[0].oldestInternalDate, '2026-01-01T12:00:00.000Z');
  assert.equal(result.folders[0].newestInternalDate, '2026-01-28T12:00:00.000Z');
  assert.ok(commands.filter(command => /^UID FETCH /.test(command) && !command.includes('BODY.PEEK[')).length >= 6);
  assert.equal(commands.some(command => /^(SELECT|STORE|UID STORE|APPEND|EXPUNGE|MOVE|COPY|DELETE)\b/.test(command)), false);
});

test('real protocol: server acknowledges FETCH but omits rows, so zero matches cannot mean complete', { timeout: 15000 }, async t => {
  const { client } = await fixture(t, { omitBatchRows: true });
  const result = await readCorrespondence({ client, mailbox, request: { peer, source: 'imap' } });
  assert.equal(result.complete, false);
  assert.ok(result.warnings.some(warning => warning.code === 'FETCH_INCOMPLETE'));
  assert.ok(result.folders.some(row => row.scanned < row.searchResultCount));
});

test('real protocol: empty address-search response still requires a full scan of nonempty folders', { timeout: 15000 }, async t => {
  const { client } = await fixture(t, { emptyAddressSearch: true });
  const result = await readCorrespondence({ client, mailbox, request: { peer, source: 'imap' } });
  assert.equal(result.total, 4);
  assert.equal(result.complete, true);
});
