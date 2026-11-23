# ID STUDIO — Phase 4: Android APK & Windows Electron Central Control Integration

This guide documents how the Phase 4 native client integrations for **Android APK (`com.ironarpit.idstudio`)** and **Windows Electron EXE (`app://idstudio`, `persist:idstudio`)** connect to the Phase 1–3 Cloudflare Worker + Durable Objects Central Owner Control backend.

---

## 1. Release Activation & Default Safety Status

- **Mandatory enforcement is DISABLED by default:** `VITE_CENTRAL_CONTROL_ENABLED="false"` in `.env.example` and runtime defaults.
- **Browser / PWA Clients Untouched:** Phase 4 backend keeps `'web'` platform support enabled in Cloudflare Worker/DO/Dashboard, while the runtime wrapper (`CentralControlAppShell`) explicitly limits client gating to native Android and Windows Electron targets (`isCentralControlTargetPlatform(platform)`). Web/PWA browsers bypass enforcement even if environment variables are set.
- **Zero-Data Preservation Invariant:** `BSMIQOfflineOnlyDB_v1` (`DB_VERSION = 16`), `localStorage`, audits, barcode masters, Stock IQ / Floor IQ / Focus IQ records, and offline ZIP backups are **never cleared, reset, or overwritten** when an installation is pending, blocked, revoked, expired, or switched between Google accounts.

---

## 2. Asymmetric Lease Signing Architecture (`ES256`)

Phase 4 upgrades client lease verification from shared HMAC to **asymmetric ECDSA P-256 (`ES256`)**:

- **Server-Only Private Key:** `LEASE_SIGNING_PRIVATE_JWK` is stored strictly in Cloudflare Worker Secrets (`wrangler secret put LEASE_SIGNING_PRIVATE_JWK`) and is **never** shipped inside Android APKs or Windows EXEs.
- **Public Verification JWK Only:** Clients receive ONLY the public coordinates (`kty`, `crv`, `x`, `y` — `d` stripped and rejected if present) via `VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY` (optional compile-time pin) or `GET /api/client/config` / `/api/client/authorize`.
- **Token Forgery Prevention:** Client lease verifier (`src/utils/centralControlLease.ts`) rejects non-`ES256` tokens (including `HS256`/`none`), validates `installationId` binding, rejects disabled global leases, and checks cryptographic signatures with WebCrypto ECDSA P-256.

### Generating an `ES256` Lease Signing Key Pair

Run with Node.js (>= 20):

```bash
node -e '
const crypto = require("node:crypto");
const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const privJwk = privateKey.export({ format: "jwk" });
const pubJwk = publicKey.export({ format: "jwk" });
console.log("CLOUDFLARE SECRET (LEASE_SIGNING_PRIVATE_JWK):\n" + JSON.stringify(privJwk) + "\n");
console.log("OPTIONAL CLIENT PUBLIC PIN (VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY):\n" + JSON.stringify(pubJwk));
'
```

Upload the private JWK to Cloudflare:

```bash
cd owner-control/worker
npx wrangler secret put LEASE_SIGNING_PRIVATE_JWK
```

---

## 3. Google OAuth Client Setup (Per Platform)

Create dedicated Google Cloud OAuth 2.0 Client IDs under the Google Cloud project used for ID STUDIO Owner Control:

1. **Web Application Client ID (Existing Owner Console + Backend Verification):**
   - Used for the Owner Control Dashboard (`GOOGLE_CLIENT_ID` in Worker) and linked to Android Credential Manager.
2. **Android OAuth Client ID (Play/Release & Debug Keystore):**
   - Application type: **Android**
   - Package name: `com.ironarpit.idstudio`
   - SHA-1 signing certificate fingerprint: SHA-1 from the permanent release keystore (`ID_STUDIO_ANDROID_KEYSTORE_BASE64`).
   - Also pass the linked **Web Client ID** as `VITE_GOOGLE_ANDROID_WEB_CLIENT_ID` (required by Google Android Credential Manager `GetGoogleIdOption.setServerClientId(...)` to issue a verifiable Google ID token).
   - Add Android client ID(s) if distinct to Cloudflare Worker variable `GOOGLE_ANDROID_CLIENT_ID` (or comma-separated `GOOGLE_CLIENT_IDS`).
3. **Windows Desktop OAuth Client ID:**
   - Application type: **Desktop app**
   - Set `VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID` in release build env (or configure `GOOGLE_DESKTOP_CLIENT_ID` on Worker for auto-discovery via `/api/client/config`).
   - **Important Security Boundary:** If Google Cloud issues a Desktop `client_secret` for that OAuth client, set `GOOGLE_DESKTOP_CLIENT_SECRET` ONLY via `npx wrangler secret put GOOGLE_DESKTOP_CLIENT_SECRET` on the Cloudflare Worker. Do **not** embed any client secret into `electron/` or `src/`!

