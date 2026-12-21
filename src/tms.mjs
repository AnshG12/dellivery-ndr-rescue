import { setTimeout as sleep } from 'node:timers/promises';

export class TmsError extends Error {
  constructor(status, retryable = false) {
    super('TMS request failed');
    this.status = status;
    this.retryable = retryable;
  }
}

const minute = 60_000;

export class TmsClient {
  #budgets = new Map();

  constructor(origin, { fetchImpl = fetch, maxPerMinute = 24, retryDelay = 250, timeout = 4500 } = {}) {
    this.origin = new URL(origin).origin;
    this.fetch = fetchImpl;
    this.maxPerMinute = maxPerMinute;
    this.retryDelay = retryDelay;
    this.timeout = timeout;
  }

  async #reserve(scope, deadline) {
    if (!this.#budgets.has(scope)) {
      this.#budgets.set(scope, { starts: [], blockedUntil: 0 });
    }
    const budget = this.#budgets.get(scope);
    while (true) {
      const now = Date.now();
      budget.starts = budget.starts.filter(start => now - start < minute);
      const nextWindow = budget.starts.length >= this.maxPerMinute ? budget.starts[0] + minute : now;
      const nextStart = Math.max(nextWindow, budget.blockedUntil);
      if (nextStart >= deadline || now >= deadline) throw new TmsError(429, true);
      if (nextStart <= now) {
        budget.starts.push(now);
        return budget;
      }
      await sleep(nextStart - now);
    }
  }

  async request(path, { key, scope, body, operationKey, onAttempt, deadline = Date.now() + 22_000 }) {
    const headers = { authorization: `Bearer ${key}`, accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (operationKey) headers['idempotency-key'] = operationKey;

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const budget = await this.#reserve(scope, deadline);
      onAttempt?.();
      let failure;
      try {
        const response = await this.fetch(new URL(path, this.origin), {
          method: body === undefined ? 'GET' : 'POST',
          headers,
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(Math.max(1, Math.min(this.timeout, deadline - Date.now())))
        });
        if (response.ok) return await response.json();
        if (response.status === 429) {
          const retryAfter = response.headers.get('retry-after');
          const seconds = retryAfter && /^\d+(\.\d+)?$/.test(retryAfter)
            ? Number(retryAfter) * 1000
            : Date.parse(retryAfter ?? '') - Date.now();
          budget.blockedUntil = Math.max(budget.blockedUntil, Date.now() + (Number.isFinite(seconds) ? Math.max(0, seconds) : minute));
        }
        failure = new TmsError(response.status, response.status === 429 || response.status >= 500);
        await response.body?.cancel().catch(() => {});
      } catch {
        failure = new TmsError(502, true);
      }
      if (!failure.retryable || attempt === 3) throw failure;
      const delay = this.retryDelay * 2 ** attempt + Math.random() * this.retryDelay;
      if (Date.now() + delay >= deadline) throw failure;
      await sleep(delay);
    }
  }

  async *ndrPages(credentials, query = {}) {
    let page = 1;
    const seen = new Set();
    while (page !== null) {
      if (!Number.isSafeInteger(page) || page < 1 || seen.has(page)) throw new TmsError(502, true);
      seen.add(page);
      const params = new URLSearchParams({ ...query, page: String(page), per_page: '50' });
      const result = await this.request(`/v1/ndr?${params}`, credentials);
      if (!Array.isArray(result?.data)) throw new TmsError(502, true);
      yield result.data;
      page = result.next_page;
    }
  }

  async ndr(awb, credentials) {
    let latest;
    for await (const events of this.ndrPages(credentials, { awb })) {
      for (const event of events) {
        if (event.awb !== awb) continue;
        if (!latest || Date.parse(event.attempted_at) > Date.parse(latest.attempted_at)
          || (event.attempted_at === latest.attempted_at && event.attempt_no > latest.attempt_no)) {
          latest = event;
        }
      }
    }
    return latest;
  }

  shipment(awb, credentials) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}`, credentials);
  }

  async pincode(pin, credentials) {
    const result = await this.request(`/v1/pincodes/${pin}`, credentials);
    if (typeof result?.valid !== 'boolean' || typeof result?.serviceable !== 'boolean') {
      throw new TmsError(502, true);
    }
    return result;
  }

  apply(awb, action, body, operationKey, credentials, onAttempt) {
    return this.request(`/v1/shipments/${encodeURIComponent(awb)}/${action}`, {
      ...credentials, body, operationKey, onAttempt
    });
  }
}
