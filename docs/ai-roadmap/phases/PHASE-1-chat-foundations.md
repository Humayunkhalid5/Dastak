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

## Acceptance

1. Owner sets hours 10:00–22:00. A customer message at 23:00 gets the away message within the grace period, showing "We open at 10:00".
2. With the workspace open (presence online) no away message is sent.
3. Customer taps "Talk to a person" → company gets a notification and a "Needs you" badge.
4. All new logic covered by `node:test` tests; existing tests pass.
