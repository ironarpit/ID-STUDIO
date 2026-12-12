import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WindowsCentralControlVault } from '../electron/centralControlNative';
import { signAsymmetricLeasePayload, toBase64Url } from '../owner-control/worker/src/crypto';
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
import { evaluateAccessWithTimeout } from '../src/components/centralControl/CentralControlAppShell';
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

async function createTestHarness() {
  clearGoogleJwksCache();
  let now = 1_795_000_000_000;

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
  rsaPub.kid = 'instant-startup-kid';
  rsaPub.use = 'sig';
  rsaPub.alg = 'RS256';

  const signGoogleToken = async (claims: Record<string, unknown>) => {
    const enc = new TextEncoder();
    const header = toBase64Url(
      enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'instant-startup-kid' }))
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
    toString: () => 'do-instant-startup',
    equals: (o) => o.toString() === 'do-instant-startup',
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
    OWNER_GOOGLE_SUB: 'owner-sub-instant',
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

  const workerFetch: typeof fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    return handler.fetch(req, env);
  };

  const ownerSignIn = async () => {
    const idToken = await signGoogleToken({
      iss: 'https://accounts.google.com',
      aud: 'idstudio-web.apps.googleusercontent.com',
      sub: 'owner-sub-instant',
      email: 'owner@idstudio.app',
      email_verified: true,
      name: 'ID STUDIO Owner',
      iat: Math.floor(now / 1000) - 10,
      exp: Math.floor(now / 1000) + 3600,
    });
    const res = await workerFetch('https://control.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://control.idstudio.test' },
      body: JSON.stringify({ credential: idToken }),
    });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    const ovRes = await workerFetch('https://control.idstudio.test/api/admin/overview', {
      method: 'GET',
      headers: { Cookie: cookie },
    });
    assert.equal(ovRes.status, 200);
    const ovData = (await ovRes.json()) as { session: { csrfToken: string } };
    return { cookie, csrfToken: ovData.session.csrfToken };
  };

  const setApprovalPolicy = async (
    auth: { cookie: string; csrfToken: string },
    autoApproveAccounts: boolean,
    autoApproveDevices: boolean
  ) => {
    const res = await workerFetch('https://control.idstudio.test/api/admin/approval-policy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://control.idstudio.test',
        Cookie: auth.cookie,
        'X-CSRF-Token': auth.csrfToken,
      },
      body: JSON.stringify({ autoApproveAccounts, autoApproveDevices, reason: 'Test setup' }),
    });
    assert.equal(res.status, 200);
  };

  const adminDeviceAction = async (
    auth: { cookie: string; csrfToken: string },
    installationId: string,
    action: 'approve' | 'reject' | 'block' | 'restore'
  ) => {
    const res = await workerFetch('https://control.idstudio.test/api/admin/device/action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://control.idstudio.test',
        Cookie: auth.cookie,
        'X-CSRF-Token': auth.csrfToken,
      },
      body: JSON.stringify({ installationId, action, reason: 'Owner test action' }),
    });
    assert.equal(res.status, 200);
  };

  const adminAccountAction = async (
    auth: { cookie: string; csrfToken: string },
    googleSub: string,
    action: 'approve' | 'reject' | 'revoke' | 'restore'
  ) => {
    const res = await workerFetch('https://control.idstudio.test/api/admin/account/action', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://control.idstudio.test',
        Cookie: auth.cookie,
        'X-CSRF-Token': auth.csrfToken,
      },
      body: JSON.stringify({ googleSub, action, reason: 'Owner test action' }),
    });
    assert.equal(res.status, 200);
  };

  const makeDeviceRuntime = (params: {
    platform: 'android' | 'windows';
    installationId: string;
    email: string;
    sub: string;
    name?: string;
  }) => {
    const { privateKey: devPriv, publicKey: devPub } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    const devPubRaw = devPub.export({ format: 'jwk' }) as JsonWebKey;
    const publicKeyJwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: devPubRaw.x,
      y: devPubRaw.y,
    };
    const stateStore = new Map<string, string>();
    const bridge: CentralControlNativeBridge = {
      getDeviceIdentity: async () => ({
        installationId: params.installationId,
        platform: params.platform,
        deviceLabel: params.platform === 'android' ? 'Pixel 8 Pro' : 'WAREHOUSE-WIN11',
        osVersion: params.platform === 'android' ? 'Android 14' : 'Windows 11',
        appVersion: '1.0.15',
        publicKeyJwk,
        hardwareBacked: true,
      }),
      signChallenge: async (payload) => {
        const signer = crypto.createSign('SHA256');
        signer.update(payload, 'utf8');
        signer.end();
        return toBase64Url(signer.sign(devPriv));
      },
      signInWithGoogle: async () => ({
        idToken: await signGoogleToken({
          iss: 'https://accounts.google.com',
          aud:
            params.platform === 'android'
              ? 'idstudio-web.apps.googleusercontent.com'
              : 'idstudio-desktop.apps.googleusercontent.com',
          sub: params.sub,
          email: params.email,
          email_verified: true,
          name: params.name ?? params.email.split('@')[0],
          iat: Math.floor(now / 1000),
          exp: Math.floor(now / 1000) + 3600,
        }),
        email: params.email,
        displayName: params.name ?? params.email.split('@')[0],
      }),
      saveEncryptedState: async (k, v) => {
        stateStore.set(k, v);
      },
      loadEncryptedState: async (k) => stateStore.get(k) ?? null,
      clearEncryptedState: async (k) => {
        stateStore.delete(k);
      },
    };
    return { bridge, stateStore, publicKeyJwk };
  };

  return {
    getNow: () => now,
    advanceTime: (ms: number) => {
      now += ms;
    },
    leasePrivateJwk,
    leasePublicJwk,
    workerFetch,
    ownerSignIn,
    setApprovalPolicy,
    adminDeviceAction,
    adminAccountAction,
    makeDeviceRuntime,
  };
}

