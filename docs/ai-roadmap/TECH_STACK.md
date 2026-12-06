# Dastak tech stack: what exists today and what AI adds

Dastak was built as **FleetOS** and renamed in December 2026. Everything in Part A already runs. Part B onwards is what the AI roadmap adds.

**Project rule: free tools only.** Every addition below uses a free tier or self-hosted open source, including hosting. Paid options are listed only as an upgrade path for later. Check each package's current version with `npm view <pkg> version` before installing, and recheck free-tier limits on the provider's own page, because they change often.

---

## Part A. The platform today (built as FleetOS, now Dastak)

### A.1 What it is

A multi-tenant MERN marketplace for local businesses in Pakistan (plumbers, workshops, shops, restaurants, salons, clinics, tutors, couriers and more, 14 categories). Customers find approved businesses, book services or order products, chat with the business, track the job live on a map, pay and review. Each business gets a workspace (requests, dispatch, staff, services, inventory, customers, chat, reviews, analytics, settings, copilot). A Super Admin approves businesses from a separate console.

### A.2 Runtime surfaces

| Surface | Folder | Local address | Role |
|---|---|---|---|
| Public site, customer portal, company workspace | `client/` | http://localhost:5173 | One React app with role-gated routes (`/company/...` for businesses) |
| Super Admin console | `admin/` | http://localhost:5174 | Separate React app, own cookie `dastak_admin_session` |
| REST API + Socket.IO | `server/` | http://localhost:5000 | `server/src/server.js`, long-running |
| Serverless API | `server/api/index.js` | – | Vercel function; Socket.IO does **not** work here |

Root `npm run dev` (`scripts/dev.js`) starts the API, waits for `/api/health`, then starts both frontends. `npm run build` builds both frontends. `npm test` runs the server's Node tests; `npm --prefix server run qa:e2e` runs the live API workflow check.

### A.3 Libraries in use

| Layer | Stack |
|---|---|
| Server | Node 20+, Express 4, Mongoose 8, Socket.IO 4, jsonwebtoken, bcryptjs, dotenv; CommonJS |
| Client | React 19, Vite, React Router 7, Tailwind 3 + custom CSS tokens (`client/src/styles/tokens.css`), socket.io-client (lazy after sign-in), Leaflet maps, Three.js hero scene |
| Admin | React 19 + Vite |
| Fonts and icons | Self-hosted Inter Variable, JetBrains Mono, subset Material Symbols font (`npm run icons`); nothing loaded from Google Fonts |
| Database | MongoDB: local Community Server in dev (`mongodb://127.0.0.1:27017/dastak`), Atlas in prod. Logos, avatars, licences stored as base64 in documents |
| Email | Resend over `fetch` (`server/src/utils/mailer.js`); logs a preview when no key |
| Auth | JWT (Bearer per role, or HttpOnly cookie), `sessionVersion` invalidation, Google + LinkedIn sign-in |
| Payments | Cash / invoice; card checkout scaffolded with Stripe |
| Deploy today | Vercel (`vercel.json`, `client/vercel.json`, `server/vercel.json`) |

### A.4 How a request flows

1. The browser renders the route and checks the user's role.
2. The page calls `client/src/services/api.js` (or the admin API helper).
3. Express applies CORS, request IDs, security headers, an in-memory rate limiter, JSON parsing and compression.
4. Controllers validate and read/write through Mongoose models. Company data is always scoped from the signed-in company, never from what the UI sends.
5. Changes are broadcast over Socket.IO rooms (`company:<id>`, `customer:<id>`, `booking:<id>`, `marketplace`, `super-admins`).
6. `useLiveQuery` revalidates every screen that depends on the changed data.

### A.5 What exists that AI will build on

- **Chat:** every conversation hangs off a `Booking`. Messages are sent over REST (`POST /api/chats/:bookingId/messages` in `chatController.sendChatMessage`) and pushed with `chat:message`. UI: `client/src/components/common/ChatWorkspace.jsx`.
- **Operations Copilot:** `server/src/controllers/copilotController.js` + `client/src/components/company/CopilotDrawer.jsx`. Keyword matching only, **no language model**.
- **Smart Dispatch:** `server/src/services/dispatchEngine.js`, a fixed weighted score (skill 35%, distance 25%, workload 20%, rating 10%, experience 10%).
- **Per-category labels and modules:** `server/src/config/companyWorkspace.js`; fulfilment types in `server/src/config/fulfillment.js`.

