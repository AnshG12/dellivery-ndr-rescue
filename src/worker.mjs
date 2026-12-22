import { AppError } from './conversations.mjs';
import { TmsError } from './tms.mjs';

export function ndrPoller({ tms, store, conversations, key, clock, lookbackMinutes }) {
  const credentials = { key, scope: store.scopeFor(key) };
  let queue = [];
  let nextPage;
  let running = false;

  return async function poll() {
    if (running) return;
    running = true;
    try {
      const now = clock().getTime();
      if (!queue.length) {
        store.run('INSERT OR IGNORE INTO ndr_scans VALUES (?, 1, ?)', credentials.scope, now - lookbackMinutes * 60_000);
        const scan = store.get('SELECT page, cutoff FROM ndr_scans WHERE scope = ?', credentials.scope);
        const page = await tms.ndrPage(credentials, { status: 'open' }, scan.page);
        nextPage = page.next_page;
        queue = page.data.filter(event => typeof event.ndr_id === 'string' && Date.parse(event.attempted_at) >= scan.cutoff
          && !store.byNdr(credentials.scope, event.ndr_id));
      }

      for (let i = 0; i < 5 && queue.length; i++) {
        const event = queue[0];
        try {
          await conversations.ingest(event, credentials);
        } catch (error) {
          if (error instanceof TmsError && error.retryable) return;
          if (!(error instanceof AppError && [409, 422].includes(error.status))) throw error;
        }
        queue.shift();
      }
      // A restart can replay only the uncheckpointed page; stored NDR IDs dedupe it.
      if (!queue.length) {
        if (nextPage === null) store.run('DELETE FROM ndr_scans WHERE scope = ?', credentials.scope);
        else store.run('UPDATE ndr_scans SET page = ? WHERE scope = ?', nextPage, credentials.scope);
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
    } finally {
      running = false;
    }
  };
}
