const prompts = {
  en: ['en-IN', 'Hi, this is Dellivery. We could not reach you about your delivery. Please reply in the Dellivery chat so we can help. If you do not want further contact, type STOP in the chat. Thank you.'],
  hinglish: ['en-IN', 'Namaste, Dellivery se. Aapki delivery ke liye hum aapse baat nahi kar paaye. Madad ke liye Dellivery chat mein reply kijiye. Aur message nahi chahiye toh chat mein STOP likhiye. Shukriya.'],
  hi: ['hi-IN', 'नमस्ते, यह डेलिवरी है। आपकी डिलीवरी के बारे में हम आपसे बात नहीं कर पाए। मदद के लिए डेलिवरी चैट में जवाब दें। आगे संपर्क बंद करने के लिए चैट में S T O P लिखें। धन्यवाद।'],
  ta: ['ta-IN', 'வணக்கம், இது டெல்லிவரி. உங்கள் டெலிவரி குறித்து உங்களைத் தொடர்பு கொள்ள முடியவில்லை. உதவிக்கு டெல்லிவரி அரட்டையில் பதிலளியுங்கள். தொடர்பை நிறுத்த அரட்டையில் S T O P என்று எழுதுங்கள். நன்றி.']
};

function voiceMessage(language) {
  const [locale, text] = prompts[language] ?? prompts.en;
  return { locale, text };
}

const phoneNumber = /^\+[1-9]\d{7,14}$/;
const callSid = /^CA[a-f0-9]{32}$/i;
const livePhone = new Set(['queued', 'ringing', 'in-progress']);
const failedPhone = new Set(['busy', 'failed', 'no-answer', 'canceled']);

