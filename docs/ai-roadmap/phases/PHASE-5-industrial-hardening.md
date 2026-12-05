# Phase 5: Industrial hardening

**Goal:** run AI for many real businesses safely, observably and profitably.

## Tasks

| # | Task | Done when |
|---|---|---|
| 5.1 | OpenTelemetry tracing (API + worker), LLM observability (Langfuse/Helicone or OTel GenAI spans), dashboards + alerts from `OBSERVABILITY_EVALS_COST.md` | One trace shows customer message → AI reply end to end |
| 5.2 | Eval gate in CI: smoke suite on PRs touching `server/src/ai/`, nightly full suite, leakage/injection must be 100% | PR blocked on regression |
| 5.3 | Plans and quotas: `plan` on Company (Free/Pro/Business), limits table, Redis counters, `ai:quota` events, upgrade prompts | Over-quota company falls back to away message |
| 5.4 | Billing for the platform: subscription/usage billing (Stripe already scaffolded; JazzCash/Easypaisa for local) | Invoices generated from `AiUsageMonthly` |
| 5.5 | Super Admin AI console: global switch, per-company override, usage/cost, safety queue, transcript viewer with masked PII, eval runs, bull-board | Admin can suspend AI for one company with audit reason |
| 5.6 | **Team accounts** in companies: `companyRole` owner/manager/agent, invite flow, per-agent presence, conversation assignment, "on duty" toggle | Two staff share one inbox |
| 5.7 | Urdu + Roman Urdu UI (i18next, RTL for Urdu) across client; AI already multilingual | Language switcher in header |
| 5.8 | Retention + privacy: export/delete per user/company incl. `Ai*`, trace retention 30 days, privacy policy + terms with AI disclosure, AI addendum consent | Delete request removes AI data |
| 5.9 | **WhatsApp channel** (WhatsApp Business Platform / provider like Twilio): inbound messages map to a Dastak conversation; the same agent answers; staff reply from Dastak inbox | Customer chats on WhatsApp, owner replies in Dastak |
| 5.10 | Load test: 200 concurrent conversations, queue concurrency per company, autoscale worker on queue depth | p95 latency target holds |
| 5.11 | Pagination + projections on list endpoints (bookings, conversations, admin tables) | Payload sizes drop; chat list paginated |
| 5.12 | Security review: CSP, sanitised markdown, dependency scanning, secret rotation, pen-test the AI endpoints with the injection eval suite | Findings fixed |
| 5.13 | Pilot with 5–10 real businesses; weekly review of metrics and transcripts; iterate prompts/knowledge | Pilot report with cost per conversation and satisfaction |

## Acceptance

- SLOs defined and met for 2 weeks of pilot (reply latency, job failure rate, 0 leaks).
- Unit cost known; pricing published.
- Runbook tested (kill switch drill).
