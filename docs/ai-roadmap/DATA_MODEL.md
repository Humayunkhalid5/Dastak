# Data model changes for AI

New collections use an `Ai` prefix so they're easy to find, export and purge. Every tenant collection has `company` indexed. Follow the existing model export pattern (`mongoose.models.X || mongoose.model(...)`).

## 1. Changes to existing models

### `ChatMessage` (`server/src/models/ChatMessage.js`)

```js
senderRole: { type: String, enum: ['customer', 'company', 'ai', 'system'], required: true },
aiMeta: {
  model: String,
  promptVersion: String,
  confidence: { type: String, enum: ['high', 'medium', 'low'] },
  toolCalls: [{ name: String, ok: Boolean, ms: Number }],
  sources: [{ type: { type: String }, id: String, title: String }],
  guardrail: { passed: Boolean, flags: [String] },
  usage: { type: mongoose.Schema.Types.ObjectId, ref: 'AiUsage' },
  latencyMs: Number,
},
feedback: { rating: { type: String, enum: ['up', 'down'] }, reason: String, by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, at: Date },
```

Follow-up changes:
- `chatController.getConversations` and `getChatMessages`: unread logic must treat `ai` and `system` as **company side**. Replace `senderRole: { $ne: req.user.role }` with an explicit list: for a customer, unread = `senderRole ∈ ['company','ai','system']`; for a company, unread = `senderRole = 'customer'`.
- Strip `aiMeta` and `feedback` from messages returned to customers.
- Add index `{ company: 1, senderRole: 1, createdAt: -1 }` for AI analytics.

### `Company` (`server/src/models/Company.js`)

```js
aiSettings: {
  enabled: { type: Boolean, default: false },
  mode: { type: String, enum: ['off', 'when_unavailable', 'after_hours', 'ai_first'], default: 'when_unavailable' },
  graceSeconds: { type: Number, default: 90, min: 10, max: 600 },
  takeoverMinutes: { type: Number, default: 30, min: 5, max: 1440 },
  maxAiTurnsPerDay: { type: Number, default: 8 },
  manualStatus: { type: String, enum: ['auto', 'online', 'busy', 'away'], default: 'auto' },
  timezone: { type: String, default: 'Asia/Karachi' },
  businessHours: [{ day: { type: Number, min: 0, max: 6 }, open: String, close: String, closed: Boolean }],
  holidays: [{ date: String, label: String }],
  tone: { type: String, enum: ['friendly', 'formal'], default: 'friendly' },
  languages: { type: [String], default: ['en', 'ur', 'roman-ur'] },
  greeting: { type: String, maxlength: 300, default: '' },
  signature: { type: String, maxlength: 120, default: '' },
  awayMessage: { type: String, maxlength: 500, default: '' },
  permissions: {
    sharePrices: { type: Boolean, default: true },
    shareStock: { type: Boolean, default: true },
    stockAsBands: { type: Boolean, default: true },
    shareBookingStatus: { type: Boolean, default: true },
    createBookingDrafts: { type: Boolean, default: false },
  },
  handoffTopics: { type: [String], default: ['refund', 'complaint'] },
  answerWhilePending: { type: Boolean, default: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
},
```

Keep `aiSettings` out of public company responses (`select` or explicit projection in `companyController`).

### `Notification`

Add `'ai'` to the `type` enum for handoff and quota alerts.

### `User` (Phase 5, team accounts)

`companyRole: { type: String, enum: ['owner', 'manager', 'agent'], default: 'owner' }` so several staff can answer chats; presence and assignment then work per agent.

## 2. New collections

### `AiConversationState`

