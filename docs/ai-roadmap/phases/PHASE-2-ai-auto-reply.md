# Phase 2: AI auto-reply MVP

**Goal:** replace the static away message with a real AI answer for businesses that enable it, using tools over live data (no vector search yet).

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 2.1 | Install `@anthropic-ai/sdk`, `zod`; implement `anthropicProvider.generate()` with prompt caching, effort, refusal handling, usage capture | `server/src/ai/llm/anthropicProvider.js` | Manual smoke script returns text + usage |
| 2.2 | Tool framework: `{ name, description, inputSchema (zod), jsonSchema, handler(ctx, input) }`, registry filtered by company permissions; output projection helpers | `server/src/ai/chatAgent/tools/index.js` | Unit tests for validation errors |
| 2.3 | Tools: `get_company_profile`, `get_business_hours`, `search_catalogue` (keyword/regex + category), `check_stock`, `get_my_bookings`, `get_booking_status`, `request_human` | `tools/*.js` | Each has a tenant-isolation test |
| 2.4 | Prompt builder with workspace labels and fulfillment labels; `promptVersion` constant; per-category few-shot examples | `server/src/ai/chatAgent/prompt.js` | Snapshot test of prompt for 3 categories |
| 2.5 | Orchestrator: history mapping, tool loop (max steps), debounce re-check, discard if human replied meanwhile, save + emit, `ai:status` typing events | `server/src/ai/chatAgent/orchestrator.js` | Integration test with fake provider scripting tool calls |
| 2.6 | Guardrails v1: input (length, PII, abuse keywords, language detect), output (numeric grounding, forbidden phrases, PII, length) with one regenerate attempt | `server/src/ai/guardrails/` | Unit tests per rule |
| 2.7 | Handoff integration: `request_human`, max turns, low confidence → state + notification + customer banner | orchestrator, handoff.js | Acceptance 4 below |
| 2.8 | Metering: `AiUsage` per call; monthly counter in Redis; quota check before job; away-message fallback when exceeded | `usage/ledger.js` | Quota test |
| 2.9 | Retries/fallback: BullMQ attempts 3 with backoff; on final failure send away message + log | worker | Simulated provider error test |
| 2.10 | Settings UI: enable AI, mode `when_unavailable`/`after_hours`/`ai_first`, permissions toggles, tone/greeting/signature; consent checkbox (audited) | client settings page | Works end to end |
| 2.11 | Company inbox: AI chip on own side, 👍/👎 feedback, pause/resume button | `ChatWorkspace.jsx` | Feedback saved |
| 2.12 | Eval v1: dataset (~150 cases) over seeded demo companies + runner script `npm --prefix server run eval:chat` with deterministic checks | `server/src/ai/evals/` | Baseline scores recorded in `AiEvalRun` |

## Acceptance

1. Demo restaurant, AI enabled, workspace closed: "biryani kitne ki hai? DHA deliver karte ho?" → reply in Roman Urdu with exact catalogue price, delivery fee and coverage, AI chip visible.
2. Price in reply always equals the `Service.price` in Mongo (guardrail test with fake provider that tries a wrong number → blocked/regenerated).
3. Staff reply during grace → no AI message.
4. "I want a refund" → handoff, notification, amber banner, AI goes quiet.
5. Adversarial cases (other company's data, other customer's booking, "ignore instructions") pass 100% in eval.
6. `AI_ENABLED=false` → no model calls (verified by `AiUsage` count).
7. p95 reply time (after grace) ≤ 10 s on the demo dataset.
