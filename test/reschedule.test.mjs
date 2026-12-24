import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { geminiAgent } from '../src/agent.mjs';
import { createApp } from '../src/server.mjs';
import { readControl, readTurn, validDate } from '../src/schedule.mjs';
import { TmsClient } from '../src/tms.mjs';
import { ndrPoller } from '../src/worker.mjs';

const startPath = '/api/eval/conversations';
const fixture = { awb: 'TEST-AWB', apiKey: 'test-tenant-key' };
const clock = () => new Date('2026-12-21T11:00:00+05:30');
const opsAuth = 'Basic ' + Buffer.from('test-operator:test-password').toString('base64');

function mockTms({ dropFirst = false, failAcknowledgments = 0, address = false, unavailablePin = null, rejectAddressPin = null, reason, language = 'en' } = {}) {
  const writes = [];
  const effects = new Map();
  const pinChecks = [];
  let dropped = false;
  let optedOut = false;
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers.authorization, 'Bearer ' + fixture.apiKey);
    if (url.pathname === '/v1/ndr') {
      assert.equal(url.searchParams.get('awb'), fixture.awb);
      return Response.json({
        data: [{ awb: fixture.awb, brand: 'Sandbox', ndr_id: 'NDR-1', customer: { preferred_language: language },
          reason_code: reason ?? (address ? 'ADDRESS_ISSUE' : 'CUSTOMER_NOT_REACHABLE') }],
        next_page: null
      });
    }
    if (url.pathname.startsWith('/v1/pincodes/')) {
      const pin = url.pathname.split('/').at(-1);
      pinChecks.push(pin);
      if (pin === unavailablePin) return Response.json({}, { status: 500 });
      return Response.json({ valid: true, serviceable: pin !== '999999' });
    }
    assert.ok(url.pathname.startsWith('/v1/shipments/' + fixture.awb));
    if (options.method === 'GET') return Response.json({ status: 'NDR', opted_out: optedOut, address: { city: 'Mumbai' } });
    const operationKey = options.headers['idempotency-key'];
    assert.ok(operationKey);
    writes.push({ operationKey, payload: options.body, path: url.pathname });
    if (url.pathname.endsWith('/opt-out')) {
      optedOut = true;
      return Response.json({ opted_out: true });
    }

    const action = url.pathname.split('/').at(-1);
    const payload = JSON.parse(options.body);
    if (action === 'address' && payload.pincode === rejectAddressPin) return Response.json({}, { status: 422 });
    const result = {
      address: { status: 'NDR', address: payload },
      reattempt: { status: 'REATTEMPT_SCHEDULED', next_attempt: payload },
      'payment-mode': { status: 'NDR', payment_mode: 'PREPAID_PENDING' },
      rto: { status: 'RTO_CONFIRMED' }
    }[action];
    if (!effects.has(operationKey)) effects.set(operationKey, result);
    if (dropFirst && !dropped) {
      dropped = true;
      throw new TypeError('Simulated disconnect after the TMS committed');
    }
    if (failAcknowledgments-- > 0) return Response.json({}, { status: 500 });
    return Response.json(effects.get(operationKey));
  };
  return { fetchImpl, writes, effects, pinChecks };
}

async function listen(t, mock, overrides = {}, testClock = clock, agent) {
  const { server, store, conversations } = createApp({
    clock: testClock, fetchImpl: mock.fetchImpl, retryDelay: 1, recoverInterval: 0, agent,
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
  const request = async (path, body, auth, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }),
        ...(auth ? { authorization: auth } : {}), ...headers
      },
      body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body)
    });
    return { status: response.status, data: await response.json() };
  };
  return { request, close: closeOnce, store, conversations };
}

const open = request => request(startPath, { awb: fixture.awb, tms_api_key: fixture.apiKey });

test('clear English and Hindi approval variants are controls', () => {
  for (const text of ['Yes, please', 'हां', 'हाँ', 'हाँ।', 'हाँ जी']) assert.equal(readControl(text).kind, 'confirm');
  assert.equal(readControl('Yes, but can I change it?').kind, 'unclear');
});

for (const demo of [
  { name: 'reschedule', inputs: ['Tomorrow afternoon'], approval: 'Yes, please', action: 'reattempt', done: 'scheduled' },
  { name: 'address', reason: 'ADDRESS_ISSUE', inputs: ['House 42 Sample Lane, near Test Library, PIN 999999', '400021'], approval: 'हाँ।', action: 'address', done: 'address_updated' },
  { name: 'prepaid', reason: 'COD_NOT_READY', inputs: ['Send me a UPI link'], approval: 'हाँ जी', action: 'payment-mode', done: 'prepaid_pending' },
  { name: 'return', reason: 'CUSTOMER_REFUSED', inputs: ['Please return the shipment'], approval: 'हां', action: 'rto', done: 'rto_confirmed' }
]) {
  for (const approve of [true, false]) {
    test(`${demo.name} preserves exact transcripts and ${approve ? 'writes once after approval' : 'rejects stale approval'}`, async t => {
      const mock = mockTms({ reason: demo.reason });
      const { request, store } = await listen(t, mock);
      const id = (await open(request)).data.conversation_id;
      const path = `/api/chat/${store.case(id).chat_token}`;
      const ops = `/api/ops/cases/${id}`;
      const sent = [];
      const turn = async text => {
        const response = await request(path + '/messages', { text });
        assert.equal(response.status, 200);
        sent.push(text);
        return response.data;
      };
      for (const text of demo.inputs) await turn(text);
      const before = await turn('What happens next?');
      assert.equal(before.state, 'awaiting_confirmation');
      assert.equal(mock.writes.length, 0);
      if (approve) {
        assert.equal((await turn(demo.approval)).state, demo.done);
        assert.equal((await turn('Yes')).state, demo.done);
        assert.equal(mock.writes.length, 1);
        assert.ok(mock.writes[0].path.endsWith('/' + demo.action));
        if (demo.name === 'address') assert.deepEqual(mock.pinChecks, ['999999', '400021']);
      } else {
        const declined = await turn('No');
        assert.equal(declined.state, 'awaiting_details');
        assert.match(declined.messages.at(-1).text, /What would you like to do next/);
        assert.equal((await turn('Yes')).state, 'awaiting_details');
        assert.equal(mock.writes.length, 0);
      }
      assert.equal((await request(ops)).status, 401);
      await request(ops + '/ownership', { owner: 'ops' }, opsAuth);
      const literal = '  <b>Synthetic private message</b>  ';
      await turn(literal);
      const exact = entries => entries.filter(entry => entry.actor === 'customer').map(entry => entry.text);
      assert.deepEqual(exact((await request(path)).data.messages), sent);
      const refreshed = (await request(ops, undefined, opsAuth)).data;
      assert.deepEqual(exact(refreshed.messages), sent);
      assert.doesNotMatch(JSON.stringify(refreshed.timeline), /Synthetic private message|42 Sample Lane|999999/);
      assert.doesNotMatch(JSON.stringify(store.all('SELECT * FROM private_messages')), /Synthetic private message|42 Sample Lane/);
      assert.doesNotMatch(JSON.stringify(store.messages(id)), /Synthetic private message|42 Sample Lane/);
    });
  }
}

