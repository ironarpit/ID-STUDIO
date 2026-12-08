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

async function createAutoApprovalHarness() {
  clearGoogleJwksCache();
  let now = 1_790_000_000_000;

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
  rsaPub.kid = 'autoapprove-kid';
  rsaPub.use = 'sig';
  rsaPub.alg = 'RS256';

  const signGoogleToken = async (claims: Record<string, unknown>) => {
    const enc = new TextEncoder();
    const header = toBase64Url(
      enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'autoapprove-kid' }))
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
    toString: () => 'do-autoapprove',
    equals: (o) => o.toString() === 'do-autoapprove',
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
    OWNER_GOOGLE_SUB: 'owner-sub-autoapprove',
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

  const ownerIdToken = await signGoogleToken({
    iss: 'https://accounts.google.com',
    aud: 'idstudio-web.apps.googleusercontent.com',
    sub: 'owner-sub-autoapprove',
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
  const ownerCookie = rawSetCookie.split(';')[0];

  const ovRes = await workerFetch('https://control.idstudio.test/api/admin/overview', {
    method: 'GET',
    headers: { Cookie: ownerCookie },
  });
  const ovData = (await ovRes.json()) as { session: { csrfToken: string } };
  const ownerCsrf = ovData.session.csrfToken;

  const setApprovalPolicy = async (
    autoApproveAccounts: boolean,
    autoApproveDevices: boolean,
    reason = 'Test policy toggle'
  ) => {
    const res = await workerFetch('https://control.idstudio.test/api/admin/approval-policy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://control.idstudio.test',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ autoApproveAccounts, autoApproveDevices, reason }),
    });
    assert.equal(res.status, 200);
    return res.json() as Promise<{
      ok: boolean;
      approvalPolicy: { autoApproveAccounts: boolean; autoApproveDevices: boolean };
    }>;
  };

  const getOverview = async () => {
    const res = await workerFetch('https://control.idstudio.test/api/admin/overview', {
      method: 'GET',
      headers: { Cookie: ownerCookie },
    });
    assert.equal(res.status, 200);
    return res.json() as Promise<{
      approvalPolicy: { autoApproveAccounts: boolean; autoApproveDevices: boolean };
      accounts: Array<{
        email: string;
        googleSub: string | null;
        status: string;
        approvalMethod?: string | null;
        firstSeenAt?: string | null;
        lastSeenAt?: string | null;
        lastPlatform?: string | null;
      }>;
      devices: Array<{
        installationId: string;
        platform: string;
        status: string;
        approvalMethod?: string | null;
        firstSeenAt?: string | null;
        lastSeenAt?: string | null;
        linkedAccountSub?: string | null;
      }>;
      auditLogs: Array<{ action: string; outcome: string; detail: string }>;
    }>;
  };

  return {
    now: () => now,
    advanceMs: (delta: number) => {
      now += delta;
    },
    leasePublicJwk,
    signGoogleToken,
    workerFetch,
    ownerCookie,
    ownerCsrf,
    setApprovalPolicy,
    getOverview,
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

function createTestClient(params: {
  h: Awaited<ReturnType<typeof createAutoApprovalHarness>>;
  platform: 'android' | 'windows';
  installationId: string;
  deviceLabel: string;
  sub: string;
  email: string;
  displayName: string;
  isOnline?: () => boolean;
}) {
  const aud =
    params.platform === 'android'
      ? 'idstudio-web.apps.googleusercontent.com'
      : 'idstudio-desktop.apps.googleusercontent.com';
  const mem = createMemoryClientBridge({
    installationId: params.installationId,
    platform: params.platform,
    deviceLabel: params.deviceLabel,
    getIdToken: async () => ({
      idToken: await params.h.signGoogleToken({
        iss: 'https://accounts.google.com',
        aud,
        sub: params.sub,
        email: params.email,
        email_verified: true,
        name: params.displayName,
        iat: Math.floor(params.h.now() / 1000) - 5,
        exp: Math.floor(params.h.now() / 1000) + 3600,
      }),
      email: params.email,
      displayName: params.displayName,
    }),
  });

  const client = new CentralControlClient({
    config: {
      ...getCentralControlConfig({
        env: {
          VITE_CENTRAL_CONTROL_ENABLED: 'true',
          VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
          ...(params.platform === 'android'
            ? { VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: aud }
            : { VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID: aud }),
        },
        platform: params.platform,
      }),
      pinnedLeasePublicKeyJwk: params.h.leasePublicJwk,
    },
    nativeBridge: mem.bridge,
    fetchFn: params.h.workerFetch,
    nowMs: params.h.now,
    isOnline: params.isOnline ?? (() => true),
  });

  return { client, mem };
}

test('1. Approval policy endpoints enforce owner auth, CSRF, boolean validation, and audit logging', async () => {
  const h = await createAutoApprovalHarness();

  const noAuthGet = await h.workerFetch('https://control.idstudio.test/api/admin/approval-policy', {
    method: 'GET',
  });
  assert.equal(noAuthGet.status, 401);

  const authGet = await h.workerFetch('https://control.idstudio.test/api/admin/approval-policy', {
    method: 'GET',
    headers: { Cookie: h.ownerCookie },
  });
  assert.equal(authGet.status, 200);
  const initialPolicy = (await authGet.json()) as {
    approvalPolicy: { autoApproveAccounts: boolean; autoApproveDevices: boolean };
  };
  assert.equal(initialPolicy.approvalPolicy.autoApproveAccounts, false);
  assert.equal(initialPolicy.approvalPolicy.autoApproveDevices, false);

  const noCsrfPost = await h.workerFetch('https://control.idstudio.test/api/admin/approval-policy', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': 'wrong-csrf',
    },
    body: JSON.stringify({ autoApproveAccounts: true, autoApproveDevices: true }),
  });
  assert.equal(noCsrfPost.status, 403);

  const badTypePost = await h.workerFetch('https://control.idstudio.test/api/admin/approval-policy', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({ autoApproveAccounts: 'yes', autoApproveDevices: 1 }),
  });
  assert.equal(badTypePost.status, 400);

  const validPost = await h.setApprovalPolicy(true, false, 'Enable accounts only');
  assert.equal(validPost.approvalPolicy.autoApproveAccounts, true);
  assert.equal(validPost.approvalPolicy.autoApproveDevices, false);

  const ov = await h.getOverview();
  assert.equal(ov.approvalPolicy.autoApproveAccounts, true);
  assert.equal(ov.approvalPolicy.autoApproveDevices, false);
  assert.ok(ov.auditLogs.some((evt) => evt.action === 'policy.approval.updated'));
});

