import assert from 'node:assert/strict';
import test from 'node:test';
import {
  toBase64Url,
  verifySignedLeaseToken,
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

class InMemoryDurableObjectStorage implements DurableObjectStorage {
  private readonly store: Map<string, unknown>;

  constructor(backingMap?: Map<string, unknown>) {
    this.store = backingMap ?? new Map<string, unknown>();
  }

  private clone<T>(value: T): T {
    return structuredClone(value);
  }

  async get<T = unknown>(key: string): Promise<T | undefined>;
  async get<T = unknown>(keys: string[]): Promise<Map<string, T>>;
  async get<T = unknown>(keyOrKeys: string | string[]): Promise<T | undefined | Map<string, T>> {
    if (Array.isArray(keyOrKeys)) {
      const result = new Map<string, T>();
      for (const k of keyOrKeys) {
        if (this.store.has(k)) {
          result.set(k, this.clone(this.store.get(k) as T));
        }
      }
      return result;
    }
    if (!this.store.has(keyOrKeys)) return undefined;
    return this.clone(this.store.get(keyOrKeys) as T);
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
      let count = 0;
      for (const k of keyOrKeys) {
        if (this.store.delete(k)) count++;
      }
      return count;
    }
    return this.store.delete(keyOrKeys);
  }

  async list<T = unknown>(options?: DurableObjectStorageListOptions): Promise<Map<string, T>> {
    let entries = Array.from(this.store.entries()).sort(([a], [b]) => a.localeCompare(b));
    if (options?.prefix) {
      entries = entries.filter(([k]) => k.startsWith(options.prefix!));
    }
    if (options?.start) {
      entries = entries.filter(([k]) => k >= options.start!);
    }
    if (options?.startAfter) {
      entries = entries.filter(([k]) => k > options.startAfter!);
    }
    if (options?.end) {
      entries = entries.filter(([k]) => k < options.end!);
    }
    if (options?.reverse) {
      entries = entries.reverse();
    }
    if (typeof options?.limit === 'number') {
      entries = entries.slice(0, options.limit);
    }
    const result = new Map<string, T>();
    for (const [k, v] of entries) {
      result.set(k, this.clone(v as T));
    }
    return result;
  }

  exportBacking(): Map<string, unknown> {
    return this.store;
  }
}

function createHarness(options?: {
  backingStore?: Map<string, unknown>;
  envOverrides?: Partial<WorkerEnv>;
  initialTimeMs?: number;
}) {
  let currentTimeMs = options?.initialTimeMs ?? 1_770_000_000_000;
  const backingStore = options?.backingStore ?? new Map<string, unknown>();
  const storage = new InMemoryDurableObjectStorage(backingStore);

  const mockId: DurableObjectId = {
    name: 'id-studio-owner-control-primary',
    toString: () => 'do-id-studio-primary',
    equals: (other) => other.toString() === 'do-id-studio-primary',
  };

  const mockState: DurableObjectState = {
    id: mockId,
    storage,
    waitUntil: () => {},
    blockConcurrencyWhile: async <T>(cb: () => Promise<T>) => cb(),
  };

  let doInstance: OwnerControlDurableObject | null = null;

  const namespace: DurableObjectNamespace = {
    idFromName: () => mockId,
    idFromString: () => mockId,
    newUniqueId: () => mockId,
    get: () => {
      if (!doInstance) {
        doInstance = new OwnerControlDurableObject(mockState, env, {
          nowMs: () => currentTimeMs,
        });
      }
      return {
        fetch: (input, init) => {
          const req = input instanceof Request ? input : new Request(input, init);
          return doInstance!.fetch(req);
        },
      };
    },
  };

  const env: WorkerEnv = {
    OWNER_CONTROL_DO: namespace,
    APP_ENV: 'test',
    GOOGLE_CLIENT_ID: 'idstudio-test-client.apps.googleusercontent.com',
    OWNER_GOOGLE_SUB: 'google-sub-owner-999',
    OWNER_GOOGLE_EMAIL: '',
    SESSION_SECRET: 'super-secret-session-signing-key-32bytes',
    LEASE_SIGNING_SECRET: 'super-secret-lease-signing-key-32bytes',
    ALLOWED_DASHBOARD_ORIGINS: 'https://owner.idstudio.test',
    SESSION_TTL_SECONDS: '3600',
    FRESH_AUTH_MAX_AGE_SECONDS: '300',
    LEASE_TTL_SECONDS: '86400',
    OFFLINE_GRACE_MAX_SECONDS: '259200',
    CHALLENGE_TTL_SECONDS: '120',
    ...options?.envOverrides,
  };

  return {
    env,
    backingStore,
    nowMs: () => currentTimeMs,
    advanceSeconds: (seconds: number) => {
      currentTimeMs += seconds * 1000;
    },
    restartDurableObject: () => {
      doInstance = null;
    },
  };
}

