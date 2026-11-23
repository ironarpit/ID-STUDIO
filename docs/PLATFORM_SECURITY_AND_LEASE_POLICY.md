# ID STUDIO — Cross-Platform Security, Challenge Verification & Offline Lease Policy

This document describes the cryptographic verification model, platform security trade-offs, local data safety guarantees, and recommended offline lease / grace period policies for ID STUDIO Central Owner Control.

---

## 1. Zero-Data Boundary & Offline Safety Guarantee

The Central Owner Control Durable Object **only stores control-plane authorization metadata**:
- Global enable/disable state (`appEnabled`, timestamp, reason, actor)
- Device installation records (`installationId`, `platform`, `deviceLabel`, `osVersion`, `appVersion`, `publicKeyJwk`, `status`, `linkedAccountSub`, timestamps)
- Google account records (`googleSub`, verified `email`, `displayName`, `status`, timestamps)
- Hashed owner session tokens, single-use challenge nonces, rate-limit counters, and audit logs

**Never stored remotely:**
- Stock IQ, Floor IQ, or Focus IQ data
- Barcode masters, supplier/purchase contacts, audits, reports, or settings
- Pre-restore snapshots or offline backups

**Guaranteed Invariant:** Blocking a device, rejecting registration, revoking a Google account, or disabling global access **never** deletes, wipes, or modifies `BSMIQOfflineOnlyDB_v1` (`DB_VERSION = 16`), `localStorage`, or saved backup ZIP archives on Android, Windows, or Web.

---

## 2. Cryptographic Device Registration & Proof-of-Possession

Clients **never** gain authorization by sending `approved: true`, `isAdmin: true`, or unverified IDs:

1. Each installation generates a random persistent `installationId` (never invasive hardware serials/IMEIs/MACs) and an asymmetric **ECDSA P-256** keypair stored locally.
2. On `/api/client/register`, only the **public key (`publicKeyJwk`)** is transmitted to Cloudflare. New devices always enter the `pending` state.
   - Attempting to overwrite an existing approved device's `publicKeyJwk` is rejected with `409 public_key_mismatch` and logged as a security alert.
3. To obtain a lease via `/api/client/authorize`, the client must sign a server-issued **single-use nonce challenge** (`120s` TTL):
   ```
   idstudio:auth:v1:<challengeId>:<installationId>:<nonce>:<issuedAt>
   ```
4. The Worker marks the challenge `used = true` before verifying the ECDSA signature against the stored public key, preventing replay attacks.
5. Only when **all three** hold:
   - `globalControl.appEnabled === true`
   - `device.status === 'approved'`
   - `account.status === 'approved'`
   does the Worker issue an **HMAC-SHA256 signed access lease token** (`LEASE_SIGNING_SECRET`).

---

## 3. Platform Security Strengths & Honest Limitations

| Platform | Runtime Origin | Key Protection Mechanism (Phase 2 Target) | Realistic Threat Model & Limitations |
| :--- | :--- | :--- | :--- |
| **Android APK** | `https://localhost` (Capacitor, app ID `com.ironarpit.idstudio`) | **Strongest:** Android Keystore hardware-backed asymmetric key (or app-private sandbox + non-extractable key) | Protects private key extraction on non-rooted devices. **Limitation:** A rooted user or tampered APK can bypass client-side lock UI if binary integrity isn't externally enforced (Phase 2 client enforcement checks policy cleanly for honest deployments, not DRM against binary patching). |
| **Windows Electron EXE** | `app://idstudio` (`persist:idstudio`) | **Moderate-Strong:** Electron `safeStorage` (Windows DPAPI tied to Windows user account) protecting the installation key | Prevents casual copying of installation credentials to another PC or Windows user profile. **Limitation:** A local Windows Administrator with full local debugging rights on their own machine can inspect renderer memory or patch the Electron ASAR/main bundle. |
| **Web / PWA** | Browser origin | **Standard Web Crypto:** Non-extractable `CryptoKey` stored in dedicated browser IndexedDB (separate from `BSMIQOfflineOnlyDB_v1`) | Prevents JS exfiltration of the private key bytes cleanly, and survives normal page reloads. **Limitation:** Incognito mode or explicit browser site-data clearing resets `installationId` / WebCrypto keys, requiring device re-registration. Web code executes in a user-inspectable browser. |

---

## 4. Recommended Lease Duration & Offline Grace-Period Policy

ID STUDIO stores run warehouse and floor audits where Wi-Fi/LTE connectivity drops intermittently. Because remote control relies on Cloudflare checks:

- **Recommended Active Signed Lease TTL (`LEASE_TTL_SECONDS`): `86400` seconds (24 hours)**
  - When online, Phase 2 clients silently refresh their signed lease on startup or every 12–24 hours via `/api/client/authorize`.
- **Recommended Maximum Offline Grace (`OFFLINE_GRACE_MAX_SECONDS`): `259200` seconds (72 hours)**
  - Allows field teams up to 72 hours of uninterrupted offline operation using a valid verified lease when connectivity is unavailable, while preventing indefinitely disconnected copies from running forever.
- **Explicit Offline Revocation Limitation:**
  - If an owner **blocks a device**, **revokes a Google account**, or **disables ID STUDIO globally**, a device that is **100% offline cannot receive that revocation** until it reconnects or until its cached signed lease / offline grace window expires.
  - Reducing `LEASE_TTL_SECONDS` (e.g., to `3600` = 1 hour) tightens revocation latency at the cost of requiring more frequent connectivity; increasing `OFFLINE_GRACE_MAX_SECONDS` favors offline resilience over rapid lock enforcement.

---

## 5. Additional Controls Enforced in Phase 1

- **Fresh Re-Authentication on Global Disable:** Disabling `appEnabled` requires explicit confirmation text (`"DISABLE ID STUDIO"`) **and** Google Sign-In authentication verified within the last **5 minutes** (`FRESH_AUTH_MAX_AGE_SECONDS = 300`).
- **CSRF + Strict Origin Validation:** Mutating admin actions verify explicit `Origin` allowlists and timing-safe server-stored `X-CSRF-Token` values paired with `HttpOnly; Secure; SameSite=Lax` session cookies (no raw session tokens persisted in Durable Objects — only salted/HMAC SHA-256 hashes).
- **Rate Limiting:** Auth, admin write, registration, and authorize endpoints enforce per-IP sliding buckets inside the Durable Object (`429` + `Retry-After`) and log anomalies to Audit History.