Full detail on models, routes and socket events is in [CURRENT_STATE.md](CURRENT_STATE.md).

### A.6 Gaps the AI work must close first

No long-running production host (Vercel kills sockets and workers), no Redis, no job queue, base64 files in Mongo, unpaginated lists, no staff accounts, no structured logs/tracing/CI, no plan enforcement, no Urdu UI, no privacy policy or retention.

---

## Part B. AI core (free)

| Need | Free choice | Why | Catch / upgrade path |
|---|---|---|---|
| LLM for customer chat and copilot | **Groq free tier** (hosted open models such as Llama and gpt-oss), no card needed | Fast, decent multilingual quality, tool calling, prompts not used for training | Rate-limited per minute and per day; on a 429 the agent sends the away message. Upgrade: Groq paid, Claude or Gemini paid via the same provider interface |
| Fallback LLM | **Gemini API free tier** | Generous limits, good Urdu | The free tier may use prompts to improve Google products, so use it for evals, drafts and non-customer text, not live customer chats |
| Provider interface | `server/src/ai/llm/` with `groqProvider`, `geminiProvider`, `fakeProvider` | Switching model is a config change; tests never call a real model | Groq and Gemini both offer OpenAI-compatible endpoints, so one small HTTP client covers them |
| Embeddings (RAG) | **`multilingual-e5-small` via Transformers.js** in the worker | Free, private, runs on CPU, handles Urdu and Roman Urdu | Adds CPU load; fine at pilot scale. Upgrade: Voyage, Gemini embeddings |
| Vector search | **MongoDB Atlas M0 (free)** `$vectorSearch`; in-memory cosine fallback for local dev | Same database as tenant data, filter by `company` | M0 is 512 MB shared; enough for a pilot. Upgrade: Atlas M10 |
| Queue | **BullMQ** + Redis | Delays, retries, dedupe by `jobId`, rate limits | – |
| Redis | **Redis in Docker** locally (or Memurai on Windows); in prod, Redis on the same free VM | Free and unlimited | Don't run BullMQ on Upstash free: its polling uses up 500K commands/month in days. Upstash free is fine for counters only |
| Shared realtime | `@socket.io/redis-streams-adapter` | Rooms work across API instances | – |
| Validation | **Zod** | Tool inputs, API bodies, structured LLM output | – |
| File storage | **Cloudflare R2 free tier** (S3-compatible, `@aws-sdk/client-s3`) or local disk on the VM | Move base64 out of Mongo; knowledge uploads | Check R2's current free quota |
| Document parsing | `unpdf` / `pdf-parse`, `mammoth` (.docx), plain text as-is | Company FAQ and policy uploads | – |
| Text splitting | Small in-house chunker (heading-aware, ~300–500 tokens, 10–15% overlap) | Few dependencies | – |

## Part C. Reliability, security, operations (free)

| Need | Free choice |
|---|---|
| Structured logs | `pino` + `pino-http`, request ID on every line |
| Tracing | **OpenTelemetry** (`@opentelemetry/sdk-node`, auto-instrument http, express, mongodb, ioredis) → **Jaeger** in one Docker container. LLM calls as OTel GenAI spans (model, tokens, latency, tool calls) |
| LLM observability (optional) | **Langfuse** self-hosted or its free Hobby cloud plan. Self-hosting needs Postgres + ClickHouse, so start with Jaeger |
| Errors | **Sentry free Developer plan** or self-hosted **GlitchTip** |
| Dashboards and alerts | **Grafana OSS** on the VM, or a cron health check that emails on failure spikes |
| Rate limiting | `rate-limiter-flexible` with Redis (replaces the in-memory buckets in `app.js`) |
| Security headers | `helmet` with a CSP |
| Markdown from AI | `react-markdown` + `rehype-sanitize` (never render model HTML raw) |
| Dependency and secret scanning | `npm audit`, **Dependabot**, **gitleaks** in CI; **OWASP ZAP** baseline scan. CodeQL only if the repo is public |
| Queue UI | `@bull-board/express` under `/api/admin/queues` (Super Admin only) |
| CI | **GitHub Actions** (free on public repos; 2,000 min/month private): lint, `npm test`, build, eval smoke suite on a mock LLM for PRs touching `server/src/ai/` |
| E2E tests | Playwright |
| Load tests | **k6** or `autocannon` against a mock LLM |
| Feature flags | `Company.aiSettings` + `AI_ENABLED` env kill switch |

