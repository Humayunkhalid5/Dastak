# Onboarding pilot businesses

A short checklist for bringing your first 3 to 5 real businesses onto Dastak.

## Before the first business joins

- [ ] **Clean database.** Remove the generated demo catalogue: run `npm --prefix server run demo:remove` (a dry run that only counts), then `npm --prefix server run demo:remove -- --yes`. Keep `SEED_CITY_CATALOGUE=false` in `server/.env` so the catalogue isn't created again. The live server (`NODE_ENV=production`) never creates demo data.
- [ ] **Payments ready.** Your Raast QR and account details are in the server settings, the SMS forwarder posts bank alerts to the API, and a Rs. 1 test transfer appears under **Payment checks**.
- [ ] **Commission decided.** In the admin console, open **Business payouts** and then **Commission**. It is 0% until you change it. A change only applies to payments verified after it, so tell the pilot businesses the rate first.
- [ ] **Super Admin password changed** to one that is not in breach lists.

## For each business

1. **They register** at `/company/register` with their own email. Their phone number must be their own: Trust & quality flags businesses that share a phone number.
2. **You approve them** in the admin console under **Registration requests**. Check the name, city, phone and category.
3. **They work through "Get your business ready for customers"** on their dashboard. It ticks itself off as they go and disappears when the required steps are done:
   - Complete the business profile: description, phone, address and logo.
   - Add services and prices.
   - Add staff, for businesses that send staff to jobs.
   - Add a payout account: Easypaisa, JazzCash or bank IBAN. Only the owner can change it.
   - Optional: teach the AI assistant their FAQs and policies.
   - Optional: get the first booking.
4. **Invite their team** from **Team**. Without email set up, the Team page shows a link to share on WhatsApp.
5. **First real booking.** Watch it go through: the customer pays by Raast, the alert is matched, you or the AI verifier approves it, the business is told, and the job is done.

## Paying businesses

- The business sees **Earned**, **Paid to you** and **Still due** live on its **Payouts** page.
- You send its share from your own Easypaisa, JazzCash or bank app, then record it under **Business payouts** with the transaction ID. The business gets a notification straight away.
- Records can't be edited or deleted. If a payout went wrong, use **Reverse** and record it again.
- A simple routine for a pilot is a payout every Friday for everything that is due.

## What to watch during the pilot

- **Payment checks** for alerts that didn't match a booking. These are usually the wrong amount, or a customer who paid after the window closed.
- **Trust & quality** for shared phones, off-platform payment requests and unusual cancellations.
- **AI console** for unanswered questions (knowledge gaps) and the daily AI budget. The Groq free tier is about 50 chat replies a day.
- Prediction models stay in `ML_MODE=shadow` until there are about 200 completed jobs.
