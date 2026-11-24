import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { runDesktopPkceOAuthFlow } from '../electron/centralControlNative';
import {
  signAsymmetricLeasePayload,
  toBase64Url,
} from '../owner-control/worker/src/crypto';
import { OwnerControlDurableObject } from '../owner-control/worker/src/durableObject';
import type {
  DurableObjectId,
  DurableObjectNamespace,
  DurableObjectState,
  DurableObjectStorage,
  DurableObjectStorageListOptions,
} from '../owner-control/worker/src/env';
import { clearGoogleJwksCache } from '../owner-control/worker/src/googleAuth';
import type { WorkerEnv } from '../owner-control/worker/src/types';
import { createOwnerControlHandler } from '../owner-control/worker/src/worker';
import { CentralControlClient } from '../src/utils/centralControlClient';
import { getCentralControlConfig } from '../src/utils/centralControlConfig';
import { evaluateCachedAuthorizationState } from '../src/utils/centralControlLease';
import type { CentralControlNativeBridge } from '../src/utils/centralControlNativeBridge';

class InMemoryStorage implements DurableObjectStorage {
  private readonly store = new Map<string, unknown>();

  private clone<T>(v: T): T {
    return structuredClone(v);
  }

  async get<T = unknown>(key: string): Promise<T | undefined>;
  async get<T = unknown>(keys: string[]): Promise<Map<string, T>>;
  async get<T = unknown>(k: string | string[]): Promise<T | undefined | Map<string, T>> {
    if (Array.isArray(k)) {
      const m = new Map<string, T>();
      for (const item of k) {
        if (this.store.has(item)) m.set(item, this.clone(this.store.get(item) as T));
      }
      return m;
    }
    return this.store.has(k) ? this.clone(this.store.get(k) as T) : undefined;
  }

  async put<T = unknown>(key: string, value: T): Promise<void>;
  async put<T = unknown>(entries: Record<string, T>): Promise<void>;
  async put<T = unknown>(keyOrEntries: string | Record<string, T>, value?: T): Promise<void> {
    if (typeof keyOrEntries === 'string') {
      this.store.set(keyOrEntries, this.clone(value));
      return;
    }
    for (const [k, v] of Object.entries(keyOrEntries)) {
      this.store.set(k, this.clone(v));
    }
  }

  async delete(key: string): Promise<boolean>;
  async delete(keys: string[]): Promise<number>;
  async delete(keyOrKeys: string | string[]): Promise<boolean | number> {
    if (Array.isArray(keyOrKeys)) {
      let c = 0;
      for (const k of keyOrKeys) {
        if (this.store.delete(k)) c++;
      }
      return c;
    }
    return this.store.delete(keyOrKeys);
  }

  async list<T = unknown>(options?: DurableObjectStorageListOptions): Promise<Map<string, T>> {
    let entries = Array.from(this.store.entries()).sort(([a], [b]) => a.localeCompare(b));
    if (options?.prefix) entries = entries.filter(([k]) => k.startsWith(options.prefix!));
    if (options?.reverse) entries = entries.reverse();
    if (typeof options?.limit === 'number') entries = entries.slice(0, options.limit);
    const out = new Map<string, T>();
    for (const [k, v] of entries) out.set(k, this.clone(v as T));
    return out;
  }
}

