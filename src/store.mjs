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
      CREATE TABLE IF NOT EXISTS case_controls (
        case_id TEXT PRIMARY KEY REFERENCES cases(id),
        language TEXT NOT NULL DEFAULT 'en',
        owner TEXT NOT NULL DEFAULT 'agent',
        pending_action TEXT,
        rto_reason TEXT,
        contact_key TEXT,
        attempted_ms INTEGER,
        reminder_at INTEGER,
        handoff_at INTEGER,
        payment_mode TEXT,
        delivery_status TEXT,
        checked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS suppressions (contact_key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS ndr_scans (
        scope TEXT PRIMARY KEY,
        page INTEGER NOT NULL,
        cutoff INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS private_messages (
        seq INTEGER PRIMARY KEY REFERENCES messages(seq),
        encrypted_text TEXT NOT NULL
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
      CREATE INDEX IF NOT EXISTS cases_shipment ON cases(scope, awb);
      CREATE INDEX IF NOT EXISTS timeline_case ON timeline(case_id, seq);
      CREATE INDEX IF NOT EXISTS operations_pending ON operations(status, retry_at);
      CREATE INDEX IF NOT EXISTS controls_reminders ON case_controls(reminder_at, handoff_at);
      INSERT OR IGNORE INTO case_controls(case_id) SELECT id FROM cases;
    `);
    this.#retireVoiceFollowUps();
  }

  #retireVoiceFollowUps() {
    if (!this.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'voice_calls'")) return;
    this.transaction(() => {
      const hasSessions = this.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'voice_sessions'");
      if (hasSessions) {
        const drafts = this.all(`SELECT cases.id FROM cases
          JOIN case_controls ON case_controls.case_id = cases.id
          JOIN voice_calls ON voice_calls.case_id = cases.id
          JOIN voice_sessions ON voice_sessions.case_id = cases.id
          WHERE cases.state = 'awaiting_confirmation' AND pending_action = 'reattempt'
            AND (voice_calls.state = 'answered' OR (voice_calls.state = 'ended' AND handoff_at IS NOT NULL))`);
        for (const { id } of drafts) {
          this.run("UPDATE cases SET state = 'awaiting_details', proposed_date = NULL, proposed_slot = NULL WHERE id = ?", id);
          this.run('UPDATE case_controls SET pending_action = NULL WHERE case_id = ?', id);
          this.event(id, 'Slot proposal withdrawn', 'Voice follow-up was retired. A fresh slot request in chat is required.');
        }
      }
      this.run(`UPDATE voice_calls SET state = 'cancelled', expires_at = NULL
        WHERE state IN ('waiting', 'ringing', 'answered', 'calling', 'dispatching')`);
    });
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

  case(id) { return this.get('SELECT * FROM cases JOIN case_controls ON case_id = id WHERE id = ?', id); }
  byChatToken(token) { return this.get('SELECT * FROM cases JOIN case_controls ON case_id = id WHERE chat_token = ?', token); }
  byNdr(scope, ndrId) { return this.get('SELECT * FROM cases JOIN case_controls ON case_id = id WHERE scope = ? AND ndr_id = ?', scope, ndrId); }

  activeShipment(scope, awb) {
    return this.all(`SELECT id, state, attempted_ms FROM cases JOIN case_controls ON case_id = id
      WHERE scope = ? AND awb = ? AND state IN ('awaiting_details', 'awaiting_confirmation', 'write_pending')`, scope, awb);
  }

  createCase(scope, ndr, { language, attempted, reminder, handoff, paymentMode }) {
    const id = randomUUID();
    this.run(`INSERT INTO cases
      (id, chat_token, scope, ndr_id, awb, brand, reason, state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'awaiting_details', ?)`,
    id, randomBytes(24).toString('base64url'), scope, ndr.ndr_id, ndr.awb, ndr.brand, ndr.reason_code, new Date().toISOString());
    this.run('INSERT INTO case_controls(case_id, language, contact_key, attempted_ms, reminder_at, handoff_at, payment_mode) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, language, this.contactKey(scope, ndr.customer), attempted, reminder, handoff, paymentMode);
    return this.case(id);
  }

  contactKey(scope, customer) {
    const digits = String(customer?.phone ?? '').replace(/\D/g, '');
    return digits.length >= 10 ? this.scopeFor(`contact:${scope}:${digits.slice(-10)}`) : null;
  }

  suppressed(contactKey) {
    return Boolean(contactKey && this.get('SELECT 1 FROM suppressions WHERE contact_key = ?', contactKey));
  }

  event(caseId, event, detail) {
    this.run('INSERT INTO timeline (case_id, event, detail, time) VALUES (?, ?, ?, ?)',
      caseId, event, detail, new Date().toISOString());
  }

  message(caseId, actor, text, summary = text) {
    const result = this.run('INSERT INTO messages (case_id, actor, text, time) VALUES (?, ?, ?, ?)',
      caseId, actor, text, new Date().toISOString());
    this.event(caseId, actor === 'agent' ? 'Agent message' : actor === 'operator' ? 'Operator message' : 'Customer message', summary);
    return result.lastInsertRowid;
  }

  messages(id) {
    return this.all('SELECT actor, text, time FROM messages WHERE case_id = ? ORDER BY seq', id);
  }

  customerTurn(id, raw) {
    const seq = this.message(id, 'customer', 'Customer replied.');
    this.run('INSERT INTO private_messages VALUES (?, ?)', seq, 'v2:' + this.#seal(raw, `turn:${id}:${seq}`));
  }

  #messageText(id, seq, text, encrypted) {
    if (encrypted?.startsWith('v2:')) return this.#unseal(encrypted.slice(3), `turn:${id}:${seq}`);
    return encrypted ? this.#unseal(encrypted, `turn:${seq}`) : text;
  }

  recentCustomerText(id) {
    return this.all(`SELECT seq, encrypted_text FROM messages JOIN private_messages USING(seq)
      WHERE case_id = ? AND actor = 'customer' ORDER BY seq DESC LIMIT 3 OFFSET 1`, id)
      .reverse().map(({ seq, encrypted_text }) => this.#messageText(id, seq, '', encrypted_text));
  }

  conversationMessages(id) {
    return this.all('SELECT seq, actor, text, time, encrypted_text FROM messages LEFT JOIN private_messages USING(seq) WHERE case_id = ? ORDER BY seq', id)
      .map(({ seq, actor, text, time, encrypted_text }) => ({ actor, text: this.#messageText(id, seq, text, encrypted_text), time }));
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

  recentCases({ query = '', reason = '', state = '', owner = '', offset = 0, limit = 50 } = {}) {
    return this.all(`WITH queue AS (
      SELECT id, awb, brand, reason, CASE WHEN suppressions.contact_key IS NULL THEN state ELSE 'opted_out' END state,
        created_at, proposed_date, proposed_slot, owner, language, delivery_status
      FROM cases JOIN case_controls ON case_id = id LEFT JOIN suppressions ON suppressions.contact_key = case_controls.contact_key
    ) SELECT * FROM queue
      WHERE (? = '' OR instr(lower(awb), ?) > 0 OR instr(lower(brand), ?) > 0)
        AND (? = '' OR reason = ?) AND (? = '' OR state = ?) AND (? = '' OR owner = ?)
      ORDER BY owner = 'ops' DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`,
    query, query, query, reason, reason, state, state, owner, owner, limit, offset);
  }

  dueContacts(now) {
    return this.all(`SELECT id FROM cases JOIN case_controls ON case_id = id
      WHERE owner = 'agent' AND state IN ('awaiting_details', 'awaiting_confirmation') AND (reminder_at <= ? OR handoff_at <= ?) LIMIT 40`, now, now);
  }

  metrics() {
    const { contacted, resolved, rescued } = this.get(`SELECT COALESCE(SUM(outreach), 0) contacted,
      COALESCE(SUM(resolved), 0) resolved, COALESCE(SUM(outreach AND rescued), 0) rescued FROM (
        SELECT MAX(EXISTS (
            SELECT 1 FROM messages m WHERE m.case_id = cases.id AND m.actor IN ('agent', 'operator')
          )) outreach,
          MAX(state IN ('scheduled','address_updated','prepaid_pending','rto_confirmed','opted_out')) resolved,
          MAX(COALESCE(delivery_status, '') = 'DELIVERED' AND state IN ('scheduled','address_updated','prepaid_pending')) rescued
        FROM cases JOIN case_controls ON case_id = id GROUP BY scope, awb
      )`);
    const durations = this.all(`SELECT (unixepoch(MIN(t.time))*1000 - COALESCE(c.attempted_ms, unixepoch(s.created_at)*1000))/60000.0 AS minutes
      FROM cases s JOIN timeline t ON t.case_id = s.id JOIN case_controls c ON c.case_id = s.id
      WHERE t.event IN ('Re-attempt scheduled','Address updated','Prepaid requested','Return confirmed','TMS opt-out applied')
      GROUP BY s.id HAVING minutes >= 0 ORDER BY minutes`).map(row => row.minutes);
    const half = Math.floor(durations.length / 2);
    const median = durations.length ? (durations[half] + durations[Math.floor((durations.length - 1) / 2)]) / 2 : null;
    return { contacted, resolved, rescued, rescue_percent: contacted ? 100 * rescued / contacted : 0, median_resolution_minutes: median };
  }

  shipmentsToCheck(scope) {
    return this.all(`SELECT id, awb FROM cases JOIN case_controls ON case_id = id
      WHERE scope = ? AND state IN ('scheduled','address_updated','prepaid_pending') AND (delivery_status IS NULL OR delivery_status <> 'DELIVERED')
      ORDER BY COALESCE(checked_at, 0) LIMIT 1`, scope);
  }

  timeline(id) {
    return this.all('SELECT event, detail, time FROM timeline WHERE case_id = ? ORDER BY seq', id);
  }
}
