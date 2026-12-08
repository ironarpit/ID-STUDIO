import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { toBase64Url } from '../owner-control/worker/src/crypto';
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

async function createPreApprovalHarness() {
  clearGoogleJwksCache();
  let now = 1_785_000_000_000;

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
  rsaPub.kid = 'preapprove-kid';
  rsaPub.use = 'sig';
  rsaPub.alg = 'RS256';

  const signGoogleToken = async (claims: Record<string, unknown>) => {
    const enc = new TextEncoder();
    const header = toBase64Url(
      enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'preapprove-kid' }))
    );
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
    toString: () => 'do-preapprove',
    equals: (o) => o.toString() === 'do-preapprove',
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
        fetch: (input, init) =>
          doObj!.fetch(input instanceof Request ? input : new Request(input, init)),
      };
    },
  };

  const env: WorkerEnv = {
    OWNER_CONTROL_DO: namespace,
    APP_ENV: 'test',
    GOOGLE_CLIENT_ID: 'idstudio-web.apps.googleusercontent.com',
    GOOGLE_ANDROID_CLIENT_ID: 'idstudio-web.apps.googleusercontent.com',
    GOOGLE_DESKTOP_CLIENT_ID: 'idstudio-desktop.apps.googleusercontent.com',
    OWNER_GOOGLE_SUB: 'owner-sub-preapprove',
    OWNER_GOOGLE_EMAIL: 'owner@idstudio.app',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    LEASE_SIGNING_PRIVATE_JWK: JSON.stringify(leasePrivateJwk),
    LEASE_SIGNING_PUBLIC_JWK: JSON.stringify(leasePublicJwk),
    LEASE_TTL_SECONDS: '86400',
    OFFLINE_GRACE_MAX_SECONDS: '259200',
    CHALLENGE_TTL_SECONDS: '120',
  };

  const handler = createOwnerControlHandler({
    jwksProvider: { fetchJwks: async () => [rsaPub] },
    nowMs: () => now,
  });

  const workerFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    return handler.fetch(req, env);
  };

  // Sign in owner session once and grab cookie + CSRF token
  const ownerIdToken = await signGoogleToken({
    iss: 'https://accounts.google.com',
    aud: 'idstudio-web.apps.googleusercontent.com',
    sub: 'owner-sub-preapprove',
    email: 'owner@idstudio.app',
    email_verified: true,
    name: 'ID STUDIO Owner',
    iat: Math.floor(now / 1000) - 10,
    exp: Math.floor(now / 1000) + 3600,
  });
  const loginRes = await workerFetch('https://control.idstudio.test/api/admin/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://control.idstudio.test' },
    body: JSON.stringify({ credential: ownerIdToken }),
  });
  assert.equal(loginRes.status, 200);
  const rawSetCookie = loginRes.headers.get('set-cookie') || '';
  const cookiePair = rawSetCookie.split(';')[0];

  const ovRes = await workerFetch('https://control.idstudio.test/api/admin/overview', {
    method: 'GET',
    headers: { Cookie: cookiePair },
  });
  const ovData = (await ovRes.json()) as { session: { csrfToken: string } };

  return {
    now: () => now,
    advanceMs: (delta: number) => {
      now += delta;
    },
    leasePublicJwk,
    signGoogleToken,
    workerFetch,
    ownerCookie: cookiePair,
    ownerCsrf: ovData.session.csrfToken,
  };
}

