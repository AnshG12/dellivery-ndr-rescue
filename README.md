# Dellivery NDR Rescue

A five-day pilot to help customers recover failed cash-on-delivery shipments. Milestone 1 connects a real sandbox NDR, a WhatsApp-style web chat, a confirmed re-attempt, and an ops timeline.

## Local setup

Requirements are Node.js 22.16 or newer and access to the Dellivery TMS sandbox. The app has no npm dependencies.

1. Copy `.env.example` to `.env`.
2. Generate a local encryption key and set `APP_ENCRYPTION_KEY` in `.env`. Keep that key stable for the lifetime of a database.
   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```
3. Set `OPS_USERNAME` and `OPS_PASSWORD` in `.env`. To create demo cases from the console, create a private sandbox tenant with `POST /v1/sandbox/tenants`, put its returned `api_key` in `TMS_API_KEY`, and set `ENABLE_SANDBOX_SEED=1`. To use the eval routes, set `ENABLE_EVAL_API=1`. Eval requests supply their own sandbox key.
4. Run `npm start` and open [the local ops console](http://127.0.0.1:3000/ops).
5. Select **Create demo case**, or enter an existing eligible sandbox AWB. Open **Customer chat** from the case timeline. Choose a valid date and slot, then select **Confirm booking**. Return to the ops console to see the confirmed proposal, the TMS write attempt, and the applied booking.

[Sandbox contract and tenant creation](https://d2fx6o52qv8n2b.cloudfront.net/)

## Test logins

| Surface | Access |
| --- | --- |
| Ops console | Username `operator` with the example configuration. Use the `OPS_PASSWORD` set privately for the running environment. The browser prompts for both. |
| Customer chat | Use the shipment-specific chat link from ops. The link grants access to that shipment’s customer chat. A separate browser profile works without an ops session. |
| Evaluator | With the flag enabled, call the documented routes with the sandbox key in the first request. No ops login is needed. |

Use unique credentials for each hosted demo and provide reviewer credentials privately. Never commit `.env`, tenant keys, the pilot archive, transcripts or a local database.

## Evaluator contract

These exact paths are enabled with `ENABLE_EVAL_API=1`. POST JSON with `Content-Type: application/json`.

| Route | Required request fields | Success response |
| --- | --- | --- |
| `POST /api/eval/conversations` | `awb`, `tms_api_key` | `{ "conversation_id": "…", "messages": [{ "text": "…" }] }` |
| `POST /api/eval/conversations/{id}/messages` | `text` | `{ "messages": [{ "text": "…" }] }` |

The first route reads the NDR from the caller’s sandbox tenant. The second waits for any TMS write triggered by the turn. An inconclusive TMS write returns HTTP 503. Retrying a recent pending operation resumes it using its stored `Idempotency-Key`.

## Feature status

| Feature | Milestone 1 status |
| --- | --- |
| Reschedule for missed and deferred deliveries | Implemented, including IST day/slot validation, a proposed slot and explicit confirmation. |
| Sandbox client | Implemented pagination, retries with backoff and jitter, shared per-key rate limiting, idempotent writes and bounded recovery. Ingestion starts from a supplied AWB. |
| Customer and ops web interfaces | Implemented scoped customer links, browser chat, protected ops queue and refreshing shipment timeline. |
| Safety | Implemented shipment opt-out, credential encryption, normalized transcript summaries and fixed response copy. |
| Remaining pilot scope | Periodic NDR ingestion, full language support, address and pincode checks, prepaid, RTO, reminders, human takeover, metrics, brand config and 300-fixture replay. |

## Tests and deployment

Run `npm test` to check the HTTP contract, eval flag, IST scheduling, duplicate/lost responses, restart recovery and opt-out. The tests use synthetic inputs and a TMS double. Live verification uses a fresh sandbox tenant and reads the authoritative shipment timeline after booking.

Milestone 1 passed both eval routes and a browser walk-through with separate Chrome incognito contexts for ops and the customer. Each live test produced exactly one `REATTEMPT_SCHEDULED` entry on its sandbox shipment. The browser test also verified the refreshed ops timeline.

The included Dockerfile starts one app instance. Give it runtime env vars, set `HOST=0.0.0.0`, and mount persistent storage where `DB_PATH` points. Keep the encryption key stable across restarts. Configure HTTPS at the host and use `GET /healthz` for health checks. Use one replica with this SQLite build.

On the hosted URL, verify a fresh incognito session can load the customer link, complete a booking and see the confirmation. Verify ops sign-in and the timeline from that same URL, then smoke-test both eval routes against a separate sandbox shipment. The public repository and hosted URL are publication steps for the pilot.

## AI usage log

- **Discovery and planning.** Codex summarized the provided files, profiled 2,000 events and 300 conversation fixtures, and probed sandbox behavior on synthetic shipments.
- **Milestone 1 implementation.** Codex drafted the client, slot flow, interfaces, tests and docs, then ran HTTP and sandbox verification. The current application uses deterministic parsing and response templates. Customer text and shipment data are never sent to a model.

[Architecture](ARCHITECTURE.md) · [Discovery](docs/discovery.md) · [Research](docs/research.md)
