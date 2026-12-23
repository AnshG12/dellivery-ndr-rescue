# Dellivery NDR Rescue

Gemini-powered pilot agent for failed cash-on-delivery shipments. Dellivery’s TMS reports an NDR, the customer responds in a WhatsApp-style web chat, and Gemini chooses the next step. The app validates and writes the confirmed outcome back to the TMS. The ops desk can follow the timeline and take over.

[Hosted pilot](https://dellivery-app-production.up.railway.app/) · [Ops console](https://dellivery-app-production.up.railway.app/ops)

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
6. Create a fresh sandbox demo or open an eligible AWB. Open the customer chat from the timeline, give the requested details and confirm. The timeline shows Gemini's decision, customer approval, write attempts and TMS result. For the PIN exercise, send an example address with `999999` and then correct it to `400021` with city Mumbai.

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
| Customer chat | Gemini interprets free-form turns and selects the next step. Case-specific openings, IST slots, address correction with PIN serviceability, prepaid requests and confirmed returns. English, Hinglish, Hindi and Tamil replies, including native scripts. |
| Safety and escalation | STOP, polite abuse close, refusal handling, approved replies, one reminder and one voice follow-up for unanswered cases. Missed or declined calls hand off to ops. The local fallback requires fresh approval after failed or withheld inference. |
| Ops console | Live queue filters, searchable AWB/brand, timeline, conversation view, ownership changes and approved operator replies. |
| Metrics | Unique shipments contacted and resolved, verified deliveries after intervention, median time to resolution and rupees per verified rescue when pilot spend and verified deliveries exist. |
| Brand settings | Optional per-brand tone, languages and allowed actions in `BRAND_POLICIES`. |
| Channel | Railway-hosted web chat, live sandbox TMS, and an in-browser voice call. A separate phone-line test can be enabled by ops. |

Reminder and handoff intervals default to 60 and 30 minutes. Shorter values can exercise the demo. `ENABLE_NDR_POLL` watches new NDRs for the configured tenant and reconciles delivery outcomes when the TMS exposes them. Set `PILOT_SPEND_INR` to attributable spend for the displayed cohort. The cost card is unavailable until both spend and a verified delivery are present.

## Voice follow-up

Set `ENABLE_WEB_VOICE=1` to offer a browser call after an unanswered chat reminder. For an English reschedule, choose **Answer voice call**, wait for playback, then choose **Record reply**. Allow microphone access if asked. Once the input meter appears, say a short reply like “Tomorrow afternoon,” then choose **Stop recording**. Listen to the exact date and slot in IST, then record a separate “Yes” to confirm. If the meter stays flat, check the browser’s selected microphone or continue in chat. The hosted container runs speech recognition locally. For local development, point `VOICE_ASR_PYTHON` at a Python environment with PocketSphinx 5.0.4. Other demo languages and shipment actions use the localized one-way voice message. [Microphone access](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) · [PocketSphinx](https://pocketsphinx.readthedocs.io/en/latest/pocketsphinx.html)

Choose **Voice demo** in ops for a synthetic case with a reminder after roughly ten seconds and a call after roughly ten more seconds. The demo also accepts a prerecorded spoken example through the same speech pipeline. Call turns and the TMS outcome appear in the ops timeline. The chat and authenticated conversation view show exact customer messages, with encrypted case-bound storage. Eval replies and timeline summaries use safe copy. The ring window defaults to 120 seconds, and missed or declined calls go to ops.

The hosted build uses an offline Indian-English model to recover clear day-and-time requests that the primary recognizer misses. Local installs can use the same fallback by installing `vosk==0.3.45` in the speech environment and setting `VOICE_SLOT_MODEL` to the extracted model directory. The existing recognizer still handles spoken approvals and STOP. [Vosk Indian-English models](https://alphacephei.com/vosk/models)

The optional **Phone test call** experiment requires `ENABLE_TWILIO_VOICE_DEMO=1`, a Twilio account with custom TwiML access, and the four `TWILIO_*` environment settings in `.env.example`. Only the approved `TWILIO_TEST_TO` number is dialed, from the authenticated ops demo. The phone adapter writes one attempt and polls for its status. An ambiguous create response goes to ops without an automatic redial. [Twilio Call API](https://www.twilio.com/docs/voice/api/call-resource) · [Twilio trial limitations](https://www.twilio.com/docs/usage/trials/try-out-voice)

## Verify

Run the automated regression suite.

```sh
npm test
npm run eval -- /path/to/sample_conversations.jsonl
node --env-file-if-exists=.env scripts/eval.mjs /path/to/sample_conversations.jsonl --gemini
node scripts/eval-unseen.mjs
```

The offline fixture replay uses the exact HTTP evaluation routes, a controllable clock, a TMS double and the earlier rules baseline. All 300 pilot conversations matched their supplied outcomes, including 21 no-reply handoffs and 11 invalid-PIN recoveries. The pack stays outside Git. The fixtures include repeated phrasings.

The `--gemini` replay uses the production model adapter with the same mock TMS. Supply `GEMINI_API_KEY` in the secret environment. The model receives only the production adapter's minimized input. Online requests default to 4.2 seconds apart, configurable with `GEMINI_EVAL_INTERVAL_MS`. Successful decisions for byte-identical prompts can be reused within the run. Pass `--no-cache` to request a fresh decision on each eligible turn. Results report fresh and reused model decisions, fallback-assisted passes, provider failures, privacy-withheld turns, wrong proposals and unintended writes by language. If the provider repeatedly rejects calls for quota, the harness continues locally and counts how many model turns were skipped.

The release replay passed all 300 conversations. That included 242 cases with a Gemini decision, two fallback-assisted passes, and 56 passes handled entirely locally. Across 499 turns, the adapter used 101 fresh Gemini decisions and reused 152 from identical prompts. The 246 local turns included one provider rate-limit response and one turn withheld by the privacy filter. There were zero wrong proposals across 209 checks, zero unintended TMS writes, and zero turns skipped for quota. The command accepts `--watch=` with comma-separated fixture indices to record case outcomes without logging fixture text.

The fresh synthetic suite has 24 cases across English, Hinglish, Hindi and Tamil. It scores completed actions separately from wrong proposals, unintended writes and provider failures. Run `node scripts/eval-unseen.mjs --gemini` with the private key on stdin or in `GEMINI_API_KEY` to evaluate the same Gemini adapter used by the hosted service. Running without `--gemini` measures the offline rules baseline.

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
- **Implementation.** Codex implemented the TMS integration, conversation agent, browser interfaces, tests and docs. Gemini selects the action and language from a minimized turn. Application code owns the approved replies, exact confirmation commands, PIN validation and TMS writes.
- **Verification.** Codex ran automated regressions, the full offline fixture replay, synthetic Gemini evaluations and live sandbox checks. The live checks used synthetic shipments.

[Architecture](ARCHITECTURE.md) · [Discovery](docs/discovery.md) · [Research](docs/research.md)