async function createRsaTestIssuer() {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );

  const publicJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey & {
    kid?: string;
    use?: string;
    alg?: string;
  };
  publicJwk.kid = 'test-google-kid-1';
  publicJwk.use = 'sig';
  publicJwk.alg = 'RS256';

  const signGoogleIdToken = async (claims: Record<string, unknown>, headerOverrides?: Record<string, unknown>) => {
    const encoder = new TextEncoder();
    const header = { alg: 'RS256', typ: 'JWT', kid: 'test-google-kid-1', ...headerOverrides };
    const headerB64 = toBase64Url(encoder.encode(JSON.stringify(header)));
    const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(claims)));
    const signingInput = encoder.encode(`${headerB64}.${payloadB64}`);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, signingInput);
    return `${headerB64}.${payloadB64}.${toBase64Url(sig)}`;
  };

  return {
    jwksProvider: { fetchJwks: async () => [publicJwk] },
    signGoogleIdToken,
  };
}

async function createClientDeviceIdentity() {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const signPayload = async (payload: string) => {
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.privateKey,
      new TextEncoder().encode(payload)
    );
    return toBase64Url(sig);
  };
  return { publicKeyJwk, signPayload };
}

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const firstSegment = setCookieHeader.split(';')[0]?.trim();
  if (!firstSegment || !firstSegment.startsWith(`${name}=`)) return null;
  return firstSegment.slice(name.length + 1);
}

test('1 & 2. Valid owner Google ID token succeeds while non-owner and invalid tokens are rejected', async () => {
  clearGoogleJwksCache();
  const rsa = await createRsaTestIssuer();
  const h = createHarness();
  const worker = createOwnerControlHandler({
    jwksProvider: rsa.jwksProvider,
    nowMs: h.nowMs,
  });

  const nowSec = Math.floor(h.nowMs() / 1000);
  const validOwnerToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: h.env.GOOGLE_CLIENT_ID,
    sub: 'google-sub-owner-999',
    email: 'owner@idstudio.example',
    email_verified: true,
    name: 'ID Studio Owner',
    iat: nowSec - 10,
    exp: nowSec + 300,
  });

  const res = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        'CF-Connecting-IP': '203.0.113.10',
      },
      body: JSON.stringify({ credential: validOwnerToken }),
    }),
    h.env
  );

  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    authenticated: boolean;
    ownerSubPinned: boolean;
    session: { csrfToken: string; ownerSub: string };
  };
  assert.equal(body.authenticated, true);
  assert.equal(body.ownerSubPinned, true);
  assert.equal(body.session.ownerSub, 'google-sub-owner-999');

  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie?.includes('HttpOnly'), 'Session cookie must have HttpOnly flag');
  assert.ok(setCookie?.includes('Secure'), 'Session cookie must have Secure flag');
  assert.ok(setCookie?.includes('SameSite=Lax'), 'Same-origin session cookie must include SameSite=Lax');

  // Non-owner Google sub rejected with 403
  const strangerToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: h.env.GOOGLE_CLIENT_ID,
    sub: 'google-sub-attacker-111',
    email: 'stranger@example.com',
    email_verified: true,
    iat: nowSec - 5,
    exp: nowSec + 300,
  });
  const deniedRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://owner.idstudio.test' },
      body: JSON.stringify({ credential: strangerToken }),
    }),
    h.env
  );
  assert.equal(deniedRes.status, 403);
  assert.equal(deniedRes.headers.get('set-cookie'), null);

  // Expired Google token rejected with 401
  const expiredToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: h.env.GOOGLE_CLIENT_ID,
    sub: 'google-sub-owner-999',
    email: 'owner@idstudio.example',
    email_verified: true,
    iat: nowSec - 900,
    exp: nowSec - 120,
  });
  const expRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: expiredToken }),
    }),
    h.env
  );
  assert.equal(expRes.status, 401);

  // Unverified email rejected with 401
  const unverifiedToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: h.env.GOOGLE_CLIENT_ID,
    sub: 'google-sub-owner-999',
    email: 'owner@idstudio.example',
    email_verified: false,
    iat: nowSec - 5,
    exp: nowSec + 300,
  });
  const unverifiedRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: unverifiedToken }),
    }),
    h.env
  );
  assert.equal(unverifiedRes.status, 401);

  // Wrong audience rejected with 401
  const wrongAudToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: 'aurem-unrelated-client.apps.googleusercontent.com',
    sub: 'google-sub-owner-999',
    email: 'owner@idstudio.example',
    email_verified: true,
    iat: nowSec - 5,
    exp: nowSec + 300,
  });
  const wrongAudRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: wrongAudToken }),
    }),
    h.env
  );
  assert.equal(wrongAudRes.status, 401);
});

