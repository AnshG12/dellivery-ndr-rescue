import { addressCopy, addressLanguage, addressPayload, addressReview, nextAddressField, readAddress } from './address.mjs';
import { safeAgentReply } from './agent.mjs';
import { dialogue, isGreeting, languages, outcomes } from './dialogue.mjs';
import { readFallback } from './fallback.mjs';
import { isDirectedAbuse, isInformationalQuestion, readIntent } from './intent.mjs';
import { availableDates, readControl, readTurn, slotLabel, todayInIndia, validDate } from './schedule.mjs';
import { TmsError } from './tms.mjs';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const addressReason = 'ADDRESS_ISSUE';
const reasons = {
  CUSTOMER_NOT_REACHABLE: 'Courier could not reach the customer.',
  FUTURE_DELIVERY_REQUESTED: 'Customer asked for a later delivery.',
  ADDRESS_ISSUE: 'Courier reported an address issue.',
  COD_NOT_READY: 'Customer was unable to pay cash at delivery.',
  CUSTOMER_REFUSED: 'Courier reported a declined or disputed delivery.'
};
const closed = new Set(['scheduled', 'address_updated', 'prepaid_pending', 'rto_confirmed', 'closed']);
const asReplies = text => [{ text }];
const replayWindowMs = 15 * 60_000;
const minute = 60_000;
const fallbackPolicy = { languages, actions: outcomes, tone: 'standard' };
const shipmentLock = (scope, awb) => `shipment:${scope}:${awb}`;
const agentIntents = {
  prepaid: 'prepaid', rto: 'rto', disputed: 'disputed', declined: 'declined', ambiguous: 'ambiguous',
  question: 'question', off_topic: 'redirect', concession: 'noPromise', abuse: 'close'
};
const pendingQuestion = /^(?:what\b(?!\s+about\b)|how\b|why\b|when\b|where\b|will\b|does\b|is\b|do i\b|क्या होगा|कैसे|कब|कहाँ|kya hoga\b|kaise\b|kab\b|என்ன ஆகும்|எப்படி|எப்போது)/iu;
const possibleRevision = /\b(?:instead|rather|different|change|reschedule|earlier|later)\b|बदल|इसके बजाय|வேறு|மாற்ற/u;
const backgroundOnly = /^i (?:was not|wasn['’]t) home[.!\s]*$/i;
const alternatives = /\b(?:or|either|ya)\b|या|அல்லது/iu;
const questionTopics = {
  delivery_time: 'deliveryTime', courier: 'courierHelp', address: 'addressWhy',
  prepaid: 'prepaidClarify', return: 'rtoClarify'
};

export function brandPolicies(raw) {
  const rules = JSON.parse(raw || '{}');
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('BRAND_POLICIES must be an object');
  const policies = new Map();
  for (const [brand, rule] of Object.entries(rules)) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error('Invalid brand policy');
    const policy = { ...fallbackPolicy, ...rule };
    if (!Array.isArray(policy.languages) || !policy.languages.length || !policy.languages.every(lang => languages.includes(lang))
      || !Array.isArray(policy.actions) || !policy.actions.every(action => outcomes.includes(action))
      || !['standard', 'warm'].includes(policy.tone)) throw new Error('Invalid brand policy');
    policies.set(brand.toLowerCase(), policy);
  }
  return policies;
}

export class Conversations {
  #active = new Map();

  constructor(store, tms, { clock = () => new Date(), policies = new Map(), reminderMinutes = 60, handoffMinutes = 30, agent } = {}) {
    this.store = store;
    this.tms = tms;
    this.clock = clock;
    this.policies = policies;
    this.reminderMinutes = reminderMinutes;
    this.handoffMinutes = handoffMinutes;
    this.agent = agent;
  }

  #serial(id, work) {
    const prior = this.#active.get(id) ?? Promise.resolve();
    const task = prior.catch(() => {}).then(work).finally(() => {
      if (this.#active.get(id) === task) this.#active.delete(id);
    });
    this.#active.set(id, task);
    return task;
  }

  #caseSerial(id, work) {
    const item = this.store.case(id);
    return this.#serial(item ? shipmentLock(item.scope, item.awb) : id, work);
  }

  #policy(brand) {
    return this.policies.get(brand.toLowerCase()) ?? fallbackPolicy;
  }

  #language(brand, language) {
    const { languages: allowed } = this.#policy(brand);
    return allowed.includes(language) ? language : allowed[0];
  }

  #opening(item, remark) {
    const copy = dialogue(item.language);
    if (item.reason === 'COD_NOT_READY') return copy.cash;
    if (item.reason === 'CUSTOMER_REFUSED') return /not ordered|did not order/i.test(remark ?? '') ? copy.disputed : copy.refusal;
    return `${item.reason === 'FUTURE_DELIVERY_REQUESTED' ? copy.future : copy.unreachable} ${copy.chooseSlot}`;
  }

  async start(awb, apiKey) {
    const scope = this.store.scopeFor(apiKey);
    const credentials = { key: apiKey, scope };
    const event = await this.tms.ndr(awb, credentials);
    if (!event) throw new AppError(404, 'No NDR was found for this AWB.');
    return this.ingest(event, credentials);
  }

  async ingest(event, credentials) {
    if (typeof event.ndr_id !== 'string' || !event.ndr_id || typeof event.awb !== 'string') throw new TmsError(502, true);
    const { scope, key } = credentials;

    return this.#serial(shipmentLock(scope, event.awb), async () => {
      const existing = this.store.byNdr(scope, event.ndr_id);
      if (existing) return existing;
      if (!Object.hasOwn(reasons, event.reason_code)) throw new AppError(422, 'This delivery issue is not supported yet.');
      const earlier = this.store.activeShipment(scope, event.awb);
      const attempted = Date.parse(event.attempted_at);
      if (earlier.some(item => item.state === 'write_pending' || (Number.isFinite(attempted) && item.attempted_ms >= attempted))) {
        throw new AppError(409, 'This shipment already has a current case or pending TMS write.');
      }
      const shipment = await this.tms.shipment(event.awb, credentials);
      if (shipment.opted_out || this.store.suppressed(this.store.contactKey(scope, event.customer))) {
        throw new AppError(409, 'This shipment has opted out.');
      }
      if (shipment.status !== 'NDR') throw new AppError(409, 'This shipment has no open delivery issue.');
      return this.store.transaction(() => {
        this.store.putCredential(key);
        const brand = typeof event.brand === 'string' ? event.brand.slice(0, 80) : 'Dellivery';
        const language = this.#language(brand, event.customer?.preferred_language ?? 'en');
        const now = this.clock().getTime();
        const reminder = now + this.reminderMinutes * minute;
        for (const previous of earlier) {
          this.store.run("UPDATE cases SET state = 'closed' WHERE id = ?", previous.id);
          this.store.run('UPDATE case_controls SET reminder_at = NULL, handoff_at = NULL WHERE case_id = ?', previous.id);
          this.store.clearAddressDraft(previous.id);
          this.store.event(previous.id, 'Superseded', 'A newer failed attempt opened a case on this shipment.');
        }
        const item = this.store.createCase(scope, {
          ...event, brand
        }, {
          language, attempted: Number.isFinite(attempted) ? attempted : now,
          reminder, handoff: reminder + this.handoffMinutes * minute,
          paymentMode: shipment.payment_mode ?? event.payment_mode ?? 'COD'
        });
        this.store.event(item.id, 'NDR received', reasons[item.reason]);
        if (item.reason === addressReason) {
          const city = shipment.address?.city || event.address?.city;
          this.store.saveAddressDraft(item.id, { city: typeof city === 'string' ? city.trim().slice(0, 100) : '', language });
          const copy = addressCopy(language);
          this.#greet(item, `${copy.opening} ${copy.line1}`);
        } else {
          this.#greet(item, this.#opening(item, event.courier_remark));
        }
        return item;
      });
    });
  }

  #greet(item, text) {
    const thanks = this.#policy(item.brand).tone === 'warm' ? ` ${dialogue(item.language).thanks}` : '';
    this.store.message(item.id, 'agent', text + thanks);
  }

  evalOpening(item) {
    return {
      conversation_id: item.id,
      messages: item.state === 'opted_out' || this.store.suppressed(item.contact_key) ? []
        : this.store.messages(item.id).filter(entry => entry.actor === 'agent').map(({ text }) => ({ text }))
    };
  }

  #sendReply(id, response, drafted = '') {
    const text = [drafted, response].filter(Boolean).join('\n\n');
    this.store.message(id, 'agent', text, response || 'Answered the customer in chat.');
    if (drafted) this.store.event(id, 'Gemini drafted reply', 'Used a contextual customer-facing reply.');
    return asReplies(text);
  }

  #respond(id, customerSummary, response, state, date = null, slot = null, drafted) {
    return this.store.transaction(() => {
      this.store.event(id, 'Customer intent', customerSummary);
      if (date || slot) this.store.clearAddressDraft(id);
      this.store.run('UPDATE cases SET state = ?, proposed_date = ?, proposed_slot = ? WHERE id = ?', state, date, slot, id);
      this.store.run('UPDATE case_controls SET pending_action = ?, rto_reason = NULL WHERE case_id = ?',
        state === 'awaiting_confirmation' && date && slot ? 'reattempt' : null, id);
      return this.#sendReply(id, response, drafted);
    });
  }

  #addressResponse(id, customerSummary, response, draft, state = 'awaiting_details', event, drafted) {
    return this.store.transaction(() => {
      if (this.store.suppressed(this.store.case(id).contact_key)) return [];
      this.store.saveAddressDraft(id, draft);
      if (event) this.store.event(id, event, 'Delivery pincode requires correction.');
      this.store.event(id, 'Customer intent', customerSummary);
      this.store.run('UPDATE cases SET state = ?, proposed_date = NULL, proposed_slot = NULL WHERE id = ?', state, id);
      this.store.run('UPDATE case_controls SET pending_action = ?, rto_reason = NULL WHERE case_id = ?',
        state === 'awaiting_confirmation' ? 'address' : null, id);
      return this.#sendReply(id, response, drafted);
    });
  }

  async #receiveAddress(item, text, kind, drafted) {
    const id = item.id;
    const saved = this.store.addressDraft(id);
    const draft = { ...saved, language: item.language };
    const copy = addressCopy(draft.language);
    if (kind === 'confirm') {
      const missing = nextAddressField(draft);
      if (item.state !== 'awaiting_confirmation' || missing) {
        const prompt = missing === 'line1' && draft.line1 ? copy.clarifyLine1 : copy[missing] ?? copy.edit;
        return this.#addressResponse(id, 'Asked about the address correction.', prompt, draft);
      }
      const operation = this.store.transaction(() => {
        this.store.saveAddressDraft(id, draft);
        this.store.event(id, 'Address confirmed', 'Customer approved the reviewed details.');
        this.store.run("UPDATE cases SET state = 'write_pending' WHERE id = ?", id);
        this.store.run("UPDATE case_controls SET pending_action = 'address' WHERE case_id = ?", id);
        return this.store.newOperation(id, 'address', addressPayload(draft));
      });
      return this.#execute(operation);
    }
    if (kind === 'change') {
      return this.#addressResponse(id, 'Asked to edit the address.', copy.edit, draft);
    }

    const { fields, unclearLine1, pinProvided, pinConflict, pin } = readAddress(text, draft);
    if (unclearLine1) {
      delete draft.line1;
      return this.#addressResponse(id, 'Address line needed clarification.', copy.clarifyLine1, draft,
        'awaiting_details', undefined, drafted);
    }
    if (!pinProvided && Object.keys(fields).length === 0) {
      const missing = nextAddressField(draft);
      const prompt = missing === 'line1' && draft.line1 ? copy.clarifyLine1 : copy[missing] ?? copy.edit;
      const response = isGreeting(text) && !drafted ? `${dialogue(item.language).hello} ${prompt}` : prompt;
      return this.#addressResponse(id, 'Asked about the address correction.', response, draft,
        'awaiting_details', undefined, drafted);
    }
    Object.assign(draft, fields);
    const summary = 'Provided delivery address details.';
    if (pinProvided && (!draft.pinVerified || pin !== draft.pincode)) {
      draft.pincode = pin;
      draft.pinVerified = false;
      if (!pin) {
        return this.#addressResponse(id, summary, pinConflict ? copy.conflict : copy.invalid, draft, 'awaiting_details', 'Pincode rejected');
      }

      // Supersede the prior proposal before checking a replacement PIN.
      this.store.transaction(() => {
        this.store.saveAddressDraft(id, draft);
        this.store.run("UPDATE cases SET state = 'awaiting_details' WHERE id = ?", id);
      });
      let result;
      try {
        result = await this.tms.pincode(pin, this.store.credentials(item.scope));
      } catch (error) {
        if (!(error instanceof TmsError && error.retryable)) throw error;
        return this.#addressResponse(id, summary, copy.unavailable, draft);
      }
      if (!result.valid || !result.serviceable) {
        return this.#addressResponse(id, summary, result.valid ? copy.unserved : copy.invalid, draft, 'awaiting_details', 'Pincode rejected');
      }
      draft.pinVerified = true;
    }
    const missing = nextAddressField(draft);
    return this.#addressResponse(id, summary, missing ? copy[missing] : copy.review, draft,
      missing ? 'awaiting_details' : 'awaiting_confirmation', undefined, drafted);
  }

  async #execute(operation) {
    if (operation.created_at <= Date.now() - replayWindowMs) {
      throw new AppError(409, 'This TMS operation requires review in the ops timeline.');
    }
    const item = this.store.case(operation.case_id);
    const body = this.store.operationBody(operation);
    const payload = JSON.parse(body);
    const reschedule = operation.action === 'reattempt';
    const address = operation.action === 'address';
    const prepaid = operation.action === 'payment-mode';
    const rto = operation.action === 'rto';
    const draft = address ? this.store.addressDraft(item.id) : null;
    const addressMessages = addressCopy(draft?.language);
    const copy = dialogue(item.language);
    const title = { reattempt: 'Re-attempt', address: 'Address update', 'payment-mode': 'Prepaid', rto: 'Return', 'opt-out': 'Opt-out' }[operation.action];
    try {
      const result = await this.tms.apply(item.awb, operation.action, body, operation.id,
        this.store.credentials(item.scope), () => {
          this.store.event(item.id, 'TMS write attempt', `${title} · ${operation.id.slice(0, 8)}`);
        });
      let acknowledged;
      if (reschedule) {
        acknowledged = result?.status === 'REATTEMPT_SCHEDULED'
          && result.next_attempt?.date === payload.date && result.next_attempt?.slot === payload.slot;
      } else if (address) {
        acknowledged = Object.entries(payload).every(([key, value]) => result?.address?.[key] === value);
      } else if (prepaid) {
        acknowledged = result?.payment_mode === 'PREPAID_PENDING' || result?.payment_mode === 'PREPAID';
      } else if (rto) {
        acknowledged = result?.status === 'RTO_CONFIRMED';
      } else {
        acknowledged = result?.opted_out === true;
      }
      if (!acknowledged) throw new TmsError(502, true);
    } catch (error) {
      if (!(error instanceof TmsError)) throw error;
      const recoverableAddress = address && [400, 422].includes(error.status);
      const customerCanEdit = !error.retryable && (reschedule || recoverableAddress);
      const rejection = address ? addressMessages.rejected : `${copy.invalidDay} ${copy.chooseSlot}`;
      this.store.transaction(() => {
        this.store.event(item.id, error.retryable ? 'TMS confirmation pending' : 'TMS rejected action',
          `${title} · HTTP ${error.status}`);
        if (error.retryable) {
          this.store.run('UPDATE operations SET retry_at = ? WHERE id = ?', Date.now() + 30_000, operation.id);
        } else {
          this.store.run("UPDATE operations SET status = 'rejected' WHERE id = ?", operation.id);
          if (customerCanEdit && item.state !== 'opted_out') {
            if (recoverableAddress) this.store.saveAddressDraft(item.id, { ...draft, pincode: null, pinVerified: false });
            this.store.run("UPDATE cases SET state = 'awaiting_details', proposed_date = NULL, proposed_slot = NULL WHERE id = ?", item.id);
            this.store.run('UPDATE case_controls SET pending_action = NULL, rto_reason = NULL WHERE case_id = ?', item.id);
            if (item.owner === 'agent' && !this.store.suppressed(item.contact_key)) this.store.message(item.id, 'agent', rejection);
          } else if (item.state !== 'opted_out') {
            this.store.run("UPDATE case_controls SET owner = 'ops' WHERE case_id = ?", item.id);
            this.store.event(item.id, 'Ops handoff', 'TMS write needs operator review.');
          }
        }
      });
      if (customerCanEdit) return item.state === 'opted_out' || item.owner === 'ops' || this.store.suppressed(item.contact_key) ? [] : asReplies(rejection);
      throw error;
    }

    return this.store.transaction(() => {
      this.store.run("UPDATE operations SET status = 'applied' WHERE id = ?", operation.id);
      if (operation.action === 'opt-out') {
        this.store.event(item.id, 'TMS opt-out applied', 'The shipment is marked opted out.');
        return [];
      }
      const outcome = address ? ['address_updated', 'Address updated', 'The TMS acknowledged the corrected delivery address.', addressMessages.updated]
        : prepaid ? ['prepaid_pending', 'Prepaid requested', 'TMS initiated its payment flow. Funds are pending.', copy.prepaidDone]
          : rto ? ['rto_confirmed', 'Return confirmed', 'TMS confirmed return to sender.', copy.rtoDone]
            : ['scheduled', 'Re-attempt scheduled', slotLabel(payload.date, payload.slot), copy.booked(slotLabel(payload.date, payload.slot, item.language))];
      const [state, event, detail, response] = outcome;
      this.store.event(item.id, event, detail);
      if (address) this.store.clearAddressDraft(item.id);
      if (item.state === 'opted_out') return [];
      this.store.run('UPDATE cases SET state = ? WHERE id = ?', state, item.id);
      if (item.owner === 'ops' || this.store.suppressed(item.contact_key)) return [];
      this.store.message(item.id, 'agent', response);
      return asReplies(response);
    });
  }

  #stop(item) {
    return this.store.transaction(() => {
      this.store.run("UPDATE cases SET state = 'opted_out' WHERE id = ?", item.id);
      if (item.contact_key) this.store.run('INSERT OR IGNORE INTO suppressions VALUES (?)', item.contact_key);
      this.store.clearAddressDraft(item.id);
      this.store.event(item.id, 'Contact suppressed', 'Customer requested opt-out.');
      this.store.message(item.id, 'agent', dialogue(item.language).optedOut);
      return this.store.newOperation(item.id, 'opt-out', {});
    });
  }

  #handoff(item, text, drafted) {
    return this.store.transaction(() => {
      this.store.run("UPDATE case_controls SET owner = 'ops', reminder_at = NULL, handoff_at = NULL WHERE case_id = ?", item.id);
      if (item.state === 'awaiting_confirmation') {
        this.store.run("UPDATE cases SET state = 'awaiting_details', proposed_date = NULL, proposed_slot = NULL WHERE id = ?", item.id);
        this.store.run('UPDATE case_controls SET pending_action = NULL, rto_reason = NULL WHERE case_id = ?', item.id);
      }
      this.store.event(item.id, 'Ops handoff', 'An operator needs to review the request.');
      return this.#sendReply(item.id, text, drafted);
    });
  }

  #offerDisposition(item, intent, drafted) {
    const action = intent === 'prepaid' ? 'payment-mode' : 'rto';
    const copy = dialogue(item.language);
    if (!this.#policy(item.brand).actions.includes(action)) return this.#handoff(item, copy.handoff);
    if (action === 'payment-mode' && !['COD','cod'].includes(item.payment_mode)) {
      return this.#respond(item.id, 'Asked about prepaid payment.', copy.prepaidCurrent, 'awaiting_details');
    }
    const rtoReason = intent === 'disputed' ? 'customer_disputed_order' : 'customer_refused';
    const response = action === 'rto' ? copy.rto : copy.prepaid;
    return this.store.transaction(() => {
      this.store.event(item.id, 'Customer intent', action === 'rto' ? 'Requested a return to sender.' : 'Requested an online payment option.');
      this.store.clearAddressDraft(item.id);
      this.store.run("UPDATE cases SET state = 'awaiting_confirmation', proposed_date = NULL, proposed_slot = NULL WHERE id = ?", item.id);
      this.store.run('UPDATE case_controls SET pending_action = ?, rto_reason = ? WHERE case_id = ?', action, action === 'rto' ? rtoReason : null, item.id);
      return this.#sendReply(item.id, response, drafted);
    });
  }

  #confirmDisposition(item) {
    const action = item.pending_action;
    const rto = action === 'rto';
    const operation = this.store.transaction(() => {
      this.store.event(item.id, rto ? 'Return requested' : 'Prepaid switch confirmed', 'Customer approved the proposed action.');
      this.store.run("UPDATE cases SET state = 'write_pending' WHERE id = ?", item.id);
      return this.store.newOperation(item.id, action, rto ? { reason: item.rto_reason } : { mode: 'prepaid' });
    });
    return this.#execute(operation);
  }

  #explainProposal(item, explanation = '', drafted = '') {
    const copy = dialogue(item.language);
    const reply = item.pending_action === 'rto' ? `${explanation || copy.rtoClarify} ${copy.rto}`
      : item.pending_action === 'payment-mode' ? `${explanation || copy.prepaidClarify} ${copy.prepaid}`
        : item.pending_action === 'reattempt' && item.proposed_date && item.proposed_slot
          ? copy.proposeSlot(slotLabel(item.proposed_date, item.proposed_slot, item.language))
          : addressCopy(item.language).review;
    return this.#sendReply(item.id,
      explanation && !['rto', 'payment-mode'].includes(item.pending_action) ? `${explanation} ${reply}` : reply, drafted);
  }

  #resolution(item) {
    const copy = dialogue(item.language);
    if (item.state === 'scheduled' && item.proposed_date && item.proposed_slot) {
      return copy.booked(slotLabel(item.proposed_date, item.proposed_slot, item.language));
    }
    return { address_updated: addressCopy(item.language).updated, prepaid_pending: copy.prepaidDone,
      rto_confirmed: copy.rtoDone }[item.state] ?? '';
  }

  async receive(id, text) {
    return this.#caseSerial(id, () => this.#receiveTurn(id, text));
  }

  async #receiveTurn(id, text) {
    const item = this.store.case(id);
    if (!item) throw new AppError(404, 'Conversation not found.');
    const now = this.clock();
    let turn = this.agent ? readControl(text) : readTurn(text, now);
    if (item.state === 'opted_out' || this.store.suppressed(item.contact_key)) {
      const pending = this.store.pending(id, 'opt-out');
      if (pending && turn.kind === 'stop') await this.#execute(pending);
      return [];
    }
    item.language = this.#language(item.brand, addressLanguage(text, item.language));
    this.store.transaction(() => {
      this.store.customerTurn(id, text);
      this.store.run('UPDATE case_controls SET language = ?, reminder_at = NULL, handoff_at = NULL WHERE case_id = ?', item.language, id);
    });
    if (turn.kind === 'stop') {
      const operation = this.#stop(item);
      await this.#execute(operation);
      return asReplies(dialogue(item.language).optedOut);
    }
    if (item.owner === 'ops') return [];
    const resolved = closed.has(item.state);
    if (resolved && (item.state === 'closed' || !this.agent || turn.kind !== 'unclear')) {
      const status = this.#resolution(item);
      return turn.kind === 'confirm' && status ? asReplies(status) : [];
    }
    if (item.state === 'write_pending') {
      const pending = this.store.pending(id, item.pending_action ?? (item.reason === addressReason ? 'address' : 'reattempt'));
      if (pending) return this.#execute(pending);
      throw new AppError(409, 'This request requires review in the ops timeline.');
    }

    if (isDirectedAbuse(text)) {
      if (resolved) return this.#sendReply(id, dialogue(item.language).close);
      return this.#respond(id, 'Sent an abusive message.', dialogue(item.language).close, 'closed');
    }

    const draft = this.store.addressDraft(id);
    const asksForInfo = isInformationalQuestion(text) && !possibleRevision.test(text.toLowerCase());
    if (turn.kind === 'decline') {
      if (draft) {
        this.store.saveAddressDraft(id, { city: draft?.city ?? '', language: item.language });
      }
      return this.#respond(id, 'Declined the proposed action.', dialogue(item.language).nextAction, 'awaiting_details');
    }
    if (turn.kind === 'confirm' && item.state !== 'awaiting_confirmation') {
      if (draft && this.#policy(item.brand).actions.includes('address')) return this.#receiveAddress(item, '', 'confirm');
      return this.#respond(id, 'Approval received without a proposal.', dialogue(item.language).nextAction, 'awaiting_details');
    }
    if (!this.agent && item.state === 'awaiting_confirmation' && turn.kind !== 'confirm' &&
      (asksForInfo || (pendingQuestion.test(text.trim()) && !possibleRevision.test(text.toLowerCase())) || backgroundOnly.test(text.trim()))) {
      return this.#explainProposal(item);
    }

    let detected;
    let decision;
    let drafted = '';
    let explanation = '';
    const addressFlow = Boolean(draft) && (!item.pending_action || item.pending_action === 'address');
    const greeting = isGreeting(text);
    if (this.agent && turn.kind === 'unclear') {
      const informational = asksForInfo || pendingQuestion.test(text.trim()) || /[?？]\s*$/u.test(text);
      const parsed = addressFlow && !informational && !greeting ? readAddress(text, draft) : null;
      const addressFields = parsed ? Object.keys(parsed.fields) : [];
      if (parsed?.pinProvided) addressFields.push('pincode');
      const result = await this.agent({ text, addressFields, unclearAddressLine: parsed?.unclearLine1,
        language: item.language, reason: item.reason, state: item.state,
        history: draft || item.reason === addressReason || item.state === 'address_updated' ? [] : this.store.recentCustomerText(id),
        allowedActions: this.#policy(item.brand).actions,
        expectedAddressField: addressFlow ? nextAddressField(draft) : undefined,
        pendingAction: item.pending_action ?? (addressFlow && item.state === 'awaiting_confirmation' ? 'address' : null),
        proposedDate: item.proposed_date, proposedSlot: item.proposed_slot,
        today: todayInIndia(now) });
      if (this.store.suppressed(item.contact_key)) return [];
      if (result) {
        // The provider sees field names only. Local parsing owns what needs to
        // be clarified or checked, as well as the actual values.
        decision = parsed?.pinProvided || parsed?.unclearLine1 || parsed?.fields.line1
          ? 'address' : greeting ? 'continue' : result.decision;
        if (asksForInfo && ['delivery', 'address', 'prepaid', 'rto', 'disputed'].includes(decision)) decision = 'question';
        item.language = this.#language(item.brand, result.language);
        if (result.language === item.language) drafted = safeAgentReply(result.reply);
        const copy = dialogue(item.language);
        explanation = Object.hasOwn(questionTopics, result.topic) ? copy[questionTopics[result.topic]] : '';
        this.store.run('UPDATE case_controls SET language = ? WHERE case_id = ?', item.language, id);
        this.store.event(id, 'Gemini interpreted message', result.decision);
        if (resolved) {
          if (['human', 'delivery', 'address', 'prepaid', 'rto', 'disputed'].includes(decision)) {
            return this.#handoff(item, copy.handoff, drafted.includes('?') ? '' : drafted);
          }
          if (decision === 'opt_out') return this.#sendReply(id, copy.confirmOptOut);
          return this.#sendReply(id, decision === 'concession' ? copy.noPromise : (explanation || this.#resolution(item)),
            drafted.includes('?') ? '' : drafted);
        }
        if (decision === 'opt_out') {
          if (readIntent(text) === 'close') return this.#respond(id, 'Sent an abusive message.', copy.close, 'closed');
          return this.#respond(id, 'Asked about messaging preferences.', copy.confirmOptOut, 'awaiting_details');
        }
        if (decision === 'human') return this.#handoff(item, copy.handoff, drafted.includes('?') ? '' : drafted);
        if (alternatives.test(text)) {
          const timing = readTurn(text, now);
          if (timing.kind === 'clarify_slot') {
            const question = decision === 'ambiguous' && drafted.endsWith('?') ? drafted : '';
            const prompt = timing.date ? copy.chooseTime : timing.slot ? copy.chooseDay : copy.chooseSlot;
            return this.#respond(id, 'Offered conflicting delivery slots.', question ? '' : prompt,
              'awaiting_details', timing.date, timing.slot, question);
          }
          if (readIntent(text) === 'ambiguous' && decision !== 'ambiguous') {
            return this.#respond(id, 'Offered conflicting delivery actions.', copy.clarifyAction, 'awaiting_details');
          }
        }
        detected = agentIntents[decision];
        if (decision === 'delivery') turn = { kind: 'slot', date: result.date, slot: result.slot };
      } else {
        if (resolved) return this.#sendReply(id, this.#resolution(item));
        if (asksForInfo && item.state === 'awaiting_confirmation' && (!addressFlow || !nextAddressField(draft))) {
          this.store.event(id, 'Local fallback', 'Answered a question about the existing proposal.');
          return this.#explainProposal(item);
        }
        const fallback = readFallback(text, now, parsed);
        // Revoke any approval target before processing the replacement turn.
        // Even a known fallback intent needs a freshly presented proposal.
        if (item.state === 'awaiting_confirmation') {
          this.store.transaction(() => {
            this.store.run("UPDATE cases SET state = 'awaiting_details', proposed_date = NULL, proposed_slot = NULL WHERE id = ?", id);
            this.store.run('UPDATE case_controls SET pending_action = NULL, rto_reason = NULL WHERE case_id = ?', id);
          });
          Object.assign(item, { state: 'awaiting_details', pending_action: null, proposed_date: null, proposed_slot: null });
        }
        this.store.event(id, 'Local fallback', fallback ? 'Interpreted delivery request.' : 'Asked for clarification.');
        if (!fallback) {
          if (greeting && addressFlow) return this.#receiveAddress(item, text, turn.kind);
          const copy = dialogue(item.language);
          const prompt = addressFlow ? addressCopy(item.language)[nextAddressField(draft) ?? 'edit']
            : item.reason === 'COD_NOT_READY' || item.reason === 'CUSTOMER_REFUSED' ? copy.clarifyAction : copy.chooseSlot;
          return this.#respond(id, 'Sent a delivery message.', prompt, 'awaiting_details');
        }
        detected = fallback.intent;
        turn = fallback.turn ?? turn;
        if (fallback.address) decision = 'address';
      }
    } else if (!this.agent) {
      detected = readIntent(text);
    }

    const copy = dialogue(item.language);
    const acknowledgement = drafted.includes('?') ? '' : drafted;
    const clarification = drafted.endsWith('?') ? drafted : '';
    const intent = detected === 'declined' && turn.kind === 'slot' ? null : detected;
    if (intent === 'close') return this.#respond(id, 'Sent an abusive message.', copy.close, 'closed');
    if (intent === 'noPromise') return this.#respond(id, 'Asked for a concession.', copy.noPromise, 'awaiting_details');
    if (intent === 'redirect') return this.#respond(id, 'Asked about an unrelated topic.', copy.redirect, 'awaiting_details');
    const disposition = ['prepaid', 'rto', 'disputed'].includes(intent);
    if (intent === 'ambiguous' || (disposition && turn.kind === 'slot' && turn.date && turn.slot)) {
      return this.#respond(id, 'Asked about more than one delivery action.', clarification ? '' : copy.clarifyAction,
        'awaiting_details', null, null, drafted);
    }
    if (intent === 'declined') return this.#respond(id, 'Declined the proposed action.', copy.clarifyAction, 'awaiting_details');
    if ((intent === 'question' || decision === 'continue') && item.state === 'awaiting_confirmation'
      && (!addressFlow || !nextAddressField(draft))) {
      return this.#explainProposal(item, explanation, acknowledgement);
    }
    if (item.pending_action === 'payment-mode' || item.pending_action === 'rto') {
      if (turn.kind === 'confirm' && item.state === 'awaiting_confirmation') return this.#confirmDisposition(item);
      if (turn.kind === 'unclear' && !intent) return this.#respond(id, 'Unclear response to the proposal.', copy.nextAction, 'awaiting_details');
    }
    if (disposition) return this.#offerDisposition(item, intent, acknowledgement);
    if (intent === 'question' && this.agent) {
      return this.#sendReply(id, explanation || (clarification ? '' : copy.nextAction), drafted);
    }
    if (intent === 'question') return this.#respond(id, 'Asked about a delivery action.', copy.clarifyAction, 'awaiting_details');
    if (decision === 'address' || (addressFlow && (!this.agent || turn.kind !== 'slot'))) {
      if (!this.#policy(item.brand).actions.includes('address')) return this.#handoff(item, copy.handoff);
      if (!draft) this.store.saveAddressDraft(id, { city: '', language: item.language });
      const values = this.agent && !addressFlow ? readAddress(text, {}) : null;
      const supplied = greeting || !this.agent || (decision === 'address' && (addressFlow || (values?.fields.line1 && values.pinProvided)));
      return this.#receiveAddress(item, supplied ? text : '', turn.kind, acknowledgement);
    }

    if (turn.kind === 'clarify_slot') {
      const prompt = turn.date ? copy.chooseTime : turn.slot ? copy.chooseDay : copy.chooseSlot;
      return this.#respond(id, 'Asked about an unclear delivery slot.', prompt, 'awaiting_details', turn.date, turn.slot);
    }
    if (turn.kind === 'slot' && !this.#policy(item.brand).actions.includes('reattempt')) return this.#handoff(item, copy.handoff);

    if (turn.kind === 'confirm' && item.state === 'awaiting_confirmation') {
      if (!validDate(item.proposed_date, this.clock())) {
        return this.#respond(id, 'Confirmed the proposed slot.',
          `${copy.expiredDay} ${copy.chooseSlot}`, 'awaiting_details');
      }
      const operation = this.store.transaction(() => {
        this.store.event(id, 'Slot confirmed', slotLabel(item.proposed_date, item.proposed_slot));
        this.store.run("UPDATE cases SET state = 'write_pending' WHERE id = ?", id);
        this.store.run("UPDATE case_controls SET pending_action = 'reattempt' WHERE case_id = ?", id);
        return this.store.newOperation(id, 'reattempt', {
          date: item.proposed_date, slot: item.proposed_slot,
          note: 'Confirmed by customer in Dellivery chat'
        });
      });
      return this.#execute(operation);
    }
    if (turn.kind === 'change') {
      return this.#respond(id, 'Asked to change the proposed action.', copy.nextAction, 'awaiting_details');
    }
    if (turn.kind === 'slot') {
      const date = turn.date ?? item.proposed_date;
      const slot = turn.slot ?? item.proposed_slot;
      if (!date && !slot) return this.#respond(id, 'Requested another delivery.', copy.chooseSlot, 'awaiting_details', null, null, acknowledgement);
      if (date && !validDate(date, this.clock())) {
        return this.#respond(id, 'Requested an unavailable day.',
          copy.invalidDay,
          'awaiting_details', null, slot);
      }
      if (date && slot) {
        const summary = slotLabel(date, slot);
        return this.#respond(id, `Requested ${summary}.`,
          copy.proposeSlot(slotLabel(date, slot, item.language)),
          'awaiting_confirmation', date, slot, acknowledgement);
      }
      const response = date ? copy.chooseTime : copy.chooseDay;
      return this.#respond(id, date ? 'Selected a delivery day.' : `Selected the ${slot} slot.`,
        response, 'awaiting_details', date, slot, acknowledgement);
    }

    const response = item.reason === 'COD_NOT_READY' ? copy.cash
      : item.reason === 'CUSTOMER_REFUSED' ? copy.clarifyAction : item.proposed_date ? copy.chooseTime : item.proposed_slot ? copy.chooseDay : copy.chooseSlot;
    return this.#respond(id, 'Asked about the delivery.', clarification ? '' : response,
      'awaiting_details', item.state === 'awaiting_details' ? item.proposed_date : null,
      item.state === 'awaiting_details' ? item.proposed_slot : null, drafted);
  }

  async processReminders() {
    const now = this.clock().getTime();
    for (const { id } of this.store.dueContacts(now)) {
      await this.#caseSerial(id, async () => {
        const item = this.store.case(id);
        if (item.owner === 'ops' || !['awaiting_details', 'awaiting_confirmation'].includes(item.state)) return;
        if (this.store.suppressed(item.contact_key)) {
          this.store.run('UPDATE case_controls SET reminder_at = NULL, handoff_at = NULL WHERE case_id = ?', id);
          return;
        }
        if (item.reminder_at !== null && item.reminder_at <= now) {
          this.store.transaction(() => {
            this.store.run('UPDATE case_controls SET reminder_at = NULL, handoff_at = ? WHERE case_id = ?', now + this.handoffMinutes * minute, id);
            this.store.message(id, 'agent', dialogue(item.language).reminder);
            this.store.event(id, 'Reminder sent', 'One reminder after no customer response.');
          });
        } else if (item.reminder_at === null && item.handoff_at !== null && item.handoff_at <= now) {
          this.store.transaction(() => {
            this.store.run("UPDATE case_controls SET owner = 'ops', handoff_at = NULL WHERE case_id = ?", id);
            this.store.event(id, 'Ops handoff', 'No customer chat reply after automated follow-up.');
          });
        }
      });
    }
  }

  assign(id, owner) {
    return this.#caseSerial(id, async () => {
      const item = this.store.case(id);
      if (!item) throw new AppError(404, 'Case not found.');
      if (item.state === 'opted_out' || this.store.suppressed(item.contact_key)) throw new AppError(409, 'This customer has opted out.');
      if (item.owner !== owner) {
        this.store.transaction(() => {
          this.store.run('UPDATE case_controls SET owner = ?, reminder_at = NULL, handoff_at = NULL WHERE case_id = ?', owner, id);
          if (owner === 'ops' && item.state === 'awaiting_confirmation') {
            this.store.run("UPDATE cases SET state = 'awaiting_details', proposed_date = NULL, proposed_slot = NULL WHERE id = ?", id);
            this.store.run('UPDATE case_controls SET pending_action = NULL, rto_reason = NULL WHERE case_id = ?', id);
          }
          this.store.event(id, owner === 'ops' ? 'Operator took over' : 'Agent resumed', 'Ownership changed in the ops console.');
        });
      }
      return this.store.case(id);
    });
  }

  operatorReply(id, template) {
    return this.#caseSerial(id, () => this.store.transaction(() => {
      const item = this.store.case(id);
      if (!item) throw new AppError(404, 'Case not found.');
      if (item.state === 'opted_out' || this.store.suppressed(item.contact_key)) throw new AppError(409, 'This customer has opted out.');
      if (item.owner !== 'ops') throw new AppError(409, 'Take over the case to reply.');
      if (!['checking', 'chooseSlot', 'addressHelp', 'thanks'].includes(template)) throw new AppError(400, 'Select a supported reply.');
      this.store.message(id, 'operator', dialogue(item.language)[template]);
      return item;
    }));
  }

  async recover() {
    for (const operation of this.store.dueOperations(Date.now() - replayWindowMs)) {
      const item = this.store.case(operation.case_id);
      if (this.#active.has(shipmentLock(item.scope, item.awb))) continue;
      await this.#caseSerial(operation.case_id, async () => {
        const record = this.store.get('SELECT * FROM operations WHERE id = ?', operation.id);
        if (record.status === 'pending') await this.#execute(record);
      }).catch(error => {
        if (!(error instanceof TmsError || error instanceof AppError)) throw error;
      });
    }
  }

  #customerMessages(item) {
    const messages = this.store.conversationMessages(item.id);
    if ((!item.pending_action || item.pending_action === 'address') && item.state === 'awaiting_confirmation') {
      const draft = this.store.addressDraft(item.id);
      const review = messages.findLast(entry => entry.actor === 'agent');
      if (review && draft && !nextAddressField(draft)) review.text += addressReview(draft).slice(addressCopy(draft.language).review.length);
    }
    return messages;
  }

  chat(item) {
    return {
      brand: item.brand,
      state: this.store.suppressed(item.contact_key) ? 'opted_out' : item.state,
      reason: item.reason,
      pending_action: item.pending_action,
      owner: item.owner,
      messages: this.#customerMessages(item),
      dates: availableDates(this.clock())
    };
  }
}
