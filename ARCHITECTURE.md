# Architecture

```mermaid
flowchart LR
    T[TMS sandbox] -->|Paginated NDRs| P[Poll and reconcile]
    E[Eval hooks] --> A[HTTP API]
    C[Customer web chat] <-->|Conversation| A
    O[Authenticated ops console] <-->|Queue, ownership, replies| A
    P --> S[Conversation service]
    A --> S
    S --> D[(SQLite)]
    S <-->|Masked turn and structured decision| G[Gemini]
    D --> W[Reminder and write recovery]
    W --> S
    S -->|Check PIN, apply confirmed operation| T
```

The customer link uses a capability token distinct from the eval conversation ID. The token lives in the URL fragment until the browser sends its chat API request. Ops uses Basic authentication over HTTPS on a hosted instance. The eval flag gates the evaluator routes, and an encrypted tenant key reference supports later turns and recovery. Credentials go only to the configured TMS origin.

## Data model

| Table | Purpose |
| --- | --- |
| `credentials` | Tenant-key fingerprint and encrypted TMS credential. |
| `cases` | Unique tenant and NDR ID, AWB, brand, state, slot proposal and customer-link token. |
| `case_controls` | Language, owner, proposed action, reminder deadlines, delivery status and tokenized contact identity. |
| `suppressions` | Customer contact digests scoped to the tenant. Covers related shipments when the TMS supplies the same phone identity. |
| `messages`, `private_messages` | Ordered safe summaries and templates, plus case-bound encrypted customer turns for the capability-scoped chat and authenticated desk. Historical summaries and legacy encrypted takeover turns remain readable. |
| `address_drafts` | Encrypted address, editable city and PIN validation status. Cleared after successful correction or opt-out. |
| `voice_calls` | One follow-up per case, channel, durable call state, deadline, and optional opaque provider reference. |
| `voice_sessions` | Browser speech turn, playback acknowledgement and the exact date and slot read back for approval. |
| `operations` | Stable operation ID, action, frozen payload, status and retry timestamps. Address write bodies are encrypted at rest. |
| `timeline` | Safe event details for ingestion, dialogue, ownership, reminders, retries and shipment outcomes. |

## Conversation and writes

NDR reason sets the opening. Gemini returns a structured decision, language and delivery timing for eligible customer turns. The adapter checks for introductions, applies the delivery vocabulary allowlist, then checks whether a clause could identify a contact or alternate recipient. A potentially identifying turn stays local even if its words are on the allowlist. The recipient check applies only to provider input. Address corrections send only the names of locally recognized fields. Tenant credentials, shipment identifiers and actual address values stay within the application and TMS. The Gemini API credential goes in the authentication header. Runtime logs and timeline events use fixed messages and decision categories.

Locale-specific templates present the approved proposal. Explicit confirmation commands authorize a previously reviewed delivery mutation. Clear STOP requests suppress contact first. A direct insult can close locally without a shipment disposition. Other customer wording proceeds through normal interpretation. If only the model identifies a possible opt-out, the app asks for STOP before suppressing contact. Refund, discount, free delivery, abuse and unrelated turns use reviewed copy. Brand policy constrains actions and languages and can hand restricted requests to ops. If inference is withheld or fails, the app revokes the pending approval target before trying local rules. A confident fallback request goes through validation and a new confirmation. Other turns get a clarification for the current flow.

The slot flow validates the date in IST and rejects Sundays. The address flow retains valid details when the PIN changes, checks syntax and TMS serviceability, and shows the exact draft only in the capability-scoped customer review. In the TMS, an address correction leaves the shipment in NDR. A prepaid switch initiates the official payment link and remains pending.

Each confirmed write gets an immutable operation ID and body before network I/O. The ID is the TMS `Idempotency-Key` across retries, including after restart. Successful acknowledgments update the case and timeline transactionally. The client budgets up to 24 requests per minute per key, honors `Retry-After`, and retries transient failures with jitter. A recent unacknowledged operation can replay for 15 minutes. Older ambiguous actions need operator review.

## Ingestion and ops

The poll worker follows `next_page` through the open feed and deduplicates by tenant and NDR ID. Each sweep stores its initial lookback cutoff and checkpoints after a page is processed. Rate limits and restarts can delay an eligible page without dropping it. Newer NDRs can supersede an unconfirmed proposal for the same shipment. A pending TMS write is reviewed before another case can act on that AWB. The worker also reads shipment status for applied rescue actions and records delivered outcomes once verified. Coverage and throughput depend on the shared sandbox rate budget.

A case with no customer response gets one durable reminder followed by one voice offer when enabled. Eligible English browser reschedule calls stream short audio clips to the server for local recognition. A spoken approval must follow the current readback and match its date and slot. The conversation engine uses the same durable TMS operation for chat and voice. Silence, replaced slots and dropped calls invalidate approval targets. Audio is discarded after processing. Other eligible voice cases play a localized message. Missed and declined calls transfer to ops. The separate phone experiment only targets an approved destination and avoids automatic redial after ambiguous creates. Ownership and outbound voice actions are serialized per shipment. Operator takeover pauses automation. Earlier confirmed operations can still settle.

The dashboard counts contacted and resolved shipments once per tenant and AWB. Ops search and filters run against the full database before pagination. Resolved includes applied dispositions or opt-out. Verified rescue rate is delivered shipments after an intervention divided by contacted shipments. Median resolution is failed attempt to first applied disposition, with timing measured per NDR case. The rupee metric divides attributable configured spend by verified delivered rescues.

## Trade-offs

- **Single app and SQLite.** The deployment uses one replica for shared serialization, rate limiting and durable operations. A multi-replica rollout needs distributed leases and rate coordination.
- **Model input minimization.** A closed delivery vocabulary limits what leaves the application and routes unfamiliar wording to local handling. The operator timeline records whether the model interpreted the turn or the application used fallback. The free-tier sandbox uses synthetic data.
- **Patient recovery of uncertain writes.** The operation ledger keeps the original request stable. Before production, confirm the upstream idempotency retention and how operators can correct a booked route.
- **Web-chat pilot.** Contacted means the initial message was staged in the customer’s case. A production messaging provider supplies real outreach, delivery receipts and customer consent. Verified deliveries come from TMS status.
