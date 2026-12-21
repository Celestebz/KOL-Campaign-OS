#!/usr/bin/env node
// Operator-fixed scope is passed as arguments by a root-owned launcher.
// Only the peer, dates and pagination are accepted on stdin.
const { QueryError, address, validateRequest, readCorrespondence } = require('../services/emailCorrespondenceReader');

async function readInput(stream) {
  let input = '';
  for await (const chunk of stream) {
    input += chunk;
    if (Buffer.byteLength(input) > 4096) throw new QueryError('INPUT_TOO_LARGE');
  }
  try { return validateRequest(JSON.parse(input)); } catch (error) {
    if (error instanceof QueryError) throw error;
    throw new QueryError('INVALID_JSON');
  }
}

async function loadMailbox(ownerUserId, mailbox, dependencies = {}) {
  // Do not import database.js: this tool must never initialize or migrate the app DB.
  const mysql = dependencies.mysql || require('mysql2/promise');
  const config = dependencies.config || require('../config/database');
  const connection = await mysql.createConnection({
    host: config.host, port: config.port, user: config.username,
    password: config.password, database: config.database, connectTimeout: 10000
  });
  try {
    await connection.query('START TRANSACTION READ ONLY');
    const [rows] = await connection.execute(
      'SELECT id, username, password, imap_host, imap_port, imap_secure FROM email_settings WHERE owner_user_id = ? AND LOWER(username) = ? AND enabled = 1 LIMIT 2',
      [ownerUserId, mailbox]);
    if (rows.length !== 1) throw new QueryError('MAILBOX_MISSING_OR_AMBIGUOUS');
    return rows[0];
  } finally {
    await connection.end();
  }
}

async function main() {
  const [owner, mailboxArg, ...extra] = process.argv.slice(2);
  if (!/^[1-9]\d{0,9}$/.test(owner || '') || extra.length) throw new QueryError('INVALID_OPERATOR_SCOPE');
  const mailbox = address(mailboxArg);
  const request = await readInput(process.stdin);
  require('dotenv').config({ path: '/etc/kol-campaign-os/kol-campaign-os.env' });
  const settings = await loadMailbox(Number(owner), mailbox);
  if (!settings.imap_host || !settings.password || ![true, 1].includes(settings.imap_secure)) throw new QueryError('SECURE_IMAP_REQUIRED');
  const { ImapFlow } = require('imapflow');
  const client = new ImapFlow({
    host: settings.imap_host, port: Number(settings.imap_port) || 993, secure: true,
    auth: { user: settings.username, pass: settings.password },
    logger: false, disableAutoIdle: true, disableBinary: true,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000
  });
  client.on('error', () => {}); // Never print provider errors containing authentication context.
  const timeout = setTimeout(() => {
    process.stderr.write('{"ok":false,"error":"QUERY_TIMEOUT"}\n');
    client.close();
    process.exit(1);
  }, 180000);
  try {
    await client.connect();
    const data = await readCorrespondence({ client, mailbox, request });
    process.stdout.write(JSON.stringify({ ok: true, data }) + '\n');
  } finally {
    clearTimeout(timeout);
    client.close();
  }
}
if (require.main === module) {
  main().catch(error => {
    // No stack traces, DB errors, credentials, or raw IMAP errors on this channel.
    process.stderr.write(JSON.stringify({ ok: false, error: error instanceof QueryError ? error.code : 'QUERY_FAILED' }) + '\n');
    process.exitCode = 1;
  });
}
module.exports = { readInput, loadMailbox };