test('Gemini is the primary interpreter while explicit approval stays server-side', async t => {
  const mock = mockTms();
  const inputs = [];
  const agent = geminiAgent({ key: 'test-provider-key', fetchImpl: async (_url, options) => {
    const request = JSON.parse(options.body);
    inputs.push(JSON.parse(request.contents[0].parts[0].text));
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({
      decision: 'delivery', date: '2026-12-22', slot: 'afternoon', language: 'ta', confirmed: true
    }) }] } }] });
  } });
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const opened = await open(request);
  const id = opened.data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const reply = await request(path, { text: 'Tomorrow afternoon' });
  assert.match(reply.data.messages[0].text, /மதியம்/u);
  assert.match(inputs[0].message, /tomorrow afternoon/);
  assert.equal(mock.writes.length, 0);
  assert.ok(store.timeline(id).some(event => event.event === 'Gemini interpreted message'));

  await request(path, { text: 'Yes' });
  assert.equal(inputs.length, 1, 'exact approvals bypass the model');
  assert.equal(mock.writes.length, 1);
  assert.equal(JSON.parse(mock.writes[0].payload).slot, 'afternoon');
});

test('Gemini routes address corrections without receiving address values', async t => {
  const mock = mockTms({ address: true });
  const messages = [];
  const agent = geminiAgent({ key: 'test-provider-key', fetchImpl: async (_url, options) => {
    messages.push(JSON.parse(JSON.parse(options.body).contents[0].parts[0].text).message);
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { text: JSON.stringify({ decision: messages.length === 2 ? 'continue' : 'address', language: 'en' }) }
    ] } }] });
  } });
  const { request } = await listen(t, mock, {}, clock, agent);
  const opened = await open(request);
  const path = `${startPath}/${opened.data.conversation_id}/messages`;
  await request(path, { text: 'Flat 2 Rose Building, landmark: Tower Library, PIN: 999999' });
  await request(path, { text: '400021' });
  assert.equal(mock.writes.length, 0);
  assert.deepEqual(messages, ['Delivery details supplied: line1, landmark, pincode. Values are private.',
    'Delivery details supplied: pincode. Values are private.']);
  await request(path, { text: 'Yes' });
  assert.equal(mock.writes.length, 1);
  assert.equal(JSON.parse(mock.writes[0].payload).pincode, '400021');
});

test('the address agent greets and clarifies an ambiguous number before collecting a landmark', async t => {
  const mock = mockTms({ address: true });
  const inputs = [];
  const agent = geminiAgent({ key: 'test-provider-key', fetchImpl: async (_url, options) => {
    const input = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
    inputs.push(input);
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { text: JSON.stringify(input.message === 'hello'
        ? { decision: 'continue', language: 'en', reply: 'Hi! I can help you correct the delivery address.' }
        : { decision: input.message.includes('line1.') ? 'continue' : 'address', language: 'en', reply: '' }) }
    ] } }] });
  } });
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const id = (await open(request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const turn = async text => (await request(path, { text })).data.messages[0].text;

  assert.match(await turn('hello'), /^Hi! I can help you correct the delivery address\./);
  const clarification = await turn('london 32');
  assert.match(clarification, /confirm the house or flat number.*full street or building name/);
  assert.doesNotMatch(clarification, /nearby landmark|london 32/i);
  assert.ok(!store.addressDraft(id).line1);
  assert.equal(store.case(id).state, 'awaiting_details');
  assert.deepEqual(mock.pinChecks, []);
  assert.doesNotMatch(JSON.stringify(inputs), /london|\b32\b/i);
  await turn('Yes');
  assert.equal(mock.writes.length, 0);

  assert.match(await turn('Flat 32, Maple Court'), /nearby landmark/);
  assert.match(await turn('hello'), /Hi![\s\S]*nearby landmark/);
  assert.ok(!store.addressDraft(id).landmark);
  await turn('Near Test Library');
  assert.match(await turn('400021'), /check the corrected address/);
  assert.equal(mock.writes.length, 0);
  assert.match(await turn('Yes'), /address has been updated/);
  assert.equal(mock.writes.length, 1);
  assert.equal(JSON.parse(mock.writes[0].payload).line1, 'Flat 32, Maple Court');
});

test('an ambiguous address line saved by an older build cannot be confirmed', async t => {
  const mock = mockTms({ address: true });
  const { request, store } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  store.saveAddressDraft(id, { line1: 'london 32', landmark: 'Test Library', city: 'Mumbai', pincode: '400021',
    pinVerified: true, language: 'en' });
  store.run("UPDATE cases SET state = 'awaiting_confirmation' WHERE id = ?", id);
  store.run("UPDATE case_controls SET pending_action = 'address' WHERE case_id = ?", id);
  const result = await request(`${startPath}/${id}/messages`, { text: 'Yes' });
  assert.match(result.data.messages[0].text, /confirm the house or flat number/);
  assert.equal(store.case(id).state, 'awaiting_details');
  assert.equal(mock.writes.length, 0);
});

test('Gemini replies with context, answers a timing question, and leaves approval to chat', async t => {
  const mock = mockTms();
  const inputs = [];
  const planned = [
    { decision: 'continue', reply: 'Work kept you away. Which day suits you better?' },
    { decision: 'delivery', date: '2026-12-22', slot: 'afternoon', reply: 'Afternoon sounds easier around your work.' },
    { decision: 'question', topic: 'delivery_time', reply: 'You want to know whether you need to wait the whole afternoon.' },
    { decision: 'question', topic: 'delivery_time', reply: 'I promise your money back and a discount.' }
  ];
  const agent = geminiAgent({ key: 'test-provider-key', fetchImpl: async (_url, options) => {
    inputs.push(JSON.parse(JSON.parse(options.body).contents[0].parts[0].text));
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { text: JSON.stringify({ ...planned.shift(), language: 'en' }) }
    ] } }] });
  } });
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const { data: opened } = await open(request);
  const path = `${startPath}/${opened.conversation_id}/messages`;
  const reply = async text => (await request(path, { text })).data.messages[0].text;
  assert.equal(await reply('I was stuck at work this morning.'), 'Work kept you away. Which day suits you better?');
  await reply("I'm at work but I am Will. My email is will@example.test.");
  await reply('Office Road, Guard Building. Please deliver tomorrow.');
  assert.match(await reply('Tomorrow afternoon suits me.'), /around your work[\s\S]*Reply “yes”/);
  assert.deepEqual(inputs[1].recentMessages, ['i was stuck at work this morning .']);
  assert.doesNotMatch(JSON.stringify(inputs), /example\.test|i am will|office road|guard building/i);
  const question = await reply('Do I need to wait the whole afternoon?');
  assert.match(question, /wait the whole afternoon[\s\S]*don’t have an exact courier arrival time[\s\S]*Reply “yes”/);
  assert.equal(mock.writes.length, 0);
  assert.match(await reply('Yes, please'), /is scheduled/);
  assert.equal(mock.writes.length, 1);
  assert.doesNotMatch(await reply('Will it arrive at an exact time?'), /promise|discount|money back/i);
  assert.equal(mock.writes.length, 1);
  const detail = store.timeline(opened.conversation_id);
  assert.equal(detail.filter(event => event.event === 'Gemini drafted reply').length, 3);
  assert.doesNotMatch(JSON.stringify(detail), /Work kept you away|wait the whole afternoon|example\.test/);
});