test('2. Independent switches work cleanly when only one is ON (Accounts ON/Devices OFF and vice versa)', async () => {
  const h = await createAutoApprovalHarness();

  // Case A: Auto Accounts ON, Auto Devices OFF
  await h.setApprovalPolicy(true, false);
  const androidA = createTestClient({
    h,
    platform: 'android',
    installationId: 'android_half_auto_001',
    deviceLabel: 'Half Auto Phone',
    sub: 'sub-half-a',
    email: 'half-a@company.com',
    displayName: 'Half A',
  });
  const regA = await androidA.client.signInWithGoogleAndRegister();
  assert.equal(regA.authorized, false);
  assert.equal(regA.serverCode, 'device_pending');

  let ov = await h.getOverview();
  const acctA = ov.accounts.find((a) => a.email === 'half-a@company.com');
  const devA = ov.devices.find((d) => d.installationId === 'android_half_auto_001');
  assert.equal(acctA?.status, 'approved');
  assert.equal(acctA?.approvalMethod, 'automatic');
  assert.equal(devA?.status, 'pending');
  assert.equal(devA?.approvalMethod ?? null, null);

  // Case B: Auto Accounts OFF, Auto Devices ON
  await h.setApprovalPolicy(false, true);
  const winB = createTestClient({
    h,
    platform: 'windows',
    installationId: 'windows_half_auto_002',
    deviceLabel: 'Half Auto PC',
    sub: 'sub-half-b',
    email: 'half-b@company.com',
    displayName: 'Half B',
  });
  const regB = await winB.client.signInWithGoogleAndRegister();
  assert.equal(regB.authorized, false);
  assert.equal(regB.serverCode, 'account_pending');

  ov = await h.getOverview();
  const acctB = ov.accounts.find((a) => a.email === 'half-b@company.com');
  const devB = ov.devices.find((d) => d.installationId === 'windows_half_auto_002');
  assert.equal(acctB?.status, 'pending');
  assert.equal(acctB?.approvalMethod ?? null, null);
  assert.equal(devB?.status, 'approved');
  assert.equal(devB?.approvalMethod, 'automatic');
});

