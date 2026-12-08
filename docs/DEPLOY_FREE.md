# Deploying Dastak for free

Nothing here has been signed up for or deployed yet. These are the steps for you to follow when you decide to go live. Every service listed has a free tier; check each provider's current terms when you sign up.

| Piece | Where | Free tier |
|---|---|---|
| API, AI worker, Redis, HTTPS | One **Oracle Cloud Always Free** ARM VM, run with Docker Compose | Always Free shape (sign-up asks for a card to verify you) |
| Marketplace (`client/`) and Super Admin console (`admin/`) | **Cloudflare Pages**, two projects | Free plan. Vercel's Hobby plan is for non-commercial use only, so don't use it for the live marketplace |
| Database | **MongoDB Atlas M0** | 512 MB, no automatic backups (step 7 adds nightly ones) |
| Email | **Resend** | About 3,000 emails a month |
| Domain | Your own domain, with DNS on Cloudflare (free) | The domain itself costs a small yearly fee |
| Uploaded images | The VM's disk (`STORAGE_DRIVER=local`), or **Cloudflare R2** later | R2 free tier |

The accounts to create are listed in `docs/REQUIREMENTS_TO_PROVIDE.md`, section F.

## Files in the repo for this

| File | What it is |
|---|---|
| `docker-compose.yml` | API, worker, Redis and Caddy (free HTTPS) on the VM |
| `server/Dockerfile` | The API and worker image |
| `deploy/Caddyfile` | HTTPS reverse proxy for `API_DOMAIN`, including live updates (WebSockets) |
| `deploy/backup-mongo.sh` | Nightly database backup, keeps 14 days |
| `server/.env.production.example` | Every server setting for production, with placeholders |
| `client/.env.production.example`, `admin/.env.production.example` | Build settings for the two Cloudflare Pages projects |
| `client/public/_redirects`, `_headers` (and the same in `admin/public/`) | Cloudflare Pages routing and security headers |

## 1. Domain names

Decide three addresses on your domain, for example:

- `dastak.example.pk` for the marketplace
- `admin.dastak.example.pk` for the Super Admin console
- `api.dastak.example.pk` for the API

## 2. Database: MongoDB Atlas M0

1. Create a free **M0** cluster at https://cloud.mongodb.com. Pick the region closest to Pakistan, such as Mumbai (`ap-south-1`) or Bahrain.
2. Under **Database Access**, add a user with a long random password and the "Read and write to any database" role.
3. Under **Network Access**, add the VM's public IP once you have it (step 3). Don't leave `0.0.0.0/0` open.
4. Choose **Connect**, then **Drivers**, and copy the `mongodb+srv://` string. Put `/dastak` before the `?`. URL-encode any special characters in the password.

## 3. The server: Oracle Cloud Always Free VM

1. Create an instance with an **Ampere (ARM)** shape and the **Ubuntu 24.04** image. 1 OCPU and 6 GB of memory is plenty. Save the SSH key.
2. In the instance's **VCN security list**, allow TCP 80 and 443 from anywhere.
3. SSH in, then open the same ports in the VM's own firewall:
   ```bash
   sudo iptables -I INPUT 6 -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
4. Install Docker and the compose plugin:
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER && newgrp docker
   ```
5. In Cloudflare DNS, add an **A record** `api` pointing to the VM's public IP. Set it to **DNS only** (grey cloud) so Caddy can get its certificate.
6. Add the VM's IP to Atlas Network Access (step 2.3).

## 4. Configure and start the API

1. Get the code onto the VM, for example `git clone https://github.com/Humayunkhalid5/Dastak.git && cd Dastak`.
2. Create the settings file and fill it in:
   ```bash
   cp server/.env.production.example server/.env.production
   nano server/.env.production
   ```
   You must set:
   - `MONGODB_URI`, the Atlas string from step 2.
   - `JWT_SECRET`, a **new** secret. The old development one is in git history. Generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` or `openssl rand -hex 48`.
   - `CORS_ORIGINS=https://dastak.example.pk,https://admin.dastak.example.pk`
   - `PUBLIC_API_URL`, `OAUTH_CALLBACK_BASE_URL` (both `https://api.dastak.example.pk`) and `CLIENT_ORIGIN=https://dastak.example.pk`.
   - The payment lines `STATIC_RAAST_QR_PAYLOAD`, `MERCHANT_RAAST_ID`, `MERCHANT_IBAN` and `MERCHANT_ACCOUNT_TITLE`. Copy them from your local `server/.env`.
   - `PAYMENT_WEBHOOK_SECRET`, a **new** long random string (`openssl rand -hex 32`).
   - `GROQ_API_KEY` and `AI_ENABLED=true` once you want the AI live. Use your rotated key.
   - `RESEND_API_KEY` and `EMAIL_FROM` for email.
   - `BILLING_PAYMENT_INSTRUCTIONS` for plan invoices.
