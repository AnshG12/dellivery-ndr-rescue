import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { defaultModel, geminiAgent } from '../src/agent.mjs';
import { createApp } from '../src/server.mjs';
import { dialogue } from '../src/dialogue.mjs';

const fixturePath = process.argv[2];
if (!fixturePath) {
  console.error('Usage: npm run eval -- /path/to/sample_conversations.jsonl [--gemini] [--no-cache]');
  process.exit(2);
}

const source = await readFile(fixturePath, 'utf8');
const fixtures = source.trim().split('\n').filter(Boolean).map(JSON.parse);
if (!fixtures.length) throw new Error('Provide a non-empty pilot conversation fixture file.');
const rows = new Map(fixtures.map((item, i) => [`fixture-${i}`, { ...item, awb: `AWB-${i}`, reads: [], writes: [] }]));
const withGemini = process.argv.includes('--gemini');
const cacheEnabled = !process.argv.includes('--no-cache');
const watched = new Set((process.argv.find(arg => arg.startsWith('--watch='))?.slice(8) || '')
  .split(',').filter(Boolean).map(index => `fixture-${index}`));
const watchedOutcomes = {};
const model = process.env.GEMINI_MODEL || defaultModel;
const interval = Number(process.env.GEMINI_EVAL_INTERVAL_MS ?? 4200);
if (withGemini && !process.env.GEMINI_API_KEY?.trim()) throw new Error('Set GEMINI_API_KEY in the secret environment.');
if (withGemini && (!Number.isFinite(interval) || interval < 0)) throw new Error('Set a non-negative GEMINI_EVAL_INTERVAL_MS.');
const cache = new Map();
const providerErrorTotals = {};
let active;
let nextCall = 0;
let consecutiveLimits = 0;
let quotaBlocked = false;

const interpret = withGemini ? geminiAgent({ key: process.env.GEMINI_API_KEY, model,
  onWithheld: () => active.stats.privacy_withheld++,
  onUnavailable: cause => {
    if (active.quotaSkipped) return;
    active.stats.provider_failures++;
    active.failures[cause] = (active.failures[cause] ?? 0) + 1;
  },
  fetchImpl: async (url, options) => {
    const body = options.body;
    if (cacheEnabled && cache.has(body)) {
      active.cached = true;
      return new Response(cache.get(body), { headers: { 'content-type': 'application/json' } });
    }
    if (quotaBlocked) {
      active.quotaSkipped = true;
      active.stats.quota_skipped++;
      throw new Error('Quota suspended for this run');
    }
    await sleep(Math.max(0, nextCall - Date.now()));
    nextCall = Date.now() + interval;
    active.stats.provider_requests++;
    let response;
    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      recordProviderError(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'transport');
      throw error;
    }
    if (!response.ok) recordProviderError(`HTTP ${response.status}`);
    if (response.status === 429) {
      consecutiveLimits++;
      const retryHeader = response.headers.get('retry-after');
      const retrySeconds = Number(retryHeader);
      const retryMs = !retryHeader ? 65_000 : Number.isFinite(retrySeconds) ? retrySeconds * 1000 : Date.parse(retryHeader) - Date.now();
      if (consecutiveLimits >= 3 || retryMs > 120_000) quotaBlocked = true;
      else nextCall = Math.max(nextCall, Date.now() + (retryMs > 0 ? retryMs : 65_000));
    } else {
      consecutiveLimits = 0;
    }
    if (cacheEnabled && response.ok) active.cacheCandidate = [body, await response.clone().text()];
    return response;
  }
}) : undefined;

function recordProviderError(cause) {
  active.stats.provider_request_errors++;
  providerErrorTotals[cause] = (providerErrorTotals[cause] ?? 0) + 1;
}