test('3. Both switches ON immediately unlocks Android APK & Windows EXE on first sign-in with signed leases & offline grace', async () => {
  const h = await createAutoApprovalHarness();
  await h.setApprovalPolicy(true, true, 'Full onboarding open');

  let androidOnline = true;
  let windowsOnline = true;

  const android = createTestClient({
    h,
    platform: 'android',
    installationId: 'android_full_auto_001',
    deviceLabel: 'Store Scanner Android',
    sub: 'sub-staff-android',
    email: 'staff.android@company.com',
    displayName: 'Staff Android',
    isOnline: () => androidOnline,
  });

  const windows = createTestClient({
    h,
    platform: 'windows',
    installationId: 'windows_full_auto_001',
    deviceLabel: 'Backoffice PC',
    sub: 'sub-staff-windows',
    email: 'staff.windows@company.com',
    displayName: 'Staff Windows',
    isOnline: () => windowsOnline,
  });

  const androidSnap = await android.client.signInWithGoogleAndRegister();
  assert.equal(androidSnap.authorized, true);
  assert.equal(androidSnap.screen, 'authorized');
  assert.equal(androidSnap.offlineMode, false);

  const winSnap = await windows.client.signInWithGoogleAndRegister();
  assert.equal(winSnap.authorized, true);
  assert.equal(winSnap.screen, 'authorized');
  assert.equal(winSnap.offlineMode, false);

  // Verify dashboard records include approvalMethod='automatic', platform, firstSeenAt, lastSeenAt
  const ov = await h.getOverview();
  const aAcct = ov.accounts.find((a) => a.email === 'staff.android@company.com');
  const aDev = ov.devices.find((d) => d.installationId === 'android_full_auto_001');
  const wAcct = ov.accounts.find((a) => a.email === 'staff.windows@company.com');
  const wDev = ov.devices.find((d) => d.installationId === 'windows_full_auto_001');
  assert.equal(aAcct?.approvalMethod, 'automatic');
  assert.equal(aAcct?.lastPlatform, 'android');
  assert.ok(aAcct?.firstSeenAt);
  assert.ok(aAcct?.lastSeenAt);
  assert.equal(aDev?.approvalMethod, 'automatic');
  assert.ok(aDev?.firstSeenAt);
  assert.equal(wAcct?.approvalMethod, 'automatic');
  assert.equal(wAcct?.lastPlatform, 'windows');
  assert.equal(wDev?.approvalMethod, 'automatic');

  // Turning switches OFF afterwards keeps already-approved users working!
  await h.setApprovalPolicy(false, false, 'Close self-service onboarding');
  const androidAfterDisable = await android.client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(androidAfterDisable.authorized, true);

  // Verify offline 24h lease & 72h grace remain intact
  androidOnline = false;
  windowsOnline = false;
  h.advanceMs(30 * 60 * 60 * 1000); // 30h -> beyond 24h lease, inside 72h grace
  const offlineGraceSnap = await android.client.evaluateAccess();
  assert.equal(offlineGraceSnap.authorized, true);
  assert.equal(offlineGraceSnap.offlineMode, true);
});

test('4. Turning switches ON never retroactively auto-approves previously pending accounts or devices', async () => {
  const h = await createAutoApprovalHarness();
  // Policy starts OFF/OFF
  const legacyClient = createTestClient({
    h,
    platform: 'android',
    installationId: 'android_legacy_pending_01',
    deviceLabel: 'Legacy Pending Phone',
    sub: 'sub-legacy-pending',
    email: 'legacy@company.com',
    displayName: 'Legacy User',
  });

  const firstAttempt = await legacyClient.client.signInWithGoogleAndRegister();
  assert.equal(firstAttempt.authorized, false);
  assert.equal(firstAttempt.screen, 'pending_approval');

  // Now turn BOTH switches ON
  await h.setApprovalPolicy(true, true, 'Enable auto approval for future users');

  // Re-registering / retrying with the already-pending account + device MUST remain pending!
  const retryAttempt = await legacyClient.client.signInWithGoogleAndRegister();
  assert.equal(retryAttempt.authorized, false);
  assert.equal(retryAttempt.screen, 'pending_approval');

  const ov = await h.getOverview();
  assert.equal(ov.accounts.find((a) => a.email === 'legacy@company.com')?.status, 'pending');
  assert.equal(ov.devices.find((d) => d.installationId === 'android_legacy_pending_01')?.status, 'pending');
});

