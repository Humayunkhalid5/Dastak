# Dastak AI Roadmap: context pack for coding agents

This folder is the planning and context pack for turning Dastak into an AI-assisted, industrial-grade SaaS. It is written for a coding agent (and for you) to read **before** writing any AI code. Nothing in `client/`, `admin/` or `server/` was changed when these documents were written; they describe the system as it is today and the system we are building toward.

## The headline feature

When a customer messages a business (merchant, SME, service provider) over Dastak chat and nobody from that business answers, an **AI assistant answers on the business's behalf**, using only that business's own data (catalogue, prices, hours, policies, booking status, FAQs). It hands the conversation back to a human the moment staff reply, or whenever it is unsure, and every AI message is clearly labelled.

**You do not need to train a model for this.** A hosted large language model (Claude) plus retrieval over each company's data (RAG) plus server-side tools that read live MongoDB data is the right design. See [MODEL_STRATEGY.md](MODEL_STRATEGY.md) for the full reasoning, and when training *does* make sense (forecasting, ETA, dispatch ranking).

## Reading order

| # | Document | What it gives the agent |
|---|---|---|
| 1 | [AGENTS.md](AGENTS.md) | Rules and conventions the coding agent must follow in this repo |
| 2 | [CURRENT_STATE.md](CURRENT_STATE.md) | What Dastak is today: stack, roles, data model, APIs, Socket.IO, gaps |
| 3 | [ARCHITECTURE.md](ARCHITECTURE.md) | Current architecture and the target architecture with AI |
| 4 | [TECH_STACK.md](TECH_STACK.md) | Every library/service to add, why, and what to avoid |
| 5 | [DESIGN.md](DESIGN.md) | Product + UX design for the AI features (chat badges, settings, inbox, copilot) |
| 6 | [AI_CHAT_AGENT_SPEC.md](AI_CHAT_AGENT_SPEC.md) | Detailed spec of the auto-reply agent: availability, handoff state machine, tools, prompts |
| 7 | [RAG_KNOWLEDGE_BASE.md](RAG_KNOWLEDGE_BASE.md) | How company knowledge is ingested, chunked, embedded, retrieved and cited |
| 8 | [DATA_MODEL.md](DATA_MODEL.md) | New collections and changes to existing Mongoose models |
| 9 | [API_AND_EVENTS.md](API_AND_EVENTS.md) | New REST endpoints and Socket.IO events |
| 10 | [SECURITY_AND_GUARDRAILS.md](SECURITY_AND_GUARDRAILS.md) | Tenant isolation, prompt injection, PII, safety, compliance |
| 11 | [OBSERVABILITY_EVALS_COST.md](OBSERVABILITY_EVALS_COST.md) | Tracing, metrics, evaluation sets, cost metering and quotas |
| 12 | [MODEL_STRATEGY.md](MODEL_STRATEGY.md) | Training vs fine-tuning vs RAG; model choice; embeddings |
| 13 | [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) | Phase overview, dependencies, milestones, definition of done |
| 14 | [phases/](phases/) | One file per phase with tasks, files to touch, acceptance tests |
| 15 | [AI_FEATURE_IDEAS.md](AI_FEATURE_IDEAS.md) | Further AI features and industrial-grade suggestions, prioritised |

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