function createMemoryClientBridge(params: {
  installationId: string;
  platform: 'android' | 'windows';
  deviceLabel: string;
  getIdToken: () => Promise<{ idToken: string; email: string; displayName: string }>;
}): { bridge: CentralControlNativeBridge; vault: Map<string, string> } {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKeyJwk = pair.publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const vault = new Map<string, string>();

  const bridge: CentralControlNativeBridge = {
    getDeviceIdentity: async () => ({
      installationId: params.installationId,
      platform: params.platform,
      deviceLabel: params.deviceLabel,
      osVersion: params.platform === 'android' ? 'Android 14' : 'Windows 11',
      appVersion: '1.0.0',
      hardwareBacked: true,
      publicKeyJwk,
    }),
    signChallenge: async (signingPayload: string) => {
      const sig = crypto.sign('sha256', Buffer.from(signingPayload, 'utf8'), {
        key: pair.privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      return toBase64Url(sig);
    },
    signInWithGoogle: async () => {
      const tok = await params.getIdToken();
      return {
        idToken: tok.idToken,
        email: tok.email,
        displayName: tok.displayName,
      };
    },
    saveEncryptedState: async (key: string, value: string) => {
      vault.set(key, value);
    },
    loadEncryptedState: async (key: string) => vault.get(key) ?? null,
    clearEncryptedState: async (key: string) => {
      vault.delete(key);
    },
  };

  return { bridge, vault };
}

test('1. Pre-approve endpoint rejects unauthenticated, invalid-CSRF, and malformed email requests', async () => {
  const h = await createPreApprovalHarness();

  const noAuth = await h.workerFetch('https://control.idstudio.test/api/admin/account/preapprove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://control.idstudio.test' },
    body: JSON.stringify({ email: 'user@company.com' }),
  });
  assert.equal(noAuth.status, 401);

  const badCsrf = await h.workerFetch('https://control.idstudio.test/api/admin/account/preapprove', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': 'wrong-csrf',
    },
    body: JSON.stringify({ email: 'user@company.com' }),
  });
  assert.equal(badCsrf.status, 403);

  const badEmail = await h.workerFetch('https://control.idstudio.test/api/admin/account/preapprove', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({ email: 'not-an-email' }),
  });
  assert.equal(badEmail.status, 400);
});

test('2. Non-pre-approved accounts stay Pending by default and require BOTH account & device approval', async () => {
  const h = await createPreApprovalHarness();
  let online = true;

  const { bridge } = createMemoryClientBridge({
    installationId: 'android_pending_default_001',
    platform: 'android',
    deviceLabel: 'Pixel Default User',
    getIdToken: async () => ({
      idToken: await h.signGoogleToken({
        iss: 'https://accounts.google.com',
        aud: 'idstudio-web.apps.googleusercontent.com',
        sub: 'user-default-pending-sub',
        email: 'newbie@company.com',
        email_verified: true,
        name: 'New User',
        iat: Math.floor(h.now() / 1000) - 5,
        exp: Math.floor(h.now() / 1000) + 3600,
      }),
      email: 'newbie@company.com',
      displayName: 'New User',
    }),
  });

  const client = new CentralControlClient({
    config: {
      ...getCentralControlConfig({
        env: {
          VITE_CENTRAL_CONTROL_ENABLED: 'true',
          VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
          VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: 'idstudio-web.apps.googleusercontent.com',
        },
        platform: 'android',
      }),
      pinnedLeasePublicKeyJwk: h.leasePublicJwk,
    },
    nativeBridge: bridge,
    fetchFn: h.workerFetch,
    nowMs: h.now,
    isOnline: () => online,
  });

  const regSnap = await client.signInWithGoogleAndRegister();
  assert.equal(regSnap.authorized, false);
  assert.equal(regSnap.screen, 'pending_approval');

  // Verify account was created in `pending` state (not pre_approved / approved)
  const ovRes = await h.workerFetch('https://control.idstudio.test/api/admin/overview', {
    method: 'GET',
    headers: { Cookie: h.ownerCookie },
  });
  const ov = (await ovRes.json()) as {
    accounts: Array<{ email: string; status: string }>;
    devices: Array<{ installationId: string; status: string }>;
  };
  assert.equal(ov.accounts.find((a) => a.email === 'newbie@company.com')?.status, 'pending');
  assert.equal(ov.devices.find((d) => d.installationId === 'android_pending_default_001')?.status, 'pending');

  // Owner approves DEVICE ONLY — account is STILL pending -> user MUST remain locked out!
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      installationId: 'android_pending_default_001',
      action: 'approve',
      reason: 'Approve device before account check',
    }),
  });

  const deniedOnlyDevice = await client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(deniedOnlyDevice.authorized, false);
  assert.equal(deniedOnlyDevice.serverCode, 'account_pending');
  assert.equal(deniedOnlyDevice.screen, 'pending_approval');

  // Now approve the account too -> authorized!
  await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      googleSub: 'user-default-pending-sub',
      action: 'approve',
      reason: 'Now approve account',
    }),
  });

  const authorizedBoth = await client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(authorizedBoth.authorized, true);
  assert.equal(authorizedBoth.screen, 'authorized');
});

