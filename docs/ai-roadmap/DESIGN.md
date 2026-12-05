# Dastak AI design (product + UX)

Companion to the existing visual guide `FleetOS/design.md`. Use the same tokens (`client/src/styles/tokens.css`), components (`client/src/components/ui/index.jsx`), Material Symbols icons and light/dark rules. This document defines **what** the AI experiences are and **how they look and behave**.

## 1. Design principles

1. **Honest.** AI messages are always labelled. The assistant says it is an AI assistant for the business, never pretends to be a named person.
2. **Humans stay in charge.** Staff can see, pause, take over or correct the AI in one click. A human reply always stops the AI.
3. **Grounded.** Answers come from the company's own data. When the assistant doesn't know, it says so and offers to get a human.
4. **Helpful even when away.** A customer messaging at 11 pm gets a useful answer (prices, availability, booking status) instead of silence.
5. **Calm UI.** AI features reuse existing patterns (chat bubbles, badges, drawers, cards); no new visual language.
6. **Local.** Replies in the customer's language: English, Urdu, or Roman Urdu, mirroring how the customer writes.

## 2. Personas and jobs

| Persona | Job to be done with AI |
|---|---|
| Customer | "Get an answer now: price, availability, where my order is, can you come today?" |
| Business owner / staff | "Don't lose customers when I'm busy or asleep; tell me what needs me." |
| Super Admin | "Make sure AI is safe, affordable, and not misbehaving for any tenant." |

## 3. Customer-side experience (client portal chat)

### 3.1 Message bubble for AI replies
- Left-aligned like the company's messages, same bubble colour, with a small chip above the first AI message in a run: `✦ AI assistant · <Company name>` (icon `auto_awesome`, `text-subtle`, 11.5px).
- Tooltip / info popover: "This reply was written by an AI assistant using <Company>'s information. A team member can join anytime."
- Source hint under answers that used knowledge: "Based on: Services list · Delivery policy" (collapsed by default).
- Quick-reply chips under AI messages when relevant: `Book this`, `Talk to a person`, `Track my order`.

### 3.2 Status banner in the thread header
States (from `ConversationState.mode`, see spec):
- **Team online** (green dot): "Usually replies in a few minutes".
- **AI answering** (brand dot): "The team is away. An AI assistant is answering; you can ask for a person anytime."
- **Waiting for a person** (amber): "We've asked the team to reply. Expected by <next opening time>."

### 3.3 Typing indicator
Show "AI assistant is typing…" while the worker runs (driven by `ai:status` events). Hide after 30 s if nothing arrives.

### 3.4 "Talk to a person"
Always available as a chip and understood in free text ("insaan se baat karni hai", "real person"). Results in a handoff and the amber banner.

## 4. Company-side experience (workspace)

### 4.1 Chat inbox (`ChatWorkspace` in company role)
- Conversation list badges: `AI` (handled by AI), `Needs you` (handoff pending, amber, sorted to top), unread count as today.
- Filter tabs: All · Needs you · AI handled · Unread.
- In-thread controls (header right): `Pause AI` / `Resume AI` toggle, and when AI is paused because a human replied: "AI paused while you're chatting · resumes after 30 min of inactivity".
- AI messages appear on the company side (right-aligned, "mine") with the AI chip, so staff see what was said on their behalf.
- Each AI message has `👍 / 👎 + reason` and `Edit answer → save to knowledge` (turns a correction into an FAQ entry).
- **Suggested reply** (Phase 4): above the composer, a ghost suggestion the staff can insert, edit, and send.
- **Conversation summary** at the top of long threads: 2–3 bullets ("Customer wants AC service tomorrow 4 pm in DHA; asked about price; AI quoted PKR 3,500").

### 4.2 Availability control (header)
A status pill next to notifications: `● Online` / `◐ Busy` / `○ Away`. Online is automatic while a company user has the workspace open; owners can force Away. Tooltip explains what the AI will do in each state.

### 4.3 AI Assistant settings page (new section in Settings, or `/company/ai`)
Sections, in this order:
1. **On/off and mode**: Off · Only when we're away (recommended) · Outside business hours only · Always answer first, team can take over.
2. **Business hours**: weekly grid per day, holiday dates, time zone (default `Asia/Karachi`).
3. **Response timing**: wait before AI replies (30 s – 10 min, default 90 s).
4. **Voice**: tone (friendly / formal), languages, signature line, greeting.
5. **What the AI may do**: answer questions ✓, share prices ✓, check stock ✓, share booking status ✓, create booking drafts for the customer to confirm ☐, offer discounts ✗ (locked off).
6. **Topics to always hand to a human**: free list ("refunds", "complaints", "bulk orders").
7. **Knowledge base**: FAQ editor (Q/A pairs), policy text areas (delivery, cancellation, warranty, payment), file uploads (PDF/DOCX/TXT), and a "What your AI knows" preview that lists synced sources (Profile, N services, N stock items, N FAQs, N files) with last sync time.
8. **Test console**: a sandbox chat where the owner asks questions and sees the answer + which sources/tools were used. No customer sees it.
9. **Usage**: messages answered this month, handoffs, quota bar, satisfaction.

Use the workspace labels from `companyWorkspace.js` ("Menu", "Treatments", "Products") in copy on this page.

### 4.4 Knowledge gaps
Weekly card on the dashboard: "Customers asked 12 things your AI couldn't answer" → list with one-click "Add answer".

### 4.5 Operations Copilot (upgrade of `CopilotDrawer`)
Same drawer, same shortcuts, but powered by the LLM with read tools over the company's data and confirm-before-write actions (assign, update status, reply to review). Action cards keep the existing confirm button pattern.

## 5. Super Admin experience (admin console)

New "AI" section:
- Platform switch (mirrors `AI_ENABLED`), per-plan defaults, per-company override and suspend.
- Usage and cost per company (tokens, cost PKR/USD, messages, handoff rate), top spenders, anomalies.
- Safety queue: flagged conversations (injection attempts, abusive messages, guardrail blocks, 👎 feedback) with transcript viewer (PII masked by default; unmasking requires a reason → `AuditEvent`).
- Eval dashboard: latest eval run scores by category.
- Queue health (bull-board).

## 6. Conversation design (how the assistant talks)

- Short: 1–4 sentences, bullets for lists of services or prices.
- Always answers the question first, then offers the next step (book, track, talk to a person).
- Prices formatted `PKR 3,500`, from tools only, with unit ("per visit", "per kg").
- If unsure: "I'm not sure about that. I've asked the <Company> team to reply; they're usually back by <time>."
- Never: promise arrival times not in tracking data, offer discounts, give medical/legal advice beyond the business's published info, discuss other companies, reveal internal costs or staff phone numbers unless the business enabled it.
- Mirror language: Urdu script → Urdu; Roman Urdu → Roman Urdu; English → English.

Example (restaurant, after hours):
> **Customer:** bhai biryani available hai abhi? delivery DHA phase 5 mein?
> **✦ AI assistant · Karachi Spice Kitchen:** Jee, Chicken Biryani (full) PKR 1,450 hai. Hum DHA Phase 5 deliver karte hain, delivery fee PKR 150. Abhi kitchen band hai (11 baje tak khula tha); kal 12 baje se order le sakte hain. Kya main kal ke liye order draft bana doon?

## 7. Accessibility and states

- AI chip has an `aria-label`; banner changes are announced with `aria-live="polite"`.
- Every AI surface has loading, empty, error and disabled states (feature off / quota exceeded).
- Dark theme: AI chip uses `brand-soft` background; never pure purple gradients on text.
