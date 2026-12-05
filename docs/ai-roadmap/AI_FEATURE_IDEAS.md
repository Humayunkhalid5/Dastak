# AI feature ideas and suggestions for Dastak

Prioritised by impact for a Pakistani multi-industry service marketplace. "Effort" is relative (S/M/L). Items already planned in a phase are marked with the phase.

## A. Customer-facing

| Idea | Why it matters | Effort | Phase |
|---|---|---|---|
| AI auto-reply when the business is away | First response time is the #1 driver of conversion in service marketplaces | L | 2 |
| Natural-language search on Browse Companies: "AC repair near Gulshan kal subah" → filters (category, city/area, time) + ranked results | Customers don't know category names; Roman Urdu queries | M | 4–5 |
| AI booking assistant: describe the problem ("paani tank se leak") → suggested service, price range, and a booking draft to confirm | Shortens `CustomizeBooking` flow; fewer wrong bookings | M | 4 |
| Photo triage: customer uploads a photo of the fault/part → AI suggests service and asks clarifying questions | Common for repairs, auto, electronics | M | 6 |
| Voice notes in Urdu → transcription → same agent | Voice notes are how many users message | M | 5–6 |
| Proactive status updates in plain language ("Ali is 8 minutes away and has your parts") | Fewer "where are you?" messages | S | 4 |
| Post-job follow-up: AI asks for a review, detects complaints and escalates before a 1★ review | Protects company ratings | S | 4 |
| Review summaries on company pages ("Customers praise punctuality; some mention higher prices") | Faster trust decisions | S | 6.8 |
| Personalised reminders (AC service before summer, generator before winter load-shedding) | Repeat business | M | 6 |
| WhatsApp channel with the same AI | Meets customers where they are | L | 5 |

## B. Business (merchant / SME / provider) facing

| Idea | Why | Effort | Phase |
|---|---|---|---|
| LLM Operations Copilot (upgrade of current keyword copilot) | Owners ask questions in plain language | M | 4 |
| Suggested replies + conversation summaries | Staff answer faster, consistent tone | S | 4 |
| Onboarding assistant: from a short description or a photo of a menu/price list, generate the starter catalogue, descriptions and FAQs | Removes the biggest onboarding friction (empty catalogues) | M | 3–4 |
| Knowledge gaps dashboard | The assistant improves every week without training | S | 3 |
| Review reply drafts | Saves time; better public image | S | 4 |
| Demand forecast + staffing hints ("Saturday AC demand +40%; schedule 2 more technicians") | Operational planning | L | 6 |
| Inventory reorder suggestions | Fewer stock-outs | M | 6 |
| Pricing insights (advisory): how your prices compare with similar businesses in your city | Competitiveness | M | 6 |
| Daily AI digest email/WhatsApp to owner | Owners don't live in dashboards | S | 4 |
| Quote generator: technician describes on-site findings → itemised revised quote for customer approval | Solves "price changed after visit" (from your showcase notes) | M | 4–5 |
| Invoice and expense extraction from photos (receipts, supplier bills) | Bookkeeping for SMEs | M | later |

## C. Platform / Super Admin

| Idea | Why | Effort | Phase |
|---|---|---|---|
| Company verification assistant: extract fields from uploaded licence/registration documents, compare with the form, flag mismatches for the admin | Faster, more consistent approvals (admin still decides) | M | 5 |
| Support triage: classify and draft answers for `SupportRequest` tickets; auto-answer FAQs about Dastak | Scales support | S | 5 |
| Fraud/anomaly detection: fake reviews, duplicate companies, suspicious bookings | Marketplace trust | L | 6 |
| AI usage and cost console with per-company controls | Profitability and safety | M | 5 |
| Safety queue for flagged conversations | Responsible AI operations | M | 5 |
| Content moderation for company profiles, images and reviews | Policy compliance | M | 5 |

## D. Engineering and "industrial grade" suggestions (non-AI but needed for AI)

1. **Move off serverless for the API**: Socket.IO and AI workers need long-running processes (Phase 0).
2. **Redis + BullMQ**: queues, presence, shared rate limits, Socket.IO adapter (Phase 0).
3. **Team accounts and roles within a company**: owner/manager/agent; today a company is effectively one login (Phase 5).
4. **Object storage for files** instead of base64 in MongoDB (Phase 0).
5. **Pagination everywhere**; the conversations endpoint loads all bookings for the user today (Phase 5).
6. **Observability**: structured logs, tracing, Sentry, uptime checks (Phase 0/5).
7. **CI/CD with tests and evals**; Playwright E2E for booking → chat → AI reply → handoff (Phase 0/5).
8. **API versioning** (`/api/v1`) before third parties or a mobile app integrate.
9. **Public API + webhooks** for larger companies (booking created, status changed) – enables integrations and enterprise deals.
10. **Mobile apps** (React Native/Expo): customer app and technician app with background GPS; reuse the same AI endpoints.
11. **Localisation**: Urdu/Roman Urdu UI and AI; PKR and local payment rails (JazzCash, Easypaisa, Raast).
12. **Compliance**: privacy policy, terms, AI disclosure, data export/delete, retention rules, audit for admin access to chats.
13. **Backups and disaster recovery**: Atlas continuous backups, tested restores, documented RPO/RTO.
14. **Status page and SLAs** for paying businesses.

## E. Suggested order if time is limited (e.g. semester project)

1. Phase 0 (minimal: Redis + BullMQ + worker locally) and Phase 1.
2. Phase 2 with 4 tools (`get_company_profile`, `search_catalogue`, `get_booking_status`, `request_human`) and the handoff state machine. This alone is an impressive, demo-able feature.
3. FAQ editor + `search_knowledge` from Phase 3 (skip file uploads at first).
4. LLM Copilot from Phase 4 (reuses the same tool framework).
5. Evals + usage dashboard to show it's measured and controlled. This is what makes it "industrial" in a presentation.

## F. Presentation talking points

- "The AI never makes up prices: every number comes from the database and is checked before sending."
- "Humans always win: staff replying instantly takes over."
- "No model training needed: retrieval + tools keep answers current for thousands of businesses; we train small models only where we have our own data (ETA, dispatch)."
- "Every reply is labelled, metered, traced and evaluated."