test('3. Pre-approved email authorizes account on verified Google login, NEVER auto-approves devices, and enforces multi-device revocation on reconnect', async () => {
  const h = await createPreApprovalHarness();
  let androidOnline = true;
  let windowsOnline = true;

  // Step A: Owner pre-approves Alice by email (with mixed case + whitespace)
  const preRes = await h.workerFetch('https://control.idstudio.test/api/admin/account/preapprove', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      email: '  Alice.Floor@Company.COM  ',
      reason: 'Pre-authorized warehouse lead',
    }),
  });
  assert.equal(preRes.status, 200);
  const preJson = (await preRes.json()) as {
    account: { email: string; googleSub: string | null; status: string };
  };
  assert.equal(preJson.account.email, 'alice.floor@company.com');
  assert.equal(preJson.account.googleSub, null);
  assert.equal(preJson.account.status, 'pre_approved');

  // Step B: Alice signs in on Android APK
  const makeAliceToken = () =>
    h.signGoogleToken({
      iss: 'https://accounts.google.com',
      aud: 'idstudio-web.apps.googleusercontent.com',
      sub: 'alice-google-sub-777',
      email: 'alice.floor@company.com',
      email_verified: true,
      name: 'Alice Floor',
      iat: Math.floor(h.now() / 1000) - 5,
      exp: Math.floor(h.now() / 1000) + 3600,
    });

  const androidBridge = createMemoryClientBridge({
    installationId: 'android_alice_device_01',
    platform: 'android',
    deviceLabel: 'Alice Android Scanner',
    getIdToken: async () => ({
      idToken: await makeAliceToken(),
      email: 'alice.floor@company.com',
      displayName: 'Alice Floor',
    }),
  });

  const androidClient = new CentralControlClient({
    config: {
      ...getCentralControlConfig({
        env: {
          VITE_CENTRAL_CONTROL_ENABLED: 'true',
          VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
          VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: 'idstudio-web.apps.googleusercontent.com',
        },
        platform: 'android',
      }),
      pinnedLeasePublicKeyJwk: h.leasePublicJwk,
    },
    nativeBridge: androidBridge.bridge,
    fetchFn: h.workerFetch,
    nowMs: h.now,
    isOnline: () => androidOnline,
  });

  // Account promotes to `approved`, BUT device MUST remain `pending`!
  const androidReg = await androidClient.signInWithGoogleAndRegister();
  assert.equal(androidReg.authorized, false);
  assert.equal(androidReg.serverCode, 'device_pending');
  assert.equal(androidReg.screen, 'pending_approval');

  const ovAfterReg = await (
    await h.workerFetch('https://control.idstudio.test/api/admin/overview', {
      method: 'GET',
      headers: { Cookie: h.ownerCookie },
    })
  ).json() as {
    stats: { approvedAccounts: number; preApprovedAccounts: number; pendingDevices: number };
    accounts: Array<{ email: string; googleSub: string | null; status: string }>;
  };
  assert.equal(ovAfterReg.stats.preApprovedAccounts, 0);
  assert.equal(ovAfterReg.stats.approvedAccounts, 1);
  assert.equal(ovAfterReg.stats.pendingDevices, 1);
  assert.equal(ovAfterReg.accounts[0].googleSub, 'alice-google-sub-777');
  assert.equal(ovAfterReg.accounts[0].status, 'approved');

  // Step C: Owner approves Alice's Android device -> Android authorizes & gets offline lease
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      installationId: 'android_alice_device_01',
      action: 'approve',
      reason: 'Verified physical scanner',
    }),
  });
  const androidAuth = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(androidAuth.authorized, true);

  // Step D: Alice ALSO logs in from a brand-new Windows PC -> new Windows device MUST STILL require separate owner approval!
  const windowsBridge = createMemoryClientBridge({
    installationId: 'windows_alice_device_02',
    platform: 'windows',
    deviceLabel: 'Alice Office PC',
    getIdToken: async () => ({
      idToken: await h.signGoogleToken({
        iss: 'https://accounts.google.com',
        aud: 'idstudio-desktop.apps.googleusercontent.com',
        sub: 'alice-google-sub-777',
        email: 'alice.floor@company.com',
        email_verified: true,
        name: 'Alice Floor',
        iat: Math.floor(h.now() / 1000) - 5,
        exp: Math.floor(h.now() / 1000) + 3600,
      }),
      email: 'alice.floor@company.com',
      displayName: 'Alice Floor',
    }),
  });

  const windowsClient = new CentralControlClient({
    config: {
      ...getCentralControlConfig({
        env: {
          VITE_CENTRAL_CONTROL_ENABLED: 'true',
          VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
          VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID: 'idstudio-desktop.apps.googleusercontent.com',
        },
        platform: 'windows',
      }),
      pinnedLeasePublicKeyJwk: h.leasePublicJwk,
    },
    nativeBridge: windowsBridge.bridge,
    fetchFn: h.workerFetch,
    nowMs: h.now,
    isOnline: () => windowsOnline,
  });

  const winReg = await windowsClient.signInWithGoogleAndRegister();
  assert.equal(winReg.authorized, false);
  assert.equal(winReg.serverCode, 'device_pending');

  // Approve Windows device -> both devices authorized!
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      installationId: 'windows_alice_device_02',
      action: 'approve',
      reason: 'Verified Alice desktop',
    }),
  });
  const winAuth = await windowsClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(winAuth.authorized, true);

  // Step E: Put both offline, then owner immediately REVOKES Alice's account
  androidOnline = false;
  windowsOnline = false;

  const revokeRes = await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      googleSub: 'alice-google-sub-777',
      action: 'revoke',
      reason: 'Staff offboarding',
    }),
  });
  assert.equal(revokeRes.status, 200);
  const revokeData = (await revokeRes.json()) as { affectedDevices: number };
  assert.equal(revokeData.affectedDevices, 2);

  // While still offline inside active lease/grace window, signed offline lease rules still allow offline operation
  h.advanceMs(2 * 60 * 60 * 1000);
  const androidStillOffline = await androidClient.evaluateAccess();
  assert.equal(androidStillOffline.authorized, true);
  assert.equal(androidStillOffline.offlineMode, true);

  // As soon as Android & Windows reconnect (startup / online refresh), revocation is enforced immediately!
  androidOnline = true;
  windowsOnline = true;

  const androidReconnect = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(androidReconnect.authorized, false);
  assert.equal(androidReconnect.serverCode, 'account_revoked');
  assert.equal(androidReconnect.screen, 'access_denied');

  const windowsReconnect = await windowsClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(windowsReconnect.authorized, false);
  assert.equal(windowsReconnect.serverCode, 'account_revoked');
  assert.equal(windowsReconnect.screen, 'access_denied');

  // Even going offline again cannot recover old cached lease once revocation was observed
  androidOnline = false;
  const androidOfflineAfterRevoke = await androidClient.evaluateAccess();
  assert.equal(androidOfflineAfterRevoke.authorized, false);
  assert.equal(androidOfflineAfterRevoke.serverCode, 'account_revoked');
});

