import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../src/server.mjs';
import { readTurn, validDate } from '../src/schedule.mjs';

const startPath = '/api/eval/conversations';
const fixture = { awb: 'TEST-AWB', apiKey: 'test-tenant-key' };
const clock = () => new Date('2026-12-21T11:00:00+05:30');
const opsAuth = 'Basic ' + Buffer.from('test-operator:test-password').toString('base64');

function mockTms({ dropFirst = false, failAcknowledgments = 0 } = {}) {
  const writes = [];
  const effects = new Map();
  let dropped = false;
  let optedOut = false;
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers.authorization, 'Bearer ' + fixture.apiKey);
    if (url.pathname === '/v1/ndr') {
      assert.equal(url.searchParams.get('awb'), fixture.awb);
      return Response.json({
        data: [{ awb: fixture.awb, brand: 'Sandbox', ndr_id: 'NDR-1', reason_code: 'CUSTOMER_NOT_REACHABLE' }],
        next_page: null
      });
    }
    assert.ok(url.pathname.startsWith('/v1/shipments/' + fixture.awb));
    if (options.method === 'GET') return Response.json({ status: 'NDR', opted_out: optedOut });
    const operationKey = options.headers['idempotency-key'];
    assert.ok(operationKey);
    writes.push({ operationKey, payload: options.body, path: url.pathname });
    if (url.pathname.endsWith('/opt-out')) {
      optedOut = true;
      return Response.json({ opted_out: true });
    }

    const result = { status: 'REATTEMPT_SCHEDULED', next_attempt: JSON.parse(options.body) };
    if (!effects.has(operationKey)) effects.set(operationKey, result);
    if (dropFirst && !dropped) {
      dropped = true;
      throw new TypeError('Simulated disconnect after the TMS committed');
    }
    if (failAcknowledgments-- > 0) return Response.json({}, { status: 500 });
    return Response.json(effects.get(operationKey));
  };
  return { fetchImpl, writes, effects };
}

async function listen(t, mock, overrides = {}) {
  const { server, store } = createApp({
    clock, fetchImpl: mock.fetchImpl, retryDelay: 1, recoverInterval: 0,
    env: {
      ENABLE_EVAL_API: '1', DB_PATH: ':memory:', APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      OPS_USERNAME: 'test-operator', OPS_PASSWORD: 'test-password', ...overrides
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (store.db.isOpen !== false) store.db.close();
  };
  let closed = false;
  const closeOnce = async () => {
    if (closed) return;
    closed = true;
    await close();
  };
  t.after(closeOnce);
  const request = async (path, body, auth) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(auth ? { authorization: auth } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  };
  return { request, close: closeOnce, store };
}

const open = request => request(startPath, { awb: fixture.awb, tms_api_key: fixture.apiKey });

test('exact eval contract, dates, browser chat and one booking under a lost response', async t => {
  const mock = mockTms({ dropFirst: true });
  const { request } = await listen(t, mock);
  const opened = await open(request);
  assert.equal(opened.status, 200);
  assert.deepEqual(Object.keys(opened.data).sort(), ['conversation_id', 'messages']);
  assert.deepEqual(Object.keys(opened.data.messages[0]), ['text']);
  const id = opened.data.conversation_id;
  assert.equal((await open(request)).data.conversation_id, id);
  const turns = `${startPath}/${id}/messages`;
  assert.equal((await request(turns, { text: 'Tomorrow afternoon' })).status, 200);
  assert.equal(mock.writes.length, 0);
  const detail = await request(`/api/ops/cases/${id}`, undefined, opsAuth);
  const token = detail.data.chat_path.split('#')[1];
  const publicChat = await request(`/api/chat/${token}`);
  assert.equal(publicChat.data.state, 'awaiting_confirmation');
  assert.equal((await request('/api/ops/cases')).status, 401);
  const results = await Promise.all([
    request(`/api/chat/${token}/messages`, { text: 'Yes' }),
    request(turns, { text: 'Yes' })
  ]);
  assert.equal(results[0].data.state, 'scheduled');
  assert.deepEqual(Object.keys(results[1].data), ['messages']);
  assert.match(results[1].data.messages[0].text, /scheduled/);
  assert.equal(mock.effects.size, 1);
  assert.equal(mock.writes.length, 2);
  assert.deepEqual(mock.writes[0], mock.writes[1]);
  assert.equal(JSON.parse(mock.writes[0].payload).date, '2026-12-22');
  const final = await request(`/api/ops/cases/${id}`, undefined, opsAuth);
  assert.equal(final.data.timeline.filter(entry => entry.event === 'Re-attempt scheduled').length, 1);
  assert.equal(final.data.state, 'scheduled');
});

test('ambiguous write survives a restart and resumes with original idempotency key', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dellivery-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const mock = mockTms({ failAcknowledgments: 4 });
  const env = { DB_PATH: join(directory, 'rescue.sqlite'), APP_ENCRYPTION_KEY: randomBytes(32).toString('base64') };
  const original = await listen(t, mock, env);
  const id = (await open(original.request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  await original.request(path, { text: 'Tomorrow morning' });
  assert.equal((await original.request(path, { text: 'Yes' })).status, 503);
  assert.equal(mock.effects.size, 1);
  await original.close();
  const restarted = await listen(t, mock, env);
  const reply = await restarted.request(path, { text: 'Yes' });
  assert.equal(reply.status, 200);
  assert.match(reply.data.messages[0].text, /scheduled/);
  assert.equal(mock.effects.size, 1);
  assert.equal(new Set(mock.writes.map(write => write.operationKey)).size, 1);
});

test('opt-out suppresses later turns and unknown text is never stored verbatim', async t => {
  const mock = mockTms();
  const { request } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  const turns = `${startPath}/${id}/messages`;
  const privateText = 'My contact number is 1234567890 and my address is 1 Sample Private Street';
  await request(turns, { text: privateText });
  const optedOut = await request(turns, { text: 'STOP' });
  assert.match(optedOut.data.messages[0].text, /opted out/);
  assert.deepEqual((await request(turns, { text: 'Tomorrow evening' })).data, { messages: [] });
  assert.equal(mock.writes.length, 1);
  assert.match(mock.writes[0].path, /opt-out$/);
  const detail = await request(`/api/ops/cases/${id}`, undefined, opsAuth);
  assert.doesNotMatch(JSON.stringify(detail), /1234567890|Sample Private Street/);
});

test('eval flag defaults to disabled and both routes return 404', async t => {
  const { request } = await listen(t, mockTms(), { ENABLE_EVAL_API: '' });
  assert.equal((await open(request)).status, 404);
  assert.equal((await request(`${startPath}/00000000-0000-0000-0000-000000000000/messages`, { text: 'Hi' })).status, 404);
});

test('Sunday, out-of-window and ambiguous slot text', () => {
  const saturday = new Date('2026-12-26T10:00:00+05:30');
  assert.equal(validDate('2026-12-27', saturday), false);
  assert.equal(validDate('2026-12-29', saturday), true);
  assert.equal(validDate('2026-12-30', saturday), false);
  assert.deepEqual(readTurn('not tomorrow morning', saturday), { kind: 'unclear' });
  assert.deepEqual(readTurn('Tomorrow morning or evening', saturday), { kind: 'unclear' });
});
