// Local-only cache. This module is not imported by the production application.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { QueryError, address } = require('./emailCorrespondenceReader');

function addresses(items) {
  return [...new Set((items || []).flatMap(item => item?.group ? addresses(item.group) :
    item?.address ? [String(item.address).trim().toLowerCase()] : []))];
}
function iso(value) {
  const time = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
function direction(envelope, mailbox, peer) {
  if (addresses(envelope?.from).includes(peer)) return 'inbound';
  const recipients = addresses([...(envelope?.to || []), ...(envelope?.cc || []), ...(envelope?.bcc || [])]);
  return addresses(envelope?.from).includes(mailbox) && recipients.includes(peer) ? 'outbound' : null;
}
function normalizeScope(scope) {
  if (!Number.isSafeInteger(scope.ownerUserId) || scope.ownerUserId < 1 ||
      !Number.isSafeInteger(scope.mailboxId) || scope.mailboxId < 1 || !scope.host ||
      !Number.isInteger(Number(scope.port)) || Number(scope.port) < 1 || Number(scope.port) > 65535) {
    throw new QueryError('INVALID_INDEX_SCOPE');
  }
  return { ownerUserId: scope.ownerUserId, mailboxId: scope.mailboxId,
    mailbox: address(scope.mailbox), host: String(scope.host).toLowerCase(), port: Number(scope.port) };
}

class MailAddressIndexStore {
  constructor({ scope, directory } = {}) {
    if (Number(process.versions.node.split('.')[0]) < 24) throw new QueryError('LOCAL_INDEX_REQUIRES_NODE24');
    this.scope = normalizeScope(scope);
    const root = directory || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'),
      'kol-campaign-os', 'mail-address-index');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const encodedScope = JSON.stringify(this.scope);
    this.path = path.join(root, createHash('sha256').update(encodedScope).digest('hex') + '.sqlite');
    const { DatabaseSync } = require('node:sqlite');
    this.db = new DatabaseSync(this.path);
    fs.chmodSync(this.path, 0o600);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (![0, 1].includes(version)) { this.db.close(); throw new QueryError('UNSUPPORTED_INDEX_VERSION'); }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS scope (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER NOT NULL, token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS folders (
        path TEXT PRIMARY KEY, uid_validity TEXT NOT NULL, uid_next INTEGER,
        remote_count INTEGER, complete INTEGER NOT NULL DEFAULT 0, special_use TEXT, updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS messages (
        folder TEXT NOT NULL, uid INTEGER NOT NULL, internal_date TEXT, mail_date TEXT,
        message_id TEXT, in_reply_to TEXT, subject TEXT NOT NULL,
        from_json TEXT NOT NULL, to_json TEXT NOT NULL, cc_json TEXT NOT NULL, bcc_json TEXT NOT NULL,
        PRIMARY KEY(folder,uid), FOREIGN KEY(folder) REFERENCES folders(path) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS addresses (
        folder TEXT NOT NULL, uid INTEGER NOT NULL, role TEXT NOT NULL, address TEXT NOT NULL,
        PRIMARY KEY(folder,uid,role,address),
        FOREIGN KEY(folder,uid) REFERENCES messages(folder,uid) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS address_lookup ON addresses(address,role,folder,uid);
      PRAGMA user_version=1;
    `);
    const saved = this.db.prepare('SELECT value FROM scope WHERE id=1').get();
    if (saved && saved.value !== encodedScope) { this.db.close(); throw new QueryError('INDEX_SCOPE_MISMATCH'); }
    this.db.prepare('INSERT OR IGNORE INTO scope(id,value) VALUES(1,?)').run(encodedScope);
    this.token = null;
  }

  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = action(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  acquire() {
    if (this.token) throw new QueryError('INDEX_BUSY');
    const token = randomUUID();
    this.transaction(() => {
      const previous = this.db.prepare('SELECT pid FROM lease WHERE id=1').get();
      if (previous) {
        let alive = true;
        try { process.kill(previous.pid, 0); } catch (error) { alive = error.code !== 'ESRCH'; }
        if (alive) throw new QueryError('INDEX_BUSY');
      }
      this.db.prepare('INSERT OR REPLACE INTO lease(id,pid,token) VALUES(1,?,?)').run(process.pid, token);
    });
    this.token = token;
  }
  release() {
    if (this.token) this.db.prepare('DELETE FROM lease WHERE id=1 AND token=?').run(this.token);
    this.token = null;
  }
  close() { this.release(); this.db.close(); }
  assertLease() { if (!this.token) throw new QueryError('INDEX_LEASE_REQUIRED'); }
  folder(name) { return this.db.prepare('SELECT * FROM folders WHERE path=?').get(name) || null; }
  folderNames() { return this.db.prepare('SELECT path FROM folders ORDER BY path').all().map(row => row.path); }
  count(folder = null) {
    return (folder === null ? this.db.prepare('SELECT COUNT(*) AS n FROM messages').get() :
      this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE folder=?').get(folder)).n;
  }
  uids(folder) { return this.db.prepare('SELECT uid FROM messages WHERE folder=? ORDER BY uid').all(folder).map(row => row.uid); }

  beginFolder(name, snapshot, specialUse) {
    this.assertLease();
    return this.transaction(() => {
      const old = this.folder(name), reset = !!old && old.uid_validity !== snapshot.uidValidity;
      const resetRemoved = reset ? this.count(name) : 0;
      if (reset) this.db.prepare('DELETE FROM folders WHERE path=?').run(name);
      this.db.prepare(`INSERT INTO folders(path,uid_validity,complete,special_use) VALUES(?,?,0,?)
        ON CONFLICT(path) DO UPDATE SET complete=0,special_use=excluded.special_use`)
        .run(name, snapshot.uidValidity, specialUse || null);
      return { initial: !old, reset, resetRemoved };
    });
  }

  saveBatch(folder, uidValidity, rows) {
    this.assertLease();
    this.transaction(() => {
      if (this.folder(folder)?.uid_validity !== uidValidity) throw new QueryError('INDEX_UIDVALIDITY_CHANGED');
      const put = this.db.prepare(`INSERT OR REPLACE INTO messages
        (folder,uid,internal_date,mail_date,message_id,in_reply_to,subject,from_json,to_json,cc_json,bcc_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
      const add = this.db.prepare('INSERT OR IGNORE INTO addresses(folder,uid,role,address) VALUES(?,?,?,?)');
      for (const row of rows) {
        if (!Number.isSafeInteger(row.uid) || row.uid < 1 || !row.envelope) throw new QueryError('INVALID_IMAP_METADATA');
        const env = row.envelope;
        const roles = Object.fromEntries(['from', 'to', 'cc', 'bcc'].map(role => [role, addresses(env[role])]));
        put.run(folder, row.uid, iso(row.internalDate), iso(env.date), env.messageId || null,
          env.inReplyTo || null, String(env.subject || ''), ...['from', 'to', 'cc', 'bcc'].map(role => JSON.stringify(roles[role])));
        for (const [role, entries] of Object.entries(roles)) for (const email of entries) add.run(folder, row.uid, role, email);
      }
    });
  }

  prune(folder, liveUids) {
    this.assertLease();
    return this.transaction(() => {
      const live = new Set(liveUids), remove = this.db.prepare('DELETE FROM messages WHERE folder=? AND uid=?');
      let removed = 0;
      for (const uid of this.uids(folder)) if (!live.has(uid)) removed += Number(remove.run(folder, uid).changes);
      return removed;
    });
  }
  removeFolder(folder) {
    this.assertLease();
    const count = this.count(folder);
    this.db.prepare('DELETE FROM folders WHERE path=?').run(folder);
    return count;
  }
  markDirty(folder) {
    this.assertLease();
    this.db.prepare('UPDATE folders SET complete=0 WHERE path=?').run(folder);
  }
  finishFolder(folder, snapshot) {
    this.assertLease();
    if (this.count(folder) !== snapshot.count) throw new QueryError('INDEX_COUNT_MISMATCH');
    this.db.prepare(`UPDATE folders SET uid_next=?,remote_count=?,complete=1,updated_at=?
      WHERE path=? AND uid_validity=?`).run(snapshot.uidNext, snapshot.count, new Date().toISOString(), folder, snapshot.uidValidity);
  }

  lookup(request) {
    const params = [request.peer, request.peer, this.scope.mailbox];
    let dates = '';
    if (request.since) { dates += ' AND m.internal_date >= ?'; params.push(request.since + 'T00:00:00.000Z'); }
    if (request.until) {
      dates += ' AND m.internal_date < ?';
      params.push(new Date(Date.parse(request.until + 'T00:00:00Z') + 86400000).toISOString());
    }
    return this.db.prepare(`SELECT m.*,f.uid_validity
      FROM (SELECT DISTINCT folder,uid FROM addresses WHERE address=?) hit
      JOIN messages m ON m.folder=hit.folder AND m.uid=hit.uid JOIN folders f ON f.path=m.folder
      WHERE (EXISTS(SELECT 1 FROM addresses a WHERE a.folder=m.folder AND a.uid=m.uid AND a.role='from' AND a.address=?)
        OR EXISTS(SELECT 1 FROM addresses a WHERE a.folder=m.folder AND a.uid=m.uid AND a.role='from' AND a.address=?))
      ${dates} ORDER BY COALESCE(m.mail_date,m.internal_date),m.folder,m.uid LIMIT 5001`).all(...params)
      .map(row => ({ folder: row.folder, uid: row.uid, uidValidity: row.uid_validity, internalDate: row.internal_date,
        envelope: { messageId: row.message_id, inReplyTo: row.in_reply_to, subject: row.subject, date: row.mail_date,
          ...Object.fromEntries(['from', 'to', 'cc', 'bcc'].map(role => [role, JSON.parse(row[role + '_json']).map(email => ({ address: email }))])) } }));
  }
}

module.exports = { MailAddressIndexStore, addresses, direction, iso, normalizeScope };
