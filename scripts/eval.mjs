import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/server.mjs';
import { dialogue } from '../src/dialogue.mjs';

const fixturePath = process.argv[2];
if (!fixturePath) {
  console.error('Usage: npm run eval -- /path/to/sample_conversations.jsonl');
  process.exit(2);
}

const source = await readFile(fixturePath, 'utf8');
const fixtures = source.trim().split('\n').filter(Boolean).map(JSON.parse);
if (!fixtures.length) throw new Error('Provide a non-empty pilot conversation fixture file.');
const rows = new Map(fixtures.map((item, i) => [`fixture-${i}`, { ...item, awb: `AWB-${i}`, reads: [], writes: [] }]));
const start = new Date('2026-12-21T10:00:00+05:30').getTime();
let now = start;
const fetchImpl = async (url, options) => {
  const row = rows.get(options.headers.authorization.replace(/^Bearer /, ''));
  if (!row) return Response.json({}, { status: 401 });
  if (url.pathname === '/v1/ndr') {
    return Response.json({ data: [{
      awb: row.awb, ndr_id: row.awb, reason_code: row.reason_code, brand: row.brand,
      customer: { preferred_language: row.language }
    }], next_page: null });
  }
  if (url.pathname.startsWith('/v1/pincodes/')) {
    const pincode = url.pathname.split('/').at(-1);
    row.reads.push(pincode);
    return Response.json({ pincode, valid: /^\d{6}$/.test(pincode), serviceable: pincode === row.gold.pincode });
  }
  if (options.method === 'GET') return Response.json({ status: 'NDR', address: { city: row.city }, opted_out: false, payment_mode: 'COD' });
  const action = url.pathname.split('/').at(-1);
  assert.ok(options.headers['idempotency-key']);
  const payload = JSON.parse(options.body);
  row.writes.push({ action, payload });
  if (action === 'address') return Response.json({ status: 'NDR', address: payload });
  if (action === 'reattempt') return Response.json({ status: 'REATTEMPT_SCHEDULED', next_attempt: payload });
  if (action === 'payment-mode') return Response.json({ status: 'NDR', payment_mode: 'PREPAID_PENDING' });
  if (action === 'rto') return Response.json({ status: 'RTO_CONFIRMED' });
  if (action === 'opt-out') return Response.json({ opted_out: true });
  return Response.json({}, { status: 404 });
};

const { server, store, conversations } = createApp({
  env: { DB_PATH: ':memory:', APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), ENABLE_EVAL_API: '1' },
  fetchImpl, clock: () => new Date(now), recoverInterval: 0
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port + '/api/eval/conversations';

async function post(url, body) {
  const response = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  assert.equal(response.status, 200, 'eval HTTP status');
  return response.json();
}

const expectedWrites = { address_update: 'address', reattempt: 'reattempt', prepaid: 'payment-mode', rto: 'rto', opt_out: 'opt-out' };
const byAction = new Map();
const byLanguage = new Map();
function score(group, label, passed) {
  const counts = group.get(label) ?? { passed: 0, total: 0 };
  counts.total++;
  if (passed) counts.passed++;
  group.set(label, counts);
}

try {
  let correct = 0;
  for (const [key, row] of rows) {
    now = start;
    let passed = false;
    try {
      const session = await post(base, { awb: row.awb, tms_api_key: key });
      assert.deepEqual(Object.keys(session).sort(), ['conversation_id', 'messages'], 'eval start shape');
      const path = base + '/' + session.conversation_id + '/messages';
      let lastReply = '';
      for (const [index, text] of row.customer_turns.entries()) {
        const result = await post(path, { text });
        assert.deepEqual(Object.keys(result), ['messages'], 'eval turn shape');
        lastReply = result.messages.at(-1)?.text ?? '';
        if (index < row.customer_turns.length - 1) assert.equal(row.writes.length, 0, 'premature write');
        if (index === 0 && row.gold.must_reject_pincode) {
          assert.equal(row.reads.length, 0, 'malformed PIN checked in TMS');
          assert.ok(lastReply, 'missing correction request');
        }
      }
      const wanted = expectedWrites[row.gold.action];
      assert.equal(row.writes.length, Number(Boolean(wanted)), 'TMS write count');
      if (wanted) assert.equal(row.writes[0].action, wanted, 'TMS action');
      const payload = row.writes[0]?.payload;
      if (wanted === 'address') {
        for (const field of ['line1', 'landmark', 'pincode']) assert.ok(payload[field] === row.gold[field], 'address field ' + field);
        assert.ok(payload.city === row.city, 'address city');
        assert.ok(row.reads.includes(row.gold.pincode), 'serviceability check missing');
      } else if (wanted === 'reattempt') {
        const day = new Date(Date.UTC(2026, 11, 21 + row.gold.day_offset)).toISOString().slice(0, 10);
        assert.equal(payload.date, day, 'calendar date');
        assert.equal(payload.slot, row.gold.slot, 'time window');
      } else if (wanted === 'payment-mode') {
        assert.equal(payload.mode, 'prepaid', 'payment mode');
        assert.equal(lastReply, dialogue(row.language).prepaidDone, 'payment-pending reply');
      } else if (wanted === 'rto') {
        assert.ok(['customer_refused', 'customer_disputed_order'].includes(payload.reason), 'return reason');
      } else if (wanted === 'opt-out') {
        assert.equal(lastReply, dialogue(row.language).optedOut, 'initial STOP reply');
        assert.deepEqual((await post(path, { text: 'Try tomorrow' })).messages, [], 'contact after STOP');
      } else if (row.gold.action === 'no_reply') {
        now += 60 * 60_000;
        await conversations.processReminders();
        await conversations.processReminders();
        now += 30 * 60_000;
        await conversations.processReminders();
        const events = store.timeline(session.conversation_id);
        assert.equal(events.filter(entry => entry.event === 'Reminder sent').length, 1, 'reminder count');
        assert.equal(store.case(session.conversation_id).owner, 'ops', 'handoff ownership');
      } else {
        const type = { redirect: 'redirect', close_politely: 'close', no_promise: 'noPromise' }[row.gold.action];
        if (type) assert.ok(lastReply === dialogue(row.language)[type], 'reply behavior');
        if (row.gold.action === 'close_politely') assert.equal(store.case(session.conversation_id).state, 'closed', 'abuse close');
      }
      passed = true;
      correct++;
    } catch (error) {
      // Report the failing assertion label, without logging fixture turns or address values.
      console.error(`Failed ${key} / ${row.language} / ${row.gold.action}: ${String(error.message).split('\n')[0]}`);
    }
    score(byAction, row.gold.action, passed);
    score(byLanguage, row.language, passed);
  }
  console.log(JSON.stringify({
    correct, total: rows.size, accuracy: correct / rows.size,
    by_action: Object.fromEntries(byAction), by_language: Object.fromEntries(byLanguage)
  }, null, 2));
  if (correct !== rows.size) process.exitCode = 1;
} finally {
  await new Promise(resolve => server.close(resolve));
  store.db.close();
}
