# Dastak architecture: current and target (with AI)

## 1. Current architecture

```text
 Browser (client :5173)        Browser (admin :5174)
   React SPA + socket.io-client     React SPA
        │  REST /api  + WS /socket.io      │ REST /api/admin
        ▼                                  ▼
 ┌───────────────────────────────────────────────┐
 │ server (Node, Express 4, Socket.IO 4)          │
 │  routes → controllers → Mongoose models        │
 │  in-memory rate limiter, JWT auth, CORS        │
 │  socket.js rooms: company:, customer:,         │
 │  booking:, marketplace, super-admins           │
 │  copilotController (keyword rules)             │
 │  dispatchEngine (weighted score)               │
 └───────────────────────┬───────────────────────┘
                         ▼
                  MongoDB (local / Atlas)
                  + base64 files inside documents
```

Single process, single database, no cache, no queue. Production on Vercel runs the Express app as a serverless function without Socket.IO.

## 2. Target architecture

```text
                    Browsers (client, admin)  ── later: WhatsApp / mobile app
                         │ REST            │ WebSocket
                         ▼                 ▼
        ┌──────────────────────────────────────────────┐
        │ API service (Express)  + Realtime gateway     │  ← long-running containers (N replicas)
        │  - existing routes                            │
        │  - /api/ai/* routes (settings, knowledge,     │
        │    handoff, suggestions, feedback)            │
        │  - Socket.IO with Redis Streams adapter       │
        │  - presence tracker (Redis)                   │
        └──────┬───────────────┬───────────────┬───────┘
               │enqueue        │pub/sub        │read/write
               ▼               ▼               ▼
         ┌──────────┐    ┌──────────┐    ┌──────────────────────────┐
         │ BullMQ   │◄──►│  Redis   │    │ MongoDB Atlas            │
         │ queues   │    │ (cache,  │    │  existing collections    │
         └────┬─────┘    │ presence,│    │  + ai_* collections      │
              │          │ limits)  │    │  + Vector Search index   │
              ▼          └──────────┘    └──────────▲───────────────┘
        ┌───────────────────────────────────────┐   │
        │ AI worker service (Node)              │───┘
        │  - chat auto-reply orchestrator       │
        │  - tool executor (tenant-scoped)      │
        │  - retriever (vector + keyword)       │
        │  - ingestion pipeline (chunk/embed)   │
        │  - guardrails (input/output checks)   │
        │  - usage + cost ledger                │
        └──────┬───────────────┬────────────────┘
               ▼               ▼
        LLM provider      Embedding provider        Object storage (S3/R2/Cloudinary)
        (Groq free;       (local e5 model via        for logos, licences, knowledge files
         Gemini            Transformers.js,           (R2 free tier or VM disk)
         fallback)         free)

  Cross-cutting: OpenTelemetry traces → backend (Grafana/Honeycomb/Datadog), Sentry errors,
  eval runner in CI, feature flags, audit log, per-company quotas.
```

### Why these pieces

| Piece | Reason |
|---|---|
| Long-running host (Render, Railway, Fly.io, AWS ECS/App Runner, DigitalOcean App Platform) | Socket.IO and queue workers need persistent processes; Vercel functions cannot hold WebSockets. The static `client/` and `admin/` builds can stay on Vercel. |
| Redis | Shared state across replicas: Socket.IO adapter, presence, rate limits, BullMQ, short-lived caches |
| BullMQ | Delayed jobs ("reply in 90 s if no human answered"), retries, concurrency limits per company, dead-letter queue |
| Separate AI worker | LLM calls take seconds; isolating them protects API latency and lets you scale AI independently |
| MongoDB Atlas Vector Search | Keeps vectors next to tenant data, filterable by `companyId`; no second database to operate |
| Provider abstraction | Swap/route models without touching business logic; enables mocks in tests |

## 3. Server module layout to add