test('4. Rejecting or revoking a pre-approved email prevents auto-approval on login, and reinstall/account-switch cannot bypass approval', async () => {
  const h = await createPreApprovalHarness();

  // Pre-approve contractor, then immediately reject pre-approval BEFORE contractor signs in
  await h.workerFetch('https://control.idstudio.test/api/admin/account/preapprove', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({ email: 'contractor@company.com' }),
  });

  const rejRes = await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      email: 'contractor@company.com',
      action: 'reject',
      reason: 'Contract cancelled',
    }),
  });
  assert.equal(rejRes.status, 200);
  const rejJson = (await rejRes.json()) as { account: { status: string; googleSub: string | null } };
  assert.equal(rejJson.account.status, 'rejected');
  assert.equal(rejJson.account.googleSub, null);

  // Contractor attempts Google sign-in on Android -> MUST stay rejected and device pending
  const contractorBridge = createMemoryClientBridge({
    installationId: 'android_contractor_01',
    platform: 'android',
    deviceLabel: 'Contractor Phone',
    getIdToken: async () => ({
      idToken: await h.signGoogleToken({
        iss: 'https://accounts.google.com',
        aud: 'idstudio-web.apps.googleusercontent.com',
        sub: 'contractor-sub-999',
        email: 'contractor@company.com',
        email_verified: true,
        name: 'Contractor User',
        iat: Math.floor(h.now() / 1000) - 5,
        exp: Math.floor(h.now() / 1000) + 3600,
      }),
      email: 'contractor@company.com',
      displayName: 'Contractor User',
    }),
  });

  const contractorClient = new CentralControlClient({
    config: {
      ...getCentralControlConfig({
        env: {
          VITE_CENTRAL_CONTROL_ENABLED: 'true',
          VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
          VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: 'idstudio-web.apps.googleusercontent.com',
        },
        platform: 'android',
      }),
      pinnedLeasePublicKeyJwk: h.leasePublicJwk,
    },
    nativeBridge: contractorBridge.bridge,
    fetchFn: h.workerFetch,
    nowMs: h.now,
    isOnline: () => true,
  });

  const contractorAttempt = await contractorClient.signInWithGoogleAndRegister();
  assert.equal(contractorAttempt.authorized, false);
  assert.equal(contractorAttempt.serverCode, 'device_pending');

  // Even if owner approves the device accidentally, contractor account is still `rejected` -> denied!
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      installationId: 'android_contractor_01',
      action: 'approve',
      reason: 'Check account lock when device approved',
    }),
  });
  const checkAfterDeviceApprove = await contractorClient.evaluateAccess({
    forceOnlineRefresh: true,
  });
  assert.equal(checkAfterDeviceApprove.authorized, false);
  assert.equal(checkAfterDeviceApprove.serverCode, 'account_rejected');
  assert.equal(checkAfterDeviceApprove.screen, 'access_denied');

  // Account switching on an already-approved device to a different pre-approved account -> `account_mismatch`
  await h.workerFetch('https://control.idstudio.test/api/admin/account/preapprove', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({ email: 'fresh-preapproved@company.com' }),
  });

  const hijackedBridge = createMemoryClientBridge({
    installationId: 'android_contractor_01', // same installationId, different key OR reused bridge
    platform: 'android',
    deviceLabel: 'Contractor Phone',
    getIdToken: async () => ({
      idToken: await h.signGoogleToken({
        iss: 'https://accounts.google.com',
        aud: 'idstudio-web.apps.googleusercontent.com',
        sub: 'fresh-preapproved-sub-888',
        email: 'fresh-preapproved@company.com',
        email_verified: true,
        name: 'Fresh Preapproved',
        iat: Math.floor(h.now() / 1000) - 5,
        exp: Math.floor(h.now() / 1000) + 3600,
      }),
      email: 'fresh-preapproved@company.com',
      displayName: 'Fresh Preapproved',
    }),
  });
  // Reuse original hardware bridge key while switching Google account (simulates "Switch Google Account")
  contractorBridge.bridge.signInWithGoogle = hijackedBridge.bridge.signInWithGoogle;
  const switchedSnap = await contractorClient.switchGoogleAccount();
  assert.equal(switchedSnap.screen, 'google_signin');
  const switchedAuth = await contractorClient.signInWithGoogleAndRegister();
  assert.equal(switchedAuth.authorized, false);
  assert.equal(switchedAuth.serverCode, 'account_mismatch');
});

test('5. Owner Dashboard Pre-Approve UI and core app storage safeguards remain intact', () => {
  const accountsView = fs.readFileSync(
    path.resolve('owner-control/dashboard/src/components/AccountsView.tsx'),
    'utf8'
  );
  assert.ok(accountsView.includes('Pre-Approve User'));
  assert.ok(accountsView.includes("value=\"pre_approved\""));
  assert.ok(accountsView.includes("value=\"rejected\""));
  assert.ok(accountsView.includes("value=\"revoked\""));

  const storageSrc = fs.readFileSync(path.resolve('src/utils/indexedDB.ts'), 'utf8');
  assert.ok(storageSrc.includes('BSMIQOfflineOnlyDB_v1'));
  assert.ok(storageSrc.includes('DB_VERSION = 18'));
});
