# Phase 1: Chat foundations (no LLM yet)

**Goal:** the chat knows whether the business is available, can hold non-human messages, and tells customers what to expect. This is useful on its own ("never silent") and is the base the AI plugs into.

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 1.1 | Extend `ChatMessage.senderRole` with `ai`, `system`; add `aiMeta`, `feedback` | `server/src/models/ChatMessage.js` | Schema test updated |
| 1.2 | Fix unread logic for new roles (customer unread = company/ai/system; company unread = customer) and strip `aiMeta` for customers | `server/src/controllers/chatController.js` | Unit/integration test |
| 1.3 | `Company.aiSettings` (see `DATA_MODEL.md`) excluded from public responses | `server/src/models/Company.js`, `companyController.js` | Public `/companies/:id` has no `aiSettings` |
| 1.4 | `AiConversationState` model + pure `handoff.nextState()` with tests | `server/src/models/AiConversationState.js`, `server/src/ai/chatAgent/handoff.js` | State machine tests cover every transition |
| 1.5 | Presence: Redis set per company updated on connect/disconnect/heartbeat; `presence:heartbeat` from company client every 25 s | `server/src/realtime/presence.js`, `server/src/socket.js`, `client/src/context/RealtimeContext.jsx` | Opening/closing the workspace flips presence within 60 s |
| 1.6 | `availability.resolveAvailability(company, now)` (manual status → presence → hours) with tests incl. time zone and overnight hours | `server/src/ai/chatAgent/availability.js` | Tests pass |
| 1.7 | Hooks in `sendChatMessage`: `onCustomerMessage` / `onHumanMessage` (update state; enqueue `reply` job with grace delay, debounced by `jobId`) | `chatController.js`, `server/src/ai/chatAgent/index.js` | Jobs appear/disappear correctly |
| 1.8 | Worker v0: if still unanswered and unavailable → send **static away message** (`senderRole: 'system'`) once per conversation per closed period | `server/src/workers/aiWorker.js` | Customer receives away message with next opening time |
| 1.9 | Routes: `GET/PUT /ai/settings`, `PATCH /ai/status`, `GET /chats/:id/ai-state`, pause/resume, `POST /chats/:id/handoff` | `server/src/routes/aiRoutes.js` (new), `app.js` | Contract tests |
| 1.10 | Client: AI/system bubble styles + chips, status banner in thread header, company status pill, "Needs you" filter | `ChatWorkspace.jsx`, `CompanyLayout.jsx` | Light/dark verified |
| 1.11 | Company Settings → "AI assistant" section with mode, hours, timing, away message (knowledge parts disabled with "coming soon") | `client/src/pages/company/Settings/CompanySettings.jsx` or new `pages/company/AiAssistant/` | Settings persist and audit |
| 1.12 | Socket events `ai:state`, `ai:handoff` + `Notification` type `ai` | `socket.js`, `Notification.js` | Company bell shows handoff |


## Status (2026-12-06): built and tested

- Server: `Company.aiSettings` (+ digest), `AiConversationState`, state machine `ai/chatAgent/handoff.js`, availability `ai/chatAgent/availability.js`, presence `realtime/presence.js`, `chat.reply` job with away message (`ai/chatAgent/index.js`), routes in `chatRoutes.js` (`ai-state`, `handoff`, `handoff/resolve`, `ai/pause`, `ai/resume`, message feedback) and `aiRoutes.js` (`/ai/settings`, `/ai/status`, `/ai/analytics`).
- Client: AI chip, system notices, thread banner, "Talk to a person", "Needs you" inbox filter, Pause/Resume, typing indicator (`components/common/ChatWorkspace.jsx`, `ChatAiParts.jsx`); availability pill in the header (`components/company/AvailabilityPill.jsx`); presence heartbeat (`context/RealtimeContext.jsx`); AI assistant page (`pages/company/Assistant/CompanyAssistant.jsx`).
- Tests: `server/test/aiChatPure.test.js`, `server/test/aiChatAgent.test.js`, `server/test/phase1Acceptance.test.js` (acceptance 1–3).

Re-verified 2026-12-07 (unit tests 95/95 three times, live API and socket check 18/18 three times, QA end to end 69/69). Gaps fixed then:
- The away message is sent once per closed period (until the shop reopens), not once every 6 hours.
- Inbox filters "AI handled" and "Unread" added; "Needs you" chats sort to the top.
- Public company data no longer includes the plan or the WhatsApp phone number id.
- Business approval and suspension use `Company.owner`, so a team member account can no longer hide a business from the marketplace.

## Acceptance

1. Owner sets hours 10:00–22:00. A customer message at 23:00 gets the away message within the grace period, showing "We open at 10:00".
2. With the workspace open (presence online) no away message is sent.
3. Customer taps "Talk to a person" → company gets a notification and a "Needs you" badge.
4. All new logic covered by `node:test` tests; existing tests pass.

## Design notes (UX for this phase)

**Customer thread header banner** (from `ConversationState.mode`), announced with `aria-live="polite"`:
- **Team online** (green dot): "Usually replies in a few minutes".
- **AI answering** (brand dot): "The team is away. An AI assistant is answering; you can ask for a person anytime." (used from Phase 2)
- **Waiting for a person** (amber): "We've asked the team to reply. Expected by <next opening time>."

**Company availability pill** next to notifications in the workspace header: `● Online` / `◐ Busy` / `○ Away`. Online is automatic while a company user has the workspace open; owners can force Away. The tooltip says what the AI will do in each state.

**Company inbox (`ChatWorkspace`, company role):** badges `AI` and `Needs you` (amber, sorted to top) next to the unread count; filter tabs All · Needs you · AI handled · Unread; header toggle `Pause AI` / `Resume AI`; when paused by a human reply: "AI paused while you're chatting · resumes after 30 min of inactivity".

**AI assistant settings** (new section in Company Settings or `/company/ai`), sections in this order; this phase builds 1–3 and 6, later phases fill the rest:
1. On/off and mode: Off · Only when we're away (recommended) · Outside business hours only · Always answer first, team can take over.
2. Business hours: weekly grid, holidays, time zone (default `Asia/Karachi`).
3. Response timing: wait before AI replies (30 s – 10 min, default 90 s).
4. Voice (Phase 2). 5. What the AI may do (Phase 2). 6. Topics always handed to a human ("refunds", "complaints", "bulk orders"). 7. Knowledge base (Phase 3). 8. Test console (Phase 3). 9. Usage (Phase 5).

Use the workspace labels from `companyWorkspace.js` ("Menu", "Treatments", "Products") in copy. Every AI surface needs loading, empty, error and disabled (feature off / quota exceeded) states, and works in light and dark themes (AI chip uses `brand-soft`, no purple gradients on text).
