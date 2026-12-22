import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/server.mjs';
import { TmsError } from '../src/tms.mjs';
import { ndrPoller } from '../src/worker.mjs';

test('a 2,000-event sweep stays under the request budget and the oldest case is searchable', async t => {
  const start = new Date('2026-12-21T09:00:00+05:30').getTime();
  let now = start;
  const unique = Array.from({ length: 2000 }, (_, i) => ({
    ndr_id: 'NDR-' + (i + 1),
    awb: 'SIM-' + String(i + 1).padStart(4, '0'),
    attempted_at: new Date(start).toISOString(),
    brand: i === 0 ? 'Oldest Synthetic Shop' : 'Synthetic Shop',
    reason_code: 'CUSTOMER_NOT_REACHABLE'
  }));
  const feed = unique.flatMap((row, i) => i % 31 === 0 ? [row, row] : [row]);
  const readers = new Map();
  const pages = new Map();
  let starts = [];
  let peak = 0;
  let cooldownUntil = 0;
  const fetchImpl = async url => {
    assert.ok(now >= cooldownUntil, 'a request was sent during Retry-After');
    starts = starts.filter(time => now - time < 60_000);
    starts.push(now);
    peak = Math.max(peak, starts.length);
    assert.ok(peak <= 24, 'the per-key cap was exceeded');
    if (url.pathname === '/v1/ndr') {
      const page = Number(url.searchParams.get('page'));
      const times = (pages.get(page) ?? 0) + 1;
      pages.set(page, times);
      if (page === 11 && times === 1) {
        cooldownUntil = now + 27_000;
        return Response.json({}, { status: 429, headers: { 'Retry-After': '27' } });
      }
      if (page === 27 && times <= 4) return Response.json({}, { status: 500 });
      const offset = (page - 1) * 50;
      return Response.json({ data: feed.slice(offset, offset + 50), next_page: offset + 50 < feed.length ? page + 1 : null });
    }
    const awb = url.pathname.split('/').at(-1);
    readers.set(awb, (readers.get(awb) ?? 0) + 1);
    return Response.json({ status: 'NDR', payment_mode: 'COD' });
  };

  const clock = () => new Date(now);
  const { server, store, conversations } = createApp({
    env: { DB_PATH: ':memory:', APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      OPS_USERNAME: 'operator', OPS_PASSWORD: 'synthetic-load-test-password' },
    clock, retryDelay: 0, fetchImpl, recoverInterval: 0, tmsTiming: {
      now: () => now,
      wait: async duration => { now += duration; }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.db.close();
  });
  const options = { tms: conversations.tms, store, conversations, key: 'synthetic-test-tenant', clock, lookbackMinutes: 30 };
  let poll = ndrPoller(options);
  let retriedPageFailure = false;
  let restartedScanner = false;
  for (let tick = 0; tick < 1100 && readers.size < 2000; tick++) {
    now += 3000;
    try {
      await poll();
    } catch (error) {
      assert.ok(error instanceof TmsError && error.retryable);
      retriedPageFailure = true;
    }
    if (!restartedScanner && readers.size >= 800) {
      poll = ndrPoller(options);
      restartedScanner = true;
    }
  }
  assert.equal(store.metrics().contacted, 2000);
  assert.equal(readers.size, 2000);
  assert.ok([...readers.values()].every(times => times === 1), 'duplicates performed extra shipment reads');
  assert.equal(restartedScanner, true);
  assert.equal(retriedPageFailure, true);
  assert.equal(pages.get(11), 2);
  assert.equal(pages.get(27), 5);

  const base = 'http://127.0.0.1:' + server.address().port + '/api/ops/cases';
  const headers = { authorization: 'Basic ' + Buffer.from('operator:synthetic-load-test-password').toString('base64') };
  async function queue(query = '') {
    const response = await fetch(base + query, { headers });
    assert.equal(response.status, 200);
    return response.json();
  }
  const first = await queue();
  assert.equal(first.cases.length, 50);
  assert.equal(first.has_next, true);
  assert.ok(!first.cases.some(item => item.awb === 'SIM-0001'));
  const lastPage = await queue('?page=40');
  assert.equal(lastPage.cases.length, 50);
  assert.equal(lastPage.has_next, false);
  const exact = await queue('?q=sim-0001&owner=agent&state=awaiting_details&reason=CUSTOMER_NOT_REACHABLE');
  assert.deepEqual(exact.cases.map(item => item.awb), ['SIM-0001']);
  assert.equal(exact.metrics.contacted, 2000);
  const byBrand = await queue('?q=Oldest%20Synthetic%20Shop');
  assert.equal(byBrand.cases[0]?.awb, 'SIM-0001');
  t.diagnostic(`${feed.length} feed rows, ${pages.size} distinct pages, ${peak} requests per rolling minute at peak, ${Math.round((now - start) / 60_000)} simulated minutes`);
});
