# Dastak AI Roadmap: context pack for coding agents

This folder is the planning and context pack for turning Dastak into an AI-assisted, industrial-grade SaaS. It is written for a coding agent (and for you) to read **before** writing any AI code. Nothing in `client/`, `admin/` or `server/` was changed when these documents were written; they describe the system as it is today and the system we are building toward.

## The headline feature

When a customer messages a business (merchant, SME, service provider) over Dastak chat and nobody from that business answers, an **AI assistant answers on the business's behalf**, using only that business's own data (catalogue, prices, hours, policies, booking status, FAQs). It hands the conversation back to a human the moment staff reply, or whenever it is unsure, and every AI message is clearly labelled.

**You do not need to train a model for this.** A hosted large language model (free tier: Groq, with Gemini as fallback; see [TECH_STACK.md](TECH_STACK.md)) plus retrieval over each company's data (RAG) plus server-side tools that read live MongoDB data is the right design. See [MODEL_STRATEGY.md](MODEL_STRATEGY.md) for the full reasoning, and when training *does* make sense (forecasting, ETA, dispatch ranking).

## Reading order

| # | Document | What it gives the agent |
|---|---|---|
| 1 | [AGENTS.md](AGENTS.md) | Rules and conventions the coding agent must follow in this repo |
| 2 | [CURRENT_STATE.md](CURRENT_STATE.md) | What Dastak is today: stack, roles, data model, APIs, Socket.IO, gaps |
| 3 | [ARCHITECTURE.md](ARCHITECTURE.md) | Current architecture and the target architecture with AI |
| 4 | [TECH_STACK.md](TECH_STACK.md) | The stack today (built as FleetOS) and every free library/service the AI work adds |
| 5 | [AI_CHAT_AGENT_SPEC.md](AI_CHAT_AGENT_SPEC.md) | Detailed spec of the auto-reply agent: design principles, availability, handoff, tools, prompts, how the assistant talks |
| 6 | [RAG_KNOWLEDGE_BASE.md](RAG_KNOWLEDGE_BASE.md) | How company knowledge is ingested, chunked, embedded, retrieved and cited |
| 7 | [DATA_MODEL.md](DATA_MODEL.md) | New collections and changes to existing Mongoose models |
| 8 | [API_AND_EVENTS.md](API_AND_EVENTS.md) | New REST endpoints and Socket.IO events |
| 9 | [SECURITY_AND_GUARDRAILS.md](SECURITY_AND_GUARDRAILS.md) | Tenant isolation, prompt injection, PII, safety, compliance |
| 10 | [OBSERVABILITY_EVALS_COST.md](OBSERVABILITY_EVALS_COST.md) | Tracing, metrics, evaluation sets, cost metering and quotas |
| 11 | [MODEL_STRATEGY.md](MODEL_STRATEGY.md) | Training vs fine-tuning vs RAG; model choice; embeddings |
| 12 | [phases/](phases/) | One file per phase: tasks, files to touch, UX design notes, acceptance tests |
| 13 | [AI_FEATURE_IDEAS.md](AI_FEATURE_IDEAS.md) | Further AI features and industrial-grade suggestions, prioritised |

## Where AI integration starts

**Status (2026-12-07): Phases 0–6 are built and tested on the free stack; AI answers switch on when `GROQ_API_KEY` and `AI_ENABLED=true` are added to `server/.env`.** Without a key everything still works: customers get the away message, the Copilot uses its keyword mode, and the owner's test console shows what the assistant would read. Phase 5 (plans and plan invoices, Super Admin AI console, teams, privacy, tracing, Urdu UI, WhatsApp webhook, CI security gates, load test) and all of Phase 6 (ETA, duration, learned dispatch ranking, demand, reorder, no-show risk, trust & quality queue, review themes, pricing hints, customer recommendations) are built. WhatsApp needs Meta keys. The learned models stay on the heuristic until 200 real finished jobs beat it. Each phase file has a Status section listing what was built and where.

AI integration starts at **[Phase 0](phases/PHASE-0-foundations.md)**, in this order:

1. **Task 0.5, the AI module skeleton:** create `server/src/ai/` with `config.js` (the `AI_ENABLED` kill switch), the provider interface `ai/llm/index.js` and a `fakeProvider.js` for tests. This is the first AI code in the repo.
2. **Tasks 0.2 and 0.4, Redis and the BullMQ worker:** `server/src/workers/aiWorker.js` is where AI replies will run, outside the web request.
3. **The first hook into existing code** comes in Phase 1: `server/src/controllers/chatController.js → sendChatMessage` calls `aiChat.onCustomerMessage()` / `onHumanMessage()` right after a message is saved (see [AI_CHAT_AGENT_SPEC.md](AI_CHAT_AGENT_SPEC.md) section 2).
4. **The first real model call** comes in Phase 2 (task 2.1, the Groq provider), and the Copilot upgrade (`copilotController.js`) in Phase 4.

## Roadmap

Seven phases. Each one ships something usable and leaves the app working. Durations assume one developer with a coding agent part-time; halve them for full-time.

