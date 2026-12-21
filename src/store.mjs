import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class Store {
  constructor(path, encryptionKey) {
    this.key = Buffer.from(encryptionKey, 'base64');
    if (this.key.length !== 32) throw new Error('Set APP_ENCRYPTION_KEY to a base64-encoded 32-byte key');
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;

      CREATE TABLE IF NOT EXISTS credentials (
        scope TEXT PRIMARY KEY,
        encrypted_secret TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cases (
        id TEXT PRIMARY KEY,
        chat_token TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL REFERENCES credentials(scope),
        ndr_id TEXT NOT NULL,
        awb TEXT NOT NULL,
        brand TEXT NOT NULL,
        reason TEXT NOT NULL,
        state TEXT NOT NULL,
        proposed_date TEXT,
        proposed_slot TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(scope, ndr_id)
      );
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY,
        case_id TEXT NOT NULL REFERENCES cases(id),
        actor TEXT NOT NULL,
        text TEXT NOT NULL,
        time TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS address_drafts (
        case_id TEXT PRIMARY KEY REFERENCES cases(id),
        encrypted_draft TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS timeline (
        seq INTEGER PRIMARY KEY,
        case_id TEXT NOT NULL REFERENCES cases(id),
        event TEXT NOT NULL,
        detail TEXT NOT NULL,
        time TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY,
        case_id TEXT NOT NULL REFERENCES cases(id),
        action TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        retry_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_case ON messages(case_id, seq);
      CREATE INDEX IF NOT EXISTS timeline_case ON timeline(case_id, seq);
      CREATE INDEX IF NOT EXISTS operations_pending ON operations(status, retry_at);
    `);
  }

  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  scopeFor(key) {
    return createHmac('sha256', this.key).update(key).digest('hex');
  }

  #seal(value, context) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(context));
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString('base64')).join('.');
  }

  #unseal(value, context) {
    const [iv, tag, secret] = value.split('.').map(part => Buffer.from(part, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(secret), decipher.final()]).toString('utf8');
  }

  putCredential(key) {
    const scope = this.scopeFor(key);
    if (!this.get('SELECT 1 FROM credentials WHERE scope = ?', scope)) {
      this.run('INSERT OR IGNORE INTO credentials VALUES (?, ?)', scope, this.#seal(key, scope));
    }
    return scope;
  }

  credentials(scope) {
    const { encrypted_secret } = this.get('SELECT encrypted_secret FROM credentials WHERE scope = ?', scope);
    return { key: this.#unseal(encrypted_secret, scope), scope };
  }

  case(id) { return this.get('SELECT * FROM cases WHERE id = ?', id); }
  byChatToken(token) { return this.get('SELECT * FROM cases WHERE chat_token = ?', token); }
  byNdr(scope, ndrId) { return this.get('SELECT * FROM cases WHERE scope = ? AND ndr_id = ?', scope, ndrId); }

  createCase(scope, ndr) {
    const id = randomUUID();
    this.run(`INSERT INTO cases
      (id, chat_token, scope, ndr_id, awb, brand, reason, state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'awaiting_details', ?)`,
    id, randomBytes(24).toString('base64url'), scope, ndr.ndr_id, ndr.awb, ndr.brand, ndr.reason_code, new Date().toISOString());
    return this.case(id);
  }

  event(caseId, event, detail) {
    this.run('INSERT INTO timeline (case_id, event, detail, time) VALUES (?, ?, ?, ?)',
      caseId, event, detail, new Date().toISOString());
  }

  message(caseId, actor, text) {
    this.run('INSERT INTO messages (case_id, actor, text, time) VALUES (?, ?, ?, ?)',
      caseId, actor, text, new Date().toISOString());
    this.event(caseId, actor === 'agent' ? 'Agent message' : 'Customer message', text);
  }

  messages(id) {
    return this.all('SELECT actor, text, time FROM messages WHERE case_id = ? ORDER BY seq', id);
  }

  addressDraft(id) {
    const row = this.get('SELECT encrypted_draft FROM address_drafts WHERE case_id = ?', id);
    return row ? JSON.parse(this.#unseal(row.encrypted_draft, `draft:${id}`)) : null;
  }

  saveAddressDraft(id, draft) {
    this.run(`INSERT INTO address_drafts VALUES (?, ?)
      ON CONFLICT(case_id) DO UPDATE SET encrypted_draft = excluded.encrypted_draft`,
    id, this.#seal(JSON.stringify(draft), `draft:${id}`));
  }

  clearAddressDraft(id) {
    this.run('DELETE FROM address_drafts WHERE case_id = ?', id);
  }

  newOperation(caseId, action, payload) {
    const id = randomUUID();
    const now = Date.now();
    const serialized = JSON.stringify(payload);
    const value = action === 'address' ? this.#seal(serialized, `operation:${id}`) : serialized;
    this.run('INSERT INTO operations VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, caseId, action, value, 'pending', now, now);
    return this.get('SELECT * FROM operations WHERE id = ?', id);
  }

  operationBody(operation) {
    return operation.action === 'address'
      ? this.#unseal(operation.payload, `operation:${operation.id}`) : operation.payload;
  }

  pending(id, action) {
    return this.get("SELECT * FROM operations WHERE case_id = ? AND action = ? AND status = 'pending'", id, action);
  }

  dueOperations(oldest) {
    return this.all("SELECT * FROM operations WHERE status = 'pending' AND retry_at <= ? AND created_at > ? ORDER BY retry_at LIMIT 4",
      Date.now(), oldest);
  }

  recentCases() {
    return this.all(`SELECT id, awb, brand, reason, state, created_at, proposed_date, proposed_slot
      FROM cases ORDER BY created_at DESC LIMIT 100`);
  }

  timeline(id) {
    return this.all('SELECT event, detail, time FROM timeline WHERE case_id = ? ORDER BY seq', id);
  }
}