---

## 4. Platform-Specific Native Security Details

### Android APK (`android/.../IDStudioCentralControlPlugin.java`)
- **Non-Exportable Device Key:** Generates ECDSA P-256 (`secp256r1`) keypair inside `AndroidKeyStore` (`idstudio.central_control.ecdsa.v1`, no backup extraction). Signs challenges with `SHA256withECDSA` (ASN.1 DER accepted directly by Cloudflare Worker).
- **Encrypted Vault:** Stores random UUID `installationId` and cached profile/lease snapshots inside `SharedPreferences("idstudio_central_control_vault_v1")`, AES-GCM-256 encrypted using an `AndroidKeyStore` AES key (`idstudio.central_control.aes.v1`). Updating the signed APK preserves `installationId`, vault data, and `BSMIQOfflineOnlyDB_v1`.
- **Google Sign-In:** Uses official Android `CredentialManager` + `GetGoogleIdOption` (`androidx.credentials:credentials`). Retries with `filterByAuthorizedAccounts = false` automatically if `NoCredentialException` occurs.

### Windows Electron EXE (`electron/centralControlNative.ts`)
- **DPAPI-Protected Identity & Vault:** Stores `<userData>/idstudio-central-control.v1.json` (survives NSIS updates alongside `persist:idstudio`). Both the ECDSA P-256 private key (PKCS#8 DER) and cached profile/lease state entries are encrypted via Electron `safeStorage.encryptString(...)` (Windows DPAPI).
- **Safe Fail-Closed Encryption:** Packaged Windows builds enforce `requireEncryption: true`, refusing plaintext fallback if OS encryption is unavailable.
- **System Browser PKCE Loopback Flow:** Opens the system browser (`shell.openExternal`) using `https://accounts.google.com/o/oauth2/v2/auth` with PKCE `S256`, cryptographic `state`, and ephemeral `http://127.0.0.1:<random_port>/oauth2callback`. Exchanges the code + `code_verifier` through Cloudflare Worker `POST /api/client/oauth/exchange`. Never prompts for Google passwords inside Electron windows.

---

## 5. Offline Lease, 72h Grace Window & Clock Tampering

- **Online Check:** Startup and network-reconnect checks contact Cloudflare (`/api/client/challenge` -> `/api/client/authorize`).
- **Offline Operation:** Up to `24h` active signed lease (`valid_lease`), followed by up to `72h` total offline grace from `issuedAt` (`within_offline_grace`).
- **Backwards Clock Detection:** Cached snapshots record `lastVerifiedServerTimeMs` and monotonic `highestObservedWallMs`. If the device wall clock moves backwards by >5 minutes below the watermark, cached leases invalidate (`clock_tampered`) and show `Offline Authorization Expired` until re-verified online.
- **Revocation vs Network Outage:** Explicit server denials (`403` `device_blocked`, `global_disabled`, `account_pending`) lock the app immediately and persist revocation state so going offline does not unlock a blocked device. Unreachable network / `502-504` errors preserve verified offline leases without falsely wiping access.
- **Honest Offline Limitation:** A device that remains 100% offline cannot receive remote block/disable commands until it reconnects or its `<=72h` grace expires.

---

## 6. Enabling Enforcement for Release Builds (When Ready)

Leave `VITE_CENTRAL_CONTROL_ENABLED="false"` during normal development. When ready to ship controlled native builds:

1. Deploy `owner-control/worker` with `LEASE_SIGNING_PRIVATE_JWK`, `GOOGLE_CLIENT_ID`, `GOOGLE_DESKTOP_CLIENT_ID`, `GOOGLE_DESKTOP_CLIENT_SECRET`, and `OWNER_GOOGLE_SUB` configured.
2. Verify Owner Console login (`owner-control/dashboard`) works against production Worker.
3. Supply build environment variables in release CI / `.env.production`:
   - `VITE_CENTRAL_CONTROL_ENABLED="true"`
   - `VITE_OWNER_CONTROL_URL="https://<your-worker>.workers.dev"`
   - `VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY="<public ECDSA P-256 JWK JSON>"`
   - `VITE_GOOGLE_ANDROID_WEB_CLIENT_ID="<web client id>"`
   - `VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID="<desktop client id>"`
4. Keep existing Android signing secrets (`ID_STUDIO_ANDROID_KEYSTORE_*`) unchanged so updates preserve app data (`BSMIQOfflineOnlyDB_v1`).
