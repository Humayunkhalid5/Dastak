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

## Acceptance

- Copilot numeric answers match database aggregates in tests.
- No AI-initiated write without explicit user confirmation.
- Usage for each feature metered separately in `AiUsage.feature`.
