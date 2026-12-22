import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { availableDates } from '../src/schedule.mjs';

const appModule = new URL('../src/server.mjs', import.meta.url).href;
const root = '/api/eval/conversations';
const opsAuth = 'Basic ' + Buffer.from('operator:synthetic-test-password').toString('base64');
const awb = 'RETRY-FIXTURE';

function tmsFixture(reason, action) {
  const writes = [];
  const changes = new Map();
  let abandonRequests = true;
  let retryArrived;
  const retryStarted = new Promise(resolve => { retryArrived = resolve; });
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://local.test').pathname;
    const send = json => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(json));
    };
    if (path === '/v1/ndr') {
      return send({ data: [{ awb, ndr_id: 'NDR-1', brand: 'Test store', reason_code: reason }], next_page: null });
    }
    if (path.startsWith('/v1/pincodes/')) return send({ valid: true, serviceable: true });
    if (req.method === 'GET') return send({ status: 'NDR', address: { city: 'Mumbai' }, payment_mode: 'COD' });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const key = req.headers['idempotency-key'];
    writes.push({ path, key, body });
    const value = JSON.parse(body);
    const acknowledgements = {
      reattempt: { status: 'REATTEMPT_SCHEDULED', next_attempt: value },
      address: { address: value },
      'payment-mode': { payment_mode: 'PREPAID_PENDING' },
      rto: { status: 'RTO_CONFIRMED' },
      'opt-out': { opted_out: true }
    };
    if (!changes.has(key)) changes.set(key, acknowledgements[action]);
    if (abandonRequests && writes.length === 1) return req.socket.destroy();
    if (abandonRequests) {
      retryArrived();
      return;
    }
    return send(changes.get(key));
  });
  return { server, writes, changes, retryStarted, allowReplies: () => { abandonRequests = false; } };
}

async function startApp(t, env) {
  const entrypoint = `import { createApp } from ${JSON.stringify(appModule)};
    const { server } = createApp({agent: null});
    server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', entrypoint], {
    env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'ignore']
  });
  const exited = once(child, 'exit');
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  }
  t.after(stop);
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      const url = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (url) resolve(url);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error('App exited before listening')));
  });
  const origin = await ready;
  async function request(path, body) {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: path.startsWith('/api/ops/') ? { authorization: opsAuth } : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8_000)
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  return { request, stop };
}

const actions = [
  ['reattempt', 'CUSTOMER_NOT_REACHABLE', `${availableDates(new Date())[0]} morning`, 'scheduled', 'Re-attempt scheduled'],
  ['address', 'ADDRESS_ISSUE', 'House 42, Example Lane, landmark Test Library, PIN 400021', 'address_updated', 'Address updated'],
  ['payment-mode', 'COD_NOT_READY', 'Can I pay online instead?', 'prepaid_pending', 'Prepaid requested'],
  ['rto', 'CUSTOMER_REFUSED', 'Return it please.', 'rto_confirmed', 'Return confirmed'],
  ['opt-out', 'CUSTOMER_NOT_REACHABLE', null, 'opted_out', 'TMS opt-out applied']
];

for (const [action, reason, offer, state, event] of actions) {
  test(action + ' commits once when its response is lost and the app is killed mid-retry', { timeout: 12_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'rescue-write-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const tms = tmsFixture(reason, action);
    tms.server.listen(0, '127.0.0.1');
    await once(tms.server, 'listening');
    t.after(() => {
      tms.server.closeAllConnections();
      return new Promise(resolve => tms.server.close(resolve));
    });
    const env = {
      APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      DB_PATH: join(directory, 'rescue.sqlite'),
      ENABLE_EVAL_API: '1',
      ENABLE_NDR_POLL: '0',
      OPS_USERNAME: 'operator',
      OPS_PASSWORD: 'synthetic-test-password',
      TMS_BASE_URL: 'http://127.0.0.1:' + tms.server.address().port
    };
    const original = await startApp(t, env);
    const { conversation_id: id } = await original.request(root, { awb, tms_api_key: 'test-key' });
    const turn = root + '/' + id + '/messages';
    if (offer) await original.request(turn, { text: offer });
    assert.equal(tms.writes.length, 0);
    const confirmation = { text: offer ? 'Yes' : 'STOP' };
    const first = original.request(turn, confirmation).then(() => 'replied', () => 'lost');
    const timer = new AbortController();
    try {
      await Promise.race([tms.retryStarted, sleep(5000, null, { signal: timer.signal }).then(() => assert.fail('TMS retry never arrived'))]);
    } finally {
      timer.abort();
    }
    assert.equal(tms.changes.size, 1);
    await original.stop();
    assert.equal(await first, 'lost');

    tms.allowReplies();
    const restarted = await startApp(t, env);
    await Promise.all([restarted.request(turn, confirmation), restarted.request(turn, confirmation)]);
    const ops = await restarted.request('/api/ops/cases/' + id);
    assert.equal(ops.state, state);
    assert.equal(ops.timeline.filter(row => row.event === event).length, 1);
    assert.equal(tms.changes.size, 1);
    assert.equal(tms.writes.length, 3);
    assert.ok(tms.writes[0].key);
    assert.deepEqual(tms.writes, Array(3).fill(tms.writes[0]));
    assert.equal(tms.writes[0].path, `/v1/shipments/${awb}/${action}`);
  });
}