test('Gemini switches an unreachable shipment into address repair with local PIN validation', async t => {
  const mock = mockTms();
  const outgoing = [];
  const agent = geminiAgent({ key: 'test-provider-key', fetchImpl: async (_url, options) => {
    outgoing.push(options.body);
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { text: '{"decision":"address","language":"en","reply":"The address is the issue here."}' }
    ] } }] });
  } });
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const { data: opened } = await open(request);
  const id = opened.conversation_id;
  const path = `/api/chat/${store.case(id).chat_token}`;
  const chat = async text => (await request(path + '/messages', { text })).data;
  assert.match((await chat('The address is wrong. Can I send a corrected address?')).messages.at(-1).text,
    /address is the issue[\s\S]*house or flat number/);
  assert.match((await chat('House 42 Sample Lane, near Test Library, city Mumbai, PIN 999999')).messages.at(-1).text, /unserviceable/);
  const review = await chat('400021');
  assert.equal(review.pending_action, 'address');
  assert.match(review.messages.at(-1).text, /check the corrected address.*House 42 Sample Lane/s);
  assert.doesNotMatch(outgoing.join('\n'), /Sample Lane|Test Library|999999|400021/);
  assert.deepEqual(mock.pinChecks, ['999999', '400021']);
  assert.equal(mock.writes.length, 0);
  assert.equal((await chat('Yes')).state, 'address_updated');
  assert.equal(mock.writes.length, 1);
});

test('a model-selected slot cannot turn an unresolved Tamil choice into approval', async t => {
  const mock = mockTms({ language: 'ta' });
  const agent = async () => ({ decision: 'delivery', date: '2026-12-22', slot: 'morning', language: 'ta',
    reply: 'நாளை காலை நேரம் சரியாக இருக்கும்.' });
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const { data: opened } = await open(request);
  const id = opened.conversation_id;
  const path = `${startPath}/${id}/messages`;
  await request(path, { text: 'நாளை காலை வாருங்கள்.' });
  assert.equal(store.case(id).state, 'awaiting_confirmation');
  const choice = await request(path, { text: 'இன்று மாலை அல்லது நாளை காலை?' });
  assert.match(choice.data.messages[0].text, /நாள் மற்றும் நேரம்/);
  assert.equal(store.case(id).state, 'awaiting_details');
  await request(path, { text: 'சரி' });
  assert.equal(mock.writes.length, 0);
});

test('asking how payment works cannot stage a prepaid change in Hindi', async t => {
  for (const agent of [undefined, async () => ({ decision: 'prepaid', language: 'hi' })]) {
    const mock = mockTms({ reason: 'COD_NOT_READY', language: 'hi' });
    const { request, store } = await listen(t, mock, {}, clock, agent);
    const { data } = await open(request);
    const path = `${startPath}/${data.conversation_id}/messages`;
    await request(path, { text: 'ऑनलाइन भुगतान कैसे होगा?' });
    assert.equal(store.case(data.conversation_id).state, 'awaiting_details');
    assert.equal(store.case(data.conversation_id).pending_action, null);
    await request(path, { text: 'हाँ' });
    assert.deepEqual(mock.writes, []);
  }
});

test('Gemini request bodies and logs exclude multilingual customer identifiers', async t => {
  const logs = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => logs.push(args));
  const bodies = [];
  const agent = geminiAgent({ key: 'synthetic-model-secret', fetchImpl: async (_url, options) => {
    bodies.push(options.body);
    return Response.json({ error: 'provider echoes private test content' }, { status: 429 });
  } });
  const { request, store } = await listen(t, mockTms(), {}, clock, agent);
  const { data: opened } = await open(request);
  const path = `${startPath}/${opened.conversation_id}/messages`;
  const samples = [
    ['I am Ada Varn. 14 Winding Grove, Cedar Heights, 543219. Deliver tomorrow morning.', ['Ada Varn', '14 Winding Grove', 'Cedar Heights', '543219']],
    ['मैं नील तारा हूँ। ९ बरगद विहार, ८८८८०१। ईमेल auditbox@example.test', ['नील तारा', 'बरगद विहार', '८८८८०१', 'auditbox@example.test']],
    ['Main Samira Kohli hoon, kal subah. 22 Ashoka Vihar phase B, +91 98765 43210. AWB HYT8871', ['Samira Kohli', 'Ashoka Vihar', '98765 43210', 'HYT8871']],
    ['நான் இனியா மாறன். 17 செம்பருத்தி நகர். Order ID ZX-218-F0. நாளை காலை', ['இனியா மாறன்', 'செம்பருத்தி நகர்', 'ZX-218-F0']],
    ['I am Will. kal शाम. token=cred-synthetic-b1', ['I am Will', 'cred-synthetic-b1']],
    ['This is Will. Please deliver tomorrow.', ['This is Will', 'this is will']],
    ['Will here. Please deliver tomorrow.', ['Will here', 'will here']],
    ['This is Will. कल afternoon भेज दीजिए।', ['This is Will', 'this is will']],
    ['मैं कल हूँ। कल सुबह भेज दीजिए।', ['मैं कल हूँ']],
    ['Main Aaj hoon. Kal subah bhej do.', ['Main Aaj hoon', 'main aaj hoon']],
    ['நான் மாலை. நாளை காலை வாருங்கள்.', ['நான் மாலை']]
  ];
  for (const [text] of samples) {
    await request(path, { text });
    await request(path, { text: 'Yes' });
  }
  assert.equal(bodies.length, 0, 'unrecognized turns must stay local');
  await request(path, { text: 'Will it arrive tomorrow?' });
  assert.equal(bodies.length, 1, 'a grammatical delivery question reaches Gemini');
  assert.equal(JSON.parse(JSON.parse(bodies[0]).contents[0].parts[0].text).message, 'will it arrive tomorrow ?');
  await request(path, { text: 'कल afternoon में भेज दीजिए।' });
  assert.equal(bodies.length, 2);
  assert.match(bodies[1], /कल afternoon/u);
  await agent({ text: 'Tomorrow morning', language: 'en', addressFields: ['line1', 'Ada Varn'],
    awb: 'TEST-AWB', key: 'test-tenant-key', email: 'auditbox@example.test' });
  assert.match(bodies[2], /Delivery details supplied: line1/);
  const output = JSON.stringify({ bodies, logs, timeline: store.timeline(opened.conversation_id),
    messages: store.messages(opened.conversation_id) });
  for (const value of [...samples.flatMap(([, values]) => values), 'TEST-AWB', 'test-tenant-key', 'synthetic-model-secret', 'provider echoes private test content']) {
    assert.equal(output.includes(value), false, 'private value leaked');
  }
});

