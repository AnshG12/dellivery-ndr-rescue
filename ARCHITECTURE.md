# Architecture

## Milestone 1 request flow

```mermaid
flowchart LR
    O[Ops console] -->|Open case by AWB| A[HTTP API]
    E[Eval routes] -->|AWB and tenant key| A
    C[Customer web chat] -->|Customer messages| A
    A --> S[Conversation service]
    S -->|Read NDR and shipment| T[Dellivery TMS]
    S -->|Record confirmed proposal and operation| D[(SQLite)]
    D --> R[Recovery loop]
    S -->|Reschedule with idempotency key| T
    R -->|Replay exact stored operation| T
    S -->|Append messages and TMS result| D
    A -->|Read case and live timeline| D
```

Customer links use a capability token distinct from the eval conversation ID. The token lives in the URL fragment and is sent to the app’s customer-chat API. Ops routes require Basic authentication over HTTPS in a hosted environment. Eval routes use the explicit environment flag and store a server-side tenant reference after successful case lookup. Tenant credentials are encrypted at rest using Node’s standard cryptography library. The app sends credentials only to the configured TMS origin.

## Data model

| Table | Purpose |
| --- | --- |
| `credentials` | Tenant-key fingerprint and encrypted TMS credential. Successful reads bind a case to its tenant. |
| `cases` | AWB, NDR ID, tenant reference, customer-link token, state and current date/slot proposal. Tenant plus NDR ID is unique. |
| `messages` | Ordered agent replies and normalized summaries of customer intent. The app does not persist raw customer messages. |
| `timeline` | Ordered NDR, transcript, confirmation and TMS operation events independent of the current case state. |
| `operations` | One durable ID, action, frozen JSON payload, status and retry timing per confirmed operation. |

`awaiting_details` → `awaiting_confirmation` → `write_pending` → `scheduled`. The service validates the date in IST when proposing and again when committing. A changed slot replaces the current proposal and requires fresh confirmation. A rejected write returns the case to slot collection. A confirmed opt-out changes the local status immediately and creates its own TMS write.

## TMS failure behavior

The client follows `next_page` until exhausted, and shares a 24 requests/minute budget per tenant credential in a process. It honors `Retry-After`, retries transient errors with jitter, and records writes before calling the sandbox. The reschedule operation ID is also the TMS `Idempotency-Key`. The body and key survive process restarts. After a success, the case, timeline, operation and agent confirmation are updated in one transaction. The recovery loop replays recently pending operations. Ops can see confirmation pending before the sandbox acknowledges the booking.

## Trade-offs and next hardening

- **Single app and SQLite.** This gives the pilot a persistent ledger without provisioning another service. Turn serialization and the rate limiter are per-process, so the deployment uses one replica. A multi-replica pilot needs cross-process claiming and rate coordination, for example PostgreSQL with durable job leases.
- **Deterministic first milestone.** The supported booking intent is easy to inspect and runs without a model or provider key. It covers common English slot phrases and limited Hinglish input. Multilingual classification and reviewed script-specific replies are a later layer.
- **AWB-based entry.** Ops and the evaluator explicitly start a case from the live feed. Background polling for new NDRs and a reminder worker belong in the next pilot slice.
- **Short recovery horizon.** The app retries recent ambiguous writes and leaves unresolved status in the timeline. Before production, confirm the TMS key-retention window and add explicit reconciliation and operator handling of aged operations.
- **Browser-based sandbox.** A link starts a self-contained chat. Real outbound delivery, contact suppression across shipments, authenticated business messaging and delivery receipts require a production channel and customer identity integration.
