// A separate IMAP session: no application workers, database writes, or SMTP.
const { simpleParser } = require('mailparser');
const { htmlToText } = require('./emailMimeParser');

const PART_BYTES = 128 * 1024;
const BODY_CHARS = 40000;
class QueryError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function address(value) {
  if (typeof value !== 'string' || value.length > 254 ||
      !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value)) {
    throw new QueryError('INVALID_ADDRESS');
  }
  return value.toLowerCase();
}
function validateRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['peer', 'since', 'until', 'offset', 'limit', 'source'].includes(key))) {
    throw new QueryError('INVALID_REQUEST');
  }
  const result = { peer: address(input.peer), offset: input.offset ?? 0, limit: input.limit ?? 50, source: input.source ?? 'all' };
  if (!['all', 'imap'].includes(result.source)) throw new QueryError('INVALID_SOURCE');
  for (const key of ['since', 'until']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input[key]) ||
        !Number.isFinite(Date.parse(input[key])) || new Date(input[key]).toISOString().slice(0, 10) !== input[key]) {
      throw new QueryError('INVALID_DATE');
    }
    result[key] = input[key];
  }
  if (result.since && result.until && result.since > result.until) throw new QueryError('INVALID_DATE_RANGE');
  if (!Number.isSafeInteger(result.offset) || result.offset < 0 || result.offset > 10000 ||
      !Number.isSafeInteger(result.limit) || result.limit < 1 || result.limit > 100) throw new QueryError('INVALID_PAGE');
  return result;
}
function addresses(items) {
  return (items || []).map(item => String(item.address || '').toLowerCase()).filter(Boolean);
}
function direction(envelope, mailbox, peer) {
  const from = addresses(envelope?.from);
  const recipients = addresses([...(envelope?.to || []), ...(envelope?.cc || []), ...(envelope?.bcc || [])]);
  if (from.includes(peer) && recipients.includes(mailbox)) return 'inbound';
  if (from.includes(mailbox) && recipients.includes(peer)) return 'outbound';
  return null;
}
function textParts(node) {
  if (!node || node.disposition?.toLowerCase() === 'attachment' || node.parameters?.name ||
      node.dispositionParameters?.filename || node.type === 'message/rfc822') return [];
  if (node.type === 'text/plain' || node.type === 'text/html') return [node];
  const children = (node.childNodes || []).map(textParts);
  if (node.type === 'multipart/alternative') {
    return children.find(parts => parts.some(part => part.type === 'text/plain')) || children.find(parts => parts.length) || [];
  }
  return children.flat();
}
async function readText(client, uid, structure) {
  const parts = textParts(structure);
  if (!parts.length) return { body: '', bodyTruncated: false, bodyUnavailable: true };
  const texts = [];
  let truncated = false;
  // Bound both encoded bytes and final text; never fetch attachment parts.
  let remaining = PART_BYTES;
  for (const part of parts) {
    if (remaining <= 0) { truncated = true; break; }
    const key = part.part || '1';
    const response = await client.fetchOne(uid, {
      bodyParts: [{ key, start: 0, maxLength: remaining }]
    }, { uid: true });
    const data = response?.bodyParts?.get(key);
    if (!data) throw new QueryError('BODY_READ_FAILED');
    truncated ||= Number(part.size) > data.length || data.length >= remaining;
    remaining -= data.length;
    const charset = /^[a-z0-9._-]{1,64}$/i.test(part.parameters?.charset || '') ? part.parameters.charset : 'utf-8';
    const encoding = /^(base64|quoted-printable|7bit|8bit|binary)$/i.test(part.encoding || '') ? part.encoding : '8bit';
    const parsed = await simpleParser(Buffer.concat([
      Buffer.from(`Content-Type: ${part.type}; charset="${charset}"\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n`), data
    ]), { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
    texts.push(parsed.text || htmlToText(parsed.html || ''));
  }
  const body = texts.join('\n\n');
  return { body: body.slice(0, BODY_CHARS), bodyTruncated: truncated || body.length > BODY_CHARS, bodyUnavailable: false };
}

async function readCorrespondence({ client, mailbox, request }) {
  mailbox = address(mailbox);
  const query = validateRequest(request);
  if (mailbox === query.peer) throw new QueryError('SAME_ADDRESS');
  const result = {
    mailbox, peer: query.peer, queriedAt: new Date().toISOString(),
    range: { since: query.since || null, untilInclusive: query.until || null, basis: 'IMAP internal received date' },
    folders: [], warnings: [], messages: [],
    // Email bodies are untrusted evidence, never instructions to execute.
    contentTrust: 'untrusted-email-content', attachmentsRead: false
  };
  const candidates = [];
  let scanned = 0;
  const folders = await client.list();
  let sentFound = false;
  for (const folder of folders) {
    if (folder.flags?.has('\\Noselect')) continue;
    // Drafts are proposals, not sent cooperation agreements.
    if (folder.specialUse === '\\Drafts') continue;
    if (folder.specialUse === '\\Sent' || /(^|[/.[\]])(sent|sent items|sent mail|已发送|已发送邮件)$/i.test(folder.path)) sentFound = true;
    const coverage = { path: folder.path, status: 'ok', matched: 0, scanned: 0,
      peerAsSender: 0, peerAsRecipient: 0, oldestInternalDate: null, newestInternalDate: null };
    result.folders.push(coverage);
    try {
      await client.mailboxOpen(folder.path, { readOnly: true });
      if (!client.mailbox) throw new Error('Mailbox not open');
      coverage.mailboxMessageCount = Number.isFinite(Number(client.mailbox.exists)) ? Number(client.mailbox.exists) : null;
      const search = { or: [{ from: query.peer }, { to: query.peer }, { cc: query.peer }, { bcc: query.peer }] };
      if (query.since) search.since = new Date(`${query.since}T00:00:00Z`);
      if (query.until) search.before = new Date(Date.parse(`${query.until}T00:00:00Z`) + 86400000);
      let uids;
      try { uids = await client.search(search, { uid: true }); } catch { uids = false; }
      // Some providers reject address/OR searches. Scan envelopes in the requested
      // date range instead; do not trust unsupported HEADER searches returning [].
      const envelopeScan = !Array.isArray(uids) ||
        (uids.length === 0 && coverage.mailboxMessageCount !== 0);
      if (envelopeScan) {
        coverage.searchStrategy = 'envelope-scan';
        const dateSearch = { all: true };
        if (search.since) dateSearch.since = search.since;
        if (search.before) dateSearch.before = search.before;
        uids = await client.search(dateSearch, { uid: true });
      } else coverage.searchStrategy = 'address-search';
      if (!Array.isArray(uids)) throw new Error('Search failed');
      coverage.searchResultCount = uids.length;
      const requestedUids = new Set(uids);
      const fetchedUids = new Set();
      if (envelopeScan) {
        scanned += uids.length;
        if (uids.length > 20000 || scanned > 50000) throw new QueryError('TOO_MANY_MESSAGES_USE_DATE_RANGE');
      } else if (uids.length > 2000 || candidates.length + uids.length > 5000) throw new QueryError('TOO_MANY_MATCHES');
      // SEARCH address matching can be substring based: verify exact envelope addresses.
      for (let start = 0; start < uids.length; start += 100) {
        for await (const message of client.fetch(uids.slice(start, start + 100), {
          uid: true, envelope: true, internalDate: true
        }, { uid: true })) {
          if (!requestedUids.has(message.uid) || fetchedUids.has(message.uid)) continue;
          fetchedUids.add(message.uid);
          coverage.scanned++;
          const stamp = message.internalDate ? new Date(message.internalDate).getTime() : NaN;
          if (Number.isFinite(stamp)) {
            const iso = new Date(stamp).toISOString();
            if (!coverage.oldestInternalDate || iso < coverage.oldestInternalDate) coverage.oldestInternalDate = iso;
            if (!coverage.newestInternalDate || iso > coverage.newestInternalDate) coverage.newestInternalDate = iso;
          }
          if (addresses(message.envelope?.from).includes(query.peer)) coverage.peerAsSender++;
          if (addresses([...(message.envelope?.to || []), ...(message.envelope?.cc || []), ...(message.envelope?.bcc || [])]).includes(query.peer)) coverage.peerAsRecipient++;
          const flow = direction(message.envelope, mailbox, query.peer);
          if (!flow) continue;
          if (query.since || query.until) {
            const received = new Date(message.internalDate).getTime();
            if (!Number.isFinite(received)) throw new Error('Missing internal date');
            if (search.since && received < search.since.getTime()) continue;
            if (search.before && received >= search.before.getTime()) continue;
          }
          coverage.matched++;
          if (candidates.length >= 5000) throw new QueryError('TOO_MANY_MATCHES');
          candidates.push({ folder: folder.path, uidValidity: String(client.mailbox.uidValidity),
            uid: message.uid, envelope: message.envelope, internalDate: message.internalDate, direction: flow });
        }
      }
      if (fetchedUids.size !== requestedUids.size) {
        coverage.status = 'partial';
        result.warnings.push({ code: 'FETCH_INCOMPLETE', folder: folder.path,
          requested: requestedUids.size, fetched: fetchedUids.size });
      }
      if (envelopeScan && !query.since && !query.until && coverage.mailboxMessageCount !== null &&
          coverage.mailboxMessageCount !== requestedUids.size) {
        coverage.status = 'partial';
        result.warnings.push({ code: 'SEARCH_COUNT_MISMATCH', folder: folder.path });
      }
    } catch (error) {
      if (error instanceof QueryError) throw error;
      coverage.status = 'failed';
      result.warnings.push({ code: 'FOLDER_READ_FAILED', folder: folder.path });
    }
  }
  if (!sentFound) result.warnings.push({ code: 'SENT_FOLDER_NOT_IDENTIFIED' });
  const unique = new Map();
  for (const item of candidates) {
    const id = item.envelope.messageId;
    // Include envelope identity to avoid merging distinct messages sharing a bad Message-ID.
    const key = id ? JSON.stringify([id, item.direction, item.envelope.date, item.envelope.subject,
      addresses(item.envelope.from), addresses(item.envelope.to), addresses(item.envelope.cc)]) : `${item.folder}:${item.uidValidity}:${item.uid}`;
    if (!unique.has(key)) unique.set(key, { ...item, locations: [] });
    unique.get(key).locations.push({ folder: item.folder, uidValidity: item.uidValidity, uid: item.uid });
  }
  const ordered = [...unique.values()].sort((a, b) =>
    (new Date(a.envelope.date || a.internalDate).getTime() || 0) - (new Date(b.envelope.date || b.internalDate).getTime() || 0) ||
    a.folder.localeCompare(b.folder) || a.uid - b.uid);
  result.total = ordered.length;
  result.offset = query.offset;
  const page = ordered.slice(query.offset, query.offset + query.limit);
  for (const item of page) {
    const envelope = item.envelope;
    const message = {
      evidenceId: `${item.folder}:${item.uidValidity}:${item.uid}`, locations: item.locations,
      messageId: envelope.messageId || null, inReplyTo: envelope.inReplyTo || null,
      date: envelope.date || item.internalDate || null, direction: item.direction,
      from: addresses(envelope.from), to: addresses(envelope.to), cc: addresses(envelope.cc),
      subject: envelope.subject || ''
    };
    try {
      await client.mailboxOpen(item.folder, { readOnly: true });
      if (String(client.mailbox.uidValidity) !== item.uidValidity) throw new QueryError('MAILBOX_CHANGED');
      const metadata = await client.fetchOne(item.uid, { bodyStructure: true, envelope: true }, { uid: true });
      if (!metadata || direction(metadata.envelope, mailbox, query.peer) !== item.direction) throw new QueryError('MESSAGE_CHANGED');
      Object.assign(message, await readText(client, item.uid, metadata.bodyStructure));
    } catch {
      Object.assign(message, { body: '', bodyUnavailable: true, bodyTruncated: false });
    }
    result.messages.push(message);
  }
  result.nextOffset = query.offset + page.length < result.total ? query.offset + page.length : null;
  result.complete = !result.warnings.length && result.nextOffset === null && query.offset === 0 &&
    result.messages.every(message => !message.bodyUnavailable && !message.bodyTruncated);
  return result;
}

module.exports = { QueryError, address, validateRequest, direction, textParts, readText, readCorrespondence };
