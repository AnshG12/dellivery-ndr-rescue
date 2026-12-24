# Dellivery submission checklist

[Live Railway app](https://dellivery-app-production.up.railway.app/) · [Ops console](https://dellivery-app-production.up.railway.app/ops) · [Public GitHub repo](https://github.com/AnshG12/dellivery-ndr-rescue)

Railway serves [revision b660782](https://github.com/AnshG12/dellivery-ndr-rescue/commit/b6607821e16bb9ee7b74fc6fa8a7c6ac3e5830e2). [Health](https://dellivery-app-production.up.railway.app/healthz) returns HTTP 200 with the full application revision in `X-App-Revision`.

| Brief | Status | Evidence |
| --- | --- | --- |
| M1 · Discovery | Complete | Users, current process, RTO and re-attempt metrics, scope and risks in the [discovery note](discovery.md). |
| M2 · TMS | Complete | Paginated ingestion, rate limiting, backoff and idempotent writes. The load suite processed 2,000 unique events and 65 duplicates across 42 pages. |
| M3 · Conversation agent | Complete | Gemini interprets eligible free-form messages and drafts replies in English, Hinglish, Hindi and Tamil. The app validates and confirms slots, addresses, prepaid requests and returns. An unanswered chat gets one reminder and then an ops handoff. |
| M4 · Write-back and timeline | Complete | Confirmed actions and retries are recorded per shipment. Live TMS read-backs confirmed one reschedule and one corrected address, with no writes before consent or duplicates after repeat confirmation. |
| M5 · Ops | Complete | Search and filters across the full paginated queue, authorized chat transcript, human takeover, timeline, resolution timing and rescue metrics. Outreach initiated counts the first recorded outbound message per tenant and shipment. The rescue denominator uses that cohort. |
| M6 · Safety | Complete | Privacy-filtered prompts, encrypted transcripts and address drafts, STOP suppression, polite abuse closure and explicit confirmation in application code. Reviewed policy copy covers refund and discount requests. |
| G1 · Evaluation and cost | Implemented | The 300-case Gemini harness and additional multilingual tests pass. The cost card divides configured spend by verified rescues. The hosted sandbox has no measured live cost per rescue. |
| G2 · Brand configuration | Complete | Configure tone, allowed actions and languages with `BRAND_POLICIES`. |
| Bonus · PIN and scripts | Complete | Live TMS pincode serviceability with invalid-PIN recovery, plus Hindi and Tamil script replies. |
| Bonus · Outbound voice | Removed | The pilot uses chat, one reminder and an ops handoff after the voice experiment was removed. |

## Review the hosted pilot

1. Open the public app in a fresh Chrome window. Sign in to the ops console with the reviewer login shared privately. The [README](../README.md#test-logins) documents local credentials and test setup.
2. Pick **Reschedule demo**, **Address demo**, **Prepaid demo**, or **Return demo**, then open the customer chat link for that shipment. Open the link in a separate incognito session to review the customer view.
3. Request an available date and slot, a corrected address with a serviceable pincode, prepaid, or return. Look for the proposal. Confirm, then refresh the ops timeline to see the recorded TMS result. Prepaid stays pending until payment is completed through the official flow.
4. Try **Take over** on an open case to pause automated replies. Test STOP with a separate disposable case. Use a private sandbox tenant key to run the [two exact evaluator routes](../README.md#evaluator-contract).

## Verification on the deployed revision

- The existing 300-case replay covers the Dellivery pilot pack v1.1 (`1797841775583-dellivery_pack_v1.1.zip`). Its `sample_conversations.jsonl` is byte-for-byte identical to the replay input. The v1.1 README points to the sandbox already used for live verification.
- 54 automated tests passed. Fault injection verified one applied TMS change after a lost response and restart for reschedule, address, prepaid, return and opt-out. It also covered the Tamil return and Hinglish PIN correction that were fixed during submission verification.
- All 300 pilot outcomes matched with Gemini enabled. English 94/94, Hinglish 88/88, Hindi 69/69 and Tamil 49/49. Of 499 turns, 15 used fresh decisions, 65 reused prompts within the run and 419 were handled locally. Four HTTP 429 responses led to 170 quota-skipped provider calls. There were 172 fallback-assisted passes, with zero wrong proposals or unintended writes.
- The [preceding deployed revision](https://github.com/AnshG12/dellivery-ndr-rescue/commit/85980ce6f4d35910d2b71522288c9f3f7fb214) also passed 300/300 with 101 fresh Gemini decisions, 152 reused decisions and zero quota skips.
- The 16 fresh multilingual scenarios passed on the final revision in offline mode and in Gemini mode before the last PIN fallback fix. Both `No → Yes` controls produced zero writes. Four lost-response scenarios applied exactly one change each.
- All four hosted demos passed in fresh Chrome incognito contexts. Reschedule, address correction, Hindi prepaid and Tamil return each recorded one live TMS change and one matching ops outcome, even after repeated confirmation. The customer and authorized ops views showed the synthetic transcript after refresh.
- Both evaluator routes passed on Railway against disposable sandbox shipments. The TMS and ops timeline agreed after repeated confirmation. Existing ops cases remained available after deploy.

## Remaining before a production pilot

- Production customer outreach needs a connected messaging provider and delivery receipts. The hosted web chat meets the brief's sandbox channel scope and records message creation. Verified shipment rescue comes from TMS delivery status.
- Measure real cost per rescue and RTO impact on matured shipments from a consented pilot cohort. No live reduction or savings are claimed.
- Share the hosted ops credentials privately with reviewers. The public home page and repository can be opened without a login.
- The original application history spans four distinct commit dates, December 21–24, 2026. A literal five-date submission requirement remains open.

For the walkthrough, start with the customer-confirmed proposal and the TMS timeline. If a reschedule is wrong, take ownership, compare the approved slot with the applied slot, and coordinate the correction with dispatch. In week one, measure first outreach latency, response rates, write correctness, handoffs, opt-outs, and mature delivery and RTO outcomes against a comparable desk-as-usual cohort.

[Architecture and trade-offs](../ARCHITECTURE.md) · [Discovery and pilot measures](discovery.md) · [Local setup and AI usage](../README.md)
