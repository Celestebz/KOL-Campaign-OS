const { QueryError, validateRequest, readText } = require('./emailCorrespondenceReader');
const { addresses, direction } = require('./mailAddressIndexStore');

function snapshot(client) {
  const box = client.mailbox;
  if (!box || box.readOnly !== true || box.uidValidity === undefined) throw new QueryError('READ_ONLY_MAILBOX_REQUIRED');
  const count = Number(box.exists), uidNext = Number(box.uidNext);
  if (!Number.isSafeInteger(count) || count < 0) throw new QueryError('INVALID_IMAP_COUNT');
  return { count, uidValidity: String(box.uidValidity), uidNext: Number.isSafeInteger(uidNext) && uidNext > 0 ? uidNext : null };
}
function same(a, b) { return a.uidValidity === b.uidValidity && a.uidNext === b.uidNext && a.count === b.count; }
function validateUids(values) {
  if (!Array.isArray(values) || values.some(uid => !Number.isSafeInteger(uid) || uid < 1)) throw new QueryError('INVALID_IMAP_UID_LIST');
  return [...new Set(values)].sort((a, b) => a - b);
}

async function synchronize({ store, createClient, concurrency = 3, onProgress = () => {} }) {
  const sync = { startedAt: new Date().toISOString(), folders: [], metadataFetched: 0, uidListsFetched: 0,
    removed: 0, deletedFolders: [], indexedMessages: 0 };
  let discovery;
  let folders;
  try {
    discovery = createClient(); await discovery.connect();
    folders = (await discovery.list()).filter(folder => !folder.flags?.has('\\Noselect') && folder.specialUse !== '\\Drafts');
  } finally { discovery?.close(); }
  // Failed folder discovery must never erase the existing index.
  if (!Array.isArray(folders) || !folders.some(folder => folder.path.toUpperCase() === 'INBOX')) {
    throw new QueryError('IMAP_FOLDER_DISCOVERY_FAILED');
  }
  const liveNames = new Set(folders.map(folder => folder.path));
  for (const name of store.folderNames()) if (!liveNames.has(name)) {
    sync.removed += store.removeFolder(name); sync.deletedFolders.push(name);
  }
  const queue = folders.slice();
  const worker = async () => {
    let client;
    try {
      while (queue.length) {
        const folder = queue.shift();
        const stats = { path: folder.path, mode: null, metadataFetched: 0, removed: 0, uidListsFetched: 0, attempts: 0 };
        sync.folders.push(stats);
        let completed = false;
        for (let attempt = 0; attempt < 4 && !completed; attempt++) {
          stats.attempts++;
          try {
            if (!client) { client = createClient(); await client.connect(); }
            await client.mailboxOpen(folder.path, { readOnly: true });
            const before = snapshot(client), old = store.folder(folder.path);
            if (old?.complete && old.uid_validity === before.uidValidity && before.uidNext !== null &&
                old.uid_next === before.uidNext && old.remote_count === before.count && store.count(folder.path) === before.count) {
              stats.mode ||= 'unchanged'; stats.indexed = before.count; completed = true; break;
            }
            const plan = store.beginFolder(folder.path, before, folder.specialUse);
            stats.removed += plan.resetRemoved; sync.removed += plan.resetRemoved;
            if (plan.reset) stats.mode = 'uidvalidity-reset';
            else stats.mode ||= plan.initial ? 'initial' : 'incremental';
            const live = validateUids(await client.search({ all: true }, { uid: true }));
            stats.uidListsFetched++; sync.uidListsFetched++;
            if (live.length !== before.count) throw new QueryError('IMAP_FOLDER_CHANGED');
            const known = new Set(store.uids(folder.path));
            const missing = live.filter(uid => !known.has(uid));
            for (let start = 0; start < missing.length; start += 150) {
              const batch = missing.slice(start, start + 150), expected = new Set(batch), records = new Map();
              try {
                for await (const message of client.fetch(batch, { uid: true, envelope: true, internalDate: true }, { uid: true })) {
                  if (expected.has(message.uid)) records.set(message.uid, message);
                }
              } finally {
                // A valid partial batch is retained if the connection drops.
                store.saveBatch(folder.path, before.uidValidity, [...records.values()]);
                stats.metadataFetched += records.size; sync.metadataFetched += records.size;
                onProgress({ event: 'metadata', folder: folder.path, indexed: store.count(folder.path),
                  expected: before.count, metadataFetched: sync.metadataFetched });
              }
              if (records.size !== batch.length) throw new QueryError('IMAP_FETCH_INCOMPLETE');
            }
            const removed = store.prune(folder.path, live);
            stats.removed += removed; sync.removed += removed;
            await client.mailboxOpen(folder.path, { readOnly: true });
            const after = snapshot(client);
            if (!same(before, after)) throw new QueryError('IMAP_FOLDER_CHANGED');
            store.finishFolder(folder.path, after);
            stats.indexed = after.count; completed = true;
          } catch (error) {
            if (client) client.close(); client = null;
            if (attempt === 3) throw new QueryError(error instanceof QueryError ? error.code : 'IMAP_SYNC_FAILED');
          }
        }
        onProgress({ event: 'folder-complete', ...stats });
      }
    } finally { client?.close(); }
  };
  const settled = await Promise.allSettled(Array.from({ length: Math.min(Math.max(concurrency, 1), 3, Math.max(queue.length, 1)) }, worker));
  const failed = settled.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  sync.indexedMessages = store.count(); sync.completedAt = new Date().toISOString();
  return sync;
}