// The TMS sandbox generates synthetic phone numbers. A phone demo calls only
// the destination configured by the operator, never a number from an NDR.
export function twilioDemo(env, fetchImpl = globalThis.fetch) {
  if (env.ENABLE_TWILIO_VOICE_DEMO !== '1') return null;
  const { TWILIO_ACCOUNT_SID: account, TWILIO_AUTH_TOKEN: token, TWILIO_FROM: from, TWILIO_TEST_TO: to } = env;
  if (!/^AC[a-f0-9]{32}$/i.test(account ?? '') || !token || !phoneNumber.test(from ?? '') || !phoneNumber.test(to ?? '')) {
    throw new Error('Configure the Twilio account, sender, and approved test destination.');
  }
  const calls = `https://api.twilio.com/2010-04-01/Accounts/${account}/Calls`;
  const auth = 'Basic ' + Buffer.from(`${account}:${token}`).toString('base64');

  async function request(sid, values) {
    if (sid !== null && !callSid.test(sid ?? '')) throw new Error('Invalid call reference.');
    const suffix = sid ? `/${sid}.json` : '.json';
    const response = await fetchImpl(calls + suffix, {
      method: values ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: auth, ...(values ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: values && new URLSearchParams(values)
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { rejected: response.status >= 400 && response.status < 500 };
    }
    return response.json();
  }

  return {
    async dial() {
      const { text } = voiceMessage('en');
      const result = await request(null, { To: to, From: from, Timeout: '25',
        Twiml: `<Response><Say language="en-US">${text}</Say><Hangup/></Response>` });
      return { sid: callSid.test(result.sid ?? '') ? result.sid : null, rejected: result.rejected };
    },
    async status(sid) { return (await request(sid)).status; },
    async cancel(sid) {
      const status = (await request(sid)).status;
      if (!livePhone.has(status)) return status === 'completed' || failedPhone.has(status);
      const result = await request(sid, { Status: status === 'in-progress' ? 'completed' : 'canceled' });
      return result.status === 'completed' || result.status === 'canceled';
    }
  };
}

const second = 1000;
const minute = 60 * second;
const customerStates = new Set(['ringing', 'answered']);
const rescheduleReasons = new Set(['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED']);
export const saySlot = 'Tell me a delivery day and time, for example, tomorrow afternoon.';

export class VoiceFollowUp {
  constructor(store, { enabled = false, phone = null, recognize = null, ringSeconds = 120 } = {}) {
    this.store = store;
    this.enabled = enabled;
    this.phone = phone;
    this.recognize = recognize;
    this.ringMs = ringSeconds * second;
  }

  plan(id, demo) {
    if (!demo && !this.enabled) return;
    this.store.run('INSERT INTO voice_calls(case_id, mode, demo) VALUES (?, ?, ?)', id, demo === 'phone' ? 'phone' : 'web', Number(Boolean(demo)));
  }

  #deadline(id, at) {
    this.store.run('UPDATE case_controls SET handoff_at = ? WHERE case_id = ?', at, id);
  }

  #transition(id, state, event, detail) {
    this.store.run('UPDATE voice_calls SET state = ? WHERE case_id = ?', state, id);
    this.store.event(id, event, detail);
  }

  #offer(id, call, now) {
    const expiry = now + this.ringMs;
    this.store.transaction(() => {
      this.store.run('UPDATE voice_calls SET expires_at = ? WHERE case_id = ?', expiry, id);
      this.#deadline(id, expiry);
      if (call.mode === 'web') this.#transition(id, 'ringing', 'Voice call offered', 'Incoming call in the customer web chat after one unanswered reminder.');
      else this.#transition(id, 'dispatching', 'Voice call requested', 'One outbound call to the approved phone demo destination.');
    });
    return expiry;
  }

  async #dial(id, now, expiry) {
    const attempt = await this.phone?.dial().catch(() => null);
    this.store.transaction(() => {
      if (attempt?.sid) {
        this.store.run('UPDATE voice_calls SET provider_sid = ? WHERE case_id = ?', attempt.sid, id);
        this.#transition(id, 'calling', 'Voice call accepted by provider', 'Waiting for the phone provider to report the result.');
        this.#deadline(id, Math.min(now + 5 * second, expiry));
      } else if (attempt?.rejected || !this.phone) {
        this.#transition(id, 'failed', 'Voice call failed', 'Provider configuration or request rejected. An operator will review.');
      } else {
        this.#transition(id, 'uncertain', 'Voice call unconfirmed', 'The create response was inconclusive. The call will not be redialed automatically.');
      }
    });
    return Boolean(attempt?.sid);
  }

  async due(item, now) {
    const call = this.store.voiceCall(item.id);
    if (!call) return false;
    const id = item.id;
    if (call.state === 'waiting') {
      if (now - item.handoff_at > 5 * minute) {
        this.close(id, 'expired', 'Voice call skipped', 'The no-reply voice window expired while the service was unavailable.');
        return false;
      }
      const expiry = this.#offer(id, call, now);
      return call.mode === 'web' || await this.#dial(id, now, expiry);
    }
    if (call.state === 'calling' && now < call.expires_at) {
      const status = await this.phone?.status(call.provider_sid).catch(() => null);
      if (status === 'completed') {
        this.store.transaction(() => {
          this.#transition(id, 'completed', 'Voice call completed', 'Phone provider reported completion. Waiting for a chat reply.');
          this.#deadline(id, now + 5 * minute);
        });
        return true;
      }
      if (failedPhone.has(status)) {
        this.close(id, 'failed', 'Voice call ended', `Phone provider result: ${status}.`);
        return false;
      }
      this.#deadline(id, Math.min(now + 5 * second, call.expires_at));
      return true;
    }
    if (call.state === 'ringing') this.close(id, 'missed', 'Voice call missed', 'The browser call was unanswered.');
    if (call.state === 'answered') this.close(id, 'ended', 'Voice call ended', 'The customer answered the browser call. No chat reply followed.');
    if (call.state === 'calling') {
      await this.cancel(id);
      return false;
    }
    if (call.state === 'dispatching') {
      this.close(id, 'uncertain', 'Voice call unconfirmed', 'The provider result could not be verified. No automatic redial.');
    }
    return false;
  }

  close(id, state, event, detail) {
    this.store.transaction(() => this.#transition(id, state, event, detail));
  }

  async cancel(id) {
    const call = this.store.voiceCall(id);
    if (!call || !['waiting', 'ringing', 'answered', 'calling', 'dispatching'].includes(call.state)) return;
    this.close(id, 'cancelled', 'Voice follow-up cancelled', 'The case no longer needs automated voice outreach.');
    if (call.state === 'calling' && call.provider_sid) {
      const confirmed = await this.phone?.cancel(call.provider_sid).catch(() => false);
      if (!confirmed) this.store.event(id, 'Voice cancellation unconfirmed', 'The call may already have connected.');
    }
  }

  view(item, now) {
    if (item.owner !== 'agent' || this.store.suppressed(item.contact_key)) return null;
    const call = this.store.voiceCall(item.id);
    if (call?.mode !== 'web' || !customerStates.has(call.state) || now >= call.expires_at) return null;
    const session = this.store.voiceSession(item.id);
    if (item.state !== 'awaiting_details' && !(session && item.state === 'awaiting_confirmation')) return null;
    if (session && call.state === 'answered') return {
      state: call.state, two_way: true, text: session.prompt, locale: 'en-IN', turn: session.turn,
      heard: Boolean(session.heard), sample_allowed: Boolean(call.demo)
    };
    return { state: call.state, ...(call.state === 'answered' ? voiceMessage(item.language) : {}) };
  }

  advance(item, prompt) {
    const reviewed = item.state === 'awaiting_confirmation' && item.pending_action === 'reattempt';
    this.store.run('UPDATE voice_sessions SET turn = turn + 1, heard = 0, prompt = ?, proposed_date = ?, proposed_slot = ? WHERE case_id = ?',
      prompt, reviewed ? item.proposed_date : null, reviewed ? item.proposed_slot : null, item.id);
  }

  finish(id, detail) {
    this.store.transaction(() => {
      this.#deadline(id, null);
      this.#transition(id, 'completed', 'Voice call completed', detail);
    });
  }

  respond(item, action, now, turn) {
    const call = this.view(item, now);
    if (!call) return false;
    if (action === 'heard') {
      if (!call.two_way || turn !== call.turn) return false;
      this.store.run('UPDATE voice_sessions SET heard = 1 WHERE case_id = ?', item.id);
      return true;
    }
    if (action === 'complete' ? call.state !== 'answered' || call.two_way : call.state !== 'ringing') return false;
    this.store.transaction(() => {
      if (action === 'answer') {
        const expiry = now + 5 * minute;
        this.store.run('UPDATE voice_calls SET expires_at = ? WHERE case_id = ?', expiry, item.id);
        this.#deadline(item.id, expiry);
        this.#transition(item.id, 'answered', 'Voice call answered', 'Customer accepted the browser call.');
        if (this.recognize && item.language === 'en' && rescheduleReasons.has(item.reason)) {
          this.store.run('INSERT INTO voice_sessions(case_id, prompt) VALUES (?, ?)', item.id,
            `Hello, this is Dellivery. I can help schedule another delivery. ${saySlot} You can say stop at any time.`);
        }
      } else if (action === 'decline') {
        this.#transition(item.id, 'declined', 'Voice call declined', 'Customer declined the browser call.');
        this.#deadline(item.id, now);
      } else {
        this.#transition(item.id, 'completed', 'Voice call completed', 'The browser reported that the voice message finished.');
      }
    });
    return true;
  }
}