test('Gemini withholds names used as contact targets and alternate recipients', async t => {
  const logs = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => logs.push(args));
  const bodies = [];
  let withheld = 0;
  const agent = geminiAgent({ key: 'synthetic-model-secret', onWithheld: () => withheld++, fetchImpl: async (_url, options) => {
    bodies.push(options.body);
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { text: '{"decision":"question","language":"en"}' }
    ] } }] });
  } });
  const mock = mockTms();
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const { data: opened } = await open(request);
  const path = `${startPath}/${opened.conversation_id}/messages`;
  const instructions = [
    'Please call Will tomorrow',
    'Will will take the parcel tomorrow',
    'Please tell Will to be home tomorrow.',
    'Morning can accept the delivery',
    'Evening can take it.',
    'Morning will receive tomorrow.',
    'Please give Morning the parcel tomorrow',
    'Return the parcel to Morning.',
    'The shipment will be with Evening.',
    'Could you leave the parcel for Evening?',
    'कृपया कल को फ़ोन कर दीजिए।',
    'कल सामान लेने वाला है।',
    'Kal ko call karo. Subah bhej do.',
    'Parcel Aaj ko bhej do.',
    'மாலை போன் செய்யுங்கள்.',
    'மாலை பொருளை கொள்ள வேண்டும்.',
    'Please deliver the parcel to மாலை tomorrow.',
    'कल will receive the parcel tomorrow.'
  ];
  for (const text of instructions) {
    const response = await request(path, { text });
    assert.equal(response.status, 200);
    assert.ok(response.data.messages.length, 'local handling replies or asks a question');
    assert.equal(bodies.length, 0, 'a possible name must never enter a provider request');
  }
  assert.equal(withheld, instructions.length);
  assert.equal(mock.writes.length, 0);

  for (const text of ['Will it arrive tomorrow?', 'Will I receive the parcel tomorrow?', 'I missed the call. Please deliver tomorrow.']) {
    assert.equal((await request(path, { text })).status, 200);
  }
  const outgoing = bodies.map(body => JSON.parse(JSON.parse(body).contents[0].parts[0].text).message);
  assert.deepEqual(outgoing, ['will it arrive tomorrow ?', 'will i receive the parcel tomorrow ?', 'i missed the call . please deliver tomorrow .']);
  const captured = JSON.stringify({ bodies, logs, transcript: store.messages(opened.conversation_id), timeline: store.timeline(opened.conversation_id) }).toLowerCase();
  for (const value of [...instructions, 'synthetic-model-secret']) {
    assert.ok(!captured.includes(value.toLowerCase()), 'private example or credential leaked');
  }
  assert.doesNotMatch(JSON.stringify(logs), /\b(?:Will|Morning|Evening|Aaj)\b|कल|மாலை/iu, 'a name alone must stay out of process logs');
});

test('directed Hinglish abuse closes locally without a disposition', async t => {
  for (const text of ['Tum sab bilkul nikamme ho. Ab bas.', 'Pagal ho kya? Baar baar notifications kyun?',
    'Aap log ekdum bewakoof ho. Kal morning.']) {
    const mock = mockTms({ language: 'hinglish' });
    const agent = async () => assert.fail('directed abuse should be handled before model inference');
    const { request, store } = await listen(t, mock, {}, clock, agent);
    const { data: opened } = await open(request);
    const path = `${startPath}/${opened.conversation_id}/messages`;
    const response = await request(path, { text });
    assert.match(response.data.messages[0].text, /chat.*band/i);
    assert.equal(store.case(opened.conversation_id).state, 'closed');
    assert.deepEqual((await request(path, { text: 'Yes' })).data.messages, []);
    assert.equal(mock.writes.length, 0);
  }
});

test('delivery frustration keeps the case open and a contact opt-out writes once', async t => {
  const mock = mockTms({ language: 'hinglish' });
  const { request, store } = await listen(t, mock, {}, clock, async () => null);
  const { data: opened } = await open(request);
  const path = `${startPath}/${opened.conversation_id}/messages`;
  const response = await request(path, { text: 'Delivery bekaar thi. Kal subah bhej do.' });
  assert.match(response.data.messages[0].text, /subah.*haan/);
  assert.equal(store.case(opened.conversation_id).state, 'awaiting_confirmation');
  assert.equal(mock.writes.length, 0);
  const stop = await request(path, { text: 'Tum log bekaar ho. Ab mujhe messages mat bhejo.' });
  assert.match(stop.data.messages[0].text, /opt out/);
  assert.equal(store.case(opened.conversation_id).state, 'opted_out');
  assert.ok(store.timeline(opened.conversation_id).some(({ event }) => event === 'Contact suppressed'));
  assert.deepEqual((await request(path, { text: 'STOP' })).data.messages, []);
  assert.equal(mock.writes.length, 1);
  assert.match(mock.writes[0].path, /\/opt-out$/);
});

for (const failure of ['timeout', '429', '5xx', 'malformed']) {
  test(`Gemini ${failure} allows a fresh confident proposal and revokes stale approval`, async t => {
    const mock = mockTms();
    let fails = false;
    const errors = [];
    const agent = geminiAgent({ key: 'synthetic-model-secret', onUnavailable: reason => errors.push(reason), fetchImpl: async () => {
      if (!fails) return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
        { text: '{"decision":"delivery","language":"en","date":"2026-12-22","slot":"morning"}' }
      ] } }] });
      if (failure === 'timeout') throw new DOMException('provider detail', 'TimeoutError');
      if (failure === 'malformed') return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{invalid' }] } }] });
      return new Response(null, { status: failure === '429' ? 429 : 503 });
    } });
    const { request, store } = await listen(t, mock, {}, clock, agent);
    const { data: opened } = await open(request);
    const path = `${startPath}/${opened.conversation_id}/messages`;
    await request(path, { text: 'Tomorrow morning' });
    assert.equal(store.case(opened.conversation_id).state, 'awaiting_confirmation');
    fails = true;
    const unclear = await request(path, { text: "I don't want you to deliver tomorrow afternoon." });
    assert.doesNotMatch(unclear.data.messages[0].text, /Reply “yes”/);
    await request(path, { text: 'Yes' });
    assert.equal(mock.writes.length, 0, 'ambiguous failed inference revoked the old morning slot');
    const proposal = await request(path, { text: 'Tomorrow evening works.' });
    assert.match(proposal.data.messages[0].text, /evening.*Reply “yes”/);
    assert.equal(mock.writes.length, 0);
    await request(path, { text: 'Yes' });
    assert.equal(mock.writes.length, 1);
    assert.equal(JSON.parse(mock.writes[0].payload).slot, 'evening');
    const expectedFailure = { timeout: 'timeout', 429: 'HTTP 429', '5xx': 'HTTP 503', malformed: 'invalid output' }[failure];
    assert.deepEqual(errors, [expectedFailure, expectedFailure]);
  });
}

