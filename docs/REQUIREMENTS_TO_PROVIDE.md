# What you still need to provide (Phases 0–6)

Everything below is free unless it says otherwise. **Never paste keys or passwords in chat.** Put them in `server/.env` (git-ignored), save, and tell Claude "keys added". Claude then restarts the server and runs the checks.

## Status on 2026-12-07

| What | State | Where it goes |
|---|---|---|
| Groq key, Gemini key | **Added** and working | `server/.env` |
| Rotate both keys | **Do this now**: they were pasted in chat. Create new keys (steps 1–2 below), replace them in the file, delete the old ones in each console | `server/.env` |
| npm packages (pdfkit, OpenTelemetry, i18next, Urdu font) | Installed by Claude | `server/`, `client/` |
| Python | Not needed: everything runs in Node | |
| Everything in sections B–G below | Still open | see each item |

**Free-tier limits you will hit (Groq, `openai/gpt-oss-120b`):** about 8,000 tokens a minute and 200,000 tokens a day. One AI chat reply uses 3,000–5,000 tokens, so expect roughly one or two replies a minute and about 50 a day on the main model. When the daily budget is used up, Dastak switches automatically to the free backup model `openai/gpt-oss-20b` (its own daily budget; `AI_BACKUP_MODEL` in `server/.env`, or `none` to turn it off). When both are used up, customers get the away message and your team gets the chat. More traffic needs Groq's paid Developer tier (pay per token, no monthly fee) or more free providers.

## A. To turn AI on (needed first)

### 1. Groq API key (main AI model, free tier)
1. Go to https://console.groq.com and sign in with Google.
2. Open **API Keys**, click **Create API Key**, name it `dastak`, copy it.
3. In `server/.env` add:
   ```
   AI_ENABLED=true
   GROQ_API_KEY=<your key>
   ```
4. Check: `npm --prefix server run eval:chat:live` (uses a few free requests).

### 2. Gemini API key (optional backup for staff tools, free tier)
1. Go to https://aistudio.google.com/apikey and click **Create API key**.
2. In `server/.env`: `GEMINI_API_KEY=<key>` and `AI_FALLBACK_PROVIDER=gemini`.
3. It is never used for customer chats, because Google's free tier may use prompts to improve its products.

## B. Email (team invites, digest, approvals)

### 3. Resend API key (free, about 3,000 emails a month)
1. Sign up at https://resend.com and create an API key.
2. In `server/.env`: `RESEND_API_KEY=<key>`.
3. Until you verify your own domain, mail is sent from `onboarding@resend.dev` and only reaches your own address. To send to anyone, add a domain in Resend and set `EMAIL_FROM=Dastak <no-reply@yourdomain>`.

Without this key, invites still work: the Team page shows the link for you to share on WhatsApp.

## C. Social sign-in (optional)

### 4. Google
1. Go to https://console.cloud.google.com, create a project, open **APIs & Services**, then **OAuth consent screen**, and fill in the basics.
2. Under **Credentials**, choose **Create OAuth client ID**, then **Web application**.
3. Add the redirect URI `http://localhost:5000/api/auth/oauth/google/callback`. Add your live API URL later.
4. In `server/.env`: `GOOGLE_CLIENT_ID=` and `GOOGLE_CLIENT_SECRET=`.

### 5. LinkedIn
1. Go to https://www.linkedin.com/developers, create an app, and add the product **Sign In with LinkedIn using OpenID Connect**.
2. Add the redirect URI `http://localhost:5000/api/auth/oauth/linkedin/callback`.
3. In `server/.env`: `LINKEDIN_CLIENT_ID=` and `LINKEDIN_CLIENT_SECRET=`.

## D. WhatsApp for businesses (Phase 5.9)