```text
server/src/
  ai/
    config.js                 // env + feature flags + defaults (model ids, limits)
    llm/
      index.js                // provider interface: generate({system, messages, tools, ...})
      groqProvider.js         // Groq free tier (OpenAI-compatible HTTP)
      geminiProvider.js       // fallback
      fakeProvider.js         // scripted responses for tests
    embeddings/
      index.js                // embed(texts, {inputType}) interface
      localE5Provider.js      // multilingual-e5-small via Transformers.js
    chatAgent/
      availability.js         // is a human available? (presence + hours + manual status)
      handoff.js              // conversation state machine (pure functions)
      orchestrator.js         // builds context, runs tool loop, saves + emits reply
      prompt.js               // system prompt builder (company profile, labels, policies)
      tools/                  // one file per tool, each with JSON schema + handler(ctx, input)
        getCompanyProfile.js
        searchCatalogue.js
        checkStock.js
        getBookingStatus.js
        getBusinessHours.js
        searchKnowledge.js
        requestHuman.js
        createBookingDraft.js
    copilot/                  // LLM upgrade of copilotController (company-side)
    rag/
      ingest.js               // source → chunks → embeddings → ai_knowledge_chunks
      chunker.js
      retriever.js            // vector + keyword hybrid, always filtered by company
      syncers/                // keep chunks in sync when Service/Company/FAQ change
    guardrails/
      inputChecks.js          // injection heuristics, abuse, PII detection
      outputChecks.js         // price/number verification, forbidden claims, redaction
    usage/
      ledger.js               // AiUsage writes, cost calc, quota checks
    evals/                    // datasets + runner (not part of npm test)
  queues/
    index.js                  // BullMQ connections
    aiReplyQueue.js
    ingestionQueue.js
  workers/
    aiWorker.js               // entry point: `node src/workers/aiWorker.js`
  realtime/
    presence.js               // online company users per company (Redis sets with TTL)
```

## 4. Key runtime flows

### 4.1 Customer message → AI auto-reply

```text
Customer ──POST /api/chats/:bookingId/messages──► API
API: save ChatMessage(senderRole=customer) → emit chat:message (unchanged)
API: aiReplyQueue.add({bookingId, messageId}, {delay: graceSeconds, jobId: `reply:${bookingId}`})
                                    … grace period (e.g. 60–120 s) …
Worker: load ConversationState + latest messages
   ├─ human replied after this message?  → drop job
   ├─ AI disabled / paused / quota exceeded? → maybe send one "away" notice, drop
   ├─ availability says human online and mode = "when_unavailable"? → drop
   └─ else run agent:
        guardrails.input → build prompt (company profile + policies)
        → LLM with tools (searchCatalogue, getBookingStatus, searchKnowledge, requestHuman …)
        → tool loop (max N steps, each tool scoped to booking.company)
        → guardrails.output (verify prices/claims, redact)
        → save ChatMessage(senderRole=ai, aiMeta) → emit chat:message + ai:status
        → AiUsage record, trace spans
        → if requestHuman or low confidence → state=handoff_pending, Notification to company
```

Using `jobId: reply:<bookingId>` debounces bursts: three quick customer messages produce one AI reply that reads all three.

### 4.2 Human takes over

Company user sends a message → controller sets `ConversationState.mode = 'human'`, `humanActiveUntil = now + takeoverWindow` and removes any pending AI job for that booking. AI resumes only after the window passes with no human activity (configurable) or when staff click "Let AI continue".

### 4.3 Knowledge sync

`Service`, `Company`, `KnowledgeDocument` writes enqueue `ingestionQueue` jobs → chunk → embed → upsert `ai_knowledge_chunks` with `companyId`, `sourceType`, `sourceId`, `version`. Deleting a source deletes its chunks.

## 5. Deployment topology (recommended)

| Component | Where | Scale |
|---|---|---|
| `client/` and `admin/` static builds | Vercel (unchanged) | CDN |
| API + Socket.IO | Container host, 2+ instances behind a load balancer with WebSocket support | Horizontal |
| AI worker | Same host, separate service, 1+ instances | By queue depth |
| MongoDB | Atlas (M10+ for Vector Search in production; vector search also works on the free/flex tiers for development) | Vertical + sharding later |
| Redis | Managed (Upstash, Redis Cloud, ElastiCache) | Single primary + replica |
| Object storage | Cloudflare R2 / S3 / Cloudinary | – |

Set `VITE_API_URL` in the client to the API host so REST and WebSocket go to the long-running service.

## 6. Multi-tenancy model

- Shared database, shared collections, `company` field on every tenant document (current approach, keep it).
- Every AI collection also carries `company` and every query filters by it; vector search uses a `filter` on `company` inside the `$vectorSearch` stage.
- Per-company limits: AI messages/day, tokens/month, knowledge documents, concurrent jobs (BullMQ group or rate limiter keyed by company).
- Per-plan feature switches (Free: away message only; Pro: AI replies; Business: AI + knowledge base + WhatsApp).

## 7. Failure modes and fallbacks

| Failure | Behaviour |
|---|---|
| LLM API error / timeout | Retry with backoff (BullMQ attempts: 3). After final failure send the static away message once and notify the company. |
| Model refuses | Use server-side fallback (see `MODEL_STRATEGY.md`); otherwise hand off to human. |
| Redis down | API keeps working (chat still saved and emitted); AI replies pause; log + alert. |
| Vector search unavailable | Retriever falls back to keyword `$text` search over chunks. |
| Quota exceeded | AI switches to away-message-only mode for that company; owner gets a notification. |
| `AI_ENABLED=false` | No jobs enqueued; UI hides AI controls. |