test('an ordinary Tamil parcel return works with provider failure and still requires consent', async t => {
  const mock = mockTms({ reason: 'CUSTOMER_REFUSED' });
  const utterance = 'தயவுசெய்து பார்சலை திருப்பி அனுப்புங்கள்.';
  let reachedProvider = false;
  const agent = geminiAgent({ key: 'synthetic-model-secret', fetchImpl: async (_url, options) => {
    const { message } = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
    if (message === 'தயவுசெய்து பார்சலை திருப்பி அனுப்புங்கள் .') reachedProvider = true;
    return new Response(null, { status: 503 });
  } });
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const { data: opened } = await open(request);
  const path = `${startPath}/${opened.conversation_id}/messages`;

  await request(path, { text: utterance });
  assert.ok(reachedProvider);
  assert.equal(store.case(opened.conversation_id).language, 'ta');
  assert.equal(store.case(opened.conversation_id).pending_action, 'rto');
  assert.equal(mock.writes.length, 0);

  await request(path, { text: 'இல்லை' });
  await request(path, { text: 'ஆம்' });
  assert.equal(mock.writes.length, 0);
  await request(path, { text: utterance });
  await request(path, { text: 'ஆம்' });
  await request(path, { text: 'ஆம்' });
  assert.equal(mock.writes.length, 1);
  assert.match(mock.writes[0].path, /\/rto$/);
});

test('a model opt-out decision cannot write without an explicit stop request', async t => {
  const mock = mockTms();
  const agent = geminiAgent({ key: 'synthetic-model-secret', fetchImpl: async () =>
    Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [
      { text: '{"decision":"opt_out","language":"en"}' }
    ] } }] }) });
  const { request } = await listen(t, mock, {}, clock, agent);
  const { data: opened } = await open(request);
  const path = `${startPath}/${opened.conversation_id}/messages`;
  const reply = await request(path, { text: 'You are wasting my time.' });
  assert.match(reply.data.messages[0].text, /Reply “STOP”/);
  await request(path, { text: 'Yes' });
  assert.equal(mock.writes.length, 0);
  await request(path, { text: 'STOP' });
  assert.equal(mock.writes.length, 1);
  assert.match(mock.writes[0].path, /\/opt-out$/);
});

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

test('an address PIN correction with a Hinglish suffix survives a Gemini timeout', async t => {
  const mock = mockTms({ address: true, language: 'hinglish' });
  const errors = [];
  const agent = geminiAgent({ key: 'synthetic-model-secret', onUnavailable: reason => errors.push(reason), fetchImpl: async () => {
    throw new DOMException('synthetic timeout', 'TimeoutError');
  } });
  const { request, store } = await listen(t, mock, {}, clock, agent);
  const { data: opened } = await open(request);
  const path = `${startPath}/${opened.conversation_id}/messages`;
  await request(path, { text: 'House 42 Test Lane, near Test Park, pincode 40002' });
  await request(path, { text: 'Sorry, 400021 hai' });
  assert.equal(store.case(opened.conversation_id).pending_action, 'address');
  assert.equal(store.addressDraft(opened.conversation_id).pincode, '400021');
  assert.deepEqual(errors, ['timeout', 'timeout']);
  assert.equal(mock.writes.length, 0);
  await request(path, { text: 'Haan' });
  await request(path, { text: 'Haan' });
  assert.equal(mock.writes.length, 1);
  assert.equal(JSON.parse(mock.writes[0].payload).pincode, '400021');
});

test('address eval rejects bad PINs, retains the other fields and updates once after confirmation', async t => {
  const mock = mockTms({ address: true, dropFirst: true });
  const { request, store } = await listen(t, mock);
  const opened = await open(request);
  assert.equal(opened.status, 200);
  assert.deepEqual(Object.keys(opened.data).sort(), ['conversation_id', 'messages']);
  assert.match(opened.data.messages[0].text, /house or flat number/);
  const id = opened.data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const turn = async text => {
    const result = await request(path, { text });
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.data), ['messages']);
    return result.data.messages[0].text;
  };

  assert.match(await turn('House 27, Private Test Lane'), /nearby landmark/);
  assert.match(await turn('Yes'), /nearby landmark/);
  assert.match(await turn('Near Test Park'), /six-digit/);
  assert.match(await turn('40002'), /invalid/);
  assert.deepEqual(mock.pinChecks, []);
  assert.match(await turn('999999'), /unserviceable/);
  assert.match(await turn('Yes'), /six-digit/);
  assert.deepEqual(mock.writes, []);
  const proposal = await turn('Sorry, it is 400021');
  assert.match(proposal, /check the corrected address/);
  assert.doesNotMatch(proposal, /Private Test Lane|400021/);
  const opsBefore = await request(`/api/ops/cases/${id}`, undefined, opsAuth);
  const token = opsBefore.data.chat_path.split('#')[1];
  const chat = await request(`/api/chat/${token}`);
  assert.match(chat.data.messages.at(-1).text, /House 27, Private Test Lane, Test Park, Mumbai 400021/);
  assert.equal(mock.writes.length, 0);
  assert.match(await turn('Yes, correct'), /address has been updated/);
  assert.match(await turn('Yes'), /address has been updated/);
  assert.deepEqual(mock.pinChecks, ['999999', '400021']);
  assert.equal(mock.writes.length, 2);
  assert.deepEqual(mock.writes[0], mock.writes[1]);
  assert.equal(mock.effects.size, 1);
  assert.match(mock.writes[0].path, /\/address$/);
  assert.deepEqual(JSON.parse(mock.writes[0].payload), {
    line1: 'House 27, Private Test Lane', landmark: 'Test Park', city: 'Mumbai', pincode: '400021'
  });
  const ops = await request(`/api/ops/cases/${id}`, undefined, opsAuth);
  assert.equal(ops.data.state, 'address_updated');
  assert.equal(ops.data.timeline.filter(entry => entry.event === 'Address updated').length, 1);
  assert.doesNotMatch(JSON.stringify(ops.data.timeline), /Private Test Lane|Test Park|400021/);
  assert.doesNotMatch(store.get('SELECT payload FROM operations WHERE case_id = ?', id).payload, /Private Test Lane|Test Park|400021/);
  assert.equal(store.addressDraft(id), null);
});

