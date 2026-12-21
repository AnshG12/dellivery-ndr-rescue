import { AppError } from './conversations.mjs';
import { TmsError } from './tms.mjs';

export function ndrPoller({ tms, store, conversations, key, clock, lookbackMinutes }) {
  const credentials = { key, scope: store.scopeFor(key) };
  let scanner;
  let queue = [];
  let running = false;

  return async function poll() {
    if (running) return;
    running = true;
    try {
      const now = clock().getTime();
      const cutoff = now - lookbackMinutes * 60_000;
      if (!queue.length) {
        scanner ??= tms.ndrPages(credentials, { status: 'open' });
        const page = await scanner.next();
        if (page.done) scanner = null;
        else {
          queue = page.value.filter(event => typeof event.ndr_id === 'string' && Date.parse(event.attempted_at) >= cutoff
            && !store.byNdr(credentials.scope, event.ndr_id));
        }
      }

      for (let i = 0; i < 3 && queue.length; i++) {
        const event = queue[0];
        try {
          if (Date.parse(event.attempted_at) >= cutoff) await conversations.ingest(event, credentials);
        } catch (error) {
          if (error instanceof TmsError && error.retryable) return;
          if (!(error instanceof AppError && [409, 422].includes(error.status))) throw error;
        }
        queue.shift();
      }

      for (const item of store.shipmentsToCheck(credentials.scope)) {
        const shipment = await tms.shipment(item.awb, credentials);
        const status = ['DELIVERED', 'RTO_CONFIRMED'].includes(shipment.status) ? shipment.status : null;
        store.transaction(() => {
          const current = store.case(item.id);
          store.run('UPDATE case_controls SET checked_at = ?, delivery_status = COALESCE(?, delivery_status) WHERE case_id = ?', now, status, item.id);
          if (status && current.delivery_status !== status) {
            store.event(item.id, status === 'DELIVERED' ? 'Delivery verified' : 'TMS return verified', 'Observed in the shipment record.');
          }
        });
      }
    } catch (error) {
      // The next sweep starts at the first page after an upstream failure.
      scanner = null;
      throw error;
    } finally {
      running = false;
    }
  };
}