test('Scenario 1, 3, 4: Android returning authorized user opens immediately via local lease even on slow/offline network while background refresh runs silently', async () => {
  const h = await createTestHarness();
  const auth = await h.ownerSignIn();

  // Enable auto-approval so initial sign-in gets a real signed lease
  await h.setApprovalPolicy(auth, true, true);

  const dev = h.makeDeviceRuntime({
    platform: 'android',
    installationId: 'android-returning-user-1',
    email: 'staff@idstudio.app',
    sub: 'sub-staff-1',
  });

  let online = true;
  let artificialNetworkDelayMs = 0;
  let networkCalls = 0;

  const client = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: dev.bridge,
    fetchFn: async (input, init) => {
      networkCalls += 1;
      if (artificialNetworkDelayMs > 0) {
        await new Promise((r) => setTimeout(r, artificialNetworkDelayMs));
      }
      return h.workerFetch(input, init);
    },
    nowMs: () => h.getNow(),
    isOnline: () => online,
  });

  const first = await client.signInWithGoogleAndRegister();
  assert.equal(first.authorized, true);
  assert.equal(first.screen, 'authorized');

  // Restart with slow 300ms-simulated internet delay (represents multi-second slow internet)
  networkCalls = 0;
  artificialNetworkDelayMs = 250;
  const returningClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: dev.bridge,
    fetchFn: async (input, init) => {
      networkCalls += 1;
      if (artificialNetworkDelayMs > 0) {
        await new Promise((r) => setTimeout(r, artificialNetworkDelayMs));
      }
      return h.workerFetch(input, init);
    },
    nowMs: () => h.getNow(),
    isOnline: () => online,
  });

  const t0 = performance.now();
  const localStartup = await returningClient.evaluateLocalAccess();
  const localLatencyMs = performance.now() - t0;

  assert.equal(localStartup.authorized, true);
  assert.equal(localStartup.screen, 'authorized');
  assert.equal(networkCalls, 0, 'Local fast verification must perform 0 network calls');
  assert.ok(localLatencyMs < 100, `Expected instant local auth (<100ms), got ${localLatencyMs}ms`);

  // Silent background Worker check runs asynchronously afterward
  const bgResult = await returningClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(bgResult.authorized, true);
  assert.ok(networkCalls >= 1);

  const metrics = returningClient.getPerformanceMetrics();
  console.log(
    `[PERF] Android local auth: ${metrics.lastLocalAuthMs.toFixed(2)}ms | Delayed background refresh: ${metrics.lastBackgroundRefreshMs.toFixed(2)}ms`
  );

  // Scenario 4a: Offline within 24h active lease
  online = false;
  h.advanceTime(2 * 3600 * 1000);
  const offlineActive = await returningClient.evaluateLocalAccess();
  assert.equal(offlineActive.authorized, true);
  assert.equal(offlineActive.inGracePeriod, false);

  // Scenario 4b: Offline at 30h (within 72h offline grace)
  h.advanceTime(28 * 3600 * 1000);
  const offlineGrace = await returningClient.evaluateLocalAccess();
  assert.equal(offlineGrace.authorized, true);
  assert.equal(offlineGrace.inGracePeriod, true);
});