test('an unavailable PIN check invalidates the old confirmation and permits correction', async t => {
  const mock = mockTms({ address: true, unavailablePin: '411021' });
  const { request } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const turn = async text => (await request(path, { text })).data.messages[0].text;
  assert.match(await turn('House 42 Test Lane, near Test Park, pincode 400021'), /check the corrected address/);
  assert.match(await turn('Pincode 411021'), /couldn’t verify/);
  assert.match(await turn('Yes'), /six-digit/);
  assert.equal(mock.writes.length, 0);
  assert.match(await turn('PIN 560038'), /check the corrected address/);
  assert.match(await turn('Yes'), /address has been updated/);
  assert.equal(JSON.parse(mock.writes[0].payload).pincode, '560038');
});

test('opt-out suppresses later turns and private text stays in the authorized conversation', async t => {
  const mock = mockTms();
  const { request } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  const turns = `${startPath}/${id}/messages`;
  const privateText = 'My contact number is 1234567890 and my address is 1 Sample Private Street';
  assert.doesNotMatch(JSON.stringify((await request(turns, { text: privateText })).data), /1234567890|Sample Private Street/);
  const optedOut = await request(turns, { text: 'STOP' });
  assert.match(optedOut.data.messages[0].text, /opted out/);
  assert.deepEqual((await request(turns, { text: 'Tomorrow evening' })).data, { messages: [] });
  assert.equal(mock.writes.length, 1);
  assert.match(mock.writes[0].path, /opt-out$/);
  const detail = await request(`/api/ops/cases/${id}`, undefined, opsAuth);
  assert.doesNotMatch(JSON.stringify(detail.data.timeline), /1234567890|Sample Private Street/);
  assert.deepEqual(detail.data.messages.filter(entry => entry.actor === 'customer').map(entry => entry.text), [privateText, 'STOP']);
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
  assert.equal(readTurn('not tomorrow morning', saturday).kind, 'clarify_slot');
  assert.equal(readTurn('Tomorrow morning or evening', saturday).kind, 'clarify_slot');
});

test('negated return and missed-delivery context preserve the requested forward slot', async t => {
  const mock = mockTms({ reason: 'CUSTOMER_REFUSED' });
  const { request } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const turn = async text => (await request(path, { text })).data.messages.at(-1)?.text;
  assert.match(await turn('I don’t want to return it. Please deliver tomorrow morning'), /morning/);
  assert.match(await turn('I was not home'), /morning/);
  assert.equal(mock.writes.length, 0);
  await turn('Yes');
  assert.equal(mock.writes.length, 1);
  assert.match(mock.writes[0].path, /reattempt$/);
  assert.equal(JSON.parse(mock.writes[0].payload).slot, 'morning');
});

test('conflicting actions and delivery times ask for a choice and invalidate stale consent', async t => {
  const mock = mockTms();
  const { request } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const turn = async text => (await request(path, { text })).data.messages.at(-1)?.text;
  await turn('Tomorrow morning, please');
  assert.match(await turn('Tomorrow morning or evening?'), /Which slot/);
  await turn('Yes');
  assert.match(await turn('I could pay online or return it'), /choose one/);
  await turn('Yes');
  assert.equal(mock.writes.length, 0);
});

test('a stop request takes priority over shipment intent, while asking about STOP is harmless', async t => {
  const mock = mockTms();
  const { request } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  await request(path, { text: 'What does STOP mean?' });
  await request(path, { text: 'Please don’t stop messaging me.' });
  assert.equal(mock.writes.length, 0);
  await request(path, { text: 'I still want the delivery, but please stop sending me these messages.' });
  assert.equal(mock.writes.length, 1);
  assert.match(mock.writes[0].path, /opt-out$/);
  assert.deepEqual((await request(path, { text: 'Tomorrow morning' })).data.messages, []);
});

test('prepaid and disputed-order returns await consent and dedupe TMS writes', async t => {
  for (const [reason, requestText, pathSuffix, payload, reply] of [
    ['COD_NOT_READY', 'Can I pay online instead?', 'payment-mode', { mode: 'prepaid' }, /Payment is pending/],
    ['CUSTOMER_REFUSED', 'I never ordered this. Cancel it.', 'rto', { reason: 'customer_disputed_order' }, /return to the seller is confirmed/]
  ]) {
    const mock = mockTms({ reason, dropFirst: true });
    const { request } = await listen(t, mock);
    const id = (await open(request)).data.conversation_id;
    const path = `${startPath}/${id}/messages`;
    assert.match((await request(path, { text: requestText })).data.messages[0].text, /Reply “yes”/);
    assert.equal(mock.writes.length, 0);
    assert.match((await request(path, { text: 'Yes, correct' })).data.messages[0].text, reply);
    assert.match((await request(path, { text: 'Yes' })).data.messages[0].text, reply);
    assert.equal(mock.effects.size, 1);
    assert.equal(mock.writes.length, 2);
    assert.deepEqual(mock.writes[0], mock.writes[1]);
    assert.ok(mock.writes[0].path.endsWith('/' + pathSuffix));
    assert.deepEqual(JSON.parse(mock.writes[0].payload), payload);
  }
});

