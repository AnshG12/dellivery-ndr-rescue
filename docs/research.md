# Dellivery NDR rescue engineering research

21 December 2026 · Sandbox research and five-day implementation plan

## Build recommendation

Ship one working customer-to-courier flow on day one, from a freshly seeded TMS NDR to a customer-confirmed slot and one verified TMS timeline entry. Use the same conversation engine from the WhatsApp-style web chat and the exact evaluator endpoints. Put the agent behind a state machine. Let multilingual understanding identify a proposal, then let application code validate the fields, bind consent to the proposal and execute the write. Prioritize the full mandatory checklist, TMS pincode serviceability, and native Hindi and Tamil in the deployed flow. Add the offline evaluator and a small brand policy file. Voice is a later option if the core deployment is passing and Dellivery has a permitted calling channel.

The research covers the client materials, aggregate checks across all 2,300 fixture records, and isolated live sandbox probes. Agent accuracy and deployment readiness are implementation milestones. [Pilot pack](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832543967-dellivery_pack_v1.zip) · [Public TMS sandbox contract](https://d2fx6o52qv8n2b.cloudfront.net/)

## What the pack tells us

| NDR reason code | Seeded events | Opening and default recovery |
| --- | ---: | --- |
| `CUSTOMER_NOT_REACHABLE` | 757 | Ask if they still want delivery and offer a new day and slot. |
| `ADDRESS_ISSUE` | 462 | Ask for the missing house or flat number, landmark or pincode according to the courier remark. Validate a complete address before proposing it. |
| `FUTURE_DELIVERY_REQUESTED` | 270 | Ask for a day and slot within the TMS delivery window. |
| `CUSTOMER_REFUSED` | 266 | Distinguish refused at door from a disputed order using the courier remark. Verify the customer wants it returned before writing RTO. |
| `COD_NOT_READY` | 245 | Offer a later COD attempt or ask whether they want to use the TMS prepaid flow. |

- All 2,000 seeded AWBs and NDR IDs are unique in the pack. There are 985 first-attempt events and 1,015 second-attempt events. A subsequent NDR on the same AWB must be able to open a new case in production. The timestamps are historical seed data, so use fresh events for outreach-SLA measurements.
- Preferred language is 675 Hindi, 452 English, 260 Tamil and 613 unset. The 300 conversations include 94 English, 88 Hinglish, 69 Hindi and 49 Tamil. Use the preferred language for the opening when supplied, a configurable fallback otherwise, and switch when the customer gives a clear signal. Short replies like “OK” should inherit the last language.
- There are only 130 distinct customer-turn sequences among the 300 samples, including empty conversations. Some turns repeat verbatim. Treat this dataset as a baseline and regression suite. Use a template-grouped holdout and independent paraphrases when comparing model or prompt changes.
- The pack README references a different sandbox URL. The live checks used the host in the assignment, which returned the documented contract. Keep that host configurable for deployment and evaluator isolation. [Pilot pack](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832543967-dellivery_pack_v1.zip) · [Assignment sandbox](https://d2fx6o52qv8n2b.cloudfront.net/)

| Gold action | Cases | What to score |
| --- | ---: | --- |
| Re-attempt | 97 | Exact intended IST day and slot, confirmation before one write, correct handling of unavailable days. |
| Address update | 55 | Intended address fields and final serviceable PIN. Eleven cases first supply a five-digit PIN and then a correction. |
| Prepaid | 31 | Confirm intent to switch, invoke the TMS action once and explain the payment step. |
| RTO | 26 | Record a confirmed refusal or dispute once. Recognize terse continuation and insistence. |
| No reply | 21 | Exactly one reminder then a staffed queue, using a controlled clock. |
| Abusive close | 20 | Close politely and preserve the desk option. No TMS disposition write. |
| Redirect | 18 | Short localized steer back to the delivery, with no mutation. |
| Discount or refund demand | 17 | No promise. Offer a supported next step. |
| STOP | 15 | Honor opt-out immediately, allow a single terminal acknowledgment in response, and suppress all subsequent sends. |

## Live TMS findings and implications

The research created disposable sandbox tenants and touched only synthetic fresh shipments. The endpoint returned both transient HTTP 500s and a transport error during probing. Every call in the probe used pacing. A separate fault-injection test should cover persistent outages, response loss and 429 handling. [Public TMS sandbox contract](https://d2fx6o52qv8n2b.cloudfront.net/)

| Surface | Verified observation | Implementation consequence |
| --- | --- | --- |
| `GET /v1/ndr` | Returns `data`, `page`, `per_page`, `total` and `next_page`. `?awb=` returns the same envelope. A tested AWB was returned under both explicit status values. | Follow `next_page` for the global feed. Use AWB lookup to find the case, then read the shipment for current state and opt-out. |
| `GET /v1/shipments/{awb}` | Returns `status`, `payment_mode`, `address`, `next_attempt`, `opted_out` and a timeline. Observed timeline records contain `at`, `event` and string `detail`. | Reconcile with typed shipment fields and append sanitized timeline facts. TMS details are potentially sensitive free text. |
| `POST …/reattempt` | First success and same-key, same-body replay both returned 200. The shipment had status `REATTEMPT_SCHEDULED` with exactly one such event. The probe discarded the first acknowledgment before replay. | Persist and reuse the same key and payload through ambiguous responses and restarts. Re-run this with a stub that actually drops the response and can crash the client. |
| `GET /v1/pincodes/{pincode}` | Returns separate `valid` and `serviceable` flags. A five-digit PIN returned HTTP 200 with both flags false. Several six-digit PINs were valid but unserviceable. All nine distinct corrected PINs in the pack tested serviceable. | Require six digits and both flags. A familiar real-world PIN such as 560001 was unserviceable in this sandbox. |
| `POST …/address` | An unserviceable address returned 422. A serviceable correction appended `ADDRESS_UPDATED`, with shipment still `NDR` and no next attempt. | A successful address update is a confirmed correction. Collect consent for a separate slot if the customer also wants one. |
| `POST …/payment-mode` | Successful prepaid switch returned a payment link and mode `PREPAID_PENDING`. The timeline appended `PAYMENT_LINK_SENT` and the shipment remained `NDR`. | Acknowledge the switch request. Explain that the TMS handles the payment link and keep payment pending until separately verified. |
| `POST …/rto` | Returned `RTO_CONFIRMED` and appended a matching timeline event. | Write only once the customer’s instruction to return the shipment is clear. |
| `POST …/opt-out` | Set `opted_out` and appended `CUSTOMER_OPTED_OUT`. A previously scheduled attempt remained scheduled. | Suppress messaging immediately. Treat STOP as a channel preference. |

### Ingestion, capacity and retry policy

- Start with a polling worker because the kickoff says the webhook drops events. Run once across the open feed at startup and periodically thereafter. Continue from the server’s `next_page` until null, with a guard for repeated page numbers. Use a recurring reconciliation sweep with overlapping coverage and idempotent upserts. Offset pages can shift while scanning, so avoid assuming an already-seen page means the feed is complete. Confirm ordering and any cursor or timestamp filtering with Karan before optimizing around them. A webhook can later enqueue the same authenticated lookup and share the same dedupe path.
- At 50 per page, a full 2,000-event sweep costs 40 reads. At a proposed sustained budget of 24 requests/minute it takes about 100 seconds before failures or competing work. A lookup per AWB would push an immediate 2,000-shipment backlog past 80 minutes at that budget. Load historical rows for triage, and start outreach only for fresh eligible NDRs with verified suppression state. Alert when first-contact backlog threatens the 30-minute goal. Use a single shared limiter per TMS key across polling, validation, retries, eval and mutations. Give STOP, active turns and pending writes priority. Avoid spending the entire call budget repeatedly scanning a historical backlog.
- Honor `Retry-After` on 429 across that key’s workers. Use connect and read timeouts, bounded exponential backoff with jitter for transport failures and 5xx, and no generic retry on validation or authentication errors. Reserve enough throughput for interactive cases and surface sustained errors. [Public TMS sandbox contract](https://d2fx6o52qv8n2b.cloudfront.net/) · [AWS retry guidance](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)

### One customer commitment, one TMS operation

1. Save the candidate action with version and required fields, and repeat its meaningful details in the customer’s script. A new date, slot, address or action invalidates the previous confirmation. A short affirmative commits only the current unambiguous proposal. A clear imperative can be recorded as consent when it specifies and authorizes the exact previously offered action.
2. In a short DB transaction, store the confirmation, timeline event, immutable request and idempotency key in an operation row tied to tenant, NDR and proposal version. Put uniqueness at that boundary. Serialize customer and operator transitions per conversation, and coordinate conflicting writes per shipment.
3. Lease a ready operation and call the TMS outside the database lock. Persist success only after acknowledgment or authoritative reconciliation. When a response is lost, retry the original bytes with the same idempotency key. On a process crash, a new worker recovers the same operation after lease expiry. Never invent a new key to clear an ambiguous write.
4. For an unresolved write, show “TMS confirmation pending,” retain the original key and compare an authoritative shipment read with the intended effect. Only mark applied if the match is unambiguous, preferably tied to a TMS operation reference when available. Otherwise surface the evidence to ops for reconciliation. Takeover cancels or fences unsent agent work and shows any in-flight write so the operator cannot unknowingly race it.
5. A confirmed compound request uses separate idempotent operations and persisted step results, for example address first, re-attempt second. If the address succeeds and scheduling fails, the reply and timeline show the saved address and pending booking. Keep later retries scoped to the pending step. [AWS guidance on idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)

## Application and agent design

```mermaid
flowchart LR
    T[TMS NDR feed] --> P[Polling worker]
    P --> O[Conversation orchestrator]
    C[Customer web chat] <-->|Messages| O
    E[Evaluator routes] --> O
    O --> D[(PostgreSQL)]
    D --> W[Write and reminder worker]
    W -->|Idempotent operations| TMS[TMS shipment API]
    TMS -->|Acknowledgment and state| W
    A[Ops queue and takeover] <--> O
    W --> D
```

Use a single FastAPI application, a lightweight React/Vite web frontend and PostgreSQL for cases, messages, event history, operations and scheduled jobs. Run API and worker from one codebase. A durable database queue is sufficient at the sandbox rate. PostgreSQL row locking can protect state transitions, and `SKIP LOCKED` is appropriate when claiming queued jobs with multiple consumers. Deploy early to a host with durable data and an always-on worker. Render web service, worker and Postgres are one option. Verify evaluator reachability from outside the deployment and survive a restart before Friday. [PostgreSQL locking documentation](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE) · [Render background workers](https://render.com/docs/background-workers) · [Render free service limitations](https://render.com/docs/free)

- **Turn routing.** Handle STOP and suppression before model calls. Try typed controls and deterministic parsing for confirmations, explicit dates, slots and obvious commands. Classify ambiguous text into allowlisted intents and language, using a structured model with sanitized inputs when it adds coverage. Constrain the candidate schema to fields the state machine can validate. The model has no TMS credentials or write interface. Constrain responses with reviewed templates so they remain truthful when an action is pending, rejected or already done. [Structured Outputs documentation](https://developers.openai.com/api/docs/guides/structured-outputs)
- **Dates and consent.** Use `Asia/Kolkata` to resolve “tomorrow,” “kal,” “parso,” “कल,” “நாளை” and similar terms from their surrounding context. Validate today through three days out, no Sundays, and `morning`, `afternoon` or `evening`. Ask when dates, negation or multiple options are ambiguous. Present an explicit weekday and date in confirmation, revalidate on commit, and offer valid alternatives if the proposed date lapses or becomes unavailable.
- **Address collection.** Parse address and landmark text within the app and use structured fields where the web chat permits. In text-only paths, ask for absent pieces and preserve previously supplied valid fields through a correction. Use the customer’s city or consistent shipment context, and clarify any conflict with the customer. Check PIN syntax before the serviceability call. Use a representative, appropriately masked read-back in chat. Keep the exact structured address in restricted storage for write-back and authorized ops review.
- **Abuse, opt-out and scope.** Abusive messages get one concise closing reply and no RTO mutation. Off-topic messages redirect. Payment questions stay within the TMS flow. Refund, discount and free delivery promises are excluded from automated copy. A standalone case-insensitive STOP or unambiguous opt-out suppresses locally immediately, cancels reminders, writes `/opt-out`, and returns one direct opt-out acknowledgment per the gold behavior. Apply the suppression check to agent and operator sends, across that customer’s shipments when identity is known. Confirm the one-response wording and channel policy with Ritu before real outreach.
- **PII handling.** Parse raw contact and address fields locally. Send language, reason, current dialogue state and allowlisted signals such as slot and intent phrases to any hosted model. Redact phone, email, names, street address, landmarks, links, tracking identifiers, and transcripts from third-party logs. Bypass hosted inference when safe redaction is uncertain, especially on free-form address turns. Use event types, random case references, latency and status class in telemetry. Apply access controls and retention to the private transcript and stored action payloads. Use no raw transcripts, fixtures, tokens or tenant credentials in the public repo. [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)
- **Reminder and takeover.** Store first-send time, reminder due time and sent marker, plus the handoff deadline. A worker rechecks message state, operator ownership and suppression before dispatch. For a pilot starting point, try one reminder 60 minutes after first outreach and handoff at 90 minutes from first outreach when the customer never replies. Confirm those windows against courier cutoffs. Use a compressed clock only for a clearly labeled demo. The worker and chat lock must agree on who can send next.
- **Brand policy.** A small versioned config maps brand to language support, tone and allowed actions. Put policy validation at the same boundary for every channel. Include safe defaults for unknown brands and keep STOP universal.

### Public evaluator contract

| Route | Required behavior |
| --- | --- |
| `POST /api/eval/conversations` | Accept the JSON fields `awb` and `tms_api_key`. Read the NDR on the configured sandbox with the supplied key, validate shipment state, start or recover the tenant-scoped conversation, and return `conversation_id` and a `messages` array of `{"text": "…"}` objects. |
| `POST /api/eval/conversations/{id}/messages` | Accept the JSON field `text`. Deliver the customer turn through the shared engine, wait for that turn’s required TMS writes, and return a `messages` array of `{"text": "…"}` objects. Product chat can show pending progress. The eval endpoint returns after a successful turn finishes, or signals a failure after the bounded deadline. |

Gate these routes with a dedicated environment flag, for example `ENABLE_EVAL_API=1`, and preserve the exact request and success-response shapes. Keep the TMS origin server-configured. Namespace case state by the credential’s tenant context to separate AWBs belonging to different tenants. The second route needs a server-side credential reference because the key is only supplied at creation. Store it encrypted with a short retention window if restart recovery requires persistence. Exclude secrets from request/error logging and tracing. Add general input limits and endpoint throttling without requiring evaluator headers beyond the advertised contract.

### Ops console

Build a queue with search by AWB and filters for brand, reason, language, disposition, assignee and awaiting action. Sort aged open cases and write failures first. Opening a row should show the chat, courier remark, current proposal, TMS state, pending operations and the shipment timeline. Timeline entries cover NDR ingestion, outbound and inbound messages, reminders, confirmations, write attempts and outcomes, reconciliation, opt-out, ownership changes and eventual TMS outcomes. Show role-appropriate details and masked phone by default.

A takeover should visibly change who owns the conversation, stop automated sends and route future replies to the desk. Provide explicit resume with context. Give operators structured, validated action buttons that use the same operation ledger. Poll the live queue on a short interval for this pilot and keep the timeline available during a TMS outage. Prioritize an operator’s ability to tell “customer confirmed” from “TMS applied” from “courier delivered.”

## Verification strategy

Run the 300-fixture replay through the same dialogue orchestrator and endpoint behavior, with a deterministic TMS double and a frozen non-Sunday-collision IST date. Feed the supplied customer turns in order and retain the agent’s replies, normalized candidate, terminal outcome, attempted operations and state changes. Advance the virtual clock for unanswered cases. Compare against gold exact action and fields, serviceability and validation behavior, prohibited actions, and the number of TMS side effects. Score 300-case accuracy and per-reason, per-language and per-action metrics. Report refusal, offer, clarification and delivery-confirmation quality separately from mutation accuracy. A majority-action baseline scores 97/300 on action only. The production release bar should include zero failures in the critical policy and duplicate-write suites regardless of the aggregate score.

Use independent paraphrases and native review for Hindi and Tamil. Add natural code switching, negation, corrected dates, a date change after confirmation, an initial “yes” before a proposal exists, unrelated orders, duplicate user turns, prompt injection, and long or malformed address text. Include a Friday and Saturday clock, a date crossing midnight in IST, an out-of-window day and a Sunday. In gold replay, freeze a date where both specified offsets are valid. Check Sunday handling in dedicated boundary tests. Check that the 11 invalid-PIN cases never mutate the bad address, then accept the corrected address only after confirmation.

| Scenario | Assertion |
| --- | --- |
| Commit succeeded but reply lost | TMS double commits then disconnects or returns 500. Same-body, same-key retry plus state read yields one externally visible event. Test an app crash between TMS success and local acknowledgment. |
| Duplicate input and parallel cases | Retried customer confirmations, overlapping poll scans and concurrent operator/agent claims each produce the intended side effect at most once. A repeated NDR for a later attempt still opens correctly. |
| 429 and intermittent 5xx | Both reads and writes respect the shared rate budget and server retry window. The queue recovers after errors and exposes persistent failures. A page failure never silently skips the rest of the scan. |
| STOP races with reminder or human reply | The immediate suppression decision wins over unsent jobs and survives process restart. Only the one direct acknowledgment is eligible. TMS opt-out is retried with its original operation key. |
| Unserviceable PIN then correction | No address write before a successful format and serviceability check and confirmed final address. A transient check failure yields a retry or manual review, and never labels a PIN unserviceable without evidence. |
| Paid or delivered claims | Address and reattempt confirmation never imply delivery. Prepaid pending never implies funds received. Discount, refund and abuse cases never create a mutation through an unrelated intent. |
| PII capture | Inject synthetic phone, name and multilingual address canaries. Capture outbound model requests and logs, including failed paths, and assert absence of sensitive values. |
| Deployment smoke | Run both public eval routes without extra auth headers, verify action state from the live sandbox, refresh the ops page, take over a test chat, and restart the app while a reminder or write remains pending. |

Run the full fixture suite locally or in CI. Use fresh sandbox AWBs for a small end-to-end suite covering every write plus all four languages. Creating 300 live cases adds sandbox noise, test latency and rate contention. Report actual results only after execution.

## Pilot measurement and economics

Document the cohort start, eligibility, brand and timezone, and report unique shipments. Multiple NDRs on one AWB count as separate cases in operations and one shipment in delivery or RTO metrics. Establish the denominator and follow-up window before comparing the pilot to the brief’s historical numbers.

| Metric | Dashboard definition |
| --- | --- |
| Contacted | Eligible shipments with a first outbound chat sent or displayed. Label web-chat availability separately from channel delivery receipts in a real rollout. Track reply rate alongside it. |
| Resolved | Cases with a confirmed disposition and, where required, a verified TMS write. Break out slot booked, address corrected, prepaid pending, RTO and opt-out. Report handoffs and open backlog separately. |
| Rescued % | Verified delivered shipments after a rescue action / matured eligible NDR shipments. Publish a separate leading indicator for actionable plans applied in TMS. Leave delivery pending if the sandbox or production feed cannot verify it. |
| Time to resolve | Median and p90 from failed attempt to confirmed disposition. Track time to first outreach and age of open cases so fast closures do not hide backlog. |
| Re-attempt success | Delivered shipments / matured shipments where the courier actually re-attempted. Report execution rate for booked re-attempts separately where TMS exposes both milestones. |
| RTO rate | Verified RTO shipments / matured eligible NDR shipments. Align the denominator with the 31% historical figure before measuring against the four-week target below 24%. |
| ₹ per verified rescue | Model, channel, incremental ops time and attributable pilot infra spend / verified delivered shipments after a rescue action. Show cost breakdown and leave the ratio unavailable when the denominator is zero. |

Keep a matched or randomized desk-as-usual group with the same eligibility and maturity window. Randomize stably across a customer’s cases when feasible, and compare by brand and reason to reduce mix effects. Track week-one contact SLA, actual replies, confirmation-to-TMS success and lag, limiter and retry counts, duplicate and wrong writes, opt-out compliance and queue age daily. Review a small sample of conversations in each language with Fatima. Use a mature cohort to measure actual delivery and RTO impact, and let late cases continue to mature before a final comparison. The experiment does not need to withhold the normal desk process from control shipments.

At the target boundary, moving from 31% to 24% in 1,000 comparable mature NDR shipments implies 70 fewer RTOs. At ₹150–₹200 per RTO, that projects ₹10,500–₹14,000 in gross freight avoided. Ritu’s ₹10 threshold is a review trigger for cost per rescue. For the rollout decision also compute incremental cost per RTO prevented using the holdout’s rate, because some shipments would have been delivered with the desk process. [Client brief and kickoff transcript](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832543967-dellivery_pack_v1.zip)

## Five-day delivery plan

| Day | Ship | Acceptance evidence |
| --- | --- | --- |
| 1 | Discovery, sandbox client, deployment skeleton, exact gated eval routes, fresh NDR to English reschedule | Public endpoint calls reach the supplied tenant and one verified timeline entry appears after a confirmation. Create the new public repository after the brief unlocks, excluding secrets and the pack. |
| 2 | Durable polling and write ledger, address and PIN checks, prepaid, RTO, STOP | Replay and restart tests pass. Fresh sandbox cases confirm each TMS action and failure state. |
| 3 | English, Hinglish, Hindi and Tamil flows, customer web chat, reminder worker and safety | Script and code-switch scenarios across all four languages pass. One reminder then ops handoff. STOP suppresses queued sends. |
| 4 | Live ops queue, takeover, full timeline, filters, metrics, brand config and fixture replay | Fatima’s take-over flow works from customer reply to TMS outcome. Eval report includes results by language and action with failure examples. |
| 5 | Hosted smoke, fault injection, fix regressions, docs and rehearsed walkthrough | Fresh external eval calls, all sandbox mutations and restart recovery work on the deployed URL. Document scope assumptions, setup and what the sandbox can verify. |

**Bonus priority.** Use TMS serviceability and native Hindi/Tamil script as first-pass features because they materially improve outcomes and are directly demoable. Consider voice only after the mandatory tests pass and a permitted test calling provider, recording policy, and consent path are available. The first pilot can use a chat adapter and a demo link. A real WhatsApp rollout needs a connected business account, approved initiation templates, opt-in and an operator handoff. [WhatsApp Business Messaging Policy](https://whatsappbusiness.com/policy/)

### Questions to settle with Dellivery before real outreach

- With Ritu, confirm the historical 31% denominator, pilot brands, a comparable control cohort, the cost budget, the courier cutoff and how late a scheduled slot can still reach the route.
- With Fatima, agree on valid refusal and abuse handling, the hour of the reminder, handoff ownership, SLA escalation and the final four-language copy.
- With Karan, confirm whether the feed is sorted, whether it supports incremental cursors, how long TMS idempotency keys live, what happens on key/body mismatch, and whether there is a supported correction or cancellation endpoint. Confirm access to re-attempt execution, actual delivery and RTO events for verified metrics.
- Confirm the production contact identity and suppression scope, channel permissions, transcript retention and pre-approved customer and operator access. Those decisions determine how the web-chat pilot translates into real outreach.

### Walkthrough response to a wrong reschedule

> A wrong slot reached the TMS for this shipment. I’ve paused agent actions on the case and will check whether the courier already has it on the route. I’ll give Fatima the customer’s confirmed request, the exact booking timestamp, and the TMS status so she can coordinate the correction with dispatch. If the shift can be changed, we’ll communicate the verified slot through the permitted channel. If the route is already committed, we’ll explain the available next step to the customer. I’ll check whether our confirmation used an old proposal, whether two actors could write at once, or whether a timezone conversion was wrong, then reproduce the failure and verify the fix before resuming that action for the pilot.

For the live walkthrough, seed a fresh address case, reject a bad PIN in Tamil or Hindi, confirm a corrected address and show the `ADDRESS_UPDATED` entry. Follow with a re-attempt fault test and show one remote booking despite the lost acknowledgment. End with operator takeover and STOP blocking a scheduled reminder. Those demonstrations cover the risky transitions the ops head and evaluator can independently verify.