```js
{
  company: ObjectId (ref Company, index),
  booking: ObjectId (ref Booking, unique),
  customer: ObjectId (ref User, index),
  mode: { enum: ['idle', 'ai', 'human', 'handoff_pending', 'paused'], default: 'idle' },
  lastCustomerMessageAt: Date,
  lastHumanMessageAt: Date,
  lastAiMessageAt: Date,
  humanActiveUntil: Date,
  aiTurnsToday: Number, aiTurnsResetAt: Date,
  handoff: { reason: String, summary: String, urgency: { enum: ['low','normal','high'] }, at: Date, resolvedAt: Date, resolvedBy: ObjectId },
  pausedBy: ObjectId, pausedAt: Date,
  summary: { text: String, updatedAt: Date },        // rolling conversation summary (Phase 4)
  language: String,                                   // detected: en | ur | roman-ur
}
indexes: { company: 1, mode: 1, updatedAt: -1 }
```

### `AiKnowledgeItem` (what the company manages)

```js
{
  company: ObjectId | null (index),     // null + scope 'platform' for Dastak help content
  scope: { enum: ['company', 'platform'], default: 'company' },
  type: { enum: ['faq', 'policy', 'file', 'note'] },
  title: String,
  question: String, answer: String,      // faq
  body: String,                          // policy / note
  file: { key: String, name: String, mimeType: String, size: Number },   // object storage, not base64
  origin: { enum: ['manual', 'correction', 'suggested'], default: 'manual' },
  status: { enum: ['pending', 'processing', 'ready', 'failed'], default: 'pending' },
  error: String,
  chunkCount: Number,
  syncedAt: Date,
  createdBy: ObjectId, updatedBy: ObjectId,
}
```

### `AiKnowledgeChunk` (what retrieval searches)

```js
{
  company: ObjectId | null (index), scope: String,
  sourceType: { enum: ['company', 'service', 'faq', 'policy', 'file', 'note', 'platform'] },
  sourceId: ObjectId, sourceTitle: String,
  text: String,                         // ≤ ~2,000 chars
  embedding: [Number],                  // omitted if Atlas automated embedding is used
  embeddingModel: String,
  hash: String, version: Number, lang: String,
  syncedAt: Date,
}
indexes: { company: 1, sourceType: 1, sourceId: 1 }, text index on `text`, Atlas Vector Search index (see RAG doc)
```

### `AiUsage` (metering and cost)

```js
{
  company: ObjectId (index), booking: ObjectId, user: ObjectId,
  feature: { enum: ['chat_reply', 'copilot', 'suggest_reply', 'summary', 'review_reply', 'ingest_embed', 'eval', 'other'] },
  provider: String, model: String,
  inputTokens: Number, outputTokens: Number, cacheReadTokens: Number, cacheWriteTokens: Number,
  embeddingTokens: Number,
  costUsd: Number,                       // computed from a price table in ai/config.js
  latencyMs: Number, toolSteps: Number,
  outcome: { enum: ['sent', 'handoff', 'blocked', 'error', 'dropped'] },
  traceId: String, requestId: String,
  createdAt: Date (index, TTL optional after aggregation),
}
indexes: { company: 1, createdAt: -1 }, { feature: 1, createdAt: -1 }
```

Monthly rollup collection `AiUsageMonthly { company, month: 'YYYY-MM', messages, tokens, costUsd }` for quotas and billing.

### `AiKnowledgeGap`

`{ company, question, normalized, count, examples: [ChatMessage ids], lastAskedAt, status: 'open'|'answered'|'ignored', answeredBy: AiKnowledgeItem id }`

### `AiEvalRun` (Super Admin / CI)

`{ suite, model, promptVersion, startedAt, finishedAt, scores: { category: score }, cases: Number, passed: Number, costUsd, commit }`

### `AiSafetyEvent`

`{ company, booking, message, type: 'injection'|'abuse'|'pii'|'guardrail_block'|'leak_attempt', severity, details, reviewedBy, reviewedAt }` – feeds the admin safety queue.

## 3. Retention and privacy

| Data | Default retention |
|---|---|
| Chat messages (incl. AI) | As today (life of account) unless a retention policy is set |
| `AiUsage` raw rows | 13 months, then only monthly rollups |
| LLM observability traces (prompt + completion text) | 30 days, PII-masked |
| `AiSafetyEvent` | 12 months |
| Knowledge chunks | Deleted with their source and when a company is deleted |

Company deletion must cascade to all `Ai*` collections and object-storage files.
