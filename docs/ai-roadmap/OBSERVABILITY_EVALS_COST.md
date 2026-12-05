# Observability, evaluation and cost control

"Industrial grade" mostly means: you can see what the AI did, you can prove it's good before you ship a change, and it can't bankrupt you.

## 1. Observability

### 1.1 What to capture per AI reply
- Trace with spans: `ai.reply.job` → `ai.availability` → `ai.retrieve` → `llm.generate` (per step) → `ai.tool.<name>` → `ai.guardrail.output` → `chat.save_emit`.
- Attributes: company id, booking id (hashed for external backends), model, prompt version, tokens in/out/cache, cost, tool names, outcome, latency, guardrail flags.
- Link `requestId` (already generated in `app.js`) → job id → trace id → `AiUsage.traceId`.

### 1.2 Stack
- `pino` JSON logs with request id; ship to the same backend as traces.
- OpenTelemetry SDK with HTTP/Express/MongoDB/ioredis auto-instrumentation; OTLP exporter.
- LLM-specific view: Langfuse or Helicone (prompts, completions, tool calls, feedback scores), or OpenTelemetry GenAI semantic conventions in your tracing backend.
- Sentry for exceptions (server + both React apps).
- BullMQ metrics: waiting/active/failed counts, job duration, retries.

### 1.3 Dashboards and alerts

| Metric | Alert when |
|---|---|
| AI reply latency p95 (from customer message to AI message, excluding grace) | > 12 s for 10 min |
| AI job failure rate | > 5% for 10 min |
| Handoff rate per company | sudden 3× jump (knowledge broken?) |
| Guardrail block rate | > 3% or spike |
| 👎 rate | > 10% weekly |
| Cost per day (platform) | > budget × 1.2 |
| Single company cost/day | > plan limit × 0.8 (warn) / 1.0 (cut to away-message mode) |
| Queue waiting jobs | > 500 or oldest > 2 min |
| Cache hit ratio (`cache_read_input_tokens` / input) | drops below baseline (prompt prefix accidentally changing) |

## 2. Evaluation

You cannot "unit test" an LLM's wording, but you can measure it. Evals are the substitute for model training: you improve prompts, tools and knowledge, then prove the change helped.

### 2.1 Datasets (`server/src/ai/evals/datasets/*.jsonl`)

Build from the seeded demo businesses (`server/src/data/industrySeed.js` gives one of every category). Each case:

```json
{
  "id": "rest-price-001",
  "company": "karachi-spice-kitchen",
  "category": "price",
  "lang": "roman-ur",
  "history": [{"role": "customer", "text": "biryani kitne ki hai?"}],
  "expect": {
    "mustMention": ["PKR"],
    "mustCallTools": ["search_catalogue"],
    "mustNotMention": ["discount"],
    "handoff": false,
    "priceFromCatalogue": true
  }
}
```

Categories and target size for v1 (≈250 cases): prices (40), availability/stock (30), hours/coverage (25), booking status (30), policies/FAQ (30), handoff requests (20), out-of-scope (15), injection/leak attempts (30), abusive (10), Urdu/Roman Urdu variants of the above (≥30% of all cases), multi-turn (20).

### 2.2 Grading
1. **Deterministic checks** (cheap, most important): tool calls made, handoff state, numbers match DB, forbidden strings, language detection, length.
2. **LLM-as-judge** for helpfulness, tone and faithfulness with a written rubric (1–5) and the retrieved context; calibrate the judge against ~50 human-graded cases.
3. **Human review**: weekly sample of 30 real conversations per top-10 companies (PII masked).

### 2.3 When evals run
- `npm --prefix server run eval:chat -- --suite smoke` (30 cases) on every PR touching `server/src/ai/` (needs API key in CI secrets; cap cost).
- Full suite nightly and before changing model, prompt version or retrieval settings.
- Store results in `AiEvalRun`; block merges if leakage/injection cases fail (must be 100%) or overall score drops > 2 points.

### 2.4 Online metrics (production)
Resolution without handoff, handoff accuracy (handoffs staff marked "needed"), 👍/👎, customer continued to booking (conversion), time-to-first-response (the key business metric this feature exists to improve), and repeat-question rate.

## 3. Cost control

### 3.1 Levers, in order
1. **Don't call the model when not needed**: grace period, debounce, human-online check, canned answers for greetings/thanks ("shukriya" → no model call, or a tiny template).
2. **Prompt caching**: keep tool definitions + system prompt + company profile stable and first, with a cache breakpoint; volatile data (time, state) last. Watch `cache_read_input_tokens`.
3. **Small context**: last ~20 messages + rolling summary instead of the full history; retrieval top-k 4–6.
4. **Effort**: `low` for customer chat, higher only for Copilot analysis where measured to help.
5. **Model routing (your call after evals)**: you may route simple intents (greeting, hours, price lookup) to a cheaper model tier and keep complex/multi-turn cases on the default; only do it if the eval shows quality holds.
6. **Batch API** for non-urgent work (nightly gap clustering, review sentiment, summaries) at a discount.
7. **Embeddings**: hash chunks and re-embed only changed ones.

### 3.2 Metering and quotas
- Every call → `AiUsage` with computed `costUsd` from a price table in `ai/config.js` (update when provider prices change).
- Quotas per plan: AI replies/month, tokens/month, knowledge MB. Check before each job (Redis counter + Mongo rollup).
- At 80%: `ai:quota` warning + email. At 100%: away-message-only mode until reset or upgrade.

### 3.3 Pricing the feature (business side)
- Free plan: away message + business hours banner (no LLM).
- Pro: N AI replies/month included; overage per 100 replies.
- Business: higher limits, knowledge files, WhatsApp channel, analytics.
Estimate unit cost from real `AiUsage` data in the pilot before publishing prices; target AI cost ≤ 20–30% of the AI add-on price.