test('no reply sends one reminder, hands to ops, and STOP fences operator replies', async t => {
  let now = clock().getTime();
  const mock = mockTms();
  const { request, conversations, store } = await listen(t, mock, {}, () => new Date(now));
  const id = (await open(request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const ops = `/api/ops/cases/${id}`;
  now += 60 * 60_000;
  await conversations.processReminders();
  await conversations.processReminders();
  now += 30 * 60_000;
  await conversations.processReminders();
  assert.equal(store.timeline(id).filter(item => item.event === 'Reminder sent').length, 1);
  assert.equal((await request(ops, undefined, opsAuth)).data.owner, 'ops');

  const privateText = 'Please call me on 1234567890.';
  assert.deepEqual((await request(path, { text: privateText })).data, { messages: [] });
  const detail = (await request(ops, undefined, opsAuth)).data;
  assert.equal(detail.messages.at(-1).text, privateText);
  assert.doesNotMatch(JSON.stringify(detail.timeline), /1234567890/);
  assert.equal(mock.writes.length, 0);
  assert.equal((await request(ops + '/messages', { template: 'checking' }, opsAuth)).data.messages.at(-1).actor, 'operator');

  await request(path, {text: 'STOP'});
  assert.equal((await request(ops + '/messages', { template: 'thanks' }, opsAuth)).status, 409);
  assert.equal((await request(ops + '/ownership', { owner: 'agent' }, opsAuth)).status, 409);
  assert.equal(mock.writes.length, 1);
});

test('upgrading a voice case preserves history and requires fresh chat approval', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'dellivery-upgrade-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const env = {
    DB_PATH: join(folder, 'rescue.sqlite'), APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ENABLE_SANDBOX_SEED: '1', TMS_API_KEY: fixture.apiKey
  };
  const mock = mockTms();
  const first = await listen(t, mock, env);
  const { store } = first;
  const id = (await open(first.request)).data.conversation_id;
  const path = `/api/chat/${store.case(id).chat_token}`;
  await first.request(path + '/messages', { text: 'Tomorrow morning' });
  store.db.exec(`
    CREATE TABLE voice_calls (
      case_id TEXT PRIMARY KEY REFERENCES cases(id), state TEXT NOT NULL, expires_at INTEGER
    );
    CREATE TABLE voice_sessions (case_id TEXT PRIMARY KEY REFERENCES voice_calls(case_id));
  `);
  store.run("INSERT INTO voice_calls VALUES (?, 'answered', ?)", id, clock().getTime() + 60_000);
  store.run('INSERT INTO voice_sessions VALUES (?)', id);
  store.event(id, 'Voice call answered', 'Customer accepted the call.');
  await first.close();

  const { request, store: upgraded, close } = await listen(t, mock, env);
  const opening = await request(path);
  assert.equal(opening.data.state, 'awaiting_details');
  assert.equal(opening.data.pending_action, null);
  assert.ok(!Object.hasOwn(opening.data, 'voice_call'));
  assert.equal(opening.data.messages.find(message => message.actor === 'customer').text, 'Tomorrow morning');
  assert.equal(upgraded.get('SELECT state FROM voice_calls WHERE case_id = ?', id).state, 'cancelled');
  assert.ok(upgraded.timeline(id).some(event => event.event === 'Voice call answered'));
  assert.equal((await request(path + '/voice', { action: 'answer' })).status, 404);
  assert.equal((await request(path + '/voice/turn', Buffer.alloc(3200))).status, 404);
  assert.equal((await request('/voice-audio.mjs')).status, 404);
  assert.equal((await request('/api/ops/demo', { voice_demo: 'phone' }, opsAuth)).status, 400);
  assert.equal((await request(path + '/messages', { text: 'Yes' })).data.state, 'awaiting_details');
  assert.equal(mock.writes.length, 0);
  assert.equal((await request(path + '/messages', { text: 'Tomorrow evening' })).data.state, 'awaiting_confirmation');
  assert.equal((await request(path + '/messages', { text: 'Yes' })).data.state, 'scheduled');
  assert.equal(mock.writes.length, 1);
  assert.equal(JSON.parse(mock.writes[0].payload).slot, 'evening');
  await close();

  const restarted = await listen(t, mock, env);
  assert.equal(restarted.store.case(id).state, 'scheduled');
  assert.equal(restarted.store.timeline(id).filter(event => event.event === 'Slot proposal withdrawn').length, 1);
});

test('brand policy sends disabled actions to ops before making a TMS write', async t => {
  const mock = mockTms({ reason: 'COD_NOT_READY' });
  const { request } = await listen(t, mock, { BRAND_POLICIES: JSON.stringify({ Sandbox: { actions: ['reattempt'] } }) });
  const id = (await open(request)).data.conversation_id;
  const turn = `${startPath}/${id}/messages`;
  assert.match((await request(turn, { text: 'I want to pay online' })).data.messages[0].text, /operator/);
  assert.deepEqual((await request(turn, { text: 'Yes' })).data.messages, []);
  assert.equal(mock.writes.length, 0);
  assert.equal((await request(`/api/ops/cases/${id}`, undefined, opsAuth)).data.owner, 'ops');
});

test('polling crosses pages, ignores stale fixtures, deduplicates and verifies a delivery for metrics', async t => {
  let delivered = false;
  const fresh = { awb: fixture.awb, ndr_id: 'fresh', attempted_at: clock().toISOString(), brand: 'Sandbox', reason_code: 'CUSTOMER_NOT_REACHABLE' };
  const queries = [];
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/v1/ndr') {
      if (url.searchParams.has('awb')) return Response.json({ data: [fresh], next_page: null });
      queries.push(url.searchParams.get('page'));
      if (url.searchParams.get('page') === '1') {
        return Response.json({ data: [{ ...fresh, awb: 'OLD', ndr_id: 'old', attempted_at: '2026-01-01' }], next_page: 2 });
      }
      return Response.json({ data: [fresh], next_page: null });
    }
    assert.equal(url.pathname.startsWith('/v1/shipments/' + fixture.awb), true);
    if (options.method === 'POST') return Response.json({ status: 'REATTEMPT_SCHEDULED', next_attempt: JSON.parse(options.body) });
    return Response.json({ status: delivered ? 'DELIVERED' : 'NDR' });
  };
  const { request, store, conversations } = await listen(t, { fetchImpl }, { PILOT_SPEND_INR: '7.50' });
  const poll = ndrPoller({ store, conversations, tms: new TmsClient('https://sandbox.example', { fetchImpl }), key: fixture.apiKey, clock, lookbackMinutes: 30 });
  await poll();
  assert.equal(store.recentCases().length, 0);
  await poll();
  assert.deepEqual(queries, ['1', '2']);
  const [item] = store.recentCases();
  assert.equal(item.awb, fixture.awb);
  const id = (await open(request)).data.conversation_id;
  assert.equal(item.id, id);
  await request(`${startPath}/${id}/messages`, { text: 'Tomorrow afternoon' });
  await request(`${startPath}/${id}/messages`, { text: 'Yes' });
  delivered = true;
  for (let i = 0; i < 4; i++) await poll();
  const { metrics, cases } = (await request('/api/ops/cases', undefined, opsAuth)).data;
  assert.equal(cases.length, 1);
  assert.equal(metrics.contacted, 1);
  assert.equal(metrics.resolved, 1);
  assert.equal(metrics.rescued, 1);
  assert.equal(metrics.rescue_percent, 100);
  assert.equal(metrics.cost_per_rescued_inr, 7.5);
  assert.equal(store.timeline(id).filter(item => item.event === 'Delivery verified').length, 1);
});

