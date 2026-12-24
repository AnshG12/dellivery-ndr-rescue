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
    S <-->|Privacy-filtered context, decision and drafted reply| G[Gemini]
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
| `operations` | Stable operation ID, action, frozen payload, status and retry timestamps. Address write bodies are encrypted at rest. |
| `timeline` | Safe event details for ingestion, dialogue, ownership, reminders, retries and shipment outcomes. |

## Conversation and writes

NDR reason sets the opening. Gemini reads the current turn, pending proposal and up to three eligible recent customer messages. It returns a decision, language, delivery timing, support topic and a drafted reply. The adapter filters each turn for identifiers, including introductions, addresses and names used in contact or recipient instructions. Address correction sends only locally recognized field names and omits customer history in that flow. Tenant credentials, shipment identifiers and address values stay within the application and TMS. The Gemini API credential goes in the authentication header. Runtime logs and timeline summaries omit the customer’s raw text and the model’s drafted reply.

The app checks the draft for unsupported commitments, then uses it as an acknowledgement or focused question. The selected support topic determines which verified explanation to provide. The app supplies precise offers, address review, and final TMS acknowledgements. A case can switch to a different supported action as the customer explains the problem. An explicit confirmation authorizes the current proposal. Clear STOP requests suppress contact first. Refund, discount, free-delivery, abuse and off-topic turns use reviewed copy. Brand policy constrains actions and languages. When inference is withheld or fails, local rules can explain a pending proposal in response to a clearly informational question. Other fallback turns revoke the pending approval target. A confident fallback request goes through validation and a fresh confirmation.

The slot flow validates the date in IST and rejects Sundays. The address flow retains valid details when the PIN changes, checks syntax and TMS serviceability, and shows the exact draft only in the capability-scoped customer review. In the TMS, an address correction leaves the shipment in NDR. A prepaid switch initiates the official payment link and remains pending.

Each confirmed write gets an immutable operation ID and body before network I/O. The ID is the TMS `Idempotency-Key` across retries, including after restart. Successful acknowledgments update the case and timeline transactionally. The client budgets up to 24 requests per minute per key, honors `Retry-After`, and retries transient failures with jitter. A recent unacknowledged operation can replay for 15 minutes. Older ambiguous actions need operator review.

## Ingestion and ops

The Dellivery pilot pack v1.1 documents the sandbox used by this app. Each sandbox key gets its own copy of the 2,000 NDR events with tenant-specific AWB and NDR ID prefixes and fresh attempt times. The v1.1 conversation fixture is byte-for-byte identical to the input used in the [300-case replay](docs/submission.md#verification-on-the-deployed-revision). [TMS sandbox contract](https://d2fx6o52qv8n2b.cloudfront.net/)

The poll worker follows `next_page` through the open feed and deduplicates by tenant and NDR ID. Each sweep stores its initial lookback cutoff and checkpoints after a page is processed. Rate limits and restarts can delay an eligible page without dropping it. Newer NDRs can supersede an unconfirmed proposal for the same shipment. A pending TMS write is reviewed before another case can act on that AWB. The worker also reads shipment status for applied rescue actions and records delivered outcomes once verified. Coverage and throughput depend on the shared sandbox rate budget.

A case with no customer response gets one durable chat reminder. If the customer still does not reply, the case transfers to ops. Ownership and reminder actions are serialized per shipment. Operator takeover pauses automation. Earlier confirmed operations can still settle.

The dashboard counts outreach once per tenant and AWB, starting with the first recorded outbound agent or operator message in any case for that shipment. Reminders and later cases do not add to the count. Resolved includes applied dispositions or opt-out and is also deduplicated by tenant and AWB. Verified rescue rate divides verified deliveries after an intervention within the outreach cohort by the size of that same cohort. Ops search and filters run against the full database before pagination. Median resolution is failed attempt to first applied disposition, with timing measured per NDR case. The rupee metric divides attributable configured spend by verified delivered rescues.

## Trade-offs

- **Single app and SQLite.** The deployment uses one replica for shared serialization, rate limiting and durable operations. A multi-replica rollout needs distributed leases and rate coordination.
- **Model input minimization.** A closed delivery vocabulary limits what leaves the application and routes unfamiliar wording to local handling. The operator timeline records whether the model interpreted the turn or the application used fallback. The free-tier sandbox uses synthetic data.
- **Patient recovery of uncertain writes.** The operation ledger keeps the original request stable. Before production, confirm the upstream idempotency retention and how operators can correct a booked route.
- **Web-chat pilot.** Outreach initiated measures creation of a customer-facing message. Delivery receipts would come from a production messaging provider. Verified shipment deliveries come from TMS status.
