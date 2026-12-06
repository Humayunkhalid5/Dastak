# Phase 4: AI tools for business staff

**Goal:** help the people running the business, not just answer customers.

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 4.1 | **LLM Copilot**: replace keyword branches in `copilotController.processCopilotMessage` with an LLM tool loop. Read tools: bookings (filters), technicians + workload, `rankTechniciansForBooking`, revenue/payments summary, inventory low stock, reviews, customers. Keep the `{ reply, data }` response and the existing `actionRequired` cards so `CopilotDrawer.jsx` keeps working | `server/src/ai/copilot/`, `copilotController.js` | All 4 old shortcut questions still work, plus open questions ("which customers waited longest today?") |
| 4.2 | Copilot write actions as **proposals** only (assign technician, update status, reorder draft, reply to review), executed by `POST /copilot/action` after a click; each action re-checks permissions | `copilotController.executeCopilotAction` | No write happens without a click; audit note added to `statusHistory` |
| 4.3 | **Suggested replies** in company chat: `POST /chats/:id/suggest-reply` uses the same tools as the customer agent but writes as staff; UI ghost text with Insert/Regenerate | `ChatWorkspace.jsx` | Staff can send a suggestion in 2 clicks |
| 4.4 | **Conversation summaries**: rolling summary in `AiConversationState.summary`, shown at top of long threads and in handoff notifications | orchestrator, UI | Handoff notification includes 2–3 bullet summary |
| 4.5 | **Review reply drafts** on `CompanyReviews` page; tone-aware; never admits liability automatically for 1–2★ reviews (flag for owner) | `reviewController`, `CompanyReviews.jsx` | Draft appears, owner edits and posts |
| 4.6 | **Booking drafts from chat** (`create_booking_draft` tool): AI prepares a booking card the customer confirms; confirm calls existing `POST /api/bookings` with idempotency key | tools, `ChatWorkspace.jsx` | Booking created only after customer tap |
| 4.7 | **Service description writer** in Services page: generate/improve descriptions from name + category (company reviews before save) | `CompanyServices.jsx` | Optional helper button |
| 4.8 | **Smart notifications**: daily digest for owner ("3 handoffs waiting, 2 low-stock items, 1 bad review") via email using existing mailer | worker cron, `mailer.js` | Digest email received |
| 4.9 | Evals for Copilot (accuracy of numbers vs DB, correct action proposals) | evals | Baseline recorded |


## Status (2026-12-07): built and tested with the real model

- Live acceptance 12/12. Fixed on 2026-12-07: Copilot now counts every open booking whatever its age (it used to look at the last 7 days only and said 0 waiting while the dashboard said 2); AI replies render **bold** safely in the Copilot and chat.

| # | State | Where |
|---|---|---|
| 4.1 | Done; keyword Copilot stays as the fallback when no model is available | `server/src/ai/copilot/`, `copilotController.js` |
| 4.2 | Done: assign, status change (through the normal booking rules), review reply; reorder draft not built | `copilot/tools.js`, `executeCopilotAction`, `CopilotDrawer.jsx` |
| 4.3 | Done: "Suggest a reply" fills the composer | `POST /chats/:id/suggest-reply`, `ChatWorkspace.jsx` |
| 4.4 | Done: cached in `AiConversationState.summary`; hand-offs carry the AI's own summary | `GET /chats/:id/summary`, `ChatAiParts.jsx` |
| 4.5 | Done; ≤2★ drafts are flagged for the owner | `POST /reviews/:id/draft-reply`, `CompanyReviews.jsx` |
| 4.6 | Done: "Book this" opens the booking form pre-filled | `tools/bookingDraft.js`, `ChatAiParts.jsx` |
| 4.7 | Done | `POST /ai/write/service-description`, `CompanyServices.jsx` |
| 4.8 | Done: in-app notification, email via Resend when `RESEND_API_KEY` is set; opt-in per business | `ai/copilot/digest.js`, `ai.digest` job |
| 4.9 | Copilot behaviour covered by tests (scoping, proposals, KPIs from DB); live-model baseline pending a key | `server/test/aiChatAgent.test.js` |

## Acceptance

- Copilot numeric answers match database aggregates in tests.
- No AI-initiated write without explicit user confirmation.
- Usage for each feature metered separately in `AiUsage.feature`.

## Design notes (UX for this phase)

- **Operations Copilot** (upgrade of `CopilotDrawer`): same drawer and shortcuts, now powered by the LLM with read tools over the company's data and confirm-before-write actions (assign, update status, reply to review). Action cards keep the existing confirm button.
- **Suggested reply:** a ghost suggestion above the chat composer that staff can insert, edit and send.
- **Conversation summary** at the top of long threads: 2–3 bullets ("Customer wants AC service tomorrow 4 pm in DHA; asked about price; AI quoted PKR 3,500").