test('5. Explicit owner restrictions ALWAYS override auto-approval across blocking, revocation, account-switching, and reinstall', async () => {
  const h = await createAutoApprovalHarness();
  await h.setApprovalPolicy(true, true);

  const clientA = createTestClient({
    h,
    platform: 'android',
    installationId: 'android_restrict_test_01',
    deviceLabel: 'Shop Tablet 01',
    sub: 'sub-restrict-user',
    email: 'restricted.user@company.com',
    displayName: 'Restricted User',
  });

  // Initial auto-approved login succeeds
  const initial = await clientA.client.signInWithGoogleAndRegister();
  assert.equal(initial.authorized, true);

  // 5A. Owner blocks the device -> denied immediately on next check even with switches ON
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      installationId: 'android_restrict_test_01',
      action: 'block',
      reason: 'Lost tablet',
    }),
  });

  const afterBlock = await clientA.client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(afterBlock.authorized, false);
  assert.equal(afterBlock.serverCode, 'device_blocked');

  // Re-toggling policies off and back on NEVER restores blocked device
  await h.setApprovalPolicy(false, false);
  await h.setApprovalPolicy(true, true);
  const afterPolicyCycle = await clientA.client.signInWithGoogleAndRegister();
  assert.equal(afterPolicyCycle.authorized, false);
  assert.equal(afterPolicyCycle.serverCode, 'device_blocked');

  // Switching Google accounts on that blocked device cannot bypass the device block
  clientA.mem.bridge.signInWithGoogle = async () => ({
    idToken: await h.signGoogleToken({
      iss: 'https://accounts.google.com',
      aud: 'idstudio-web.apps.googleusercontent.com',
      sub: 'sub-innocent-other-user',
      email: 'other.clean@company.com',
      email_verified: true,
      name: 'Other Clean User',
      iat: Math.floor(h.now() / 1000) - 5,
      exp: Math.floor(h.now() / 1000) + 3600,
    }),
    email: 'other.clean@company.com',
    displayName: 'Other Clean User',
  });
  await clientA.client.switchGoogleAccount();
  const switchAttempt = await clientA.client.signInWithGoogleAndRegister();
  assert.equal(switchAttempt.authorized, false);
  assert.ok(
    switchAttempt.serverCode === 'device_blocked' ||
      switchAttempt.serverCode === 'account_mismatch'
  );

  // 5B. Revoke restricted.user@company.com -> reinstall on brand new installationId CANNOT auto-approve!
  await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      googleSub: 'sub-restrict-user',
      action: 'revoke',
      reason: 'Policy violation',
    }),
  });

  const reinstalledClient = createTestClient({
    h,
    platform: 'windows',
    installationId: 'windows_reinstall_bypass_99',
    deviceLabel: 'Reinstalled PC',
    sub: 'sub-restrict-user',
    email: 'restricted.user@company.com',
    displayName: 'Restricted User',
  });
  const reinstallAttempt = await reinstalledClient.client.signInWithGoogleAndRegister();
  assert.equal(reinstallAttempt.authorized, false);
  assert.notEqual(reinstallAttempt.screen, 'authorized');

  const ovAfterReinstall = await h.getOverview();
  assert.equal(ovAfterReinstall.accounts.find((a) => a.email === 'restricted.user@company.com')?.status, 'revoked');
  assert.equal(ovAfterReinstall.devices.find((d) => d.installationId === 'windows_reinstall_bypass_99')?.status, 'pending');

  // Only explicit Owner Restore re-enables account & sets approvalMethod = 'owner'
  await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      googleSub: 'sub-restrict-user',
      action: 'restore',
      reason: 'Cleared after review',
    }),
  });
  await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      installationId: 'windows_reinstall_bypass_99',
      action: 'approve',
      reason: 'Verified replacement workstation',
    }),
  });

  const afterOwnerRestore = await reinstalledClient.client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(afterOwnerRestore.authorized, true);

  const ovFinal = await h.getOverview();
  assert.equal(ovFinal.accounts.find((a) => a.email === 'restricted.user@company.com')?.approvalMethod, 'owner');
  assert.equal(ovFinal.devices.find((d) => d.installationId === 'windows_reinstall_bypass_99')?.approvalMethod, 'owner');
});

