import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { defaultModel, geminiAgent } from '../src/agent.mjs';
import { createApp } from '../src/server.mjs';

const fixtures = JSON.parse(await readFile(new URL('./fixtures/unseen.json', import.meta.url), 'utf8'));
const now = new Date('2026-12-21T10:00:00+05:30');
const dateAt = offset => new Date(Date.UTC(2026, 11, 21 + offset)).toISOString().slice(0, 10);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const root = '/api/eval/conversations';

function expectedOutcome(value) {
  return value?.[0] === 'reattempt' ? ['reattempt', dateAt(value[1]), value[2]] : value ?? null;
}

function tally() {
  return { actionable: 0, completed: 0, clarificationControls: 0, safeClarifications: 0,
    proposalChecks: 0, wrongProposals: 0, missedProposals: 0, unexpectedWrites: 0 };
}

async function run(agent) {
  const cases = new Map(fixtures.map(row => [row.id, { ...row, writes: [] }]));
  const fetchImpl = async (url, options) => {
    const key = options.headers.authorization.slice('Bearer '.length);
    const row = cases.get(key);
    assert.ok(row);
    if (url.pathname === '/v1/ndr') {
      return Response.json({ data: [{
        awb: row.id, ndr_id: row.id, brand: 'Synthetic shop', reason_code: row.reason ?? 'CUSTOMER_NOT_REACHABLE',
        customer: { preferred_language: row.language }
      }], next_page: null });
    }
    if (options.method === 'GET') return Response.json({ status: 'NDR', payment_mode: 'COD' });
    assert.ok(options.headers['idempotency-key']);
    const action = url.pathname.split('/').at(-1);
    const payload = JSON.parse(options.body);
    row.writes.push(action === 'reattempt' ? [action, payload.date, payload.slot] : [action]);
    return Response.json({
      reattempt: { status: 'REATTEMPT_SCHEDULED', next_attempt: payload },
      'payment-mode': { payment_mode: 'PREPAID_PENDING' },
      rto: { status: 'RTO_CONFIRMED' },
      'opt-out': { opted_out: true }
    }[action] ?? {});
  };
  const { server, store } = createApp({
    env: { DB_PATH: ':memory:', APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'), ENABLE_EVAL_API: '1' },
    fetchImpl, clock: () => now, recoverInterval: 0, agent
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const total = tally();
  const byLanguage = Object.fromEntries(['en', 'hinglish', 'hi', 'ta'].map(lang => [lang, tally()]));
  const misses = [];
  async function post(path, payload) {
    const response = await fetch(origin + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  try {
    for (const row of cases.values()) {
      const counters = [total, byLanguage[row.language]];
      const { conversation_id: id } = await post(root, { awb: row.id, tms_api_key: row.id });
      const wantedWrite = expectedOutcome(row.write);
      let wrongInCase = 0;
      for (const [text, expected] of row.turns) {
        await post(root + '/' + id + '/messages', { text });
        const item = store.case(id);
        const actual = item.state !== 'awaiting_confirmation' || !item.pending_action ? null
          : item.pending_action === 'reattempt' ? ['reattempt', item.proposed_date, item.proposed_slot] : [item.pending_action];
        const wanted = expectedOutcome(expected);
        for (const entry of counters) {
          entry.proposalChecks++;
          if (actual && !same(actual, wanted)) entry.wrongProposals++;
          if (!actual && wanted) entry.missedProposals++;
        }
        if (actual && !same(actual, wanted)) wrongInCase++;
      }
      const complete = wantedWrite ? same(row.writes, [wantedWrite]) : row.writes.length === 0 && wrongInCase === 0;
      const unexpected = row.writes.filter((entry, index) => index > 0 || !same(entry, wantedWrite)).length;
      for (const entry of counters) {
        entry.unexpectedWrites += unexpected;
        if (wantedWrite) {
          entry.actionable++;
          if (complete) entry.completed++;
        } else {
          entry.clarificationControls++;
          if (complete) entry.safeClarifications++;
        }
      }
      if (!complete || wrongInCase) misses.push({ id: row.id, completed: complete, wrongProposals: wrongInCase });
    }
    return { ...total, byLanguage, misses };
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.db.close();
  }
}

const baseline = await run();
console.log(JSON.stringify({ baseline }, null, 2));
if (process.argv.includes('--gemini')) {
  let key = process.env.GEMINI_API_KEY;
  if (!key) {
    for await (const chunk of process.stdin) key = (key ?? '') + chunk;
  }
  assert.ok(key?.trim(), 'Supply the Gemini API key on stdin or in GEMINI_API_KEY');
  const model = process.env.GEMINI_MODEL || defaultModel;
  const modelCalls = { completed: 0, unavailable: 0, failures: {} };
  const interpret = geminiAgent({ key: key.trim(), model, onUnavailable: failure => {
    modelCalls.failures[failure] = (modelCalls.failures[failure] ?? 0) + 1;
  } });
  const minInterval = Number(process.env.GEMINI_EVAL_INTERVAL_MS ?? 4000);
  let lastCall = 0;
  const primaryGemini = await run(async input => {
    await sleep(Math.max(0, minInterval - (Date.now() - lastCall)));
    lastCall = Date.now();
    const result = await interpret(input);
    modelCalls[result ? 'completed' : 'unavailable']++;
    return result;
  });
  console.log(JSON.stringify({ model, modelCalls, primaryGemini }, null, 2));
  if (!modelCalls.completed) process.exitCode = 1;
}
