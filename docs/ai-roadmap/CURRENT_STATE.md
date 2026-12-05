# Dastak today: what the codebase actually does

This is a factual snapshot of the repository (December 2026) so a coding agent does not have to rediscover it. File paths are relative to the `FleetOS/` root.

## 1. Product in one paragraph

Dastak is a multi-tenant MERN SaaS marketplace for local businesses in Pakistan (plumbers, auto workshops, shops, gaming/electronics stores, restaurants, salons, clinics, tutors, couriers, event studios, professional services, IT, energy). Customers discover approved businesses, book services or order products, chat with the business, track jobs live on a map, pay (cash/invoice; card scaffolded through Stripe) and review. Businesses get a workspace (requests, dispatch, staff, services, inventory, customers, chat, reviews, analytics, settings, copilot). A Super Admin approves businesses and oversees the platform from a separate console.

## 2. Runtime surfaces

| Surface | Folder | Port | Notes |
|---|---|---|---|
| Public site + customer portal + company workspace | `client/` | 5173 | One React app, role-separated routes (`/company/...` for company) |
| Super Admin console | `admin/` | 5174 | Separate React app, separate cookie `dastak_admin_session` |
| REST API + Socket.IO | `server/` | 5000 | `server/src/server.js` (long-running) |
| Serverless API (production) | `server/api/index.js` | – | Vercel function. **Socket.IO does not work here** (comment in the file says so) |

## 3. Tech stack

