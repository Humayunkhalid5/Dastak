# Rules for coding agents working on Dastak AI features

Read this before changing code. These rules come from how the existing codebase is built; breaking them will cause regressions or security holes.

## Repository layout

```text
Dastak/
  admin/    Separate Super Admin React 19 + Vite app (port 5174). Single large App.jsx + ui.jsx.
  client/   Public site, customer portal and company workspace (React 19, Vite 8, Tailwind 3, React Router 7, port 5173)
  server/   Express 4 + Mongoose 8 + Socket.IO 4.8 API (CommonJS, port 5000)
  scripts/  dev.js orchestrator, icon subset, audits
  docs/     Documentation (this folder lives in docs/ai-roadmap)
```

Run everything with `npm run dev` from the root. Tests: `npm test` (Node's built-in `node:test`, files in `server/test/*.test.js`).

## Hard rules

1. **Tenant scoping comes from the session, never from input.** Company-scoped code reads the company from `req.company` (set by `requireApprovedCompany`) or `req.user.company`. AI tools must derive `companyId` from the conversation's `Booking` on the server, never from model output or request bodies.
2. **The model never touches the database directly.** The LLM proposes a tool call; our code validates input against a schema, applies the same access checks as the REST controllers, and returns a minimal, redacted result.
3. **Prices and stock come from MongoDB, not from the model.** Any number shown to a customer must come from a tool result (`Service.price`, `Company.deliveryFee`, `Inventory.quantity`). Never expose `Inventory.unitCost` (internal cost) to customers or to the customer-facing model.
4. **Every AI message is labelled.** Persist AI replies with `senderRole: 'ai'` and render an "AI assistant" badge. Never impersonate a named human.
5. **Humans win.** If a company user sends a message in a conversation, the AI stops replying in that conversation (see the handoff state machine in `AI_CHAT_AGENT_SPEC.md`).
6. **LLM calls never run inside the HTTP request that saved the customer message.** Enqueue a job (BullMQ) and return immediately. The worker emits the reply over Socket.IO.
7. **One provider module.** All model calls go through `server/src/ai/llm/` (see `ARCHITECTURE.md`). No controller calls a model provider (Groq, Gemini) directly.
8. **No secrets in source.** API keys come from environment variables (`GROQ_API_KEY`, `GEMINI_API_KEY`, `REDIS_URL`). Add each new variable to `server/.env.example` and `server/.env.production.example`.
9. **Feature flags.** Every AI feature is behind a per-company setting and a global kill switch (`AI_ENABLED=false` must turn all AI off without a deploy).
10. **Log usage.** Every model call writes an `AiUsage` record (tokens, cost, latency, company, feature). Unmetered AI is a billing and abuse risk.

## Conventions to keep

- Controllers are `async (req, res)` wrapped by `asyncHandler` in routes (`server/src/utils/http.js`).
- Real-time pushes use the existing rooms: `company:<companyId>`, `customer:<userId>`, `booking:<bookingId>`, `marketplace`, `super-admins` (`server/src/socket.js`). Reuse them; add new event names rather than new room schemes unless needed.
- The client subscribes through `useLiveEvent` / `useLiveQuery` (`client/src/hooks/`), sharing the single socket from `RealtimeContext`. Do not open extra sockets in components.
- UI uses the shared token system (`client/src/styles/tokens.css`, `design.md`) and components in `client/src/components/ui/index.jsx`. New AI UI must support light and dark themes.
- Business-type wording comes from `server/src/config/companyWorkspace.js` (e.g. "Menu" for restaurants). AI prompts should use these labels too.
- Fulfillment rules live in `server/src/config/fulfillment.js` (mirrored in `client/src/constants/fulfillment.js`). The agent must use them when describing order status ("Out for delivery" vs "On the way").
- Money is PKR. Locale formatting uses `en-PK`.
- Mongoose models export `mongoose.models.X || mongoose.model('X', schema)`; keep that pattern.

## Testing expectations

- Unit-test pure logic (handoff state machine, availability resolver, prompt builder, redaction) with `node:test`.
- Mock the LLM in tests with a fake provider that returns scripted tool calls; never call the real API in `npm test`.
- Evals (real model calls) run separately: `npm --prefix server run eval:chat` (Phase 2).

## Definition of done for any AI task

- Feature flag and kill switch respected
- Tenant isolation test added
- Usage logged in `AiUsage`
- Light/dark UI checked
- Docs in `docs/ai-roadmap/` updated if behaviour changed
