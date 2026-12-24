# Dellivery NDR Rescue

Gemini-powered pilot agent for failed cash-on-delivery shipments. Dellivery’s TMS reports an NDR, the customer responds in a WhatsApp-style web chat, and Gemini interprets the problem and drafts a contextual reply. The app validates and writes the confirmed outcome back to the TMS. The ops desk can follow the timeline and take over.

[Hosted pilot](https://dellivery-app-production.up.railway.app/) · [Ops console](https://dellivery-app-production.up.railway.app/ops) · [Submission checklist](docs/submission.md)

## Setup

Requires Node.js 22.16 or newer. The app has no npm dependencies.

1. Copy `.env.example` to `.env`.
2. Generate a private encryption key, set it as `APP_ENCRYPTION_KEY`, and keep it stable for the lifetime of the database.
   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```
3. Set `GEMINI_API_KEY` privately. `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`. Use a restricted key and synthetic sandbox data with unpaid quota. [Gemini keys](https://ai.google.dev/gemini-api/docs/api-key) · [Unpaid service terms](https://aistudio.google.com/docs/terms#unpaid-services)
4. Set an operator username and password. Create a private tenant with `POST /v1/sandbox/tenants` and place the returned key in `TMS_API_KEY` for ops imports, demo creation and polling. Enable `ENABLE_SANDBOX_SEED=1` for the ops demo buttons and `ENABLE_NDR_POLL=1` for background ingestion and delivery checks. The eval hooks accept their own tenant key with `ENABLE_EVAL_API=1`.
5. Run `npm start` and open the [local ops console](http://127.0.0.1:3000/ops).
6. Create a fresh sandbox demo or open an eligible AWB. Open the customer chat from the timeline and describe what happened or ask a question. Try “I was stuck at work this morning. Could you try again tomorrow evening?” Follow up with “Do I need to wait the whole evening?” The timeline records Gemini’s decision and whether it drafted a reply, plus customer approval, write attempts and the TMS result.
7. For an address exercise, report a wrong address in any chat demo. Use a synthetic address with `999999`, then correct the PIN to `400021` with city Mumbai. The app checks serviceability and asks for a separate confirmation.

[Sandbox contract and tenant creation](https://d2fx6o52qv8n2b.cloudfront.net/)

## Test logins

| Surface | Access |
| --- | --- |
| Ops console | Username `operator` with the example configuration. Use the `OPS_PASSWORD` set privately for the running environment. |
| Customer chat | Open the case-specific chat link in a fresh browser session. A chat link grants access to that case. |
| Evaluator | Enable the flag and provide the sandbox key in the first JSON request. |

Share reviewer credentials privately. Keep `.env`, tenant keys, customer fixtures and databases out of Git.

## Evaluator contract

Enable `ENABLE_EVAL_API=1` and POST JSON with `Content-Type: application/json`.

| Route | Required request fields | Success response |
| --- | --- | --- |
| `POST /api/eval/conversations` | `awb`, `tms_api_key` | `{ "conversation_id": "…", "messages": [{ "text": "…" }] }` |
| `POST /api/eval/conversations/{id}/messages` | `text` | `{ "messages": [{ "text": "…" }] }` |

The first route reads the NDR under the supplied tenant key. The second waits for the turn’s TMS write. HTTP 503 indicates an inconclusive write. A recent pending operation reuses its stored `Idempotency-Key` on retry.

## Feature status

| Area | What works |
| --- | --- |
| Ingestion and TMS | Paginated NDR polling for fresh cases, shared per-key rate limiting, backoff, retry recovery and idempotent writes. |
| Customer chat | Gemini interprets eligible free-form turns, uses recent privacy-filtered context, and drafts acknowledgements or focused questions. Customers can change the issue during chat. Case-specific openings, IST slots, address correction with PIN serviceability, prepaid requests and confirmed returns. English, Hinglish, Hindi and Tamil replies, including native scripts. |
| Safety and escalation | STOP, polite abuse close, refusal handling, approved replies, one reminder for unanswered cases, followed by an ops handoff. The local fallback requires fresh approval after failed or withheld inference. |
| Ops console | Live queue filters, searchable AWB/brand, timeline, conversation view, ownership changes and approved operator replies. |
| Metrics | Outreach initiated counts tenant/AWB pairs with a recorded outbound chat message. Verified rescue rate uses that same cohort. Ops also tracks resolved shipments, median time to resolution and rupees per verified rescue when pilot spend and verified deliveries exist. |
| Brand settings | Optional per-brand tone, languages and allowed actions in `BRAND_POLICIES`. |
| Channel | Railway-hosted web chat and live sandbox TMS. |

Reminder and handoff intervals default to 60 and 30 minutes. Shorter values can exercise the demo. `ENABLE_NDR_POLL` watches new NDRs for the configured tenant and reconciles delivery outcomes when the TMS exposes them. Set `PILOT_SPEND_INR` to attributable spend for the displayed cohort. The cost card is unavailable until both spend and a verified delivery are present.

## Verify

Use `sample_conversations.jsonl` from the Dellivery pilot pack v1.1 (`1797841775583-dellivery_pack_v1.1.zip`). That file is byte-for-byte identical to the one used in the existing 300-case replay, including all expected outcomes. The only change inside v1.1 is the pack README, which points to the sandbox already used for live verification and clarifies how it seeds each tenant.

Run the automated regression suite.

```sh
npm test
npm run eval -- /path/to/sample_conversations.jsonl
node --env-file-if-exists=.env scripts/eval.mjs /path/to/sample_conversations.jsonl --gemini
node scripts/eval-unseen.mjs
```

The offline fixture replay uses the exact HTTP evaluation routes, a controllable clock, a TMS double and the earlier rules baseline. All 300 pilot conversations matched their supplied outcomes, including 21 no-reply handoffs and 11 invalid-PIN recoveries. The pack stays outside Git. The fixtures include repeated phrasings.

The `--gemini` replay uses the production model adapter with the same mock TMS. Supply `GEMINI_API_KEY` in the secret environment. The model receives only the production adapter's minimized input. Online requests default to 4.2 seconds apart, configurable with `GEMINI_EVAL_INTERVAL_MS`. Successful decisions for byte-identical prompts can be reused within the run. Pass `--no-cache` to request a fresh decision on each eligible turn. Results report fresh and reused model decisions, fallback-assisted passes, provider failures, privacy-withheld turns, wrong proposals and unintended writes by language. If the provider repeatedly rejects calls for quota, the harness continues locally and counts how many model turns were skipped.

The final release replay matched all 300 outcomes with Gemini enabled. Across 499 turns, the adapter used 15 fresh Gemini decisions, reused 65 from identical prompts, and handled 419 locally. Four provider calls returned HTTP 429. The harness skipped 170 provider calls for quota and continued through the same fallback used by the app. There were 172 fallback-assisted passes, zero wrong proposals across 209 checks and zero unintended TMS writes. The [submission checklist](docs/submission.md#verification-on-the-deployed-revision) records both the final replay and the earlier run with broader provider coverage. The command accepts `--watch=` with comma-separated fixture indices to record case outcomes without logging fixture text.

The synthetic suite scores completed actions separately from wrong proposals, unintended writes and provider failures. Run `node scripts/eval-unseen.mjs --gemini` with the private key on stdin or in `GEMINI_API_KEY` to run the 24-case comparison. Use `node scripts/eval-unseen.mjs --fixtures=scripts/fixtures/verification.json --gemini` for 16 additional cases across English, Hinglish, Hindi and Tamil. The additional cases also check PIN recovery, language switching, stale consent and retries after a lost write response. Running without `--gemini` measures the offline rules baseline.

| Synthetic result | Offline rules baseline | Gemini agent |
| --- | ---: | ---: |
| Completed actions | 13/20 | 20/20 |
| Ambiguous requests with no wrong proposal or TMS write | 4/4 | 4/4 |
| Wrong proposals | 0/51 | 0/51 |
| Unintended writes | 0 | 0 |

The original Gemini run paced requests four seconds apart and received 24 usable decisions before the privacy gate and fallback changes. Runtime provider quota or outages can still delay a turn. The local fallback can ask a focused clarification when it cannot form a safe proposal.

The fault-injection suite dropped the successful TMS response and killed the app during a retry for all five write types. After restart, repeated confirmations produced one TMS change and one final ops outcome per action. The load suite ingested 2,000 unique events and 65 duplicates across 42 pages, including injected rate limits and a temporary page outage. It peaked at 24 requests per rolling minute and found the oldest case through the same authenticated queue API used by the console.

Live checks used disposable sandbox shipments. Reschedule and address each produced one timeline entry per shipment. Hindi prepaid registered a payment-link request with status `PREPAID_PENDING`. Tamil refusal registered a single `RTO_CONFIRMED`. Fresh Chrome incognito flows exercised operator takeover, a human reply and STOP, alongside the earlier slot and address demos.

On the Railway URL, both exact eval routes passed for reschedule and address correction. A separate booking in Chrome incognito produced one TMS timeline entry and one ops timeline entry. An existing chat remained available after the Railway service restarted.

## Deploy

The hosted pilot runs the Docker image as one Railway replica with a persistent SQLite volume mounted at `/app/data`. The app listens on port `3000` and uses `/healthz` for its HTTP health check.

For a release, export the exact Git tree into an empty directory and write the full commit SHA to `src/build-revision.txt` inside that directory. Upload the export to the existing service. `GET /healthz` returns the SHA in the `X-App-Revision` header when that release file is present. The health response body stays `{ "status": "ok" }`.

Build the included Dockerfile on a container host. Run one instance with `HOST=0.0.0.0`, HTTPS at the host, a persistent writable volume at `DB_PATH`, stable `APP_ENCRYPTION_KEY`, and secret values stored in the host’s environment settings. Use `GET /healthz` for health checks. After deployment verify the public URL in an incognito window, sign in to ops, open a fresh chat link, and run both eval hooks against a separate live sandbox shipment. Keep the eval flag disabled outside the intended evaluation deployment.

## AI usage log

- **Discovery.** Codex summarized the client materials, profiled 2,000 events and 300 conversations, and probed sandbox responses on synthetic shipments.
- **Implementation.** Codex implemented the TMS integration, conversation agent, browser interfaces, tests and docs. Gemini selects the action and language and drafts a customer-facing reply from minimized context. Application code supplies verified delivery facts, exact confirmation requests, PIN validation and TMS writes.
- **Verification.** Codex ran automated regressions, the full offline fixture replay, synthetic Gemini evaluations and live sandbox checks. The live checks used synthetic shipments.

[Architecture](ARCHITECTURE.md) · [Discovery](docs/discovery.md) · [Research](docs/research.md)
