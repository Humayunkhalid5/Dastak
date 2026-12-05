# New REST endpoints and Socket.IO events

All routes are mounted under `/api` like the existing ones, wrapped in `asyncHandler`, and protected with the existing middleware (`protect`, `requireRole`, `requireApprovedCompany`, `protectAdmin`). Bodies validated with Zod.

## 1. Company AI settings and knowledge (company, approved)

| Method | Path | Purpose |
|---|---|---|
| GET | `/ai/settings` | Current `aiSettings`, plan limits, usage this month |
| PUT | `/ai/settings` | Update settings (validated, audited) |
| PATCH | `/ai/status` | Set manual availability `{ manualStatus: 'auto'|'online'|'busy'|'away' }` |
| GET | `/ai/knowledge` | List knowledge items with status and chunk counts |
| POST | `/ai/knowledge` | Create FAQ/policy/note |
| PUT | `/ai/knowledge/:id` | Update item (re-sync) |
| DELETE | `/ai/knowledge/:id` | Delete item and its chunks |
| POST | `/ai/knowledge/upload-url` | Get a pre-signed upload URL for a file (object storage) |
| POST | `/ai/knowledge/files` | Register an uploaded file → enqueue ingestion |
| POST | `/ai/knowledge/resync` | Re-sync profile + catalogue now |
| GET | `/ai/gaps` | Knowledge gaps list |
| POST | `/ai/gaps/:id/answer` | Turn a gap into an FAQ |
| POST | `/ai/test` | Sandbox: `{ question }` → `{ answer, toolCalls, sources }` (not saved to any chat, metered as `eval`) |
| GET | `/ai/analytics?range=30d` | Messages answered, handoffs, response time, satisfaction, top questions |

## 2. Conversation controls

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/chats/:bookingId/ai-state` | customer, company | Mode + banner info (customer gets a reduced view) |
| POST | `/chats/:bookingId/ai/pause` | company | Pause AI for this conversation |
| POST | `/chats/:bookingId/ai/resume` | company | Resume AI (clears human takeover) |
| POST | `/chats/:bookingId/handoff` | customer | "Talk to a person" button |
| POST | `/chats/:bookingId/handoff/resolve` | company | Mark handoff handled |
| POST | `/chats/messages/:messageId/feedback` | company (and customer 👍/👎 later) | `{ rating, reason }` on an AI message |
| POST | `/chats/messages/:messageId/correct` | company | `{ correctedText, saveAsFaq }` |
| POST | `/chats/:bookingId/suggest-reply` | company | Phase 4: draft reply for staff |
| GET | `/chats/:bookingId/summary` | company | Phase 4: conversation summary |

Existing `POST /chats/:bookingId/messages` keeps its contract; it gains the two hooks described in the agent spec.

## 3. Copilot (company)

| Method | Path | Purpose |
|---|---|---|
| POST | `/copilot/query` | Same path as today; response shape unchanged (`{ reply, data }`) so `CopilotDrawer` keeps working, now LLM-backed |
| POST | `/copilot/action` | Same; add action types (`UPDATE_STATUS`, `REPLY_REVIEW`, `REORDER_STOCK_DRAFT`) |

## 4. Super Admin (`/api/admin/ai/...`, `protectAdmin`)

| Method | Path | Purpose |
|---|---|---|
| GET/PUT | `/admin/ai/config` | Global switch, default models, plan limits |
| GET | `/admin/ai/usage?groupBy=company` | Usage and cost |
| PATCH | `/admin/ai/companies/:id` | Override/suspend AI for a company (reason required → `AuditEvent`) |
| GET | `/admin/ai/safety-events` | Safety queue |
| PATCH | `/admin/ai/safety-events/:id` | Review/close |
| GET | `/admin/ai/conversations/:bookingId` | Transcript with masked PII; `?unmask=true` requires reason |
| GET | `/admin/ai/evals` | Eval runs |
| — | `/admin/queues` | bull-board UI |

## 5. Socket.IO events

Rooms are the existing ones from `server/src/socket.js`.

| Event | Direction | Room(s) | Payload |
|---|---|---|---|
| `chat:message` | server → client | `booking:`, `company:`, `customer:` | Existing event; now may carry `senderRole: 'ai' | 'system'` (customers receive it without `aiMeta`) |
| `ai:status` | server → client | `booking:<id>`, `company:<id>` | `{ bookingId, status: 'typing'|'idle'|'error' }` |
| `ai:delta` (optional) | server → client | `booking:<id>` | `{ bookingId, draftId, textDelta }` for streamed replies |
| `ai:state` | server → client | `booking:<id>`, `company:<id>`, `customer:<id>` | `{ bookingId, mode, banner, expectedBy }` |
| `ai:handoff` | server → client | `company:<id>` | `{ bookingId, reason, summary, urgency }` (also creates a `Notification`) |
| `ai:knowledge-updated` | server → client | `company:<id>` | `{ itemId, status, chunkCount }` |
| `ai:quota` | server → client | `company:<id>` | `{ used, limit, state: 'warning'|'exceeded' }` |
| `presence:heartbeat` | client → server | – | Sent every 25 s by company sockets; refreshes Redis presence TTL |
| `typing` | client → server | – | `{ bookingId }` from company staff → if staff are typing, worker delays/discards AI reply |
| `presence:update` | server → client | `customer:<id>` for open threads | `{ companyId, online }` (optional "Team online" dot) |

Client: subscribe with the existing `useLiveEvent('ai:state', …)` hook; no new socket connections.

## 6. Error shapes

Same as today: `{ message, requestId }` with proper status codes. New codes:
- `402` – AI feature not in plan
- `409` – conversation is under human control (e.g. trying to resume while staff typing)
- `429` – AI quota exceeded (include `retryAfter` / reset date)