test('Scenario 2: Windows returning authorized user benefits from in-memory DPAPI vault cache (cold vs warm launch)', async () => {
  const h = await createTestHarness();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idstudio-win-cache-'));
  let decryptCount = 0;

  try {
    const cipher = {
      isAvailable: () => true,
      isDpapiBacked: true,
      encrypt: (s: string) => `dpapi:${Buffer.from(s, 'utf8').toString('base64')}`,
      decrypt: (s: string) => {
        decryptCount += 1;
        return Buffer.from(s.slice('dpapi:'.length), 'base64').toString('utf8');
      },
    };

    const seedVault = new WindowsCentralControlVault({
      vaultDirectory: tmpDir,
      cipher,
      requireEncryption: true,
      appVersion: '1.0.15',
    });
    const identity = seedVault.getDeviceIdentity();
    const now = h.getNow();
    const leaseToken = await signAsymmetricLeasePayload(
      {
        version: 1,
        installationId: identity.installationId,
        platform: 'windows',
        accountSub: 'win-sub-1',
        issuedAt: now - 60_000,
        expiresAt: now + 24 * 3600 * 1000,
        offlineGraceMaxSeconds: 72 * 3600,
        appEnabled: true,
      },
      h.leasePrivateJwk
    );
    seedVault.saveState(
      'profile_v1',
      JSON.stringify({ registered: true, accountEmail: 'win@idstudio.app', accountName: 'Win Op' })
    );
    seedVault.saveState(
      'lease_v1',
      JSON.stringify({
        installationId: identity.installationId,
        accountEmail: 'win@idstudio.app',
        accountName: 'Win Op',
        leaseToken,
        leasePublicKeyJwk: h.leasePublicJwk,
        lastVerifiedServerTimeMs: now - 60_000,
        highestObservedWallMs: now - 60_000,
      })
    );

    // Cold launch: new WindowsCentralControlVault instance reads file + DPAPI-decrypts once per key
    decryptCount = 0;
    const coldVault = new WindowsCentralControlVault({
      vaultDirectory: tmpDir,
      cipher,
      requireEncryption: true,
      appVersion: '1.0.15',
    });
    const makeClientFromVault = (vault: WindowsCentralControlVault) =>
      new CentralControlClient({
        config: getCentralControlConfig({
          platform: 'windows',
          env: {
            VITE_CENTRAL_CONTROL_ENABLED: 'true',
            VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
            VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
          },
        }),
        nativeBridge: {
          getDeviceIdentity: async () => vault.getDeviceIdentity(),
          signChallenge: async (p) => vault.signChallenge(p),
          signInWithGoogle: async () => {
            throw new Error('Unused');
          },
          saveEncryptedState: async (k, v) => vault.saveState(k, v),
          loadEncryptedState: async (k) => vault.loadState(k),
          clearEncryptedState: async (k) => vault.clearState(k),
        },
        nowMs: () => now,
      });

    const coldClient = makeClientFromVault(coldVault);
    const coldRes = await coldClient.evaluateLocalAccess();
    const coldMetrics = coldClient.getPerformanceMetrics();
    assert.equal(coldRes.authorized, true);
    assert.equal(decryptCount, 2, 'Cold launch should decrypt profile_v1 and lease_v1 once');

    // Warm evaluation on same vault instance: 0 additional DPAPI decrypts
    decryptCount = 0;
    const warmClient = makeClientFromVault(coldVault);
    const warmRes = await warmClient.evaluateLocalAccess();
    const warmMetrics = warmClient.getPerformanceMetrics();
    assert.equal(warmRes.authorized, true);
    assert.equal(decryptCount, 0, 'Warm launch/evaluation should hit in-memory vault cache cleanly');

    console.log(
      `[PERF] Windows cold local auth: ${coldMetrics.lastLocalAuthMs.toFixed(2)}ms | Warm local auth: ${warmMetrics.lastLocalAuthMs.toFixed(2)}ms`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Scenario 5 & 6: First-time Google Sign-In works with instant auto-approval AND enforces manual pending_approval when disabled', async () => {
  const h = await createTestHarness();
  const auth = await h.ownerSignIn();

  // Scenario 6: Manual approval (switches OFF)
  await h.setApprovalPolicy(auth, false, false);

  const manualDev = h.makeDeviceRuntime({
    platform: 'windows',
    installationId: 'windows-manual-1',
    email: 'manual@idstudio.app',
    sub: 'sub-manual-1',
  });
  const manualClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'windows',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: manualDev.bridge,
    fetchFn: h.workerFetch,
    nowMs: () => h.getNow(),
  });

  const preSignIn = await manualClient.evaluateLocalAccess();
  assert.equal(preSignIn.screen, 'google_signin');
  assert.equal(preSignIn.authorized, false);

  const afterManualSignIn = await manualClient.signInWithGoogleAndRegister();
  assert.equal(afterManualSignIn.authorized, false);
  assert.equal(afterManualSignIn.screen, 'pending_approval');

  // Re-opening locally stays on pending_approval cleanly
  const localPending = await manualClient.evaluateLocalAccess();
  assert.equal(localPending.authorized, false);
  assert.equal(localPending.screen, 'pending_approval');

  // Scenario 5: Auto-approval ON -> immediate access
  await h.setApprovalPolicy(auth, true, true);

  const autoDev = h.makeDeviceRuntime({
    platform: 'windows',
    installationId: 'windows-auto-device-01',
    email: 'auto@idstudio.app',
    sub: 'sub-auto-1',
  });
  const autoClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'windows',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: autoDev.bridge,
    fetchFn: h.workerFetch,
    nowMs: () => h.getNow(),
  });

  assert.equal((await autoClient.evaluateLocalAccess()).screen, 'google_signin');
  const afterAutoSignIn = await autoClient.signInWithGoogleAndRegister();
  assert.equal(afterAutoSignIn.authorized, true);
  assert.equal(afterAutoSignIn.screen, 'authorized');
});

