# Dellivery NDR rescue pilot

## Users and current workflow

Ritu Malhotra, head of Last-Mile Operations, owns RTO performance and pilot cost. Fatima and the 40-person Gurugram NDR desk triage failed deliveries and need a shared queue, the customer conversation, and a way to take over. Karan owns the TMS integration. Couriers rely on the TMS for the next run. Customers need a quick way to fix or decline a delivery in English, Hinglish, Hindi, or Tamil. Brands pay ₹150–₹200 in two-way freight per RTO.

Around 18% of COD shipments fail on the first attempt. A driver records an NDR in the TMS. The desk works from a spreadsheet and calls customers manually. The brief reports roughly 35% reach, often after the courier has already marked the shipment for return. Failed attempts include unreachable customers, address issues, requests for a later delivery, refusal or disputed orders, and lack of cash. [Client brief and kickoff transcript](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832543967-dellivery_pack_v1.zip)

## Five-day scope

Ingest new COD NDRs from the paginated TMS feed. Start a reason-specific chat, switch language when the customer does, collect and confirm the requested outcome, and write it back. Support a new slot, an address correction with house number, landmark and serviceable pincode, a prepaid switch via the TMS payment flow, and a confirmed refusal or disputed order. An unanswered chat gets one reminder then a desk handoff. Abuse gets a polite close. STOP suppresses further contact immediately and records opt-out in the TMS.

Deploy a sandbox pilot with a WhatsApp-style web chat, the required evaluation endpoints, and an authenticated ops console. Operators can filter cases, read the shipment timeline and conversation, see pending writes, and take over. The production outreach channel, voice calls, refunds, discounts, and courier dispatch changes sit outside the five-day pilot. The web chat demonstrates the conversation and write-back, and live outreach to real customers requires a connected messaging channel.

## Success measures

| Measure | Definition and target |
| --- | --- |
| First outreach | Share of eligible NDRs with first outreach initiated within 30 minutes of the failed attempt. Track outbound delivery and customer reply separately when the channel supplies them. |
| RTO rate | RTOs divided by eligible NDR shipments in a mature pilot cohort. Confirm the historical denominator with Ritu before comparing against the brief’s 31% baseline and four-week target below 24%. |
| Re-attempt success | Delivered divided by matured re-attempted shipments, with a four-week target above 70%. Keep future bookings pending. |
| Time to resolution | Failed-attempt timestamp to confirmed disposition. Report median with aging of unresolved cases. Target a median below two hours. |
| Cost per rescue | Pilot operating cost divided by eligible shipments delivered after an intervention. Compare against Ritu’s ₹10 review threshold and estimate incremental impact against desk-as-usual. |

For week one, start with a small brand and language cohort and retain a comparable desk-as-usual group. Review outreach latency, reply rates, write correctness, opt-outs, handoff backlog and mature deliveries daily. Segment by reason, brand and language. [Pilot brief and kickoff transcript](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832543967-dellivery_pack_v1.zip)

## Main risks and decisions

| Risk | Pilot response |
| --- | --- |
| A dropped webhook or unstable feed leaves cases unseen | Poll with pagination and deduplicate by tenant and NDR ID. Give customer-triggered writes priority within the 30 requests/minute per-key budget. Track backlog age. |
| A successful write loses its response | Persist each confirmed operation with its original idempotency key and payload. Replay the same operation and reconcile against the shipment timeline. Show unresolved write state to ops. |
| A wrong date, address or refusal reaches the driver | Confirm the exact customer request and validate rules in code. Apply IST scheduling and pincode serviceability checks. Send unclear cases to the desk. |
| PII leakage, unauthorized promises, or contact after STOP | Keep raw addresses within the app and TMS. Send only sanitized intent inputs to any model, use policy-checked localized responses, and check suppression before any send. |
| Weak adoption or misleading rescue counts | Give the desk control and an auditable timeline. Track confirmed actions and verified delivery as distinct milestones. Confirm production delivery-event access and contact policy with Karan and Ritu. |

[Public TMS sandbox contract](https://d2fx6o52qv8n2b.cloudfront.net/)
