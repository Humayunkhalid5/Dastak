# Google and LinkedIn sign-in

Both providers are free. The code is already in Dastak; each provider turns on
as soon as its two keys are in `server/.env`. Keys are private: `server/.env`
is ignored by git, so every developer uses their own.

## What a user gets

| From the provider | Stored on the Dastak account |
|---|---|
| Name (or first + last name) | `name` |
| Verified email | `email` (accounts are matched by provider ID, then verified email) |
| Profile picture | `avatar`, saved as an image copy (LinkedIn picture links expire) |
| Provider user ID | `googleId` / `linkedinId` |

Neither provider shares phone number or address with the basic, review-free
scopes (`openid email profile`). New social users therefore land on
**Profile & settings** with a prompt to add phone and address, which bookings
need. Social sign-up creates customer accounts; a business owner whose
verified email matches opens their company workspace. Super Admins cannot use
social sign-in.

## 1. Google (free, no billing account needed)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project (for example "Dastak").
2. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding/Audience):
   - App name `Dastak`, your support email, developer contact email.
   - Audience: **External**. While the app is in **Testing**, add the Google accounts that may sign in as test users.
   - Data access / scopes: only `openid`, `email`, `profile`. These are non-sensitive, so no Google verification is required.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**.
   - Authorised JavaScript origin: `http://localhost:5173`
   - Authorised redirect URI: `http://localhost:5000/api/auth/oauth/google/callback`
4. Copy the client ID and secret into `server/.env`:

```text
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
```

To let anyone sign in, use **Publish app** on the consent screen. With only
these basic scopes Google does not require a review; it may still ask for a
privacy-policy and home-page URL once the site is public.

## 2. LinkedIn (free)

1. Open the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps) and **Create app**. LinkedIn requires the app to be associated with a LinkedIn **company page**; create a free page for Dastak if you do not have one.
2. **Products** tab: request **Sign In with LinkedIn using OpenID Connect** (approved instantly, free).
3. **Auth** tab: under *Authorized redirect URLs for your app* add
   `http://localhost:5000/api/auth/oauth/linkedin/callback`
4. Copy the Client ID and Primary Client Secret into `server/.env`:

```text
LINKEDIN_CLIENT_ID=...
LINKEDIN_CLIENT_SECRET=...
```

If LinkedIn refuses the `http://localhost` redirect URL, expose the API over
HTTPS with a free tunnel (for example `cloudflared tunnel --url http://localhost:5000`),
register `https://<tunnel-host>/api/auth/oauth/linkedin/callback`, and set
`OAUTH_CALLBACK_BASE_URL=https://<tunnel-host>` in `server/.env`.

## 3. Turn it on and check

1. Restart `npm run dev`.
2. `GET http://localhost:5000/api/auth/oauth/providers` should list `google` and/or `linkedin`.
3. The **Continue with Google / LinkedIn** buttons on `/login` and `/register` become active.

## Production

Set `OAUTH_CALLBACK_BASE_URL` to the public API URL and `CLIENT_ORIGIN` to the
public site, and register `https://<api-host>/api/auth/oauth/google/callback`
and `https://<api-host>/api/auth/oauth/linkedin/callback` with each provider.

## Tests

`server/test/oauthFlow.test.js` runs the whole flow through the real routes
with the providers simulated (no keys or internet needed): new Google user,
returning user, LinkedIn linking a company owner, unverified email refused,
failed token exchange and missing state cookie. Run with `npm test`.