3. Start everything:
   ```bash
   API_DOMAIN=api.dastak.example.pk docker compose --profile app up -d --build
   ```
4. Check `https://api.dastak.example.pk/api/health`. It should answer with `"redis":"ready"` and `"queue":"redis"`. If it doesn't, run `docker compose --profile app logs api --tail 100`.

In production the server never creates demo businesses or demo accounts, so the database starts empty apart from the city list.

## 5. Create the Super Admin

Run this once. The password is typed without being shown and doesn't end up in a file or in your shell history:

```bash
read -p "Admin email: " ADMIN_EMAIL; read -s -p "Admin password (16+ characters): " ADMIN_PASSWORD; echo
docker compose --profile app run --rm -e SUPER_ADMIN_EMAIL="$ADMIN_EMAIL" -e SUPER_ADMIN_PASSWORD="$ADMIN_PASSWORD" api node src/scripts/setAdminCredentials.js
unset ADMIN_PASSWORD
```

Use a password that has never been used anywhere else.

If you want the payment-free test account on the live site, set the `EXEMPT_ACCOUNT_*` lines and run `docker compose --profile app run --rm api node src/scripts/seedExemptAccount.js`.

## 6. Marketplace and admin console: Cloudflare Pages

Create two Pages projects from the GitHub repo (**Workers & Pages**, then **Create**, then **Pages**, then **Connect to Git**).

| Setting | Marketplace | Super Admin console |
|---|---|---|
| Root directory | `client` | *(leave empty: repo root)* |
| Build command | `npm ci && npm run build` | `npm --prefix client ci && npm --prefix admin ci && npm --prefix admin run build` |
| Output directory | `dist` | `admin/dist` |
| Environment variables | `VITE_API_URL=https://api.dastak.example.pk` and `NODE_VERSION=22` | `VITE_ADMIN_API_URL=https://api.dastak.example.pk` and `NODE_VERSION=22` |
| Custom domain | `dastak.example.pk` | `admin.dastak.example.pk` |

Leave the `VITE_DEMO_*` variables unset in production, so the demo sign-in buttons stay hidden. `_redirects` and `_headers` are copied into the build automatically.

## 7. Nightly backups

Atlas M0 has no backups, so the VM makes one every night:

```bash
chmod +x deploy/backup-mongo.sh
mkdir -p ~/backups
(crontab -l 2>/dev/null; echo "30 2 * * * $HOME/Dastak/deploy/backup-mongo.sh >> $HOME/backups/backup.log 2>&1") | crontab -
./deploy/backup-mongo.sh    # run once now to check it works
```

How to restore is written at the top of the script. Copy a backup off the VM from time to time.

## 8. Connect payments, email and sign-in

1. **Bank alerts.** In the SMS forwarder app on the phone that receives your Easypaisa or bank SMS, set the webhook to `https://api.dastak.example.pk/api/webhooks/payment-transcript` with the header `X-Webhook-Secret: <the new PAYMENT_WEBHOOK_SECRET>`. The body is the same as in REQUIREMENTS_TO_PROVIDE.md, item 6b.
2. **Resend.** Verify your domain in Resend so email can reach anyone, then set `EMAIL_FROM`.
3. **Google and LinkedIn sign-in** (optional). Add `https://api.dastak.example.pk/api/auth/oauth/google/callback` and `https://api.dastak.example.pk/api/auth/oauth/linkedin/callback` as redirect URIs.
4. **WhatsApp** (optional). Set the Meta webhook to `https://api.dastak.example.pk/api/webhooks/whatsapp`.

After any change to `server/.env.production`, restart with `API_DOMAIN=api.dastak.example.pk docker compose --profile app up -d`.

## 9. Check before inviting businesses

- [ ] `/api/health` answers with Redis ready.
- [ ] The Super Admin can sign in on the admin console, and the old development password is no longer used anywhere.
- [ ] A test customer can register, book, and see the Raast QR with **your** account title.
- [ ] A real Rs. 1 transfer to your account (or a forwarded test SMS) shows up under **Payment checks** within a few seconds.
- [ ] A test business can register, gets approved, sees the **Get your business ready** checklist, and can add its payout account.
- [ ] Recording a payout in **Business payouts** shows up live on the business's **Payouts** page.
- [ ] The backup made in step 7 exists in `~/backups`.

## Updating

```bash
cd ~/Dastak && git pull
API_DOMAIN=api.dastak.example.pk docker compose --profile app up -d --build
```

Cloudflare Pages rebuilds both sites on every push to `main`.

## Local development with Redis

Without Redis everything still works: jobs and rate limits run in memory. To test the real setup locally, install Docker Desktop, then:

```bash
docker compose up -d redis
# in server/.env:
REDIS_URL=redis://localhost:6379
npm run dev            # also starts the AI worker when REDIS_URL is set
npm --prefix server run queue:ping
```