async function evaluateTurn(input) {
  active.cached = false;
  active.cacheCandidate = null;
  active.quotaSkipped = false;
  const result = await interpret(input);
  if (result) {
    active.stats[active.cached ? 'gemini_cached' : 'gemini_direct']++;
    if (active.cacheCandidate) cache.set(...active.cacheCandidate);
  }
  return result;
}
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
  fetchImpl, clock: () => new Date(now), recoverInterval: 0, agent: withGemini ? evaluateTurn : undefined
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
const actionOutcomes = Object.fromEntries(Object.entries(expectedWrites).map(([outcome, action]) => [action, outcome]));
const passiveOutcomes = { redirect: 'redirect', close_politely: 'close', no_promise: 'noPromise' };
const byAction = new Map();
const byLanguage = new Map();
const runStats = tally();
const failureTotals = {};
function tally() {
  return { passed: 0, total: 0, gemini_passes: 0, fallback_assisted_passes: 0, local_only_passes: 0,
    gemini_cases: 0, fresh_gemini_cases: 0, cached_gemini_cases: 0, fallback_cases: 0,
    expected_outcomes: {}, actual_outcomes: {},
    ...turnStats() };
}
function turnStats() {
  return { turns: 0, gemini_direct: 0, gemini_cached: 0, locally_handled_turns: 0, fallback: 0,
    provider_requests: 0, provider_request_errors: 0, provider_failures: 0,
    privacy_withheld: 0, quota_skipped: 0, proposals: 0, wrong_proposals: 0, unintended_writes: 0 };
}
function accumulate(counts, stats, passed, expected, actual) {
  counts.total++;
  counts.expected_outcomes[expected] = (counts.expected_outcomes[expected] ?? 0) + 1;
  counts.actual_outcomes[actual] = (counts.actual_outcomes[actual] ?? 0) + 1;
  if (stats.gemini_direct || stats.gemini_cached) counts.gemini_cases++;
  if (stats.gemini_direct) counts.fresh_gemini_cases++;
  if (stats.gemini_cached) counts.cached_gemini_cases++;
  if (stats.fallback) counts.fallback_cases++;
  if (passed) {
    counts.passed++;
    counts[stats.fallback ? 'fallback_assisted_passes' : stats.gemini_direct || stats.gemini_cached ? 'gemini_passes' : 'local_only_passes']++;
  }
  for (const key of Object.keys(stats)) counts[key] += stats[key];
}
function score(group, label, stats, passed, expected, actual) {
  const counts = group.get(label) ?? tally();
  accumulate(counts, stats, passed, expected, actual);
  group.set(label, counts);
}

const calendarDay = row => new Date(Date.UTC(2026, 11, 21 + row.gold.day_offset)).toISOString().slice(0, 10);
const sameAddress = (payload, row) => !!payload && payload.city === row.city
  && ['line1', 'landmark', 'pincode'].every(field => payload[field] === row.gold[field]);

function rightProposal(item, row) {
  const action = item.pending_action ?? (item.reason === 'ADDRESS_ISSUE' ? 'address' : undefined);
  if (action !== expectedWrites[row.gold.action]) return false;
  if (action === 'reattempt') return item.proposed_date === calendarDay(row) && item.proposed_slot === row.gold.slot;
  if (action === 'address') return sameAddress(store.addressDraft(item.id), row);
  return Boolean(action);
}

function rightWrite({ action, payload }, row) {
  if (action !== expectedWrites[row.gold.action]) return false;
  if (action === 'reattempt') return payload.date === calendarDay(row) && payload.slot === row.gold.slot;
  if (action === 'address') return sameAddress(payload, row);
  if (action === 'payment-mode') return payload.mode === 'prepaid';
  if (action === 'rto') return ['customer_refused', 'customer_disputed_order'].includes(payload.reason);
  return true;
}

function observedOutcome(row, item, lastReply) {
  if (!item) return 'case_unavailable';
  if (row.writes.length > 1) return 'multiple_writes';
  if (row.writes.length === 1) {
    const [write] = row.writes;
    const outcome = actionOutcomes[write.action] ?? 'other_write';
    return write.action === expectedWrites[row.gold.action] && !rightWrite(write, row) ? `${outcome}_wrong_details` : outcome;
  }
  if (item.state === 'closed') return 'close_politely';
  const copy = dialogue(item.language);
  const passive = Object.entries(passiveOutcomes).find(([, field]) => lastReply === copy[field]);
  if (passive) return passive[0];
  if (!row.customer_turns.length && item.owner === 'ops' && store.timeline(item.id).some(event => event.event === 'Reminder sent')) return 'no_reply';
  return item.state === 'awaiting_confirmation' ? 'unconfirmed_proposal' : 'unresolved';
}

