# Phase 5: Industrial hardening

**Goal:** run AI for many real businesses safely, observably and profitably.

## Tasks

| # | Task | Done when |
|---|---|---|
| 5.1 | OpenTelemetry tracing (API + worker), LLM observability (OTel GenAI spans in Jaeger; Langfuse self-hosted optional), dashboards + alerts from `OBSERVABILITY_EVALS_COST.md` | One trace shows customer message → AI reply end to end |
| 5.2 | Eval gate in CI: smoke suite on PRs touching `server/src/ai/`, nightly full suite, leakage/injection must be 100% | PR blocked on regression |
| 5.3 | Plans and quotas: `plan` on Company (Free/Pro/Business), limits table, Redis counters, `ai:quota` events, upgrade prompts | Over-quota company falls back to away message |
| 5.4 | Billing for the platform: subscription/usage billing (PDF invoices + manual payment recording; Stripe in test mode; JazzCash/Easypaisa later) | Invoices generated from `AiUsageMonthly` |
| 5.5 | Super Admin AI console: global switch, per-company override, usage/cost, safety queue, transcript viewer with masked PII, eval runs, bull-board | Admin can suspend AI for one company with audit reason |
| 5.6 | **Team accounts** in companies: `companyRole` owner/manager/agent, invite flow, per-agent presence, conversation assignment, "on duty" toggle | Two staff share one inbox |
| 5.7 | Urdu + Roman Urdu UI (i18next, RTL for Urdu) across client; AI already multilingual | Language switcher in header |
| 5.8 | Retention + privacy: export/delete per user/company incl. `Ai*`, trace retention 30 days, privacy policy + terms with AI disclosure, AI addendum consent | Delete request removes AI data |
| 5.9 | **WhatsApp channel** (Meta WhatsApp Cloud API directly, no Twilio): inbound messages map to a Dastak conversation; the same agent answers; staff reply from Dastak inbox | Customer chats on WhatsApp, owner replies in Dastak |
| 5.10 | Load test: 200 concurrent conversations, queue concurrency per company, autoscale worker on queue depth | p95 latency target holds |
| 5.11 | Pagination + projections on list endpoints (bookings, conversations, admin tables) | Payload sizes drop; chat list paginated |
| 5.12 | Security review: CSP, sanitised markdown, dependency scanning, secret rotation, pen-test the AI endpoints with the injection eval suite | Findings fixed |
| 5.13 | Pilot with 5–10 real businesses; weekly review of metrics and transcripts; iterate prompts/knowledge | Pilot report with cost per conversation and satisfaction |

## Acceptance

- SLOs defined and met for 2 weeks of pilot (reply latency, job failure rate, 0 leaks).
- Unit cost known; pricing published.
- Runbook tested (kill switch drill).

## Design notes (UX for this phase)

**Super Admin "AI" section:**
- Platform switch (mirrors `AI_ENABLED`), per-plan defaults, per-company override and suspend.
- Usage per company (tokens, equivalent cost, messages, handoff rate), top users, anomalies.
- Safety queue: flagged conversations (injection attempts, abuse, guardrail blocks, 👎 feedback) with a transcript viewer; PII masked by default, unmasking requires a reason → `AuditEvent`.
- Eval dashboard (latest scores by category) and queue health (bull-board).

**Company settings section 9, Usage:** messages answered this month, handoffs, quota bar, satisfaction.

## Free stack for this phase