test('3. Session CSRF, Origin check, expiration, logout, and post-logout rejection', async () => {
  const rsa = await createRsaTestIssuer();
  const h = createHarness();
  const worker = createOwnerControlHandler({ jwksProvider: rsa.jwksProvider, nowMs: h.nowMs });

  const nowSec = Math.floor(h.nowMs() / 1000);
  const ownerToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: h.env.GOOGLE_CLIENT_ID,
    sub: 'google-sub-owner-999',
    email: 'owner@idstudio.example',
    email_verified: true,
    iat: nowSec - 5,
    exp: nowSec + 600,
  });

  const loginRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://owner.idstudio.test' },
      body: JSON.stringify({ credential: ownerToken }),
    }),
    h.env
  );
  const cookieVal = extractCookieValue(loginRes.headers.get('set-cookie'), 'idstudio_owner_session');
  assert.ok(cookieVal);
  const { session } = (await loginRes.json()) as { session: { csrfToken: string } };

  // Missing CSRF header fails with 403
  const noCsrf = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/global', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        Cookie: `idstudio_owner_session=${cookieVal}`,
      },
      body: JSON.stringify({ enabled: true, confirm: true }),
    }),
    h.env
  );
  assert.equal(noCsrf.status, 403);

  // Untrusted Origin fails with 403
  const badOrigin = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/global', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-phishing.example',
        Cookie: `idstudio_owner_session=${cookieVal}`,
        'X-CSRF-Token': session.csrfToken,
      },
      body: JSON.stringify({ enabled: true, confirm: true }),
    }),
    h.env
  );
  assert.equal(badOrigin.status, 403);

  // Logout clears cookie and revokes session
  const logoutRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/logout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        Cookie: `idstudio_owner_session=${cookieVal}`,
        'X-CSRF-Token': session.csrfToken,
      },
      body: JSON.stringify({}),
    }),
    h.env
  );
  assert.equal(logoutRes.status, 200);
  assert.ok(logoutRes.headers.get('set-cookie')?.includes('Max-Age=0'));

  // Subsequent overview with revoked cookie fails with 401
  const postLogoutOverview = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/overview', {
      method: 'GET',
      headers: { Cookie: `idstudio_owner_session=${cookieVal}` },
    }),
    h.env
  );
  assert.equal(postLogoutOverview.status, 401);

  // New session + fast-forward past SESSION_TTL_SECONDS (3600s) expires session
  const loginRes2 = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: ownerToken }),
    }),
    h.env
  );
  const cookieVal2 = extractCookieValue(loginRes2.headers.get('set-cookie'), 'idstudio_owner_session');
  h.advanceSeconds(3700);
  const expiredOverview = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/overview', {
      method: 'GET',
      headers: { Cookie: `idstudio_owner_session=${cookieVal2}` },
    }),
    h.env
  );
  assert.equal(expiredOverview.status, 401);
});