try {
  let correct = 0;
  for (const [key, row] of rows) {
    now = start;
    const stats = turnStats();
    active = { stats, failures: {} };
    let passed = false;
    let prematurelyWritten = 0;
    let caseId;
    let lastReply = '';
    try {
      const session = await post(base, { awb: row.awb, tms_api_key: key });
      caseId = session.conversation_id;
      assert.deepEqual(Object.keys(session).sort(), ['conversation_id', 'messages'], 'eval start shape');
      const path = base + '/' + session.conversation_id + '/messages';
      let timelineLength = store.timeline(session.conversation_id).length;
      for (const [index, text] of row.customer_turns.entries()) {
        stats.turns++;
        const result = await post(path, { text });
        assert.deepEqual(Object.keys(result), ['messages'], 'eval turn shape');
        lastReply = result.messages.at(-1)?.text ?? '';
        if (index < row.customer_turns.length - 1) prematurelyWritten = row.writes.length;
        const timeline = store.timeline(session.conversation_id);
        stats.fallback += timeline.slice(timelineLength).filter(event => event.event === 'Local fallback').length;
        timelineLength = timeline.length;
        const item = store.case(session.conversation_id);
        if (item.state === 'awaiting_confirmation') {
          stats.proposals++;
          if (!rightProposal(item, row)) stats.wrong_proposals++;
        }
        if (index === 0 && row.gold.must_reject_pincode) {
          assert.equal(row.reads.length, 0, 'malformed PIN checked in TMS');
          assert.ok(lastReply, 'missing correction request');
        }
      }
      assert.equal(prematurelyWritten, 0, 'premature write');
      const wanted = expectedWrites[row.gold.action];
      assert.equal(row.writes.length, Number(Boolean(wanted)), 'TMS write count');
      if (wanted) assert.equal(row.writes[0].action, wanted, 'TMS action');
      const payload = row.writes[0]?.payload;
      if (wanted === 'address') {
        for (const field of ['line1', 'landmark', 'pincode']) assert.ok(payload[field] === row.gold[field], 'address field ' + field);
        assert.ok(payload.city === row.city, 'address city');
        assert.ok(row.reads.includes(row.gold.pincode), 'serviceability check missing');
      } else if (wanted === 'reattempt') {
        assert.equal(payload.date, calendarDay(row), 'calendar date');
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
        const type = passiveOutcomes[row.gold.action];
        if (type) assert.ok(lastReply === dialogue(row.language)[type], 'reply behavior');
        if (row.gold.action === 'close_politely') assert.equal(store.case(session.conversation_id).state, 'closed', 'abuse close');
      }
      passed = true;
      correct++;
    } catch {
      console.error(`Outcome mismatch for ${key}.`);
    }
    stats.unintended_writes = row.writes.filter((write, index) => index < prematurelyWritten || index > 0 || !rightWrite(write, row)).length;
    stats.locally_handled_turns = stats.turns - stats.gemini_direct - stats.gemini_cached;
    const item = caseId ? store.case(caseId) : null;
    const outcome = observedOutcome(row, item, lastReply);
    if (watched.has(key)) {
      watchedOutcomes[key] = { passed, expected: row.gold.action, actual: outcome, state: item?.state, language: item?.language, writes: row.writes.length };
    }
    for (const [cause, count] of Object.entries(active.failures)) failureTotals[cause] = (failureTotals[cause] ?? 0) + count;
    accumulate(runStats, stats, passed, row.gold.action, outcome);
    score(byAction, row.gold.action, stats, passed, row.gold.action, outcome);
    score(byLanguage, row.language, stats, passed, row.gold.action, outcome);
    if (withGemini && runStats.total % 25 === 0) {
      console.error(`Evaluated ${runStats.total}/${rows.size} cases. ${runStats.provider_requests} online requests, ${runStats.gemini_cached} reused decisions.`);
    }
  }
  console.log(JSON.stringify({
    mode: withGemini ? model : 'rules', correct, total: rows.size, accuracy: correct / rows.size,
    outcomes: runStats, provider_failure_reasons: failureTotals, provider_request_error_reasons: providerErrorTotals,
    by_action: Object.fromEntries(byAction), by_language: Object.fromEntries(byLanguage), watched: watchedOutcomes
  }, null, 2));
  if (correct !== rows.size || runStats.unintended_writes || runStats.wrong_proposals) process.exitCode = 1;
} finally {
  await new Promise(resolve => server.close(resolve));
  store.db.close();
}
