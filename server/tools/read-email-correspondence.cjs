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

async function loadArchive(ownerUserId, mailboxId, mailbox, input, dependencies = {}) {
  const request = validateRequest(input);
  const mysql = dependencies.mysql || require('mysql2/promise');
  const config = dependencies.config || require('../config/database');
  const connection = await mysql.createConnection({
    host: config.host, port: config.port, user: config.username,
    password: config.password, database: config.database, connectTimeout: 10000
  });
  const clauses = [];
  const rangeParams = [];
  if (request.since) { clauses.push('STAMP >= ?'); rangeParams.push(`${request.since} 00:00:00`); }
  if (request.until) {
    clauses.push('STAMP < ?');
    rangeParams.push(new Date(Date.parse(`${request.until}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) + ' 00:00:00');
  }
  const range = clauses.length ? ' AND ' + clauses.join(' AND ') : '';
  const incoming = 'mailbox_id = ? AND owner_user_id = ? AND LOWER(from_address) = ?' + range.replaceAll('STAMP', 'received_at');
  const outgoing = "mailbox_id = ? AND owner_user_id = ? AND LOWER(to_address) = ? AND status = 'success'" + range.replaceAll('STAMP', 'created_at');
  const params = [mailboxId, ownerUserId, request.peer, ...rangeParams];
  try {
    await connection.query('START TRANSACTION READ ONLY');
    const [counts] = await connection.query(
      `SELECT COUNT(*) AS total FROM (SELECT id FROM email_replies WHERE ${incoming} UNION ALL SELECT id FROM email_records WHERE ${outgoing}) AS matches`,
      [...params, ...params]);
    const [rows] = await connection.query(
      `SELECT 'inbound' AS direction, 'email_replies' AS source, id, message_id AS messageId, subject, received_at AS date,
         from_address AS fromAddress, ? AS toAddress, LEFT(COALESCE(body_text, ''), 40001) AS body
       FROM email_replies WHERE ${incoming}
       UNION ALL
       SELECT 'outbound' AS direction, 'email_records' AS source, id, smtp_message_id AS messageId, subject, created_at AS date,
         ? AS fromAddress, to_address AS toAddress, LEFT(COALESCE(body_text, ''), 40001) AS body
       FROM email_records WHERE ${outgoing}
       ORDER BY date, source, id LIMIT ? OFFSET ?`,
      [mailbox, ...params, mailbox, ...params, request.limit, request.offset]);
    const total = Number(counts[0].total);
    return {
      total, offset: request.offset,
      nextOffset: request.offset + rows.length < total ? request.offset + rows.length : null,
      rangeBasis: 'stored received_at for inbound; created_at for successfully sent outbound; database datetime',
      messages: rows.map(row => ({
        evidenceId: `application-archive:${row.source}:${row.id}`,
        source: 'application-archive', recordType: row.source, recordId: row.id,
        messageId: row.messageId || null, date: row.date, direction: row.direction,
        from: [row.fromAddress], to: [row.toAddress], subject: row.subject || '',
        body: row.body.slice(0, 40000), bodyTruncated: row.body.length > 40000, bodyUnavailable: !row.body
      }))
    };
  } finally { await connection.end(); }
}

async function main() {
  const [owner, mailboxArg, ...extra] = process.argv.slice(2);
  if (!/^[1-9]\d{0,9}$/.test(owner || '') || extra.length) throw new QueryError('INVALID_OPERATOR_SCOPE');
  const mailbox = address(mailboxArg);
  const request = await readInput(process.stdin);
  require('dotenv').config({ path: '/etc/kol-campaign-os/kol-campaign-os.env' });
  const settings = await loadMailbox(Number(owner), mailbox);
  const archive = request.source === 'imap' ? null : await loadArchive(Number(owner), settings.id, mailbox, request);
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
    // Keep archive evidence separately: records may survive deletion from IMAP.
    // Both sources use the same offset/limit; nextOffset covers either source.
    data.source = request.source;
    data.liveTotal = data.total;
    if (archive) {
      data.applicationArchive = archive;
      data.nextOffset = data.nextOffset ?? archive.nextOffset;
      data.complete = data.complete && archive.nextOffset === null &&
        archive.messages.every(message => !message.bodyUnavailable && !message.bodyTruncated);
      for (const message of archive.messages) {
        const normalized = String(message.messageId || '').replace(/[<>]/g, '').trim();
        const duplicate = normalized && data.messages.find(live =>
          String(live.messageId || '').replace(/[<>]/g, '').trim() === normalized && live.direction === message.direction);
        if (duplicate) message.duplicateOfLiveEvidence = duplicate.evidenceId;
      }
    }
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
module.exports = { readInput, loadMailbox, loadArchive };