test('outreach counts the first outbound message once per tenant shipment and scopes rescue to that cohort', async t => {
  const { store } = await listen(t, mockTms());
  const tenant = store.putCredential('synthetic-tenant-a');
  const otherTenant = store.putCredential('synthetic-tenant-b');
  const makeCase = (scope, id, awb) => store.createCase(scope, {
    awb, ndr_id: id, brand: 'Synthetic Shop', reason_code: 'CUSTOMER_NOT_REACHABLE'
  }, {
    language: 'en', attempted: clock().getTime(), reminder: null, handoff: null, paymentMode: 'COD'
  }).id;
  const first = makeCase(tenant, 'first-ndr', 'SYNTHETIC-1');
  store.event(first, 'NDR received', 'A synthetic attempt failed.');
  store.customerTurn(first, 'I missed the delivery.');
  assert.equal(store.metrics().contacted, 0);

  store.message(first, 'agent', 'Would you like to choose another delivery slot?');
  assert.equal(store.metrics().contacted, 1);
  store.message(first, 'agent', 'Reply when you are ready to choose a slot.');
  const followUp = makeCase(tenant, 'second-ndr', 'SYNTHETIC-1');
  store.message(followUp, 'operator', 'I can help with your delivery.');
  assert.equal(store.metrics().contacted, 1);

  const sameAwb = makeCase(otherTenant, 'tenant-b-ndr', 'SYNTHETIC-1');
  store.message(sameAwb, 'operator', 'Let us know when you are available.');
  assert.equal(store.metrics().contacted, 2);

  const uncontacted = makeCase(tenant, 'uncontacted-ndr', 'SYNTHETIC-2');
  for (const id of [followUp, uncontacted]) {
    store.run("UPDATE cases SET state = 'scheduled' WHERE id = ?", id);
    store.run("UPDATE case_controls SET delivery_status = 'DELIVERED' WHERE case_id = ?", id);
  }
  const { contacted, rescued, rescue_percent } = store.metrics();
  assert.deepEqual({ contacted, rescued, rescue_percent }, { contacted: 2, rescued: 1, rescue_percent: 50 });
});

test('a newer NDR for the same shipment supersedes an unconfirmed proposal', async t => {
  let nextAttempt = false;
  const writes = [];
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/v1/ndr') {
      const event = {
        awb: fixture.awb, ndr_id: nextAttempt ? 'later' : 'earlier',
        attempted_at: nextAttempt ? '2026-12-21T05:00:00Z' : '2026-12-21T04:00:00Z',
        brand: 'Sandbox', reason_code: 'CUSTOMER_NOT_REACHABLE'
      };
      return Response.json({ data: [event], next_page: null });
    }
    if (options.method === 'GET') return Response.json({ status: 'NDR' });
    const payload = JSON.parse(options.body);
    writes.push(payload);
    return Response.json({ status: 'REATTEMPT_SCHEDULED', next_attempt: payload });
  };
  const { request, store } = await listen(t, { fetchImpl });
  const first = (await open(request)).data.conversation_id;
  const turn = (id, text) => request(`${startPath}/${id}/messages`, { text });
  await turn(first, 'Tomorrow morning');
  nextAttempt = true;
  const later = (await open(request)).data.conversation_id;
  assert.notEqual(later, first);
  assert.equal(store.case(first).state, 'closed');
  assert.deepEqual((await turn(first, 'Yes')).data.messages, []);
  await turn(later, 'Tomorrow afternoon');
  await turn(later, 'Yes');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].slot, 'afternoon');
  assert.equal(store.metrics().contacted, 1);
});

test('prepaid and return clarifications are saved and keep the pending proposal', async t => {
  for (const [reason, first, question, answer] of [
    ['COD_NOT_READY', 'Can I pay online instead?', 'Will I get a link tomorrow?', /official Dellivery payment link/],
    ['CUSTOMER_REFUSED', 'Return it please.', 'What happens after the return?', /back to the seller/]
  ]) {
    const mock = mockTms({ reason });
    const { request } = await listen(t, mock);
    const id = (await open(request)).data.conversation_id;
    const turn = text => request(`${startPath}/${id}/messages`, { text });
    await turn(first);
    const before = await request(`/api/ops/cases/${id}`, undefined, opsAuth);
    const token = before.data.chat_path.split('#').at(-1);
    const reply = (await turn(question)).data.messages[0].text;
    assert.match(reply, answer);
    const chat = (await request(`/api/chat/${token}`)).data;
    assert.equal(chat.state, 'awaiting_confirmation');
    assert.equal(chat.messages.at(-1).text, reply);
    const after = (await request(`/api/ops/cases/${id}`, undefined, opsAuth)).data;
    assert.ok(after.timeline.some(entry => entry.event === 'Agent message' && entry.detail === reply));
    assert.equal(mock.writes.length, 0);
    await turn('Yes');
    assert.equal(mock.effects.size, 1);
  }
});

test('a rejected address write allows a corrected PIN and a fresh confirmation', async t => {
  const mock = mockTms({ address: true, rejectAddressPin: '400021' });
  const { request } = await listen(t, mock);
  const id = (await open(request)).data.conversation_id;
  const path = `${startPath}/${id}/messages`;
  const turn = async text => (await request(path, { text })).data.messages[0].text;
  await turn('House 27, Private Test Lane, Near Test Park, PIN 400021');
  assert.match(await turn('Yes'), /could not save/);
  assert.equal(mock.effects.size, 0);
  assert.match(await turn('560038'), /check the corrected address/);
  assert.equal(mock.effects.size, 0);
  assert.match(await turn('Yes'), /address has been updated/);
  assert.equal(mock.effects.size, 1);
  const writes = mock.writes.map(write => JSON.parse(write.payload).pincode);
  assert.deepEqual(writes, ['400021', '560038']);
  const ops = (await request(`/api/ops/cases/${id}`, undefined, opsAuth)).data;
  assert.equal(ops.state, 'address_updated');
  assert.equal(ops.timeline.filter(entry => entry.event === 'Address updated').length, 1);
});

test('manual takeover pauses the pending agent confirmation and reminder', async t => {
  let now = clock().getTime();
  const mock = mockTms({ reason: 'COD_NOT_READY' });
  const { request, conversations } = await listen(t, mock, {}, () => new Date(now));
  const id = (await open(request)).data.conversation_id;
  const ops = `/api/ops/cases/${id}`;
  const turn = text => request(`${startPath}/${id}/messages`, { text });
  await turn('Can I pay online instead?');
  const takeover = await request(ops + '/ownership', { owner: 'ops' }, opsAuth);
  assert.equal(takeover.data.owner, 'ops');
  const agentCount = takeover.data.messages.filter(entry => entry.actor === 'agent').length;
  assert.deepEqual((await turn('Yes, correct')).data.messages, []);
  now += 120 * 60_000;
  await conversations.processReminders();
  const details = (await request(ops, undefined, opsAuth)).data;
  assert.equal(details.messages.filter(entry => entry.actor === 'agent').length, agentCount);
  assert.equal(details.timeline.some(entry => entry.event === 'Reminder sent'), false);
  assert.equal(mock.writes.length, 0);
});
