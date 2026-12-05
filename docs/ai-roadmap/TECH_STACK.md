# Tech stack for Dastak AI

The existing stack stays (MongoDB, Express, React, Node, Socket.IO). Below is what to **add**, in the order you will need it. Check each package's current version with `npm view <pkg> version` before installing; versions move fast.

## 1. Core additions

| Need | Choice | Why this one | Alternatives |
|---|---|---|---|
| LLM | **Claude** via `@anthropic-ai/sdk` (official Node SDK) | Strong tool use, long context, prompt caching, structured outputs, server-side refusal fallback | OpenAI, Gemini (keep the provider interface so you can swap) |
| Default model | `claude-opus-5-5` | Current default Claude model; set `output_config.effort` per feature (`low` for chat replies) | Cheaper tiers (`claude-sonnet-5-5`, `claude-haiku-5-5`) are an option you can choose per feature after evals show quality holds (see `MODEL_STRATEGY.md`) |
| Embeddings | **Voyage AI** models (MongoDB-owned) | Anthropic has no embeddings API and recommends Voyage; MongoDB Atlas can generate Voyage embeddings automatically | OpenAI `text-embedding-3-*`, Cohere embed (multilingual) |
| Vector store | **MongoDB Atlas Vector Search** (`$vectorSearch`) | Same database as tenant data, metadata filters on `company`, automated embedding is GA on Atlas and in public preview for Community edition | Pinecone, Qdrant, pgvector (only if you leave Mongo) |
| Queue | **BullMQ** + Redis | Delayed jobs, retries, dedupe by `jobId`, rate limits, dashboards | Agenda (Mongo-based, simpler but weaker), AWS SQS |
| Shared realtime | **`@socket.io/redis-streams-adapter`** (or `@socket.io/redis-adapter`) | Rooms work across multiple API instances; streams adapter survives brief Redis disconnects | – |
| Redis client | `ioredis` (BullMQ requires it) | | `redis` (node-redis) for other uses |
| Validation | **Zod** | Validate tool inputs, API bodies, structured LLM outputs; pairs with SDK helpers | Joi, Ajv |
| Object storage | Cloudflare R2 or AWS S3 (`@aws-sdk/client-s3`), or Cloudinary for images | Move base64 files out of Mongo; store knowledge uploads | – |
| Document parsing | `pdf-parse` / `unpdf` for PDFs, `mammoth` for .docx, plain text/markdown as-is | Company FAQ and policy uploads | Hosted parsers (LlamaParse, Unstructured) |
| Text splitting | Small in-house chunker (heading-aware, ~300–500 tokens, 10–15% overlap) | Few dependencies, predictable | `@langchain/textsplitters` |

## 2. Reliability, security, operations

| Need | Choice |
|---|---|
| Structured logs | `pino` + `pino-http` (request ID already exists in `app.js`; include it in every log line) |
| Tracing + metrics | OpenTelemetry (`@opentelemetry/sdk-node`, auto-instrumentations for http, express, mongodb, ioredis) exported to Grafana Cloud / Honeycomb / Datadog |
| LLM observability | Langfuse (self-host or cloud) or Helicone; or OpenTelemetry GenAI spans. Store prompt, tools called, tokens, cost, latency, feedback |
| Errors | Sentry (`@sentry/node`, `@sentry/react`) |
| Rate limiting | `rate-limiter-flexible` with Redis store (replace in-memory buckets in `app.js`) |
| Security headers | `helmet` (replace hand-written headers when convenient) |
| Feature flags | Start with `Company.aiSettings` + env kill switch; later GrowthBook or Unleash |
| Secrets | Host's encrypted env vars; rotate keys; never ship keys to the browser |
| Queue UI | `@bull-board/express` mounted under `/api/admin/queues` (Super Admin only) |
| CI | GitHub Actions: lint, `npm test`, build, eval smoke test on PRs that touch `server/src/ai/` |
| E2E tests | Playwright (booking → chat → AI reply → human takeover) |

## 3. Frontend additions

| Need | Choice |
|---|---|
| Streaming AI text in chat (optional) | Socket.IO events `ai:delta` (already have the socket) – no new library |
| Markdown in AI/Copilot replies | `react-markdown` + `rehype-sanitize` (never render model HTML unsanitised) |
| Forms for AI settings | Existing UI kit in `client/src/components/ui/index.jsx` |
| Charts for AI analytics | Existing `BarChart.jsx`; add a line chart only if needed |
| i18n (Urdu, Roman Urdu) | `i18next` + `react-i18next`, RTL via `dir="rtl"` on Urdu |

## 4. Machine learning (later phases, only with data)

| Need | Choice |
|---|---|
| Forecasting, ETA, ranking models | Python service (FastAPI) with scikit-learn / LightGBM / Prophet, or MongoDB → BigQuery/ClickHouse for analytics first |
| Feature store / offline data | Nightly export of bookings, tracking, reviews to a warehouse (BigQuery, ClickHouse, or Atlas Data Federation) |
| Model serving | FastAPI container next to the AI worker; called over HTTP with timeouts and fallback to `dispatchEngine` heuristics |

## 5. Environment variables to introduce

```text
AI_ENABLED=true                    # global kill switch
ANTHROPIC_API_KEY=                 # server only
AI_CHAT_MODEL=claude-opus-5-5
AI_COPILOT_MODEL=claude-opus-5-5
AI_CHAT_EFFORT=low
VOYAGE_API_KEY=                    # if embedding directly instead of Atlas automated embedding
EMBEDDING_MODEL=                   # e.g. a current multilingual Voyage model
REDIS_URL=redis://localhost:6379
AI_REPLY_GRACE_SECONDS=90
AI_MAX_TOOL_STEPS=6
AI_DEFAULT_MONTHLY_TOKEN_QUOTA=2000000
S3_BUCKET= / S3_ENDPOINT= / S3_ACCESS_KEY_ID= / S3_SECRET_ACCESS_KEY=
OTEL_EXPORTER_OTLP_ENDPOINT=
SENTRY_DSN=
```

For local development add a Redis container (`docker run -p 6379:6379 redis:7`) and extend `scripts/dev.js` to start `src/workers/aiWorker.js` alongside the API.

## 6. What not to add (yet)

- **LangChain / LlamaIndex as the core.** The agent here is a small, controlled tool loop; the official SDK plus ~300 lines of our own code is easier to secure and debug. Use helpers selectively if you want.
- **A separate vector database.** Atlas Vector Search covers the scale of a marketplace knowledge base for a long time.
- **Self-hosted open-source LLMs** for customer chat. GPU cost, ops burden and weaker multilingual quality aren't worth it at this stage.
- **Training a model from scratch.** See `MODEL_STRATEGY.md`.
