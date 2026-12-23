import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { geminiAgent } from './agent.mjs';
import { AppError, brandPolicies, Conversations } from './conversations.mjs';
import { Store } from './store.mjs';
import { TmsClient, TmsError } from './tms.mjs';
import { twilioDemo, VoiceFollowUp } from './voice.mjs';
import { localSpeechRecognizer } from './speech.mjs';
import { ndrPoller } from './worker.mjs';

const clientFiles = new Map([
  ['/', ['index.html', 'text/html']],
  ['/chat', ['index.html', 'text/html']],
  ['/ops', ['index.html', 'text/html']],
  ['/app.mjs', ['app.mjs', 'text/javascript']],
  ['/voice-audio.mjs', ['voice-audio.mjs', 'text/javascript']],
  ['/voice-capture.mjs', ['voice-capture.mjs', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']]
]);
const asset = name => readFileSync(new URL(`../public/${name}`, import.meta.url));
const hash = value => createHash('sha256').update(value).digest();

function buildRevision() {
  try {
    const revision = readFileSync(new URL('./build-revision.txt', import.meta.url), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(revision)) return revision;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function reply(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function field(body, name, max) {
  if (typeof body?.[name] !== 'string' || !body[name].trim() || body[name].length > max) {
    throw new AppError(400, `Provide a valid ${name}.`);
  }
  return body[name].trim();
}

function customerText(body) {
  field(body, 'text', 1200);
  return body.text;
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new AppError(415, 'Use application/json.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) throw new AppError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new AppError(400, 'Request body must be a JSON object.');
  }
}

async function readVoiceAudio(request) {
  if (request.headers['content-type'] !== 'application/octet-stream') throw new AppError(415, 'Send PCM audio.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 192_000) throw new AppError(413, 'Voice clips can be up to six seconds.');
    chunks.push(chunk);
  }
  if (size % 2) throw new AppError(400, 'Audio must contain complete PCM samples.');
  return Buffer.concat(chunks);
}

function checkAwb(body) {
  const awb = field(body, 'awb', 100);
  if (!/^[a-z0-9_-]+$/i.test(awb)) throw new AppError(400, 'Provide a valid awb.');
  return awb;
}

function positive(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`Set ${name} to a positive number`);
  return number;
}

export function createApp({
  env = process.env, fetchImpl, voiceFetchImpl, clock = () => new Date(), retryDelay, recoverInterval = 5000, tmsTiming,
  agent = env.GEMINI_API_KEY ? geminiAgent({ key: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }) : undefined,
  recognizeSpeech = localSpeechRecognizer(env.VOICE_ASR_PYTHON)
} = {}) {
  const revision = buildRevision();
  const store = new Store(env.DB_PATH || 'data/rescue.sqlite', env.APP_ENCRYPTION_KEY || '');
  const tms = new TmsClient(env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net', { fetchImpl, retryDelay, ...tmsTiming });
  const phone = twilioDemo(env, voiceFetchImpl);
  const voice = new VoiceFollowUp(store, { enabled: env.ENABLE_WEB_VOICE === '1', phone, recognize: recognizeSpeech,
    ringSeconds: positive(env.VOICE_RING_SECONDS, 120, 'VOICE_RING_SECONDS') });
  const conversations = new Conversations(store, tms, {
    clock, policies: brandPolicies(env.BRAND_POLICIES), agent, voice,
    reminderMinutes: positive(env.REMINDER_MINUTES, 60, 'REMINDER_MINUTES'),
    handoffMinutes: positive(env.HANDOFF_MINUTES, 30, 'HANDOFF_MINUTES')
  });
  const opsEnabled = Boolean(env.OPS_USERNAME && env.OPS_PASSWORD);
  const opsAuth = opsEnabled ? hash(`${env.OPS_USERNAME}:${env.OPS_PASSWORD}`) : null;
  const seededDemo = env.ENABLE_SANDBOX_SEED === '1' && Boolean(env.TMS_API_KEY);
  const evalEnabled = env.ENABLE_EVAL_API === '1';
  const pilotSpend = env.PILOT_SPEND_INR ? Number(env.PILOT_SPEND_INR) : null;
  if (pilotSpend !== null && (!Number.isFinite(pilotSpend) || pilotSpend < 0)) throw new Error('Set PILOT_SPEND_INR to a non-negative number');

  function authorize(request, response) {
    if (!opsEnabled) throw new AppError(503, 'Configure an operator login before opening the ops console.');
    const auth = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(request.headers.authorization ?? '');
    if (auth && timingSafeEqual(hash(Buffer.from(auth[1], 'base64')), opsAuth)) return true;
    response.setHeader('www-authenticate', 'Basic realm="Dellivery operations", charset="UTF-8"');
    reply(response, 401, { error: 'Operator sign-in required.' });
    return false;
  }

  function opsDetail(item) {
    return {
      id: item.id, awb: item.awb, brand: item.brand, reason: item.reason,
      state: store.suppressed(item.contact_key) ? 'opted_out' : item.state,
      owner: item.owner, language: item.language, delivery_status: item.delivery_status,
      proposed_date: item.proposed_date, proposed_slot: item.proposed_slot,
      chat_path: `/chat#${item.chat_token}`, timeline: store.timeline(item.id), messages: store.conversationMessages(item.id)
    };
  }

  const server = createServer(async (request, response) => {
    const method = request.method;
    const path = (request.url ?? '/').split('?')[0];
    response.setHeader('cache-control', 'no-store');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('content-security-policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      if (method === 'GET' && path === '/healthz') {
        if (revision) response.setHeader('x-app-revision', revision);
        return reply(response, 200, { status: 'ok' });
      }
      if (path.startsWith('/api/eval/')) {
        if (!evalEnabled) throw new AppError(404, 'Route not found.');
        if (method === 'POST' && path === '/api/eval/conversations') {
          const body = await readJson(request);
          const apiKey = field(body, 'tms_api_key', 512);
          if (/\s|[^\x21-\x7e]/.test(apiKey)) throw new AppError(400, 'Provide a valid tms_api_key.');
          const item = await conversations.start(checkAwb(body), apiKey);
          return reply(response, 200, conversations.evalOpening(item));
        }
        const incoming = /^\/api\/eval\/conversations\/([a-f0-9-]{36})\/messages$/.exec(path);
        if (method === 'POST' && incoming) {
          const body = await readJson(request);
          const messages = await conversations.receive(incoming[1], customerText(body));
          return reply(response, 200, { messages });
        }
        throw new AppError(404, 'Route not found.');
      }

      const chat = /^\/api\/chat\/([A-Za-z0-9_-]{32})(\/(?:messages|voice(?:\/turn)?))?$/.exec(path);
      if (chat) {
        const item = store.byChatToken(chat[1]);
        if (!item) throw new AppError(404, 'Conversation not found.');
        if (method === 'GET' && !chat[2]) return reply(response, 200, conversations.chat(item));
        if (method === 'POST' && chat[2] === '/voice') {
          const { action, turn } = await readJson(request);
          if (!['answer', 'decline', 'complete', 'heard', 'hangup'].includes(action)) throw new AppError(400, 'Choose a supported voice action.');
          return reply(response, 200, await conversations.voiceReply(item.id, action, turn));
        }
        if (method === 'POST' && chat[2] === '/voice/turn') {
          const turnHeader = request.headers['x-voice-turn'];
          if (!/^\d{1,2}$/.test(turnHeader ?? '')) throw new AppError(400, 'Provide the current voice turn.');
          const data = await conversations.voiceTurn(item.id, Number(turnHeader), await readVoiceAudio(request), () => !response.destroyed);
          if (!response.destroyed) return reply(response, 200, data);
          return;
        }
        if (method === 'POST' && chat[2] === '/messages') {
          const body = await readJson(request);
          try {
            await conversations.receive(item.id, customerText(body));
          } catch (error) {
            if (!(error instanceof TmsError && error.retryable)) throw error;
            return reply(response, 202, conversations.chat(store.case(item.id)));
          }
          return reply(response, 200, conversations.chat(store.case(item.id)));
        }
        throw new AppError(404, 'Route not found.');
      }

      if (path === '/ops' || path.startsWith('/api/ops/')) {
        if (!authorize(request, response)) return;
        if (method === 'GET' && path === '/api/ops/cases') {
          const params = new URL(request.url, 'http://localhost').searchParams;
          const page = Number(params.get('page') ?? 1);
          if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) throw new AppError(400, 'Invalid queue page.');
          const pageSize = 50;
          const rows = store.recentCases({
            query: (params.get('q') ?? '').trim().toLowerCase().slice(0, 100),
            reason: params.get('reason') ?? '', state: params.get('state') ?? '', owner: params.get('owner') ?? '',
            offset: (page - 1) * pageSize, limit: pageSize + 1
          });
          const metrics = store.metrics();
          return reply(response, 200, {
            cases: rows.slice(0, pageSize), page, has_next: rows.length > pageSize, metrics: { ...metrics,
              cost_per_rescued_inr: pilotSpend !== null && metrics.rescued ? pilotSpend / metrics.rescued : null
            }, can_start: Boolean(env.TMS_API_KEY), can_seed: seededDemo, can_phone_demo: seededDemo && Boolean(phone)
          });
        }
        if (method === 'POST' && path === '/api/ops/cases') {
          if (!env.TMS_API_KEY) throw new AppError(503, 'Configure a sandbox TMS key in the app environment.');
          const body = await readJson(request);
          const item = await conversations.start(checkAwb(body), env.TMS_API_KEY);
          return reply(response, 201, opsDetail(item));
        }
        if (method === 'POST' && path === '/api/ops/demo') {
          if (!seededDemo) throw new AppError(404, 'Demo shipment creation is disabled.');
          const body = await readJson(request);
          const voiceDemo = body.voice_demo;
          if (voiceDemo !== undefined && !['web', 'phone'].includes(voiceDemo)) throw new AppError(400, 'Choose a supported voice demo.');
          if (voiceDemo === 'phone' && !phone) throw new AppError(503, 'Phone demo configuration is required.');
          const reason = body.reason_code ?? 'CUSTOMER_NOT_REACHABLE';
          if (!['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'COD_NOT_READY', 'CUSTOMER_REFUSED'].includes(reason)) {
            throw new AppError(400, 'Choose a supported demo reason.');
          }
          const scope = store.scopeFor(env.TMS_API_KEY);
          const event = await tms.request('/v1/sandbox/ndr', {
            key: env.TMS_API_KEY,
            scope,
            operationKey: randomUUID(),
            body: JSON.stringify({
              reason_code: reason, language: 'en', customer_name: 'Demo customer'
            })
          });
          if (typeof event?.awb !== 'string') throw new TmsError(502, true);
          const item = await conversations.start(event.awb, env.TMS_API_KEY, voiceDemo);
          return reply(response, 201, opsDetail(item));
        }
        const detail = /^\/api\/ops\/cases\/([a-f0-9-]{36})$/.exec(path);
        if (method === 'GET' && detail) {
          const item = store.case(detail[1]);
          if (!item) throw new AppError(404, 'Case not found.');
          return reply(response, 200, opsDetail(item));
        }
        const action = /^\/api\/ops\/cases\/([a-f0-9-]{36})\/(ownership|messages)$/.exec(path);
        if (method === 'POST' && action) {
          const body = await readJson(request);
          if (action[2] === 'messages') return reply(response, 200, opsDetail(await conversations.operatorReply(action[1], field(body, 'template', 35))));
          if (!['agent', 'ops'].includes(body.owner)) throw new AppError(400, 'Choose agent or ops ownership.');
          return reply(response, 200, opsDetail(await conversations.assign(action[1], body.owner)));
        }
      }

      if (method === 'GET' && clientFiles.has(path)) {
        const [file, type] = clientFiles.get(path);
        response.writeHead(200, { 'content-type': `${type}; charset=utf-8` });
        return response.end(asset(file));
      }
      throw new AppError(404, 'Route not found.');
    } catch (error) {
      if (error instanceof AppError) return reply(response, error.status, { error: error.message });
      if (error instanceof TmsError) {
        const status = error.retryable ? 503 : error.status;
        return reply(response, status, {
          error: error.retryable ? 'TMS confirmation is pending. Try again shortly.' : 'The TMS rejected this request.'
        });
      }
      console.error('App request failed');
      return reply(response, 500, { error: 'The app could not complete this request.' });
    }
  });

  if (recoverInterval > 0) {
    let recovering = false;
    const timer = setInterval(async () => {
      if (recovering) return;
      recovering = true;
      try {
        await conversations.processReminders();
        await conversations.recover();
      } catch {
        console.error('Background reminder or write recovery failed');
      } finally {
        recovering = false;
      }
    }, recoverInterval);
    timer.unref();
    server.on('close', () => clearInterval(timer));
  }
  let poll;
  if (env.ENABLE_NDR_POLL === '1' && env.TMS_API_KEY) {
    poll = ndrPoller({ tms, store, conversations, key: env.TMS_API_KEY, clock,
      lookbackMinutes: positive(env.NDR_LOOKBACK_MINUTES, 30, 'NDR_LOOKBACK_MINUTES') });
    const trigger = () => poll().catch(() => { console.error('TMS polling sweep will retry'); });
    const timer = setInterval(trigger, Math.max(10, positive(env.NDR_POLL_SECONDS, 20, 'NDR_POLL_SECONDS')) * 1000);
    timer.unref();
    server.once('listening', trigger);
    server.on('close', () => clearInterval(timer));
  }
  return { server, store, conversations, poll };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.GEMINI_API_KEY?.trim()) throw new Error('Set GEMINI_API_KEY to start the Gemini agent.');
  const { server } = createApp();
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  server.listen(port, host, () => console.log(`Dellivery is listening at http://${host}:${server.address().port}`));
}