| # | Free choice |
|---|---|
| 5.1 | OpenTelemetry → Jaeger (Docker), GenAI spans for LLM calls, pino logs, Sentry free or GlitchTip; Langfuse self-hosted/Hobby optional |
| 5.2 | GitHub Actions; PR smoke suite on the fake provider, nightly suite on Groq free; leakage/injection must be 100%; branch protection blocks the PR |
| 5.3 | Redis counters with Mongo `$inc` fallback |
| 5.4 | Invoices as PDFs (`pdfkit`) from `AiUsageMonthly`, payment recorded manually (bank / JazzCash / Easypaisa); Stripe test mode only |
| 5.5 | Own admin pages + `@bull-board/express` |
| 5.6 | Code only; invites via Resend free or Brevo free |
| 5.7 | `i18next` + `react-i18next`, RTL, Noto Nastaliq Urdu; draft translations from the free LLM, then a human pass |
| 5.8 | Export/delete endpoints, Mongo TTL indexes, Jaeger retention 30 days |
| 5.9 | Meta WhatsApp Cloud API directly (free test number, up to 5 recipients; check Meta's 2026 pricing before live), Cloudflare Tunnel for the dev webhook; Telegram bot as free fallback |
| 5.10 | k6 or autocannon against the fake provider; worker concurrency from env + queue-depth alert instead of autoscaling |
| 5.11 | Code only |
| 5.12 | helmet CSP, rehype-sanitize, npm audit, Dependabot, gitleaks, OWASP ZAP; rotate the JWT secret that was committed to git history |
| 5.13 | Admin metrics, in-chat 👍/👎, Google Form for satisfaction |

## Status (2026-12-07): built and tested except the pilot; WhatsApp needs Meta keys

| Item | State |
|---|---|
| 5.3 Plans and quotas | Free / Pro / Business in `server/src/config/plans.js` (AI replies, knowledge items, team seats). Business sees plan and usage in AI assistant > Usage. Prices are placeholders until you decide them (`PLAN_OVERRIDES`). |
| 5.5 Super Admin AI console | Admin > AI console: platform pause switch (with reason), per-business plan, custom limit, suspension, WhatsApp number, safety queue, masked transcripts (unmask with audited reason), eval runs, queue mode. Every change writes an AuditEvent. |
| 5.6 Teams | Owner / Manager / Team member roles, invite links (email via Resend or copy link), seat limits per plan, on-duty switch (off-duty staff don't count as online for the assistant), chat assignment with Mine / Unassigned inbox filters. |
| 5.8 Privacy | AI assistant > Usage > Your AI data: download JSON or erase (owner only, type ERASE). TTL: AI usage 400 days, closed knowledge questions 180 days, expired invites 30 days. Admin transcripts are masked by default. |
| 5.9 WhatsApp | `POST/GET /api/webhooks/whatsapp`: signature check (X-Hub-Signature-256), verify token, inbound mapped to business by phone number id, customer created by WhatsApp number, dedupe by message id, AI and staff replies sent back through the Graph API. Tested with simulated payloads; needs Meta keys to go live. Cost note: Meta's October 2026 pricing change may bill service replies beyond a free monthly allowance, so WhatsApp may not stay fully free. |
| 5.2 / 5.12 CI and security | CI runs the chat eval gate, `npm audit` (critical), gitleaks secret scan; Dependabot weekly; API sends CSP; client has CSP in report-only mode plus HSTS. Critical/high audit issues fixed (mongoose, proxy-addr, body-parser, ws, engine.io). |
| 5.10 / 5.11 Load and scale | `npm run load:test` (no extra dependency); conversations and bookings lists are paginated (`?limit=&before=`). |
| 5.1 Tracing | `server/src/observability/tracing.js`: OpenTelemetry for HTTP, Express and Mongoose plus a GenAI span per model call (provider, model, tokens, rate-limited; no prompt or reply text). Off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set (Jaeger in Docker, free). API and worker both start it. |
| 5.4 Plan invoices | `PlatformInvoice` model, `server/src/billing/platformBilling.js`. Super Admin > Plan billing: create a month's invoices (Pro and Business only, no duplicates), record a bank / JazzCash / Easypaisa / cash payment by hand with a reference, void with a reason, download PDF (pdfkit). Businesses: AI assistant > Usage > Plan invoices (owner and manager only). No card or wallet details are stored. Prices stay the placeholders in `plans.js` until you set them. |
| 5.7 Urdu UI | `i18next` + `react-i18next`, English / اردو switch in the public and customer headers, right-to-left layout, Noto Nastaliq Urdu font (self-hosted). Translated so far: site header, sign-in, sign-up, customer menu. Untranslated text keeps its own direction. Strings live in `client/src/i18n/en.json` and `ur.json`; a test checks they stay in step. Remaining screens are translated the same way. |
| 5.13 Pilot | Needs real businesses (yours to choose). |

Tests: `server/test/phase5.test.js` (10 tests), `billing.test.js`, `tracing.test.js`, `i18n.test.js`, `security.test.js` (15 tests). `npm run load:test`: p95 54–271 ms, 0 errors (2026-12-07). Live smoke against the dev server passed for team, privacy, admin console and webhook endpoints.

