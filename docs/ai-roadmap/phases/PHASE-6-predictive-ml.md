# Phase 6: Predictive intelligence (where model training belongs)

**Goal:** use Dastak's own operational data to predict and optimise. Start only when enough labelled history exists (rough guide: several thousand completed bookings for the target segment).

## Data foundation (do first)

1. Nightly export of bookings, status history, tracking points, assignments, reviews, payments to an analytics store (BigQuery / ClickHouse / Atlas Data Federation), PII removed.
2. Start recording the labels you'll need: actual arrival time vs predicted ETA, actual job duration, whether the recommended technician was chosen, cancellations/no-shows with reason.
3. Python ML service (FastAPI) with versioned models, called by the Node server with a timeout and heuristic fallback.

## Candidate models

| # | Model | Inputs | Output / where used | Baseline to beat |
|---|---|---|---|---|
| 6.1 | ETA prediction | distance, city, time of day, day of week, weather (optional), technician history | `etaMinutes` in tracking and dispatch | `distanceKm * 3.5 + 5` in `dispatchEngine.js` |
| 6.2 | Job duration prediction | service, technician, history | Scheduling, capacity | `Service.durationMinutes` |
| 6.3 | Learned dispatch ranking | features from `scoreTechnician` + outcomes | Ranking in `rankTechniciansForBooking` | Current weighted score |
| 6.4 | Demand forecasting | bookings per service/area/day, holidays (Eid, Ramadan), season (AC in summer) | Staffing and stock suggestions in Copilot and dashboard | Last-4-weeks average |
| 6.5 | Inventory reorder suggestions | forecast + lead time + `reorderLevel` | "Reorder 20 × Copper pipe by Friday" | Static `reorderLevel` |
| 6.6 | Cancellation / no-show risk | booking features | Confirmation reminders, deposit requirement | None |
| 6.7 | Fraud and quality signals | review bursts, account age, IP/device, chat patterns | Admin queue (fake reviews, fake companies) | Manual review |
| 6.8 | Review sentiment and topics (LLM batch, no training) | review text | Analytics: "punctuality" and "price" themes per company | None |
| 6.9 | Dynamic pricing hints (advisory only) | demand forecast, competitor ranges in area | Suggestions to owner, never automatic | None |
| 6.10 | Customer recommendations | booking history, city, category | "Book AC service before summer" nudges, cross-sell | Popular-in-city list |

## Process for each model

1. Write the decision it improves and the metric (e.g. ETA mean absolute error).
2. Offline evaluation against the current heuristic on a time-based split.
3. Shadow mode in production (predict, don't use) for 2 weeks.
4. A/B test; ship only if better; keep the heuristic as fallback.
5. Monitor drift monthly; retrain on schedule.

## Acceptance

- Each shipped model has an offline report, a shadow-mode report, an A/B result and a fallback path.