test('4, 5, 6. Device registration/challenge/authorize lifecycle, account revocation, and global ON/OFF with fresh auth', async () => {
  const rsa = await createRsaTestIssuer();
  const h = createHarness();
  const worker = createOwnerControlHandler({ jwksProvider: rsa.jwksProvider, nowMs: h.nowMs });

  const nowSec = Math.floor(h.nowMs() / 1000);
  const signOwner = () =>
    rsa.signGoogleIdToken({
      iss: 'https://accounts.google.com',
      aud: h.env.GOOGLE_CLIENT_ID,
      sub: 'google-sub-owner-999',
      email: 'owner@idstudio.example',
      email_verified: true,
      iat: Math.floor(h.nowMs() / 1000) - 5,
      exp: Math.floor(h.nowMs() / 1000) + 600,
    });

  const staffIdToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: h.env.GOOGLE_CLIENT_ID,
    sub: 'google-sub-staff-001',
    email: 'warehouse.lead@store.example',
    email_verified: true,
    name: 'Warehouse Lead',
    iat: nowSec - 5,
    exp: nowSec + 3600,
  });

  // Authenticate owner
  const loginRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: await signOwner() }),
    }),
    h.env
  );
  const cookie = `idstudio_owner_session=${extractCookieValue(loginRes.headers.get('set-cookie'), 'idstudio_owner_session')}`;
  const { session } = (await loginRes.json()) as { session: { csrfToken: string } };
  const adminHeaders = {
    'Content-Type': 'application/json',
    Origin: 'https://owner.idstudio.test',
    Cookie: cookie,
    'X-CSRF-Token': session.csrfToken,
  };

  // Register Android, Windows, Web devices — tamper attempt `approved: true` must be ignored
  const androidKey = await createClientDeviceIdentity();
  const windowsKey = await createClientDeviceIdentity();
  const webKey = await createClientDeviceIdentity();
  const attackerKey = await createClientDeviceIdentity();

  const regAndroid = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        platform: 'android',
        deviceLabel: 'Warehouse Scanner Android',
        osVersion: 'Android 14',
        appVersion: '2.4.0',
        publicKeyJwk: androidKey.publicKeyJwk,
        googleIdToken: staffIdToken,
        approved: true,
        isAdmin: true,
      }),
    }),
    h.env
  );
  assert.equal(regAndroid.status, 200);
  const regAndroidData = (await regAndroid.json()) as {
    status: string;
    accountStatus: string;
    challenge: { challengeId: string; signingPayload: string };
  };
  assert.equal(regAndroidData.status, 'pending');
  assert.equal(regAndroidData.accountStatus, 'pending');

  // Key hijack attempt on same installationId with different public key fails cleanly
  const hijackAttempt = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        platform: 'android',
        publicKeyJwk: attackerKey.publicKeyJwk,
      }),
    }),
    h.env
  );
  assert.equal(hijackAttempt.status, 409);

  // Register Windows & Web too
  const regWin = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-windows-uuid-0002',
        platform: 'windows',
        deviceLabel: 'Backoffice PC 01',
        osVersion: 'Windows 11',
        appVersion: '2.4.0',
        publicKeyJwk: windowsKey.publicKeyJwk,
        googleIdToken: staffIdToken,
      }),
    }),
    h.env
  );
  assert.equal(regWin.status, 200);

  const regWeb = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-web-uuid-0003',
        platform: 'web',
        deviceLabel: 'Manager Chrome PWA',
        osVersion: 'ChromeOS',
        appVersion: '2.4.0',
        publicKeyJwk: webKey.publicKeyJwk,
      }),
    }),
    h.env
  );
  assert.equal(regWeb.status, 200);

  // Client authorize rejected while pending even with valid signature
  const sigPending = await androidKey.signPayload(regAndroidData.challenge.signingPayload);
  const authPendingRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        challengeId: regAndroidData.challenge.challengeId,
        signature: sigPending,
      }),
    }),
    h.env
  );
  assert.equal(authPendingRes.status, 403);

  // Replay of same single-use challengeId rejected with 401
  const replayRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        challengeId: regAndroidData.challenge.challengeId,
        signature: sigPending,
      }),
    }),
    h.env
  );
  assert.equal(replayRes.status, 401);

  // Reject Web device and approve Android + Google account
  assert.equal(
    (
      await worker.fetch(
        new Request('https://owner.idstudio.test/api/admin/device/action', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            installationId: 'inst-web-uuid-0003',
            action: 'reject',
            reason: 'Unverified browser install',
          }),
        }),
        h.env
      )
    ).status,
    200
  );

  assert.equal(
    (
      await worker.fetch(
        new Request('https://owner.idstudio.test/api/admin/device/action', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            installationId: 'inst-android-uuid-0001',
            action: 'approve',
            reason: 'Verified floor scanner',
          }),
        }),
        h.env
      )
    ).status,
    200
  );

  assert.equal(
    (
      await worker.fetch(
        new Request('https://owner.idstudio.test/api/admin/account/action', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            googleSub: 'google-sub-staff-001',
            action: 'approve',
            reason: 'Active warehouse lead',
          }),
        }),
        h.env
      )
    ).status,
    200
  );

  // Request fresh challenge for approved Android device -> verify invalid signature rejected, valid signature issues lease!
  const chgRes1 = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/challenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ installationId: 'inst-android-uuid-0001' }),
    }),
    h.env
  );
  const chg1 = (await chgRes1.json()) as { challengeId: string; signingPayload: string };
  const wrongSig = await attackerKey.signPayload(chg1.signingPayload);
  const invalidSigRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        challengeId: chg1.challengeId,
        signature: wrongSig,
      }),
    }),
    h.env
  );
  assert.equal(invalidSigRes.status, 401);

  const chgRes2 = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/challenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ installationId: 'inst-android-uuid-0001' }),
    }),
    h.env
  );
  const chg2 = (await chgRes2.json()) as { challengeId: string; signingPayload: string };
  const validSig = await androidKey.signPayload(chg2.signingPayload);
  const authOkRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        challengeId: chg2.challengeId,
        signature: validSig,
      }),
    }),
    h.env
  );
  assert.equal(authOkRes.status, 200);
  const authOkBody = (await authOkRes.json()) as { authorized: boolean; leaseToken: string };
  assert.equal(authOkBody.authorized, true);
  const verifiedLease = await verifySignedLeaseToken(
    authOkBody.leaseToken,
    h.env.LEASE_SIGNING_SECRET!,
    h.nowMs()
  );
  assert.equal(verifiedLease.installationId, 'inst-android-uuid-0001');
  assert.equal(verifiedLease.accountSub, 'google-sub-staff-001');

  // Block device -> authorize immediately fails; restore -> authorize succeeds again
  await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/device/action', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ installationId: 'inst-android-uuid-0001', action: 'block', reason: 'Lost tablet' }),
    }),
    h.env
  );
  const chgBlocked = (await (
    await worker.fetch(
      new Request('https://owner.idstudio.test/api/client/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ installationId: 'inst-android-uuid-0001' }),
      }),
      h.env
    )
  ).json()) as { challengeId: string; signingPayload: string };
  const authBlockedRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        challengeId: chgBlocked.challengeId,
        signature: await androidKey.signPayload(chgBlocked.signingPayload),
      }),
    }),
    h.env
  );
  assert.equal(authBlockedRes.status, 403);

  await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/device/action', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ installationId: 'inst-android-uuid-0001', action: 'restore', reason: 'Recovered' }),
    }),
    h.env
  );

  // Revoking Google account blocks linked device authorization; restoring restores access
  await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/account/action', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ googleSub: 'google-sub-staff-001', action: 'revoke', reason: 'Offboarding' }),
    }),
    h.env
  );
  const chgAcctRevoked = (await (
    await worker.fetch(
      new Request('https://owner.idstudio.test/api/client/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ installationId: 'inst-android-uuid-0001' }),
      }),
      h.env
    )
  ).json()) as { challengeId: string; signingPayload: string };
  const authAcctRevoked = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        challengeId: chgAcctRevoked.challengeId,
        signature: await androidKey.signPayload(chgAcctRevoked.signingPayload),
      }),
    }),
    h.env
  );
  assert.equal(authAcctRevoked.status, 403);

  await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/account/action', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ googleSub: 'google-sub-staff-001', action: 'restore', reason: 'Returned' }),
    }),
    h.env
  );

  // Global disable: fails without exact phrase, fails when fresh auth > 300s, succeeds with fresh reauthCredential!
  const missingPhraseRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/global', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: false, confirmationText: 'disable', reason: 'Test' }),
    }),
    h.env
  );
  assert.equal(missingPhraseRes.status, 400);

  h.advanceSeconds(350); // stale auth (> 300s)
  const staleDisableRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/global', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        enabled: false,
        confirmationText: 'DISABLE ID STUDIO',
        reason: 'Maintenance',
      }),
    }),
    h.env
  );
  assert.equal(staleDisableRes.status, 401);

  // Re-auth inline succeeds!
  const freshDisableRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/global', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        enabled: false,
        confirmationText: 'DISABLE ID STUDIO',
        reason: 'Emergency pause',
        reauthCredential: await signOwner(),
      }),
    }),
    h.env
  );
  assert.equal(freshDisableRes.status, 200);

  // Client authorize rejected globally
  const chgGlobalOff = (await (
    await worker.fetch(
      new Request('https://owner.idstudio.test/api/client/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ installationId: 'inst-android-uuid-0001' }),
      }),
      h.env
    )
  ).json()) as { challengeId: string; signingPayload: string };
  const authGlobalOff = await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/authorize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-android-uuid-0001',
        challengeId: chgGlobalOff.challengeId,
        signature: await androidKey.signPayload(chgGlobalOff.signingPayload),
      }),
    }),
    h.env
  );
  assert.equal(authGlobalOff.status, 403);

  // Re-enable global access
  assert.equal(
    (
      await worker.fetch(
        new Request('https://owner.idstudio.test/api/admin/global', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ enabled: true, confirm: true, reason: 'Resumed' }),
        }),
        h.env
      )
    ).status,
    200
  );
});