### 6. Meta WhatsApp Cloud API
1. Go to https://developers.facebook.com, choose **Create app**, then **Business**, then add the **WhatsApp** product. Meta gives you a free test number.
2. On **WhatsApp > API Setup**, copy the **Phone number ID**. Keep it for step 6.
3. For a token that does not expire: open **Business Settings > System users**, add a system user, then **Generate token** with `whatsapp_business_messaging` and `whatsapp_business_management`.
4. Copy the **App secret** from **App settings > Basic**.
5. Choose any long random string as the verify token.
6. In `server/.env`:
   ```
   WHATSAPP_VERIFY_TOKEN=<your random string>
   WHATSAPP_APP_SECRET=<app secret>
   WHATSAPP_ACCESS_TOKEN=<system user token>
   ```
7. Meta needs a public HTTPS address. On your PC, use the free Cloudflare Tunnel: install `cloudflared` and run `cloudflared tunnel --url http://localhost:5000`. Then, in Meta under **WhatsApp > Configuration > Webhook**, set:
   - URL: `https://<tunnel-address>/api/webhooks/whatsapp`
   - Verify token: the string from step 5.
   Subscribe to **messages**.
8. In the Super Admin console, open **AI console**, then **Plan & WhatsApp** on the business, and paste the Phone number ID.

**Cost warning:** Meta changed its pricing on 1 October 2026. Replies inside the 24-hour window may now be billed per message beyond a free monthly allowance. Check Meta's rate card for Pakistan before a real launch.

## D2. Free Raast booking payments (added 2026-12-08)

Customers pay for each booking up front by Raast transfer to one Dastak account. The code is done; the placeholders below must be replaced with your real details in `server/.env` before any real customer pays.