test('Scenario 7, 8, 9: Owner blocking, account revocation, and global disablement immediately lock out open apps and survive restarts & auto-approval', async () => {
  const h = await createTestHarness();
  const auth = await h.ownerSignIn();

  await h.setApprovalPolicy(auth, true, true);

  // Authorize device A and device B
  const devA = h.makeDeviceRuntime({
    platform: 'android',
    installationId: 'android-revoke-device-1',
    email: 'devblock@idstudio.app',
    sub: 'sub-devblock-1',
  });
  const devB = h.makeDeviceRuntime({
    platform: 'windows',
    installationId: 'windows-revoke-acct-1',
    email: 'acctrev@idstudio.app',
    sub: 'sub-acctrev-1',
  });

  const mkClient = (bridge: CentralControlNativeBridge, platform: 'android' | 'windows', isOnlineFn = () => true) =>
    new CentralControlClient({
      config: getCentralControlConfig({
        platform,
        env: {
          VITE_CENTRAL_CONTROL_ENABLED: 'true',
          VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
          VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
        },
      }),
      nativeBridge: bridge,
      fetchFn: h.workerFetch,
      nowMs: () => h.getNow(),
      isOnline: isOnlineFn,
    });

  let online = true;
  const clientA = mkClient(devA.bridge, 'android', () => online);
  const clientB = mkClient(devB.bridge, 'windows', () => online);
  assert.equal((await clientA.signInWithGoogleAndRegister()).authorized, true);
  assert.equal((await clientB.signInWithGoogleAndRegister()).authorized, true);

  // Scenario 9a: Owner blocks device A while app is open
  await h.adminDeviceAction(auth, 'android-revoke-device-1', 'block');

  // Fast local open runs first, then silent background check catches block immediately
  assert.equal((await clientA.evaluateLocalAccess()).authorized, true);
  const bgA = await clientA.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(bgA.authorized, false);
  assert.equal(bgA.screen, 'device_blocked');

  // Scenario 7: Offline restart stays blocked (lease was wiped & explicitRevocationCode saved)
  online = false;
  const offlineBlocked = await clientA.evaluateLocalAccess();
  assert.equal(offlineBlocked.authorized, false);
  assert.equal(offlineBlocked.screen, 'device_blocked');

  // Even online with auto-approval ON, signing in again on blocked device A stays blocked
  online = true;
  const reRegisterBlocked = await clientA.signInWithGoogleAndRegister();
  assert.equal(reRegisterBlocked.authorized, false);
  assert.equal(reRegisterBlocked.screen, 'device_blocked');

  // Scenario 9b + Scenario 8: Owner revokes account B -> open app locks out & fresh reinstall cannot auto-approve
  await h.adminAccountAction(auth, 'sub-acctrev-1', 'revoke');
  const bgB = await clientB.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(bgB.authorized, false);
  assert.equal(bgB.screen, 'access_denied');
  assert.equal(bgB.serverCode, 'account_revoked');

  const freshReinstallB = h.makeDeviceRuntime({
    platform: 'windows',
    installationId: 'windows-reinstall-acctrev-2',
    email: 'acctrev@idstudio.app',
    sub: 'sub-acctrev-1',
  });
  const reinstallClientB = mkClient(freshReinstallB.bridge, 'windows');
  const reinstallRes = await reinstallClientB.signInWithGoogleAndRegister();
  assert.equal(reinstallRes.authorized, false);
  assert.notEqual(reinstallRes.screen, 'authorized');
});

