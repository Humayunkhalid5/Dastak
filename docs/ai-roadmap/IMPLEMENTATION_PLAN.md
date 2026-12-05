# Implementation plan

Seven phases. Each phase ships something usable and leaves the app working. Detailed task lists are in [phases/](phases/). Durations assume one developer working with a coding agent part-time (university schedule); halve them for full-time.

## Phase map

| Phase | Name | Outcome | Depends on | Est. |
|---|---|---|---|---|
| 0 | [Platform foundations](phases/PHASE-0-foundations.md) | Long-running host, Redis, BullMQ, AI module skeleton, logging, kill switch, CI | – | 1–2 wks |
| 1 | [Chat foundations](phases/PHASE-1-chat-foundations.md) | AI/system message roles, presence, business hours, conversation state, AI settings page, away message (no LLM yet) | 0 | 1–2 wks |
| 2 | [AI auto-reply MVP](phases/PHASE-2-ai-auto-reply.md) | LLM answers customers with tools over live data, handoff, guardrails v1, usage metering, eval v1 | 1 | 2–3 wks |
| 3 | [Knowledge base (RAG)](phases/PHASE-3-rag-knowledge.md) | FAQ/policy editor, file uploads, embeddings, vector search, citations, knowledge gaps, test console | 2 | 2–3 wks |
| 4 | [Staff AI tools](phases/PHASE-4-staff-ai-tools.md) | LLM Copilot, suggested replies, summaries, review reply drafts, booking drafts | 2 (3 helps) | 2–3 wks |
| 5 | [Industrial hardening](phases/PHASE-5-industrial-hardening.md) | Observability, eval CI, quotas & billing, admin AI console, team accounts, Urdu UI, retention, WhatsApp | 2–4 | 3–4 wks |
| 6 | [Predictive intelligence](phases/PHASE-6-predictive-ml.md) | ETA model, learned dispatch, demand forecasting, fraud/anomaly, insights | data from 2–5 | ongoing |

```text
P0 ──► P1 ──► P2 ──┬─► P3 ──┐
                   ├─► P4 ──┼─► P5 ──► P6
                   └────────┘
```

## Milestones

| Milestone | After | Demo |
|---|---|---|
| M1 "Never silent" | Phase 1 | Customer messages a closed business → instant away message with opening hours; owner sees presence pill |
| M2 "AI answers" | Phase 2 | Customer asks price in Roman Urdu at night → correct PKR answer labelled AI; staff reply → AI stops |
| M3 "Knows the business" | Phase 3 | Owner uploads a delivery policy PDF → AI answers from it with citation |
| M4 "Staff superpowers" | Phase 4 | Copilot answers "which customers waited longest today?"; one-click suggested replies |
| M5 "Production ready" | Phase 5 | Pilot with 5–10 real businesses, dashboards, quotas, eval gate in CI |
| M6 "Learns from data" | Phase 6 | ETA model beats heuristic in A/B |

## Cross-phase rules

- Every phase ends with: `npm test` green, new unit tests, docs updated, feature flag off by default, demo script.
- Never break the existing chat contract (`POST /chats/:id/messages`, `chat:message` event); extend it.
- Pilot before general availability: enable AI for demo companies, then 5–10 real businesses, then everyone on paid plans.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Wrong prices/promises damage trust | Numeric grounding guardrail, tools-only facts, handoff on doubt |
| Customers write Roman Urdu with inconsistent spelling | Multilingual embeddings, hybrid keyword search, Roman Urdu eval cases |
| Cost overruns | Quotas, debouncing, caching, effort `low`, metering from day one |
| Vercel can't run sockets/workers | Phase 0 moves API to a container host |
| Single owner account can't staff chat | Phase 5 team accounts; until then AI + notifications cover gaps |
| Regulatory uncertainty | AI disclosure, consent toggle, retention + delete tooling, privacy policy |
| Scope creep | Phases are independently shippable; Phase 6 only with data |

## Definition of done (whole roadmap, v1)

- ≥ 90% of after-hours customer questions get a first response within 2 minutes.
- Handoff precision ≥ 80% (staff agree a human was needed).
- 0 cross-tenant leaks in evals and production audits.
- AI cost per resolved conversation known and within plan margin.
- Owner can configure, test and monitor the assistant without developer help.