async function createPhase5Harness() {
  clearGoogleJwksCache();
  let now = 1_780_000_000_000;

  const rsa = await globalThis.crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const rsaPub = (await globalThis.crypto.subtle.exportKey('jwk', rsa.publicKey)) as JsonWebKey & {
    kid?: string;
    use?: string;
    alg?: string;
  };
  rsaPub.kid = 'phase5-kid';
  rsaPub.use = 'sig';
  rsaPub.alg = 'RS256';

  const signGoogleToken = async (claims: Record<string, unknown>) => {
    const enc = new TextEncoder();
    const header = toBase64Url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'phase5-kid' })));
    const payload = toBase64Url(enc.encode(JSON.stringify(claims)));
    const sig = await globalThis.crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      rsa.privateKey,
      enc.encode(`${header}.${payload}`)
    );
    return `${header}.${payload}.${toBase64Url(sig)}`;
  };

  const { privateKey: leasePriv, publicKey: leasePub } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const leasePrivateJwk = leasePriv.export({ format: 'jwk' }) as JsonWebKey;
  const leasePublicJwk = leasePub.export({ format: 'jwk' }) as JsonWebKey;

  const storage = new InMemoryStorage();
  const id: DurableObjectId = {
    name: 'id-studio-owner-control-primary',
    toString: () => 'do-phase5',
    equals: (o) => o.toString() === 'do-phase5',
  };
  const state: DurableObjectState = {
    id,
    storage,
    waitUntil: () => {},
    blockConcurrencyWhile: async <T>(cb: () => Promise<T>) => cb(),
  };

  let doObj: OwnerControlDurableObject | null = null;
  const namespace: DurableObjectNamespace = {
    idFromName: () => id,
    idFromString: () => id,
    newUniqueId: () => id,
    get: () => {
      if (!doObj) {
        doObj = new OwnerControlDurableObject(state, env, { nowMs: () => now });
      }
      return {
        fetch: (input, init) => doObj!.fetch(input instanceof Request ? input : new Request(input, init)),
      };
    },
  };

  const env: WorkerEnv = {
    OWNER_CONTROL_DO: namespace,
    APP_ENV: 'test',
    GOOGLE_CLIENT_ID: 'idstudio-web.apps.googleusercontent.com',
    GOOGLE_ANDROID_CLIENT_ID: 'idstudio-web.apps.googleusercontent.com',
    GOOGLE_DESKTOP_CLIENT_ID: 'idstudio-desktop.apps.googleusercontent.com',
    GOOGLE_DESKTOP_CLIENT_SECRET: 'worker-secret-only-desktop',
    OWNER_GOOGLE_SUB: 'owner-sub-5',
    SESSION_SECRET: 'phase5-session-secret-key-32-bytes',
    LEASE_SIGNING_PRIVATE_JWK: JSON.stringify(leasePrivateJwk),
    ALLOWED_DASHBOARD_ORIGINS: 'https://owner.idstudio.test',
    LEASE_TTL_SECONDS: '86400',
    OFFLINE_GRACE_MAX_SECONDS: '259200',
    CHALLENGE_TTL_SECONDS: '120',
  };

  const handler = createOwnerControlHandler({
    nowMs: () => now,
    jwksProvider: { fetchJwks: async () => [rsaPub] },
    oauthCodeExchangeFetcher: async () => {
      const nowSec = Math.floor(now / 1000);
      // Issue mismatched audience first when code === 'wrong-aud'
      return {
        idToken: await signGoogleToken({
          iss: 'https://accounts.google.com',
          aud: 'idstudio-web.apps.googleusercontent.com',
          sub: 'desktop-user-1',
          email: 'desk@idstudio.app',
          email_verified: true,
          iat: nowSec - 5,
          exp: nowSec + 3600,
        }),
      };
    },
  });

  const workerFetch: typeof fetch = (input, init) =>
    handler.fetch(input instanceof Request ? input : new Request(input, init), env);

  const loginOwner = async () => {
    const nowSec = Math.floor(now / 1000);
    const tok = await signGoogleToken({
      iss: 'https://accounts.google.com',
      aud: env.GOOGLE_CLIENT_ID,
      sub: 'owner-sub-5',
      email: 'owner@idstudio.app',
      email_verified: true,
      iat: nowSec - 5,
      exp: nowSec + 3600,
    });
    const res = await workerFetch('https://control.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://owner.idstudio.test' },
      body: JSON.stringify({ credential: tok }),
    });
    assert.equal(res.status, 200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
    const body = (await res.json()) as { session: { csrfToken: string } };
    return { cookie, csrf: body.session.csrfToken };
  };

  return {
    env,
    leasePrivateJwk,
    leasePublicJwk,
    workerFetch,
    loginOwner,
    nowMs: () => now,
    advanceMs: (ms: number) => {
      now += ms;
    },
    signUserToken: async (sub: string, email: string, aud = env.GOOGLE_CLIENT_ID!) => {
      const nowSec = Math.floor(now / 1000);
      return signGoogleToken({
        iss: 'https://accounts.google.com',
        aud,
        sub,
        email,
        email_verified: true,
        name: email,
        iat: nowSec - 5,
        exp: nowSec + 3600,
      });
    },
  };
}

