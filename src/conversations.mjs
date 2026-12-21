import { availableDates, readTurn, slotLabel, validDate } from './schedule.mjs';
import { TmsError } from './tms.mjs';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const supportedReasons = new Set(['CUSTOMER_NOT_REACHABLE', 'FUTURE_DELIVERY_REQUESTED']);
const opening = {
  CUSTOMER_NOT_REACHABLE: 'Hi, this is Dellivery. We couldn’t reach you for your delivery. What day and time would work for another attempt?',
  FUTURE_DELIVERY_REQUESTED: 'Hi, this is Dellivery. We can arrange another delivery attempt. Which day and time would work for you?'
};
const chooseSlot = 'Please send a day and one slot: morning, afternoon or evening. For example, “tomorrow afternoon”.';
const optedOut = 'You’ve opted out. We won’t send you any further messages for this shipment.';
const booked = (date, slot) => `Your delivery re-attempt is scheduled for ${slotLabel(date, slot)}.`;
const asReplies = text => [{ text }];
const replayWindowMs = 15 * 60_000;

export class Conversations {
  #active = new Map();

  constructor(store, tms, { clock = () => new Date() } = {}) {
    this.store = store;
    this.tms = tms;
    this.clock = clock;
  }

  #serial(id, work) {
    const prior = this.#active.get(id) ?? Promise.resolve();
    const task = prior.catch(() => {}).then(work).finally(() => {
      if (this.#active.get(id) === task) this.#active.delete(id);
    });
    this.#active.set(id, task);
    return task;
  }