| Phase | Name | Outcome | Depends on | Est. |
|---|---|---|---|---|
| 0 | [Platform foundations](phases/PHASE-0-foundations.md) | Long-running free host, Redis, BullMQ, AI module skeleton, logging, kill switch, CI | – | 1–2 wks |
| 1 | [Chat foundations](phases/PHASE-1-chat-foundations.md) | AI/system message roles, presence, business hours, conversation state, AI settings page, away message (no LLM yet) | 0 | 1–2 wks |
| 2 | [AI auto-reply MVP](phases/PHASE-2-ai-auto-reply.md) | LLM answers customers with tools over live data, handoff, guardrails, usage metering, eval v1 | 1 | 2–3 wks |
| 3 | [Knowledge base (RAG)](phases/PHASE-3-rag-knowledge.md) | FAQ/policy editor, uploads, embeddings, vector search, citations, knowledge gaps, test console | 2 | 2–3 wks |
| 4 | [Staff AI tools](phases/PHASE-4-staff-ai-tools.md) | LLM Copilot, suggested replies, summaries, review reply drafts, booking drafts | 2 (3 helps) | 2–3 wks |
| 5 | [Industrial hardening](phases/PHASE-5-industrial-hardening.md) | Observability, eval CI, quotas and billing, admin AI console, team accounts, Urdu UI, retention, WhatsApp | 2–4 | 3–4 wks |
| 6 | [Predictive intelligence](phases/PHASE-6-predictive-ml.md) | ETA model, learned dispatch, demand forecasting, fraud/anomaly, insights | data from 2–5 | ongoing |

```text
P0 ──► P1 ──► P2 ──┬─► P3 ──┐
                   ├─► P4 ──┼─► P5 ──► P6
                   └────────┘
```

### Milestones

| Milestone | After | Demo |
|---|---|---|
| M1 "Never silent" | Phase 1 | Customer messages a closed business → instant away message with opening hours; owner sees presence pill |
| M2 "AI answers" | Phase 2 | Customer asks a price in Roman Urdu at night → correct PKR answer labelled AI; staff reply → AI stops |
| M3 "Knows the business" | Phase 3 | Owner uploads a delivery policy PDF → AI answers from it with citation |
| M4 "Staff superpowers" | Phase 4 | Copilot answers "which customers waited longest today?"; one-click suggested replies |
| M5 "Production ready" | Phase 5 | Pilot with 5–10 real businesses, dashboards, quotas, eval gate in CI |
| M6 "Learns from data" | Phase 6 | ETA model beats heuristic in A/B |

### Rules for every phase

- Ends with `npm test` green, new unit tests, docs updated, feature flag off by default, a demo script.
- Never break the existing chat contract (`POST /chats/:id/messages`, `chat:message` event); extend it.
- Free tools only (see [TECH_STACK.md](TECH_STACK.md)); anything paid needs the owner's OK first.
- Pilot before general availability: demo companies, then 5–10 real businesses, then everyone.
- New AI UI reuses the visual guide in the root [`design.md`](../../design.md): tokens, `client/src/components/ui/index.jsx`, Material Symbols, light and dark themes. Each phase file has the UX notes for its features.

### Risks

| Risk | Mitigation |
|---|---|
| Wrong prices or promises | Numeric grounding guardrail, facts only from tools, handoff on doubt |
| Inconsistent Roman Urdu spelling | Multilingual embeddings, hybrid keyword search, Roman Urdu eval cases |
| Free-tier limits run out | Quotas, debouncing, caching, away-message fallback on 429, provider fallback |
| Vercel can't run sockets/workers | Phase 0 moves the API to a free always-on VM |
| One owner account can't staff chat | Phase 5 team accounts; until then AI + notifications cover gaps |
| Regulation | AI disclosure, consent toggle, retention and delete tooling, privacy policy |
| Scope creep | Phases ship independently; Phase 6 only with data |

### Definition of done (v1)

- ≥ 90% of after-hours customer questions get a first response within 2 minutes.
- Handoff precision ≥ 80% (staff agree a human was needed).
- 0 cross-tenant leaks in evals and production audits.
- Cost per resolved conversation known (≈ 0 on free tiers; also report what it would cost on a paid model).
- An owner can configure, test and monitor the assistant without developer help.

## How to use this with a coding agent

1. Point the agent at this folder and ask it to read `AGENTS.md` and `CURRENT_STATE.md` first.
2. Work one phase at a time: "Implement `phases/PHASE-1-chat-foundations.md`, task 1.3". Each task lists the files to touch and the tests that prove it works.
3. After every phase, run `npm test` and the phase's acceptance checklist before moving on.
4. Keep these documents current: when a decision changes, update the relevant doc in the same pull request.

## Glossary

| Term | Meaning in Dastak |
|---|---|
| Company / business / merchant / SME / provider | A tenant: a `Company` document plus its owner `User` (role `company`) |
| Customer / client | A `User` with role `customer` who books and chats |
| Super Admin | The platform operator, using the separate `admin/` console |
| Conversation | A chat thread. In Dastak every conversation is attached to a `Booking` (general inquiries create a booking named "General company inquiry") |
| AI assistant / auto-reply agent | The LLM that answers customers for a company when staff are unavailable |
| Copilot | The company-side assistant (`CopilotDrawer`) that helps staff run operations |
| Handoff | Moving a conversation from AI to a human (or back) |
| RAG | Retrieval-Augmented Generation: fetch relevant company facts, then let the model answer from them |
| Tool | A server function the model may call (e.g. `get_services`), executed by our code with our access checks |
