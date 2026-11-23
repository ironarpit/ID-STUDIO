# ID STUDIO — Central Owner Control Setup & Deployment Guide (Phase 1)

This guide covers configuring and deploying the **Phase 1 Central Owner Control** backend (Cloudflare Workers + Durable Objects) and separate **Owner Dashboard** (`owner-control/`) for ID STUDIO.

> **Important Isolation & Phase 1 Guarantee:**
> - Phase 1 **does not** lock or alter the existing ID STUDIO app (`src/`, `android/`, `electron/`, `BSMIQOfflineOnlyDB_v1`).
> - **Do not** reuse any AUREM owner email, OAuth Client ID, Cloudflare Worker, or secrets. Provision dedicated ID STUDIO credentials and resources.

---

## 1. Google OAuth 2.0 Client ID Setup (ID STUDIO Dedicated)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a dedicated GCP project for **ID STUDIO Owner Control** (separate from AUREM).
2. Configure **OAuth consent screen**:
   - App name: `ID STUDIO Owner Control`
   - User type: External (or Internal if Workspace) — leave in Testing or publish only as needed.
   - Scopes needed for Sign-In: `openid`, `email`, `profile`.
3. Create **Credentials → OAuth client ID → Web application**:
   - Name: `ID STUDIO Owner Dashboard`
   - **Authorized JavaScript origins**:
     - `https://id-studio-owner-control.<your-subdomain>.workers.dev` (or your custom domain `https://owner.yourdomain.com`)
     - Optional local testing: `http://localhost:5174`
   - **Authorized redirect URIs**: Not required for Google Identity Services credential callback flow.
4. Copy the **Client ID** (`<client-id>.apps.googleusercontent.com`) — this is a public client identifier, **never** embed an OAuth client secret in frontend code.

---

## 2. Cloudflare Workers & Durable Objects Setup

All Worker source and configuration live in `owner-control/worker/`.

### A. Build the Owner Dashboard Static Bundle

The Worker serves the built Owner Dashboard directly from `[assets]` on the **same origin**, allowing `HttpOnly; Secure; SameSite=Lax` session cookies without cross-site cookie issues:

```bash
npx vite build --config owner-control/dashboard/vite.config.ts
```

This compiles static files into `owner-control/dashboard/dist/`.

### B. Configure `owner-control/worker/wrangler.toml`

Verify or set your non-secret `[vars]` in `owner-control/worker/wrangler.toml` (or override with secrets):

- `GOOGLE_CLIENT_ID`: Your new ID STUDIO Google OAuth Web Client ID
- `OWNER_GOOGLE_SUB`: (Recommended) Your immutable Google Account `sub` claim (see Step D below)
- `OWNER_GOOGLE_EMAIL`: Optional bootstrap email while capturing `OWNER_GOOGLE_SUB`
- `SESSION_TTL_SECONDS`: `43200` (12 hours)
- `FRESH_AUTH_MAX_AGE_SECONDS`: `300` (5 minutes — required before disabling access globally)
- `LEASE_TTL_SECONDS`: `86400` (24 hours)
- `OFFLINE_GRACE_MAX_SECONDS`: `259200` (72 hours)

### C. Provision Required Cloudflare Secrets

Generate strong independent 32-byte secrets (never reuse AUREM secrets):

```bash
# Example generation:
# openssl rand -hex 32

cd owner-control/worker
npx wrangler secret put SESSION_SECRET
npx wrangler secret put LEASE_SIGNING_SECRET
```

You can also store `GOOGLE_CLIENT_ID`, `OWNER_GOOGLE_SUB`, and `OWNER_GOOGLE_EMAIL` as Wrangler secrets if preferred.

### D. Pinning the Immutable Owner Google `sub`

Because Google email aliases or Workspace domains can occasionally change, the Worker treats **`OWNER_GOOGLE_SUB`** as the authoritative immutable owner identity:

1. For your very first login, if you do not yet know your numeric Google `sub`:
   - Temporarily set `OWNER_GOOGLE_EMAIL` to your verified Google email and leave `OWNER_GOOGLE_SUB` empty/placeholder.
2. Deploy the Worker (`npx wrangler deploy` from `owner-control/worker`).
3. Sign in to the Owner Control Console using Google Sign-In.
4. Copy the displayed **`sub`** from the sidebar (or Overview banner).
5. Set `OWNER_GOOGLE_SUB` to that exact numeric `sub` in Cloudflare (`npx wrangler secret put OWNER_GOOGLE_SUB` or in `wrangler.toml`), and re-deploy. Once `OWNER_GOOGLE_SUB` is set, only that exact Google subject can ever hold owner sessions.

---

## 3. Deploying Manually

1. Build dashboard assets:
   ```bash
   npx vite build --config owner-control/dashboard/vite.config.ts
   ```
2. Run full verification suite first:
   ```bash
   npx tsx --test tests/*.test.ts
   npx tsc --noEmit -p owner-control/worker/tsconfig.json
   npx tsc --noEmit -p owner-control/dashboard/tsconfig.json
   ```
3. Deploy Worker + Durable Object migration + Assets:
   ```bash
   cd owner-control/worker
   npx wrangler deploy
   ```

---

## 4. API Endpoint Summary (Phase 1)

All endpoints are available at `/api/...` and `/api/v1/...`:

| Endpoint | Auth Requirement | Purpose |
| :--- | :--- | :--- |
| `POST /api/admin/session` | Valid Google ID Token + Owner identity | Verify Google RS256 ID token & create `HttpOnly; Secure` session + CSRF token |
| `POST /api/admin/logout` | Session cookie + `X-CSRF-Token` + Origin | Revoke session in Durable Object & clear cookie |
| `GET /api/admin/overview` | Session cookie | Return global policy, counts, devices, Google accounts, audit logs |
| `POST /api/admin/global` | Session + CSRF + Origin + Fresh Auth (on disable) | Enable or globally disable authorization (`"DISABLE ID STUDIO"` confirmation required) |
| `POST /api/admin/device/action` | Session + CSRF + Origin | `approve`, `reject`, `block`, or `restore` an installation |
| `POST /api/admin/account/action` | Session + CSRF + Origin | `approve`, `revoke`, or `restore` a Google account |
| `POST /api/client/register` | ECDSA P-256 public JWK (+ optional Google ID token) | Register device metadata cleanly as `pending`; issue single-use cryptographic challenge |
| `POST /api/client/challenge` | Registered `installationId` | Request fresh single-use nonce for repeat authorization |
| `POST /api/client/authorize` | Signed single-use challenge + global/device/account checks | Issue HMAC-signed short-lived access lease token |