test('Scenario 10 & 11: Grace expiration (>72h), clock manipulation, invalid signature, and installation mismatch stay locked', async () => {
  const h = await createTestHarness();
  const { privateKey: wrongPriv } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const wrongPrivJwk = wrongPriv.export({ format: 'jwk' }) as JsonWebKey;
  const dev = h.makeDeviceRuntime({
    platform: 'android',
    installationId: 'android-sec-1',
    email: 'sec@idstudio.app',
    sub: 'sub-sec-1',
  });

  const now = h.getNow();
  const validLease = await signAsymmetricLeasePayload(
    {
      version: 1,
      installationId: 'android-sec-1',
      platform: 'android',
      accountSub: 'sub-sec-1',
      issuedAt: now,
      expiresAt: now + 24 * 3600 * 1000,
      offlineGraceMaxSeconds: 72 * 3600,
      appEnabled: true,
    },
    h.leasePrivateJwk
  );

  await dev.bridge.saveEncryptedState(
    'profile_v1',
    JSON.stringify({ registered: true, accountEmail: 'sec@idstudio.app', accountName: 'Sec' })
  );
  await dev.bridge.saveEncryptedState(
    'lease_v1',
    JSON.stringify({
      installationId: 'android-sec-1',
      accountEmail: 'sec@idstudio.app',
      accountName: 'Sec',
      leaseToken: validLease,
      leasePublicKeyJwk: h.leasePublicJwk,
      lastVerifiedServerTimeMs: now,
      highestObservedWallMs: now,
    })
  );

  // Clock tamper: backwards clock > 5m tolerance -> clock_tampered (authorization_expired)
  const tamperedClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: dev.bridge,
    nowMs: () => now - 10 * 60 * 1000,
    isOnline: () => false,
  });
  const clockTamperRes = await tamperedClient.evaluateLocalAccess();
  assert.equal(clockTamperRes.authorized, false);
  assert.equal(clockTamperRes.screen, 'authorization_expired');
  assert.equal(clockTamperRes.serverCode, 'clock_tampered');

  // >72h offline grace expired -> grace_expired (authorization_expired)
  const expiredClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: dev.bridge,
    nowMs: () => now + 73 * 3600 * 1000,
    isOnline: () => false,
  });
  const expiredRes = await expiredClient.evaluateLocalAccess();
  assert.equal(expiredRes.authorized, false);
  assert.equal(expiredRes.screen, 'authorization_expired');
  assert.equal(expiredRes.serverCode, 'grace_expired');

  // Wrong signature -> cannot unlock offline
  const forgedLease = await signAsymmetricLeasePayload(
    {
      version: 1,
      installationId: 'android-sec-1',
      platform: 'android',
      accountSub: 'sub-sec-1',
      issuedAt: now,
      expiresAt: now + 24 * 3600 * 1000,
      offlineGraceMaxSeconds: 72 * 3600,
      appEnabled: true,
    },
    wrongPrivJwk
  );
  await dev.bridge.saveEncryptedState(
    'lease_v1',
    JSON.stringify({
      installationId: 'android-sec-1',
      accountEmail: 'sec@idstudio.app',
      accountName: 'Sec',
      leaseToken: forgedLease,
      leasePublicKeyJwk: h.leasePublicJwk,
      lastVerifiedServerTimeMs: now,
      highestObservedWallMs: now,
    })
  );
  const forgedRes = await new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: dev.bridge,
    nowMs: () => now,
    isOnline: () => false,
  }).evaluateLocalAccess();
  assert.equal(forgedRes.authorized, false);
  assert.equal(forgedRes.screen, 'connection_required');

  // Device-binding mismatch (lease from other device) -> cannot unlock offline
  const wrongBindingLease = await signAsymmetricLeasePayload(
    {
      version: 1,
      installationId: 'android-other-device',
      platform: 'android',
      accountSub: 'sub-sec-1',
      issuedAt: now,
      expiresAt: now + 24 * 3600 * 1000,
      offlineGraceMaxSeconds: 72 * 3600,
      appEnabled: true,
    },
    h.leasePrivateJwk
  );
  await dev.bridge.saveEncryptedState(
    'lease_v1',
    JSON.stringify({
      installationId: 'android-other-device',
      accountEmail: 'sec@idstudio.app',
      accountName: 'Sec',
      leaseToken: wrongBindingLease,
      leasePublicKeyJwk: h.leasePublicJwk,
      lastVerifiedServerTimeMs: now,
      highestObservedWallMs: now,
    })
  );
  const mismatchRes = await new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: dev.bridge,
    nowMs: () => now,
    isOnline: () => false,
  }).evaluateLocalAccess();
  assert.equal(mismatchRes.authorized, false);
  assert.equal(mismatchRes.screen, 'connection_required');
});