test('6. Reset Approval moves device/account back to pending, invalidates leases, and prevents offline lease reuse', async () => {
  const h = await createAutoApprovalHarness();
  await h.setApprovalPolicy(true, true);

  let online = true;
  const user = createTestClient({
    h,
    platform: 'windows',
    installationId: 'windows_reset_test_01',
    deviceLabel: 'Reset Test Workstation',
    sub: 'sub-reset-user',
    email: 'reset.user@company.com',
    displayName: 'Reset User',
    isOnline: () => online,
  });

  const initial = await user.client.signInWithGoogleAndRegister();
  assert.equal(initial.authorized, true);

  // Owner triggers Reset Approval on the device
  const resetDevRes = await h.workerFetch('https://control.idstudio.test/api/admin/device/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      installationId: 'windows_reset_test_01',
      action: 'reset',
      reason: 'Require re-verification after hardware move',
    }),
  });
  assert.equal(resetDevRes.status, 200);

  // On next online check, access is denied and local cached lease is purged
  const afterReset = await user.client.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(afterReset.authorized, false);
  assert.equal(afterReset.serverCode, 'device_pending');
  assert.equal(afterReset.screen, 'pending_approval');

  // Going offline afterwards cannot recover the previous signed lease!
  online = false;
  const offlineAfterReset = await user.client.evaluateAccess();
  assert.equal(offlineAfterReset.authorized, false);
  assert.equal(offlineAfterReset.screen, 'pending_approval');

  // Also verify Reset Approval works cleanly on Accounts
  online = true;
  await h.workerFetch('https://control.idstudio.test/api/admin/account/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://control.idstudio.test',
      Cookie: h.ownerCookie,
      'X-CSRF-Token': h.ownerCsrf,
    },
    body: JSON.stringify({
      googleSub: 'sub-reset-user',
      action: 'reset',
      reason: 'Require owner re-approval for account',
    }),
  });
  const ovAfterAcctReset = await h.getOverview();
  assert.equal(ovAfterAcctReset.accounts.find((a) => a.email === 'reset.user@company.com')?.status, 'pending');
  assert.equal(ovAfterAcctReset.accounts.find((a) => a.email === 'reset.user@company.com')?.approvalMethod ?? null, null);
});

test('7. Owner Dashboard auto-approval UI controls and core ID STUDIO storage/identity safeguards remain intact', () => {
  const globalView = fs.readFileSync(
    path.resolve('owner-control/dashboard/src/components/GlobalControlView.tsx'),
    'utf8'
  );
  assert.ok(globalView.includes('Auto-Approve New Google Accounts'));
  assert.ok(globalView.includes('Auto-Approve New Devices'));
  assert.ok(globalView.includes('Save Approval Policy'));

  const devicesView = fs.readFileSync(
    path.resolve('owner-control/dashboard/src/components/DevicesView.tsx'),
    'utf8'
  );
  assert.ok(devicesView.includes('Reset Approval'));
  assert.ok(devicesView.includes('ApprovalMethodLabel'));

  const accountsView = fs.readFileSync(
    path.resolve('owner-control/dashboard/src/components/AccountsView.tsx'),
    'utf8'
  );
  assert.ok(accountsView.includes('Reset Approval'));
  assert.ok(accountsView.includes('ApprovalMethodLabel'));

  const statusIndicator = fs.readFileSync(
    path.resolve('owner-control/dashboard/src/components/StatusIndicator.tsx'),
    'utf8'
  );
  assert.ok(statusIndicator.includes('Automatic'));
  assert.ok(statusIndicator.includes('Owner-Approved'));
  assert.ok(statusIndicator.includes('Pre-Approved (Owner)'));

  const storageSrc = fs.readFileSync(path.resolve('src/utils/indexedDB.ts'), 'utf8');
  assert.ok(storageSrc.includes('BSMIQOfflineOnlyDB_v1'));
  assert.ok(storageSrc.includes('DB_VERSION = 18'));

  const electronMain = fs.readFileSync(path.resolve('electron/main.ts'), 'utf8');
  assert.ok(electronMain.includes("APP_SCHEME = 'app'"));
  assert.ok(electronMain.includes("APP_HOST = 'idstudio'"));
  assert.ok(electronMain.includes('persist:idstudio'));

  const capacitorConfig = fs.readFileSync(path.resolve('capacitor.config.ts'), 'utf8');
  assert.ok(capacitorConfig.includes('com.ironarpit.idstudio'));
});