function createMemoryBridge(opts: {
  installationId: string;
  platform: 'android' | 'windows';
  idTokenFn: () => Promise<string>;
  email: string;
}): CentralControlNativeBridge {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const pub: JsonWebKey = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const store = new Map<string, string>();
  return {
    async getDeviceIdentity() {
      return {
        installationId: opts.installationId,
        platform: opts.platform,
        deviceLabel: 'Phase 5 Test Device',
        osVersion: 'TestOS 1.0',
        appVersion: '1.0.5',
        publicKeyJwk: pub,
        hardwareBacked: true,
      };
    },
    async signChallenge(payload) {
      const s = crypto.createSign('SHA256');
      s.update(payload, 'utf8');
      s.end();
      return toBase64Url(s.sign(privateKey));
    },
    async signInWithGoogle() {
      return { idToken: await opts.idTokenFn(), email: opts.email, displayName: opts.email };
    },
    async saveEncryptedState(k, v) {
      store.set(k, v);
    },
    async loadEncryptedState(k) {
      return store.get(k) ?? null;
    },
    async clearEncryptedState(k) {
      store.delete(k);
    },
  };
}

test('Phase 5: Rejects insecure non-HTTPS remote worker URLs and mismatched desktop OAuth audiences', async () => {
  // Remote insecure HTTP URL must be sanitized out in client config
  const insecureCfg = getCentralControlConfig({
    platform: 'android',
    env: {
      VITE_CENTRAL_CONTROL_ENABLED: 'true',
      VITE_OWNER_CONTROL_URL: 'http://evil-insecure.example.com',
    },
  });
  assert.equal(insecureCfg.workerBaseUrl, '');

  // Electron PKCE OAuth rejects remote HTTP exchange targets
  await assert.rejects(
    runDesktopPkceOAuthFlow({
      clientId: 'idstudio-desktop.apps.googleusercontent.com',
      workerBaseUrl: 'http://remote-insecure.example.com',
      openSystemBrowser: async () => {},
    }),
    /must use HTTPS/i
  );

  // Worker /api/client/oauth/exchange rejects ID token whose aud !== GOOGLE_DESKTOP_CLIENT_ID
  const h = await createPhase5Harness();
  const badAudRes = await h.workerFetch('https://control.idstudio.test/api/client/oauth/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'wrong-aud',
      codeVerifier: 'ver-123456',
      redirectUri: 'http://127.0.0.1:54321/oauth2callback',
      clientId: 'idstudio-desktop.apps.googleusercontent.com',
    }),
  });
  assert.equal(badAudRes.status, 401);
  const badAudBody = (await badAudRes.json()) as { error: string };
  assert.equal(badAudBody.error, 'invalid_audience');
});

test('Phase 5: Blocks pre-signature account rebinding & blocked-device mutation in Durable Object', async () => {
  const h = await createPhase5Harness();
  const owner = await h.loginOwner();

  const devBridge = createMemoryBridge({
    installationId: 'win-device-immutable-01',
    platform: 'windows',
    email: 'staff1@idstudio.app',
    idTokenFn: () => h.signUserToken('staff-sub-1', 'staff1@idstudio.app'),
  });
  const devIdentity = await devBridge.getDeviceIdentity();

  // Register device linked to staff-sub-1 and approve both
  const regRes1 = await h.workerFetch('https://control.idstudio.test/api/client/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      installationId: devIdentity.installationId,
      platform: 'windows',
      deviceLabel: 'Approved PC',
      publicKeyJwk: devIdentity.publicKeyJwk,
      googleIdToken: await h.signUserToken('staff-sub-1', 'staff1@idstudio.app'),
    }),
  });
  assert.equal(regRes1.status, 200);

  await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://owner.idstudio.test',
      Cookie: owner.cookie,
      'X-CSRF-Token': owner.csrf,
    },
    body: JSON.stringify({ googleSub: 'staff-sub-1', action: 'approve' }),
  });
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://owner.idstudio.test',
      Cookie: owner.cookie,
      'X-CSRF-Token': owner.csrf,
    },
    body: JSON.stringify({ installationId: devIdentity.installationId, action: 'approve' }),
  });

  // Attacker calls /register with the known installationId + publicKeyJwk + attacker's approved token
  const attackerToken = await h.signUserToken('attacker-sub-9', 'attacker@idstudio.app');
  const spoofReg = await h.workerFetch('https://control.idstudio.test/api/client/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      installationId: devIdentity.installationId,
      platform: 'windows',
      deviceLabel: 'Hijacked Label',
      publicKeyJwk: devIdentity.publicKeyJwk,
      googleIdToken: attackerToken,
    }),
  });
  assert.equal(spoofReg.status, 200);
  const spoofBody = (await spoofReg.json()) as {
    challenge: { challengeId: string; signingPayload: string };
  };

  // Even if someone signs with device key using mismatched attacker token, authorize rejects with 403 account_mismatch
  const spoofSig = await devBridge.signChallenge(spoofBody.challenge.signingPayload);
  const spoofAuth = await h.workerFetch('https://control.idstudio.test/api/client/authorize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      installationId: devIdentity.installationId,
      challengeId: spoofBody.challenge.challengeId,
      signature: spoofSig,
      googleIdToken: attackerToken,
    }),
  });
  assert.equal(spoofAuth.status, 403);

  // Check owner overview: device label & linkedAccountSub stayed strictly 'Approved PC' & 'staff-sub-1'
  const overviewRes = await h.workerFetch('https://control.idstudio.test/api/admin/overview', {
    method: 'GET',
    headers: { Origin: 'https://owner.idstudio.test', Cookie: owner.cookie },
  });
  const overview = (await overviewRes.json()) as {
    devices: Array<{ installationId: string; deviceLabel: string; linkedAccountSub: string }>;
  };
  const target = overview.devices.find((d) => d.installationId === devIdentity.installationId)!;
  assert.equal(target.deviceLabel, 'Approved PC');
  assert.equal(target.linkedAccountSub, 'staff-sub-1');
});