async function queryLocalMail({ store, createClient, request, concurrency = 3, onProgress }) {
  const input = validateRequest(request), mailbox = store.scope.mailbox;
  if (mailbox === input.peer) throw new QueryError('SAME_ADDRESS');
  store.acquire();
  let bodyClient;
  try {
    const sync = await synchronize({ store, createClient, concurrency, onProgress });
    const rows = store.lookup(input);
    if (rows.length > 5000) throw new QueryError('TOO_MANY_MATCHES');
    const unique = new Map();
    for (const row of rows) {
      const flow = direction(row.envelope, mailbox, input.peer);
      if (!flow) continue;
      const location = { folder: row.folder, uidValidity: row.uidValidity, uid: row.uid };
      const key = row.envelope.messageId ? JSON.stringify([row.envelope.messageId, flow, row.envelope.date,
        row.envelope.subject, addresses(row.envelope.from), addresses(row.envelope.to), addresses(row.envelope.cc)]) : JSON.stringify(location);
      if (!unique.has(key)) unique.set(key, { ...row, direction: flow, locations: [] });
      unique.get(key).locations.push(location);
    }
    const all = [...unique.values()];
    const result = { source: 'imap-local-index', mailbox, peer: input.peer, queriedAt: new Date().toISOString(),
      indexPath: store.path, sync, total: all.length, offset: input.offset,
      nextOffset: input.offset + input.limit < all.length ? input.offset + input.limit : null,
      warnings: [], messages: [], attachmentsRead: false, contentTrust: 'untrusted-email-content',
      range: { since: input.since || null, untilInclusive: input.until || null, basis: 'IMAP internal received date' } };
    for (const item of all.slice(input.offset, input.offset + input.limit)) {
      const message = { evidenceId: `${item.folder}:${item.uidValidity}:${item.uid}`, locations: item.locations,
        messageId: item.envelope.messageId, inReplyTo: item.envelope.inReplyTo, date: item.envelope.date || item.internalDate,
        direction: item.direction, subject: item.envelope.subject, from: addresses(item.envelope.from),
        to: addresses(item.envelope.to), cc: addresses(item.envelope.cc) };
      let read = false;
      for (let attempt = 0; attempt < 2 && !read; attempt++) {
        try {
          if (!bodyClient) { bodyClient = createClient(); await bodyClient.connect(); }
          await bodyClient.mailboxOpen(item.folder, { readOnly: true });
          if (snapshot(bodyClient).uidValidity !== item.uidValidity) throw new QueryError('MESSAGE_CHANGED');
          const metadata = await bodyClient.fetchOne(item.uid, { envelope: true, bodyStructure: true, flags: true }, { uid: true });
          if (!metadata || direction(metadata.envelope, mailbox, input.peer) !== item.direction ||
              (item.envelope.messageId && metadata.envelope.messageId !== item.envelope.messageId)) throw new QueryError('MESSAGE_CHANGED');
          const text = await readText(bodyClient, item.uid, metadata.bodyStructure);
          const after = await bodyClient.fetchOne(item.uid, { flags: true }, { uid: true });
          Object.assign(message, text, { seenUnchanged: after ? metadata.flags.has('\\Seen') === after.flags.has('\\Seen') : null });
          read = true;
        } catch {
          bodyClient?.close(); bodyClient = null;
          store.markDirty(item.folder);
        }
      }
      if (!read) {
        Object.assign(message, { body: '', bodyUnavailable: true, bodyTruncated: false });
        result.warnings.push({ code: 'MESSAGE_READ_FAILED', evidenceId: message.evidenceId });
      }
      result.messages.push(message);
    }
    result.complete = input.offset === 0 && result.nextOffset === null && !result.warnings.length &&
      result.messages.every(message => !message.bodyUnavailable && !message.bodyTruncated);
    return result;
  } finally { bodyClient?.close(); store.release(); }
}

module.exports = { queryLocalMail, synchronize, snapshot, validateUids };