## Part D. Frontend additions

| Need | Choice |
|---|---|
| Streaming AI text | Socket.IO `ai:delta` events, no new library |
| AI settings forms | Existing UI kit, `client/src/components/ui/index.jsx` |
| Charts | Existing `BarChart.jsx` |
| Urdu and Roman Urdu UI | `i18next` + `react-i18next`, `dir="rtl"` for Urdu, Noto Nastaliq Urdu font self-hosted |

## Part E. Hosting (free)

| Piece | Free choice | Catch |
|---|---|---|
| API + worker + Redis + Jaeger | **Oracle Cloud Always Free** ARM VM running Docker Compose | Sign-up asks for a card for verification. Check current Always Free terms first |
| Client + admin | **Vercel** or **Cloudflare Pages** free, `VITE_API_URL` pointing at the VM | – |
| Database | **MongoDB Atlas M0** | 512 MB |
| HTTPS for the VM | Caddy (automatic Let's Encrypt) or **Cloudflare Tunnel** | – |
| Email | Resend free tier or Brevo free (300/day) | – |
| WhatsApp channel | **Meta WhatsApp Cloud API** directly (no Twilio); free test number for up to 5 recipients | Meta changed service-message pricing in Aug and Oct 2026; check before going live. Telegram Bot API is a fully free fallback |
| Payments for the platform | Invoices as PDFs with `pdfkit`, payment recorded manually (bank, JazzCash, Easypaisa); Stripe in test mode | Live card charging and JazzCash/Easypaisa merchant APIs cost money or need a merchant account |

Render or Koyeb free tiers are not enough: they sleep or have no background workers, which breaks the queue.

## Part F. Machine learning (Phase 6, only with data)

| Need | Free choice |
|---|---|
| ETA, ranking, forecasting | Python FastAPI service with scikit-learn / LightGBM, on the same VM |
| Analytics data | Nightly export from Mongo to Parquet files or a self-hosted ClickHouse |
| Serving | FastAPI container next to the worker, HTTP with timeout and fallback to `dispatchEngine` |

## Part G. Environment variables to introduce

```text
AI_ENABLED=false                   # global kill switch, off by default
AI_PROVIDER=groq                   # groq | gemini | fake
GROQ_API_KEY=                      # server only
GEMINI_API_KEY=                    # optional fallback
AI_CHAT_MODEL=                     # e.g. a current Groq model id
AI_COPILOT_MODEL=
EMBEDDING_MODEL=Xenova/multilingual-e5-small
REDIS_URL=redis://localhost:6379
AI_REPLY_GRACE_SECONDS=90
AI_MAX_TOOL_STEPS=6
AI_DEFAULT_MONTHLY_MESSAGE_QUOTA=500
S3_BUCKET= / S3_ENDPOINT= / S3_ACCESS_KEY_ID= / S3_SECRET_ACCESS_KEY=
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
SENTRY_DSN=
WHATSAPP_TOKEN= / WHATSAPP_PHONE_NUMBER_ID= / WHATSAPP_VERIFY_TOKEN=
```

Local dev: `docker compose up redis jaeger`, and `scripts/dev.js` also starts `server/src/workers/aiWorker.js`.

## Part H. What not to add

- **LangChain / LlamaIndex as the core.** The agent is a small, controlled tool loop; our own ~300 lines are easier to secure and debug.
- **A separate vector database.** Atlas Vector Search is enough.
- **Ollama or any self-hosted LLM** (owner's decision, 2026-12-06). Use Groq's free tier, Gemini free as fallback, and the fake provider for tests.
- **Training a model from scratch.** See [MODEL_STRATEGY.md](MODEL_STRATEGY.md).
- **Anything with a monthly bill** until the pilot shows the cost is worth it.