test('Phase 5: 429/500 transient errors preserve valid offline leases & online 30m check detects revocation', async () => {
  const h = await createPhase5Harness();
  const bridge = createMemoryBridge({
    installationId: 'android-phase5-resilience',
    platform: 'android',
    email: 'lead@idstudio.app',
    idTokenFn: () => h.signUserToken('lead-sub-5', 'lead@idstudio.app'),
  });

  let forcedStatus: number | null = null;
  const fetchProxy: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (forcedStatus !== null && url.includes('/api/client/authorize')) {
      return new Response(JSON.stringify({ error: 'temporary_issue' }), {
        status: forcedStatus,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return h.workerFetch(input, init);
  };

  const client = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: h.env.GOOGLE_ANDROID_CLIENT_ID,
      },
    }),
    nativeBridge: bridge,
    fetchFn: fetchProxy,
    nowMs: h.nowMs,
    isOnline: () => true,
  });

  await client.signInWithGoogleAndRegister();
  const owner = await h.loginOwner();
  await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://owner.idstudio.test',
      Cookie: owner.cookie,
      'X-CSRF-Token': owner.csrf,
    },
    body: JSON.stringify({ googleSub: 'lead-sub-5', action: 'approve' }),
  });
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://owner.idstudio.test',
      Cookie: owner.cookie,
      'X-CSRF-Token': owner.csrf,
    },
    body: JSON.stringify({ installationId: 'android-phase5-resilience', action: 'approve' }),
  });

  // Obtain initial valid ES256 lease
  const ok1 = await client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(ok1.authorized, true);

  // 429 rate-limit on forced refresh preserves valid lease cleanly (NO fake revocation stored!)
  forcedStatus = 429;
  const during429 = await client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(during429.authorized, true);
  assert.equal(during429.offlineMode, true);

  // 500 server error also preserves valid lease cleanly
  forcedStatus = 500;
  const during500 = await client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(during500.authorized, true);
  forcedStatus = null;

  // Owner blocks device; within <30m cached check stays fast, at >=30m background check auto-revalidates and locks!
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://owner.idstudio.test',
      Cookie: owner.cookie,
      'X-CSRF-Token': owner.csrf,
    },
    body: JSON.stringify({ installationId: 'android-phase5-resilience', action: 'block' }),
  });

  h.advanceMs(31 * 60 * 1000);
  const bgLocked = await client.evaluateAccess({ forceOnlineRefresh: false });
  assert.equal(bgLocked.authorized, false);
  assert.equal(bgLocked.screen, 'device_blocked');

  // Clock check against payload.issuedAt catches backwards clock even if watermark were equal
  const leaseToken = await signAsymmetricLeasePayload(
    {
      version: 1,
      installationId: 'android-phase5-resilience',
      platform: 'android',
      accountSub: 'lead-sub-5',
      issuedAt: 2_000_000_000_000,
      expiresAt: 2_000_086_400_000,
      offlineGraceMaxSeconds: 259_200,
      appEnabled: true,
    },
    h.leasePrivateJwk
  );
  const backClockRes = await evaluateCachedAuthorizationState({
    snapshot: {
      installationId: 'android-phase5-resilience',
      accountEmail: 'lead@idstudio.app',
      accountName: 'Lead',
      leaseToken,
      leasePublicKeyJwk: h.leasePublicJwk,
      lastVerifiedServerTimeMs: 0,
      highestObservedWallMs: 0,
    },
    expectedInstallationId: 'android-phase5-resilience',
    pinnedPublicKeyJwk: h.leasePublicJwk,
    defaultOfflineGraceMaxMs: 72 * 3600 * 1000,
    nowMs: 2_000_000_000_000 - 10 * 60 * 1000,
  });
  assert.equal(backClockRes.valid, false);
  assert.equal(backClockRes.reasonCode, 'clock_tampered');
});

