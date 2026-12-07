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

## Status (2026-12-07): all ten items built (Node, no Python service)

Everything runs inside the existing Node server for free; a separate Python service is only worth it later for heavier models.

| Item | State |
|---|---|
| Labels | `Booking.outcome` is filled automatically on every status change: ETA given, learned ETA (shadow), distance, dispatched / en route / arrived / started / completed times, actual travel and job minutes, whether Smart Dispatch's pick was used, no-show flag and no-show risk at booking time. |
| Export | `npm run export:analytics -- --days 90` writes NDJSON with names, contacts, addresses and free text removed, IDs salted-hashed, coordinates rounded (`server/exports/`, git-ignored). |
| 6.1 ETA | `server/src/ml/eta.js`: least-squares line + rush-hour factor + per-city factor, shrunk toward `distance * 3.5 + 5`. |
| 6.2 Duration | `server/src/ml/duration.js`: per-service median per company, per-technician speed factor, shrunk toward `Service.durationMinutes`. |
| 6.4 Demand | Weighted same-weekday average of the last 4 weeks, summer uplift for cooling services. |
| 6.5 Reorder | From materials used on jobs, lead time and reorder level: quantity, order-by date, cost. |
| 6.6 No-show risk | Rule-based score (first booking, cancel history, lead time, late slot, large cash job). Stored at booking time so a learned model can be evaluated later. |
| 6.8 Review themes | Keyword rules in English and Roman Urdu; optional LLM batch tagging (`/api/insights?themes=ai`). |
| Process | `npm run ml:train` / nightly at 03:00 PKT: time-split offline report (MAE vs heuristic); a model is activated only if it beats the heuristic and has `ML_MIN_SAMPLES` jobs. `ML_MODE=shadow` (default) stores predictions without showing them; switch to `live` after reviewing shadow results. |
| UI | Company Analytics > Forecast and suggestions; Copilot tool `get_forecast`. |
| 6.3 Learned dispatch | `server/src/ml/dispatchRank.js`: logistic regression on the five Smart Dispatch sub-scores, starting from the hand-tuned weights. Each assignment stores the sub-scores in `Booking.outcome.dispatchFeatures`; a job counts as good when it finished, was not rated 2 stars or lower, the travel was not much slower than the ETA, and it was not cancelled after assignment. Report is AUC (heuristic vs model). With `ML_MODE=live` and an active model, `rankTechniciansForBooking` sorts by the learned score; otherwise by the current weighted score. |
| 6.7 Trust & quality | `server/src/ml/trustSignals.js` rules: review bursts, copied review text, reviews from brand-new accounts, reviews on unfinished jobs, owners reviewing themselves, review sprees, businesses sharing a phone or registration number (one flag per group, on the newest listing), businesses with many cancellations, customers who often cancel, copy-pasted chat messages and requests to pay outside Dastak. Admin page **Trust & quality** (`GET /api/admin/trust`, `POST /api/admin/trust/decide`): dismiss, mark handled, or hide a review; every decision is audited. Nothing is removed automatically. |
| 6.9 Pricing hints | `server/src/ml/pricing.js`: each price vs the 25th–75th percentile of similar services from approved businesses in the same city (falls back to all of Pakistan when the city has fewer than 3), plus the demand trend. Advice only, never applied. Shown on Company Analytics and in Copilot `get_forecast`. |
| 6.10 Recommendations | `server/src/ml/recommend.js`, `GET /api/recommendations` (customers only): "due again" from the customer's own finished jobs (AC 180 days, cleaning 45, pest 90 and so on), seasonal (cooling Apr–Jul, heating Oct–Jan), "customers who booked X also booked Y", then popular or well-rated in the city. Only services still offered are suggested. Shown as **For you** on the customer Explore page. |
| Machine learning data | Learned models for 6.1–6.3 switch on only with `ML_MIN_SAMPLES` (200) finished jobs that beat the heuristic. The local database has 0 labelled jobs, so all three use the heuristic until real jobs come in. |

Tests: `server/test/phase6.test.js` (11 tests, including a synthetic-data check that the learned ETA beats the heuristic) and `server/test/phase6b.test.js` (7 tests: dispatch labels, learned ranking beats the heuristic on synthetic data, trust rules, pricing positions, recommendation order, and an end-to-end MongoDB run of all four features with role checks).