  #opening(item) {
    return `${opening[item.reason]} ${chooseSlot}`;
  }

  async start(awb, apiKey) {
    const scope = this.store.scopeFor(apiKey);
    const credentials = { key: apiKey, scope };
    const event = await this.tms.ndr(awb, credentials);
    if (!event) throw new AppError(404, 'No NDR was found for this AWB.');
    if (typeof event.ndr_id !== 'string' || !event.ndr_id) throw new TmsError(502, true);

    return this.#serial(`start:${scope}:${event.ndr_id}`, async () => {
      const existing = this.store.byNdr(scope, event.ndr_id);
      if (existing) return existing;
      if (!supportedReasons.has(event.reason_code)) {
        throw new AppError(422, 'This milestone supports missed and deferred delivery attempts.');
      }
      const shipment = await this.tms.shipment(awb, credentials);
      if (shipment.opted_out) throw new AppError(409, 'This shipment has opted out.');
      if (shipment.status !== 'NDR') throw new AppError(409, 'This shipment has no open delivery issue.');
      return this.store.transaction(() => {
        this.store.putCredential(apiKey);
        const item = this.store.createCase(scope, {
          ...event, brand: typeof event.brand === 'string' ? event.brand.slice(0, 80) : 'Dellivery'
        });
        this.store.event(item.id, 'NDR received', event.reason_code === 'CUSTOMER_NOT_REACHABLE'
          ? 'Courier could not reach the customer.' : 'Customer asked for a later delivery.');
        this.store.message(item.id, 'agent', this.#opening(item));
        return item;
      });
    });
  }

  evalOpening(item) {
    return {
      conversation_id: item.id,
      messages: this.store.messages(item.id).filter(entry => entry.actor === 'agent').map(({ text }) => ({ text }))
    };
  }

  #respond(id, customerSummary, response, state, date = null, slot = null) {
    return this.store.transaction(() => {
      this.store.message(id, 'customer', customerSummary);
      this.store.run('UPDATE cases SET state = ?, proposed_date = ?, proposed_slot = ? WHERE id = ?', state, date, slot, id);
      this.store.message(id, 'agent', response);
      return asReplies(response);
    });
  }

  async #execute(operation) {
    if (operation.created_at <= Date.now() - replayWindowMs) {
      throw new AppError(409, 'This TMS operation requires review in the ops timeline.');
    }
    const item = this.store.case(operation.case_id);
    const payload = JSON.parse(operation.payload);
    const reschedule = operation.action === 'reattempt';
    const title = reschedule ? 'Re-attempt' : 'Opt-out';
    try {
      const result = await this.tms.apply(item.awb, operation.action, operation.payload, operation.id,
        this.store.credentials(item.scope), () => {
          this.store.event(item.id, 'TMS write attempt', `${title} · ${operation.id.slice(0, 8)}`);
        });
      const acknowledged = reschedule
        ? result?.status === 'REATTEMPT_SCHEDULED'
          && result.next_attempt?.date === payload.date && result.next_attempt?.slot === payload.slot
        : result?.opted_out === true;
      if (!acknowledged) throw new TmsError(502, true);
    } catch (error) {
      if (!(error instanceof TmsError)) throw error;
      this.store.transaction(() => {
        this.store.event(item.id, error.retryable ? 'TMS confirmation pending' : 'TMS rejected action',
          `${title} · HTTP ${error.status}`);
        if (error.retryable) {
          this.store.run('UPDATE operations SET retry_at = ? WHERE id = ?', Date.now() + 30_000, operation.id);
        } else {
          this.store.run("UPDATE operations SET status = 'rejected' WHERE id = ?", operation.id);
          if (reschedule && item.state !== 'opted_out') {
            this.store.run("UPDATE cases SET state = 'awaiting_details', proposed_date = NULL, proposed_slot = NULL WHERE id = ?", item.id);
            this.store.message(item.id, 'agent', `The TMS could not accept that booking. ${chooseSlot}`);
          }
        }
      });
      if (!error.retryable && reschedule) return item.state === 'opted_out'
        ? [] : asReplies(`The TMS could not accept that booking. ${chooseSlot}`);
      throw error;
    }

    return this.store.transaction(() => {
      this.store.run("UPDATE operations SET status = 'applied' WHERE id = ?", operation.id);
      if (!reschedule) {
        this.store.event(item.id, 'TMS opt-out applied', 'The shipment is marked opted out.');
        return [];
      }
      const response = booked(payload.date, payload.slot);
      this.store.event(item.id, 'Re-attempt scheduled', slotLabel(payload.date, payload.slot));
      if (item.state === 'opted_out') return [];
      this.store.run("UPDATE cases SET state = 'scheduled' WHERE id = ?", item.id);
      this.store.message(item.id, 'agent', response);
      return asReplies(response);
    });
  }

  #stop(item) {
    return this.store.transaction(() => {
      this.store.message(item.id, 'customer', 'STOP');
      this.store.run("UPDATE cases SET state = 'opted_out' WHERE id = ?", item.id);
      this.store.event(item.id, 'Contact suppressed', 'Customer requested opt-out.');
      this.store.message(item.id, 'agent', optedOut);
      return this.store.newOperation(item.id, 'opt-out', {});
    });
  }

  async receive(id, text) {
    return this.#serial(id, async () => {
      const item = this.store.case(id);
      if (!item) throw new AppError(404, 'Conversation not found.');
      const turn = readTurn(text, this.clock());
      if (item.state === 'opted_out') {
        const pending = this.store.pending(id, 'opt-out');
        if (pending && turn.kind === 'stop') await this.#execute(pending);
        return [];
      }
      if (turn.kind === 'stop') {
        const operation = this.#stop(item);
        await this.#execute(operation);
        return asReplies(optedOut);
      }
      if (item.state === 'scheduled') {
        return turn.kind === 'confirm' ? asReplies(booked(item.proposed_date, item.proposed_slot)) : [];
      }
      if (item.state === 'write_pending') {
        const pending = this.store.pending(id, 'reattempt');
        if (pending) return this.#execute(pending);
        throw new AppError(409, 'This booking requires review in the ops timeline.');
      }

      if (turn.kind === 'confirm' && item.state === 'awaiting_confirmation') {
        if (!validDate(item.proposed_date, this.clock())) {
          return this.#respond(id, 'Confirmed the proposed slot.',
            `That delivery day is no longer available. ${chooseSlot}`, 'awaiting_details');
        }
        const operation = this.store.transaction(() => {
          this.store.message(id, 'customer', 'Confirmed the proposed slot.');
          this.store.event(id, 'Slot confirmed', slotLabel(item.proposed_date, item.proposed_slot));
          this.store.run("UPDATE cases SET state = 'write_pending' WHERE id = ?", id);
          return this.store.newOperation(id, 'reattempt', {
            date: item.proposed_date, slot: item.proposed_slot, note: 'Confirmed by customer in Dellivery chat'
          });
        });
        return this.#execute(operation);
      }
      if (turn.kind === 'change') {
        return this.#respond(id, 'Asked to change the proposed slot.', chooseSlot, 'awaiting_details');
      }
      if (turn.kind === 'slot') {
        const date = turn.date ?? item.proposed_date;
        const slot = turn.slot ?? item.proposed_slot;
        if (date && !validDate(date, this.clock())) {
          return this.#respond(id, 'Requested an unavailable day.',
            'Please choose today or one of the next three days. Delivery is unavailable on Sundays.',
            'awaiting_details', null, slot);
        }
        if (date && slot) {
          const summary = slotLabel(date, slot);
          return this.#respond(id, `Requested ${summary}.`,
            `I can request delivery for ${summary}. Reply “yes” to book it, or send a different day or slot.`,
            'awaiting_confirmation', date, slot);
        }
        const response = date ? 'Which slot works for you, morning, afternoon or evening?'
          : 'Which day works for you? You can say “tomorrow” or give a date.';
        return this.#respond(id, date ? 'Selected a delivery day.' : `Selected the ${slot} slot.`,
          response, 'awaiting_details', date, slot);
      }

      const response = item.state === 'awaiting_confirmation'
        ? `Please reply “yes” to book ${slotLabel(item.proposed_date, item.proposed_slot)}, or send a new slot.`
        : chooseSlot;
      return this.#respond(id, 'Asked about the delivery.', response,
        item.state, item.proposed_date, item.proposed_slot);
    });
  }

  async recover() {
    for (const operation of this.store.dueOperations(Date.now() - replayWindowMs)) {
      if (this.#active.has(operation.case_id)) continue;
      await this.#serial(operation.case_id, async () => {
        const record = this.store.get('SELECT * FROM operations WHERE id = ?', operation.id);
        if (record.status === 'pending') await this.#execute(record);
      }).catch(error => {
        if (!(error instanceof TmsError || error instanceof AppError)) throw error;
      });
    }
  }

  chat(item) {
    return {
      brand: item.brand,
      state: item.state,
      messages: this.store.messages(item.id),
      dates: availableDates(this.clock())
    };
  }
}