test('7 & 8. Unauthenticated requests, rate limiting, and Durable Object persistence across restart', async () => {
  const rsa = await createRsaTestIssuer();
  const h = createHarness();
  const worker = createOwnerControlHandler({ jwksProvider: rsa.jwksProvider, nowMs: h.nowMs });

  // Unauthenticated endpoints denied cleanly
  assert.equal(
    (
      await worker.fetch(
        new Request('https://owner.idstudio.test/api/admin/overview', { method: 'GET' }),
        h.env
      )
    ).status,
    401
  );
  assert.equal(
    (
      await worker.fetch(
        new Request('https://owner.idstudio.test/api/admin/device/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ installationId: 'inst-1', action: 'approve' }),
        }),
        h.env
      )
    ).status,
    401
  );

  // Rate limit check: 21st rapid auth request from same IP returns 429
  for (let i = 0; i < 20; i++) {
    const attempt = await worker.fetch(
      new Request('https://owner.idstudio.test/api/admin/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({ credential: 'invalid-jwt-token' }),
      }),
      h.env
    );
    assert.equal(attempt.status, 401);
  }
  const throttled = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
      body: JSON.stringify({ credential: 'invalid-jwt-token' }),
    }),
    h.env
  );
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) >= 1);

  // Seed state, simulate full Worker + DO restart against same backing store
  const nowSec = Math.floor(h.nowMs() / 1000);
  const ownerToken = await rsa.signGoogleIdToken({
    iss: 'https://accounts.google.com',
    aud: h.env.GOOGLE_CLIENT_ID,
    sub: 'google-sub-owner-999',
    email: 'owner@idstudio.example',
    email_verified: true,
    iat: nowSec - 5,
    exp: nowSec + 1800,
  });
  const loginRes = await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' },
      body: JSON.stringify({ credential: ownerToken }),
    }),
    h.env
  );
  const cookie = `idstudio_owner_session=${extractCookieValue(loginRes.headers.get('set-cookie'), 'idstudio_owner_session')}`;
  const { session } = (await loginRes.json()) as { session: { csrfToken: string } };

  const devKey = await createClientDeviceIdentity();
  await worker.fetch(
    new Request('https://owner.idstudio.test/api/client/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: 'inst-persist-check-9001',
        platform: 'windows',
        deviceLabel: 'Persistence Check Terminal',
        osVersion: 'Windows 11',
        appVersion: '2.4.0',
        publicKeyJwk: devKey.publicKeyJwk,
      }),
    }),
    h.env
  );

  await worker.fetch(
    new Request('https://owner.idstudio.test/api/admin/device/action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': session.csrfToken,
      },
      body: JSON.stringify({
        installationId: 'inst-persist-check-9001',
        action: 'approve',
        reason: 'Persist across DO restart',
      }),
    }),
    h.env
  );

  // Evict in-memory DO instance & re-instantiate worker from backingStore
  h.restartDurableObject();
  const freshHarness = createHarness({
    backingStore: h.backingStore,
    initialTimeMs: h.nowMs() + 5000,
  });
  const restartedWorker = createOwnerControlHandler({
    jwksProvider: rsa.jwksProvider,
    nowMs: freshHarness.nowMs,
  });

  const persistedOverview = await restartedWorker.fetch(
    new Request('https://owner.idstudio.test/api/admin/overview', {
      method: 'GET',
      headers: { Cookie: cookie },
    }),
    freshHarness.env
  );
  assert.equal(persistedOverview.status, 200);
  const overviewData = (await persistedOverview.json()) as {
    stats: { totalDevices: number; approvedDevices: number };
    devices: Array<{ installationId: string; status: string }>;
    auditLogs: Array<{ action: string }>;
  };

  assert.equal(overviewData.stats.totalDevices, 1);
  assert.equal(overviewData.stats.approvedDevices, 1);
  assert.equal(overviewData.devices[0]?.installationId, 'inst-persist-check-9001');
  assert.equal(overviewData.devices[0]?.status, 'approved');
  assert.ok(
    overviewData.auditLogs.some((e) => e.action === 'device.approve'),
    'Audit trail must persist across DO restarts'
  );
});
