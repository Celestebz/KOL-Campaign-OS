#!/usr/bin/env node
// Local operator tool; not registered in the server, HTTP routes or sudo launcher.
const { QueryError, address } = require('../services/emailCorrespondenceReader');
const { readInput, loadMailbox } = require('./read-email-correspondence.cjs');
const { MailAddressIndexStore } = require('../services/mailAddressIndexStore');
const { queryLocalMail } = require('../services/localMailAddressIndex');

async function main() {
  if (process.env.NODE_ENV === 'production') throw new QueryError('LOCAL_TOOL_ONLY');
  const [owner, mailboxArg, ...extra] = process.argv.slice(2);
  if (!/^[1-9]\d{0,9}$/.test(owner || '') || extra.length) throw new QueryError('INVALID_OPERATOR_SCOPE');
  const mailbox = address(mailboxArg), request = await readInput(process.stdin);
  const settings = await loadMailbox(Number(owner), mailbox);
  if (!settings.imap_host || !settings.password || ![true, 1].includes(settings.imap_secure)) throw new QueryError('SECURE_IMAP_REQUIRED');
  const { ImapFlow } = require('imapflow');
  const store = new MailAddressIndexStore({ scope: { ownerUserId: Number(owner), mailboxId: settings.id,
    mailbox, host: settings.imap_host, port: Number(settings.imap_port) || 993 },
    directory: process.env.KOL_LOCAL_MAIL_INDEX_DIR });
  const createClient = () => {
    const client = new ImapFlow({ host: settings.imap_host, port: Number(settings.imap_port) || 993,
      secure: true, auth: { user: settings.username, pass: settings.password }, logger: false,
      disableAutoIdle: true, disableBinary: true, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 120000 });
    client.on('error', () => {}); return client;
  };
  let lastProgress = 0;
  try {
    const data = await queryLocalMail({ store, createClient, request,
      onProgress(event) {
        if (event.event === 'folder-complete' || Date.now() - lastProgress > 5000) {
          process.stderr.write(JSON.stringify(event) + '\n'); lastProgress = Date.now();
        }
      } });
    process.stdout.write(JSON.stringify({ ok: true, data }) + '\n');
  } finally { store.close(); }
}
if (require.main === module) main().catch(error => {
  process.stderr.write(JSON.stringify({ ok: false, error: error instanceof QueryError ? error.code : 'LOCAL_INDEX_QUERY_FAILED' }) + '\n');
  process.exitCode = 1;
});
module.exports = { main };