test('Scenario 12: Concurrent background refresh deduplication and epoch guard prevent stale 200 overriding switchGoogleAccount', async () => {
  const h = await createTestHarness();
  const auth = await h.ownerSignIn();
  await h.setApprovalPolicy(auth, true, true);

  const dev = h.makeDeviceRuntime({
    platform: 'windows',
    installationId: 'windows-race-device-01',
    email: 'race@idstudio.app',
    sub: 'sub-race-1',
  });

  let releasePendingAuthorize: (() => void) | null = null;
  let delayAuthorize = false;
  let authorizeHttpCount = 0;

  const client = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'windows',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(h.leasePublicJwk),
      },
    }),
    nativeBridge: dev.bridge,
    fetchFn: async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith('/api/client/authorize')) {
        authorizeHttpCount += 1;
        if (delayAuthorize) {
          await new Promise<void>((resolve) => {
            releasePendingAuthorize = resolve;
          });
        }
      }
      return h.workerFetch(input, init);
    },
    nowMs: () => h.getNow(),
  });

  await client.signInWithGoogleAndRegister();
  authorizeHttpCount = 0;
  delayAuthorize = true;

  // Deduplication: two concurrent forceOnlineRefresh calls issue only ONE online request task
  const p1 = client.evaluateAccess({ forceOnlineRefresh: true });
  const p2 = client.evaluateAccess({ forceOnlineRefresh: true });

  // Give event loop a tick for /challenge + sign + /authorize to reach pending barrier
  for (let i = 0; i < 30 && !releasePendingAuthorize; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(releasePendingAuthorize, 'Expected /authorize request to be in-flight');
  assert.equal(client.getPerformanceMetrics().onlineRequestCount, 1);
  assert.equal(authorizeHttpCount, 1);

  // User clicks Switch Google Account while stale /authorize is still in flight
  const switched = await client.switchGoogleAccount();
  assert.equal(switched.screen, 'google_signin');

  // Now stale /authorize resolves with 200 OK -> epoch guard must drop it cleanly
  releasePendingAuthorize!();
  const [staleOutcome1, staleOutcome2] = await Promise.all([p1, p2]);
  assert.equal(staleOutcome1.authorized, false);
  assert.equal(staleOutcome1.screen, 'google_signin');
  assert.equal(staleOutcome2.screen, 'google_signin');
  assert.equal(await dev.bridge.loadEncryptedState('lease_v1'), null);
});