test('Phase 5: Built dist/ and dist-electron/ artifacts contain zero Cloudflare secrets and release flag defaults to disabled', () => {
  const defaultCfg = getCentralControlConfig({ platform: 'windows', env: {} });
  assert.equal(defaultCfg.enforcementActive, false);
  assert.equal(defaultCfg.enabledByReleaseFlag, false);

  const distDirs = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(process.cwd(), 'dist-electron'),
  ];
  const forbiddenLiterals = [
    'LEASE_SIGNING_PRIVATE_JWK',
    'LEASE_SIGNING_SECRET',
    'GOOGLE_DESKTOP_CLIENT_SECRET',
    'ID_STUDIO_ANDROID_KEYSTORE',
  ];

  for (const dir of distDirs) {
    if (!fs.existsSync(dir)) continue;
    const walk = (d: string): string[] =>
      fs.readdirSync(d, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(d, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    for (const file of walk(dir)) {
      if (!/\.(js|cjs|html|css)$/.test(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      for (const secretName of forbiddenLiterals) {
        assert.equal(
          content.includes(secretName),
          false,
          `Client bundle ${file} must not reference server/CI secret ${secretName}.`
        );
      }
    }
  }
});

test('Phase 6: Worker permits Android (https://localhost) & Electron (app://idstudio) CORS on /api/client/* while locking /api/admin/*', async () => {
  const h = await createPhase5Harness();

  // Android Capacitor WebView preflight & GET config
  const androidPreflight = await h.workerFetch('https://control.idstudio.test/api/client/register', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://localhost',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(androidPreflight.status, 204);
  assert.equal(androidPreflight.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.equal(androidPreflight.headers.get('access-control-allow-credentials'), null);

  // Windows Electron packaged scheme preflight & GET config
  const electronPreflight = await h.workerFetch('https://control.idstudio.test/api/client/register', {
    method: 'OPTIONS',
    headers: {
      Origin: 'app://idstudio',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(electronPreflight.status, 204);
  assert.equal(electronPreflight.headers.get('access-control-allow-origin'), 'app://idstudio');
  assert.equal(electronPreflight.headers.get('access-control-allow-credentials'), null);

  const electronConfigRes = await h.workerFetch('https://control.idstudio.test/api/client/config', {
    method: 'GET',
    headers: { Origin: 'app://idstudio' },
  });
  assert.equal(electronConfigRes.status, 200);
  assert.equal(electronConfigRes.headers.get('access-control-allow-origin'), 'app://idstudio');

  // Untrusted origin denied on client preflight
  const evilClientPreflight = await h.workerFetch('https://control.idstudio.test/api/client/register', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(evilClientPreflight.status, 403);

  // Admin routes still reject native WebView / Electron origins and untrusted origins
  for (const blockedAdminOrigin of ['https://localhost', 'app://idstudio', 'https://evil.example']) {
    const adminRes = await h.workerFetch('https://control.idstudio.test/api/admin/overview', {
      method: 'GET',
      headers: { Origin: blockedAdminOrigin },
    });
    assert.equal(adminRes.status, 403, `Origin ${blockedAdminOrigin} must be denied on /api/admin/*`);
  }
});