### 6a. Your Raast QR and account details
1. In your bank app (or JazzCash/Easypaisa merchant app), open **Raast > My QR** and save the QR image.
2. Decode it to text at any QR reader (for example https://zxing.org/w/decode.jspx). The text starts with `000201`.
3. In `server/.env`:
   - `STATIC_RAAST_QR_PAYLOAD=000201...` (the whole decoded text). Until this is set, customers see a test QR and are told to use the details instead.
   - `MERCHANT_RAAST_ID=03xxxxxxxxx` (the mobile number or Raast ID linked to the account)
   - `MERCHANT_IBAN=PKxx....`
   - `MERCHANT_ACCOUNT_TITLE=` (exactly as the bank shows it)

### 6b. Forward bank alerts to Dastak (this is what confirms payments)
1. On the Android phone that gets the bank / wallet SMS, install a free SMS forwarder app (for example "SMS Forwarder" by bogkonstantin, which can send a webhook).
2. Add a rule for the bank's and wallet's sender numbers that sends a POST to `https://<your API address>/api/webhooks/payment-transcript` with the header `X-Webhook-Secret: <PAYMENT_WEBHOOK_SECRET from server/.env>` and the JSON body `{"source":"ANDROID_SMS_FORWARDER","sender":"%from%","rawTranscript":"%text%"}`.
3. On your PC the API is not public; use the same Cloudflare Tunnel as for WhatsApp (item 6, step 7).
4. A new random `PAYMENT_WEBHOOK_SECRET` is already in `server/.env`. Generate a fresh one for the live server.

### 6c. Decisions
- **Paying businesses (built 2026-12-08).** Money arrives in the Dastak account. Each business earns its booking price minus the commission, which is set in the admin console under **Business payouts** (0% until you change it). You send the money from your own Easypaisa, JazzCash or bank app and record it there, and the business sees it live on its **Payouts** page. Each business must add its payout account first. Decide your commission and how often you pay out (weekly is a simple start).
- **Review time.** When a Super Admin is online they get `HUMAN_REVIEW_TIMEOUT_SECONDS` (120) to decide before the AI verifier steps in. `PAYMENT_WINDOW_MINUTES` (30) is how long a customer has to pay.
- **Test account.** `npm --prefix server run seed:exempt` creates the one payment-free account from the `EXEMPT_ACCOUNT_*` lines in `server/.env` (password in `EXEMPT_ACCOUNT_PASSWORD`). Only that account is ever exempt.

## E. Business decisions only you can make

7. **Plan prices.** The placeholders are Free PKR 0, Pro PKR 2,999 and Business PKR 9,999. Each plan also sets AI replies, knowledge items and team seats. Send Claude your numbers; they go in `server/src/config/plans.js` or `PLAN_OVERRIDES`.
8. **Pilot businesses.** 3–5 real businesses to try AI chat and WhatsApp. The prediction models need real completed jobs: a model switches on only after about 200 labelled jobs and only if it beats today's rule. Then decide whether to change `ML_MODE` from `shadow` to `live`.
9. **Super Admin password.** The current admin password appears in public data-breach lists, so new sign-ups would refuse it. Change it before going live (Change password on the admin sign-in page, or `npm run set-admin` in `server/`) to 10+ characters, or a 16+ character passphrase.
10. **Payment details for plan invoices.** Invoices tell businesses to pay by bank transfer, JazzCash or Easypaisa. Put your real payment details in `server/.env` as `BILLING_PAYMENT_INSTRUCTIONS="Bank: ..., Account title: ..., JazzCash: 03xx..."`. They are printed on every invoice PDF.
11. **Urdu translations.** The Urdu screen text in `client/src/i18n/ur.json` and `client/src/i18n/ur-ui.json` (about 1,550 phrases, shared with the admin console) is a first draft. Ask a native speaker to review it. Edit both copies of `ur-ui.json` (client and admin) together.
11a. **More AI replies per day.** Groq's free tier gives each model about 200,000 tokens a day, roughly 50 chat replies. The backup model (`AI_BACKUP_MODEL=openai/gpt-oss-20b`) adds about 50 more. Do not add keys from extra Groq accounts: Groq's terms forbid that. For more, use Groq's paid Developer tier.

## F. Deployment (when you want it live)

The full step-by-step guide is `docs/DEPLOY_FREE.md`, and the pilot checklist is `docs/PILOT_ONBOARDING.md`. Nothing has been signed up for or deployed. These are the accounts to create yourself, all on free tiers:

| Account | What for | Sign up |
|---|---|---|
| MongoDB Atlas | The database (M0, 512 MB) | https://cloud.mongodb.com |
| Oracle Cloud | Always Free VM for the API, worker and Redis (asks for a card to verify you) | https://www.oracle.com/cloud/free |
| Cloudflare | DNS for your domain, plus Pages hosting for the marketplace and admin console | https://dash.cloudflare.com/sign-up |
| A domain name | The only paid item: a yearly fee from any registrar (or Cloudflare Registrar) | |
| Resend | Email (invites, approvals, digests) | https://resend.com |
| GitHub | Already have it. Cloudflare Pages builds from the repo | |
| Optional: Sentry | Error alerts (free Developer plan) | https://sentry.io |

12. **New `JWT_SECRET`.** The old one is in git history. Generate a new one with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` and set it only on the server.
13. **MongoDB Atlas M0 (free).** Create a cluster at https://cloud.mongodb.com and copy the connection string into `MONGODB_URI`.
14. **Oracle Cloud Always Free VM** for the API, Redis and the worker. Sign up at https://www.oracle.com/cloud/free (a card is needed for verification). The steps are in `docs/DEPLOY_FREE.md`.
15. **Frontend hosting: Cloudflare Pages (free).** Vercel's free Hobby plan is for non-commercial use only, so use Cloudflare Pages for the live marketplace.
16. **Optional:** a Sentry or GlitchTip DSN for error alerts (`SENTRY_DSN`), and Cloudflare R2 for uploads (`STORAGE_DRIVER=s3`, free tier).
17. **Optional on your PC:** Docker Desktop (free for personal use), to run Redis locally and test the multi-server setup.
18. **Optional, tracing (Phase 5.1):** with Docker installed, run `docker run -d --name jaeger -p 16686:16686 -p 4318:4318 jaegertracing/jaeger:latest`, then add `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` to `server/.env` and restart. Traces show at http://localhost:16686. Leave the line out and tracing stays off.

## G. Things Claude cannot do for you

- Creating accounts, accepting terms, and verifying phones or cards.
- Generating keys inside your accounts.
- Approving deployment to production.

Do those steps, put the values in `server/.env`, and say "keys added" in the thread.