- **Server:** Node 20+, Express 4.21, Mongoose 8.8, Socket.IO 4.8, jsonwebtoken, bcryptjs, dotenv. CommonJS. No Redis, no queue, no LLM SDK.
- **Client:** React 19, Vite 8, Tailwind 3, React Router 7, socket.io-client (lazy-loaded after sign-in), Leaflet maps, Three.js hero scene, self-hosted Inter/JetBrains Mono, Material Symbols subset font.
- **Admin:** React 19 + Vite (borrows the client's Vite binary).
- **Database:** MongoDB (local Community Server in dev, Atlas in prod). Files (logos, avatars, licences) are stored as base64 strings inside documents.
- **Email:** Resend over `fetch` (`server/src/utils/mailer.js`), preview-logged when no key.
- **Auth:** JWT in `Authorization: Bearer` (per-role token in `localStorage`) or HttpOnly cookie; `sessionVersion` for invalidation; Google + LinkedIn OAuth.
- **Deploy:** Vercel (`vercel.json`, `client/vercel.json`, `server/vercel.json`).

## 4. Roles and permissions

| Role (`User.role`) | Who | Scope |
|---|---|---|
| `customer` | End user taking a service | Own bookings, chats, payments, reviews |
| `company` | Business owner (one user per company today; linked by `User.company`) | Own company only; operational APIs need `Company.approvalStatus = 'approved'` |
| `super-admin` | Platform operator | Everything, via `/api/admin` with separate session; mutations audited |

Technicians/staff are **records** (`Technician`), not login accounts. There is no staff role, no multi-user company team, and no "agent on duty" concept yet.

## 5. Data model (Mongoose, `server/src/models/`)

| Model | Key fields | Notes for AI work |
|---|---|---|
| `User` | name, email, role, company, phone, address, city, status, sessionVersion | Customer PII lives here |
| `Company` | name, slug, description (≤1200), businessCategory, fulfillmentOptions, deliveryFee, city, areas, location, rating, approvalStatus, clientListed, locationCoordinates | Main source of "about us" knowledge. **No business hours, no FAQ, no policies, no AI settings yet** |
| `Service` | company, name, category, price, durationMinutes, status, kind (`service`/`product`), unit, description (≤800) | The catalogue; prices for the agent |
| `Inventory` | company, sku, name, category, quantity, reorderLevel, unitCost, unitPrice, unit, warehouse | Stock answers. `unitCost` is internal and must stay private |
| `Technician` | company, name, role, skills, rating, status, workloadCapacity, currentLocation | Used by dispatch engine |
| `Booking` | reference, customer, company, serviceSnapshot, technician, status, statusHistory, fulfillment, pricing, scheduledAt, location, paymentStatus, notes, tracking | Every chat hangs off a booking |
| `ChatMessage` | booking, company, customer, sender, `senderRole` enum `['customer','company']`, text (≤2000), readAt | Needs `'ai'` and `'system'` roles for the agent |
| `Review` | customer, company, booking, rating, comment, reply | Sentiment / reply drafting source |
| `Payment`, `Invoice` | amounts, method, status | Billing |
| `Notification` | recipientUser/recipientCompany, title, message, type, read | Reuse for handoff alerts |
| `SupportRequest` | platform support tickets | Candidate for AI triage |
| `AuditEvent` | actor, action, target, reason, metadata | Reuse for AI setting changes |
| `Customer` | per-company CRM record | |
| `City` | 246 Pakistani cities | |

Booking lifecycle: `Pending → Assigned → En Route → Arrived → In Progress → Completed → Paid` (+ `Cancelled`); each fulfillment type (`onsite`, `delivery`, `pickup`, `instore`, `remote`) walks a subset with its own labels (`server/src/config/fulfillment.js`).

Business categories and per-category labels/modules/starter catalogues: `server/src/config/companyWorkspace.js` (14 categories).

## 6. REST API (all under `/api`)

Auth (`/auth/login|register|logout|me|profile|change-password|oauth/...|booking-draft`), companies (`/companies`, `/companies/:id`, `/business-categories`, `/cities`, `/company/dashboard`, `/company/settings`), bookings (`/bookings`, `/bookings/:id`, `/bookings/:id/assign`, `/bookings/:id/recommendations`, `/bookings/:id/tracking`), chat (see below), services, technicians, inventory, customers, reviews, payments (`/bookings/:bookingId/payment`, `/payments/checkout/:bookingId`, Stripe webhook), invoices, notifications, support, copilot (`/copilot/query`, `/copilot/action`), admin (`/admin/...`).

Cross-cutting in `server/src/app.js`: request IDs, security headers, CORS allow-list, in-memory rate limiter (global 300/min in prod; stricter for sign-in, register, support), JSON compression, central error handler.

## 7. Chat and Socket.IO: exactly how it works now

**Server (`server/src/socket.js`)**
- Socket auth: JWT from `handshake.auth.token` or `dastak_session` cookie; user must be active with matching `sessionVersion`.
- On connect the socket joins: `company:<companyId>` (company users), `customer:<userId>` + `marketplace` (customers), `super-admins`.
- Client → server events: `join-booking` (access-checked, replies `tracking:snapshot`), `leave-booking`.
- Server → client events: `chat:message`, `booking:created`, `booking:updated`, `tracking:update`, `tracking:snapshot`, `notification:new`, `marketplace:updated`, `workspace:updated`, `platform:updated`, `booking:error`.

**Chat flow (`server/src/controllers/chatController.js`)**
1. Customer opens a company and clicks message → `POST /api/chats/company/:companyId/start` creates (or reuses) a pseudo-booking with `serviceSnapshot.name = 'General company inquiry'`, reference `FOS-CHAT-...`.
2. Messages are **sent over REST**: `POST /api/chats/:bookingId/messages` → `ChatMessage.create` → emit `chat:message` to `booking:<id>`, `company:<id>`, `customer:<id>`.
3. `GET /api/chats/conversations` lists bookings with last message and unread count (unread = messages where `senderRole != my role` and `readAt = null`).
4. `GET /api/chats/:bookingId/messages` marks the other side's messages read and returns the thread.

**Client** – `client/src/components/common/ChatWorkspace.jsx` (shared two-pane UI for both roles), `client/src/context/RealtimeContext.jsx` (one socket per session), `client/src/hooks/useLiveQuery.js` / `useRealtime.js`.

Implications for the AI agent:
- There is a single natural hook point: right after the message is saved in `sendChatMessage`.
- There is **no presence tracking** (we don't know if the company is online), no business hours, no typing indicator, no "away" status.
- Adding `senderRole: 'ai'` changes unread logic: AI messages must count as "company side" for unread purposes.

## 8. Existing "AI"

- **Operations Copilot** (`server/src/controllers/copilotController.js`, UI `client/src/components/company/CopilotDrawer.jsx`): keyword matching (`includes('overloaded')`, `includes('revenue')`…) over live data, plus a confirm-to-assign action. **No language model.** It is a good UX shell to upgrade to real LLM tool use.
- **Smart Dispatch** (`server/src/services/dispatchEngine.js`): deterministic weighted score (skill 35%, distance 25%, workload 20%, rating 10%, experience 10%) with an explanation string. Good baseline for a later learned ranking model.

## 9. Gaps that matter for "industrial grade"

1. Realtime is impossible on the Vercel serverless deployment; a long-running host is needed for Socket.IO and AI workers.
2. Rate limiting, socket rooms and (future) presence live in one process's memory → need Redis before horizontal scaling.
3. No background job queue (emails, notifications, AI replies all need one).
4. Files stored as base64 in MongoDB (bloats payloads; also blocks document upload for a knowledge base) → object storage.
5. List endpoints are not paginated.
6. No staff/team accounts or roles inside a company (who is "on duty" to answer chat?).
7. No observability stack (no structured logs, tracing, error monitoring), no CI.
8. No billing/plan enforcement for the platform itself (needed to charge for AI usage).
9. No Urdu / Roman Urdu support, which most customers will write in.
10. Legal: no privacy policy / terms / data retention, which AI processing of chats makes more urgent.
