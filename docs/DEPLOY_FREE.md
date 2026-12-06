# Deploying Dastak for free

The API needs a server that stays on (Socket.IO, background jobs), which Vercel's serverless functions can't provide. This setup costs nothing:

| Piece | Where | Free tier |
|---|---|---|
| API + AI worker + Redis + HTTPS | One **Oracle Cloud Always Free** ARM VM, Docker Compose | Always Free shape (check Oracle's current terms; sign-up asks for a card for verification) |
| Client (`client/`) and admin (`admin/`) | **Cloudflare Pages** (or Vercel for testing only) | Free plan. Vercel Hobby is for non-commercial use only, so a live marketplace that earns money should use Cloudflare Pages |
| Database | **MongoDB Atlas M0** | 512 MB |
| Uploaded images | VM volume (`STORAGE_DRIVER=local`) or **Cloudflare R2** | R2 free tier |
| Domain for HTTPS | Your domain, or a free subdomain from a free DNS provider | – |

## 1. Database

1. Create a free M0 cluster on MongoDB Atlas.
2. Add a database user and allow the VM's public IP under Network Access.
3. Copy the connection string; it goes into `MONGODB_URI`.

## 2. The VM

1. Create an Always Free ARM instance (Ubuntu). Open ports 80 and 443 in the VCN security list and in the VM firewall.
2. Install Docker and the compose plugin (Docker's official convenience script or Ubuntu packages).
3. Point a DNS A record (e.g. `api.yourdomain.com`) at the VM's public IP.
4. Copy the repo to the VM, then:

```bash
cp server/.env.production.example server/.env.production
# edit: MONGODB_URI, JWT_SECRET (long random), CORS_ORIGINS (client + admin URLs),
#       PUBLIC_API_URL=https://api.yourdomain.com, GROQ_API_KEY when ready
API_DOMAIN=api.yourdomain.com docker compose --profile app up -d --build
```

This starts `api`, `worker`, `redis` and `caddy` (free Let's Encrypt HTTPS). Check `https://api.yourdomain.com/api/health`: it should show `"redis":"ready"` and `"queue":"redis"`.

Generate a JWT secret with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Use a **new** one: the old development secret was committed to git history.

## 3. Client and admin

Deploy `client/` and the repo root (admin, see `vercel.json`) as two Vercel projects. Set:

- client: `VITE_API_URL=https://api.yourdomain.com`
- admin: `VITE_ADMIN_API_URL=https://api.yourdomain.com`

Add both deployed URLs to `CORS_ORIGINS` on the VM and restart: `docker compose --profile app up -d`.

## 4. Updating

```bash
git pull
API_DOMAIN=api.yourdomain.com docker compose --profile app up -d --build
```

## Local development with Redis

Without Redis everything still works (jobs and rate limits run in memory). To test the real setup locally, install Docker Desktop, then:

```bash
docker compose up -d redis
# in server/.env:
REDIS_URL=redis://localhost:6379
npm run dev            # also starts the AI worker when REDIS_URL is set
npm --prefix server run queue:ping
```