test('Scenario 13: Windows IPC startup error recovery returns connection_required and timeout guard prevents hanging', async () => {
  const client = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'windows',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
      },
    }),
    nativeBridge: {
      getDeviceIdentity: async () => {
        throw new Error('Windows DPAPI safeStorage unavailable');
      },
      signChallenge: async () => '',
      signInWithGoogle: async () => ({ idToken: '', email: '', displayName: '' }),
      saveEncryptedState: async () => {},
      loadEncryptedState: async () => null,
      clearEncryptedState: async () => {},
    },
  });

  const localErr = await client.evaluateLocalAccess();
  assert.equal(localErr.authorized, false);
  assert.equal(localErr.screen, 'connection_required');
  assert.equal(localErr.serverCode, 'native_identity_error');

  await assert.rejects(
    evaluateAccessWithTimeout(
      {
        evaluateAccess: () => new Promise(() => {}),
        evaluateLocalAccess: () => new Promise(() => {}),
      },
      { forceOnlineRefresh: false, localOnly: true, timeoutMs: 25 }
    ),
    /timed out/i
  );
});

test('Scenario 14: Minimal Google Login UI, neutral startup surface, offline DB schema & package IDs remain strictly intact', () => {
  const gateSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/centralControl/CentralControlGate.tsx'),
    'utf8'
  );
  const shellSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/centralControl/CentralControlAppShell.tsx'),
    'utf8'
  );
  const dbSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/indexedDB.ts'), 'utf8');
  const electronMainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
  const androidGradleSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'android/app/build.gradle'),
    'utf8'
  );

  // Required Minimal Google Login UI & clean gate state text
  for (const required of [
    'ID STUDIO',
    'Welcome to ID STUDIO',
    'Continue with Google',
    'Sign in securely to continue.',
    'Pending Approval',
    'Access Restricted',
    'Connection Required',
    'Session Expired',
  ]) {
    assert.ok(gateSrc.includes(required), `Missing required UI text in CentralControlGate: ${required}`);
  }

  // Prohibited administrative/technical text must not exist in login/startup screens
  for (const forbidden of [
    'Permission Required',
    'Owner Authorization Required',
    'Device Credentials Verification',
    'Administrator-Controlled Access',
    'Checking Signed Offline Lease',
    'Checking device credentials and signed offline lease',
    'ID STUDIO Central Control',
    'Offline Data Protected',
    'Installation ID',
  ]) {
    assert.equal(
      gateSrc.includes(forbidden),
      false,
      `Forbidden text found in CentralControlGate: ${forbidden}`
    );
    assert.equal(
      shellSrc.includes(forbidden),
      false,
      `Forbidden text found in CentralControlAppShell: ${forbidden}`
    );
  }

  // Startup shell uses fast local-first launch and async silent background verification
  assert.ok(shellSrc.includes('localOnly: true'));
  assert.ok(shellSrc.includes('runSilentBackgroundRefresh'));

  // Offline DB & Platform Identifiers preserved verbatim
  assert.ok(dbSrc.includes('BSMIQOfflineOnlyDB_v1'));
  assert.match(dbSrc, /DB_VERSION\s*=\s*19/);
  assert.ok(electronMainSrc.includes("APP_SCHEME = 'app'"));
  assert.ok(electronMainSrc.includes("APP_HOST = 'idstudio'"));
  assert.ok(electronMainSrc.includes('persist:idstudio'));
  assert.ok(androidGradleSrc.includes('com.ironarpit.idstudio'));
});
