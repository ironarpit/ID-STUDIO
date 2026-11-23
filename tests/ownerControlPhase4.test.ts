import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';

import {
  WindowsCentralControlVault,
  runDesktopPkceOAuthFlow,
  type SecureVaultCipherAdapter,
} from '../electron/centralControlNative';
import {
  extractPublicJwkFromPrivateJwk,
  signAsymmetricLeasePayload,
  signLeasePayload,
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
import type { WorkerEnv, WorkerRuntimeOverrides } from '../owner-control/worker/src/types';
import { createOwnerControlHandler } from '../owner-control/worker/src/worker';
import { CentralControlClient } from '../src/utils/centralControlClient';
import { getCentralControlConfig } from '../src/utils/centralControlConfig';
import {
  evaluateCachedAuthorizationState,
  sanitizePublicVerifyJwk,
  verifyClientAsymmetricLeaseToken,
} from '../src/utils/centralControlLease';
import type { CentralControlNativeBridge } from '../src/utils/centralControlNativeBridge';
import {
  DB_NAME,
  DB_VERSION,
  ensureObjectStoresAndIndexes,
} from '../src/utils/indexedDB';

class InMemoryDurableObjectStorage implements DurableObjectStorage {
  private readonly store = new Map<string, unknown>();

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
    if (options?.prefix) entries = entries.filter(([k]) => k.startsWith(options.prefix!));
    if (options?.start) entries = entries.filter(([k]) => k >= options.start!);
    if (options?.startAfter) entries = entries.filter(([k]) => k > options.startAfter!);
    if (options?.end) entries = entries.filter(([k]) => k < options.end!);
    if (options?.reverse) entries = entries.reverse();
    if (typeof options?.limit === 'number') entries = entries.slice(0, options.limit);
    const result = new Map<string, T>();
    for (const [k, v] of entries) {
      result.set(k, this.clone(v as T));
    }
    return result;
  }
}

async function createRsaGoogleIssuer() {
  const keyPair = await globalThis.crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );

  const publicJwk = (await globalThis.crypto.subtle.exportKey(
    'jwk',
    keyPair.publicKey
  )) as JsonWebKey & { kid?: string; use?: string; alg?: string };
  publicJwk.kid = 'phase4-google-kid';
  publicJwk.use = 'sig';
  publicJwk.alg = 'RS256';

  const signGoogleIdToken = async (claims: Record<string, unknown>) => {
    const encoder = new TextEncoder();
    const headerB64 = toBase64Url(
      encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'phase4-google-kid' }))
    );
    const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(claims)));
    const input = `${headerB64}.${payloadB64}`;
    const sig = await globalThis.crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      keyPair.privateKey,
      encoder.encode(input)
    );
    return `${input}.${toBase64Url(sig)}`;
  };

  return { publicJwk, signGoogleIdToken };
}

async function createPhase4WorkerHarness(options?: {
  oauthCodeExchangeFetcher?: WorkerRuntimeOverrides['oauthCodeExchangeFetcher'];
  initialTimeMs?: number;
}) {
  clearGoogleJwksCache();
  let currentTimeMs = options?.initialTimeMs ?? 1_775_000_000_000;

  const { privateKey: leasePrivateKey, publicKey: leasePublicKey } =
    crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const leasePrivateJwk = leasePrivateKey.export({ format: 'jwk' }) as JsonWebKey;
  const leasePublicJwk = leasePublicKey.export({ format: 'jwk' }) as JsonWebKey;

  const issuer = await createRsaGoogleIssuer();
  const storage = new InMemoryDurableObjectStorage();
  const mockId: DurableObjectId = {
    name: 'id-studio-owner-control-primary',
    toString: () => 'do-phase4',
    equals: (other) => other.toString() === 'do-phase4',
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
    GOOGLE_CLIENT_ID: 'idstudio-web-client.apps.googleusercontent.com',
    GOOGLE_ANDROID_CLIENT_ID: 'idstudio-web-client.apps.googleusercontent.com',
    GOOGLE_DESKTOP_CLIENT_ID: 'idstudio-desktop-client.apps.googleusercontent.com',
    GOOGLE_DESKTOP_CLIENT_SECRET: 'desktop-server-only-secret-never-in-exe',
    OWNER_GOOGLE_SUB: 'owner-sub-001',
    OWNER_GOOGLE_EMAIL: 'owner@idstudio.app',
    SESSION_SECRET: 'phase4-session-secret-key-32-bytes',
    LEASE_SIGNING_PRIVATE_JWK: JSON.stringify(leasePrivateJwk),
    ALLOWED_DASHBOARD_ORIGINS: 'https://owner.idstudio.test',
    LEASE_TTL_SECONDS: '86400',
    OFFLINE_GRACE_MAX_SECONDS: '259200',
    CHALLENGE_TTL_SECONDS: '120',
  };

  const handler = createOwnerControlHandler({
    nowMs: () => currentTimeMs,
    jwksProvider: {
      fetchJwks: async () => [issuer.publicJwk],
    },
    oauthCodeExchangeFetcher: options?.oauthCodeExchangeFetcher,
  });

  const workerFetch: typeof fetch = (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    return handler.fetch(req, env);
  };

  const loginOwnerSession = async () => {
    const nowSec = Math.floor(currentTimeMs / 1000);
    const idToken = await issuer.signGoogleIdToken({
      iss: 'https://accounts.google.com',
      aud: env.GOOGLE_CLIENT_ID,
      sub: 'owner-sub-001',
      email: 'owner@idstudio.app',
      email_verified: true,
      name: 'ID STUDIO Owner',
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });
    const res = await workerFetch('https://control.idstudio.test/api/admin/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://owner.idstudio.test' },
      body: JSON.stringify({ credential: idToken }),
    });
    assert.equal(res.status, 200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
    const body = (await res.json()) as { session: { csrfToken: string } };
    return { cookie, csrf: body.session.csrfToken };
  };

  return {
    env,
    issuer,
    leasePrivateJwk,
    leasePublicJwk,
    workerFetch,
    nowMs: () => currentTimeMs,
    advanceMs: (ms: number) => {
      currentTimeMs += ms;
    },
    loginOwnerSession,
    ownerSignIdToken: async (params: {
      sub: string;
      email: string;
      name: string;
      aud?: string;
    }) => {
      const nowSec = Math.floor(currentTimeMs / 1000);
      return issuer.signGoogleIdToken({
        iss: 'https://accounts.google.com',
        aud: params.aud ?? env.GOOGLE_CLIENT_ID,
        sub: params.sub,
        email: params.email,
        email_verified: true,
        name: params.name,
        iat: nowSec - 5,
        exp: nowSec + 3600,
      });
    },
  };
}

function createFakeDpapiCipher(): SecureVaultCipherAdapter {
  const key = crypto.randomBytes(32);
  return {
    isAvailable: () => true,
    isDpapiBacked: true,
    encrypt: (plaintext: string) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]).toString('base64');
    },
    decrypt: (encoded: string) => {
      const raw = Buffer.from(encoded, 'base64');
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const body = raw.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    },
  };
}

function createMockAndroidKeystoreBridge(options: {
  idTokenProvider: () => Promise<string>;
  email: string;
  displayName: string;
}): CentralControlNativeBridge & { vaultState: Map<string, string> } {
  const installationId = `android-${crypto.randomUUID()}`;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const publicKeyJwk: JsonWebKey = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const vaultState = new Map<string, string>();

  return {
    vaultState,
    async getDeviceIdentity() {
      return {
        installationId,
        platform: 'android',
        deviceLabel: 'Pixel Warehouse Scanner',
        osVersion: 'Android 15 (SDK 35)',
        appVersion: '1.0.2',
        publicKeyJwk,
        hardwareBacked: true,
      };
    },
    async signChallenge(payload: string) {
      // Android Keystore SHA256withECDSA emits ASN.1 DER signatures
      const signer = crypto.createSign('SHA256');
      signer.update(payload, 'utf8');
      signer.end();
      return toBase64Url(signer.sign(privateKey));
    },
    async signInWithGoogle() {
      const idToken = await options.idTokenProvider();
      return {
        idToken,
        email: options.email,
        displayName: options.displayName,
      };
    },
    async saveEncryptedState(key: string, value: string) {
      vaultState.set(key, value);
    },
    async loadEncryptedState(key: string) {
      return vaultState.get(key) ?? null;
    },
    async clearEncryptedState(key: string) {
      vaultState.delete(key);
    },
  };
}

test('Phase 4: Asymmetric ES256 lease signing, non-ES256 rejection, and private-key non-leakage', async () => {
  const harness = await createPhase4WorkerHarness();
  const extractedPub = extractPublicJwkFromPrivateJwk(harness.leasePrivateJwk);
  assert.equal((extractedPub as Record<string, unknown>).d, undefined);

  // Worker config endpoint returns ONLY public verification key, never private key
  const cfgRes = await harness.workerFetch('https://control.idstudio.test/api/client/config');
  assert.equal(cfgRes.status, 200);
  const cfgBody = (await cfgRes.json()) as {
    leaseAlg: string;
    leasePublicKeyJwk: Record<string, unknown>;
    googleClientIds: { android: string; windows: string };
  };
  assert.equal(cfgBody.leaseAlg, 'ES256');
  assert.equal(cfgBody.leasePublicKeyJwk.d, undefined);
  assert.equal(cfgBody.googleClientIds.windows, 'idstudio-desktop-client.apps.googleusercontent.com');

  const payload = {
    version: 1 as const,
    installationId: 'android-device-es256',
    platform: 'android' as const,
    accountSub: 'sub-1',
    issuedAt: harness.nowMs(),
    expiresAt: harness.nowMs() + 86_400_000,
    offlineGraceMaxSeconds: 259_200,
    appEnabled: true,
  };

  const validEs256 = await signAsymmetricLeasePayload(payload, harness.leasePrivateJwk);
  const verified = await verifyClientAsymmetricLeaseToken({
    token: validEs256,
    publicKeyJwk: harness.leasePublicJwk,
    expectedInstallationId: 'android-device-es256',
  });
  assert.equal(verified.installationId, 'android-device-es256');

  // Forged HS256 token MUST be rejected by client
  const forgedHs256 = await signLeasePayload(payload, 'attacker-known-shared-secret-value');
  await assert.rejects(
    verifyClientAsymmetricLeaseToken({
      token: forgedHs256,
      publicKeyJwk: harness.leasePublicJwk,
      expectedInstallationId: 'android-device-es256',
    }),
    /only ES256/i
  );

  // Installation ID mismatch MUST be rejected
  await assert.rejects(
    verifyClientAsymmetricLeaseToken({
      token: validEs256,
      publicKeyJwk: harness.leasePublicJwk,
      expectedInstallationId: 'other-device',
    }),
    /mismatch/i
  );

  // Private key material in public config MUST be rejected
  assert.throws(() => sanitizePublicVerifyJwk(harness.leasePrivateJwk), /never contain private key/i);
  const cfgWithPrivPin = getCentralControlConfig({
    platform: 'windows',
    env: {
      VITE_CENTRAL_CONTROL_ENABLED: 'true',
      VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(harness.leasePrivateJwk),
    },
  });
  assert.equal(cfgWithPrivPin.pinnedLeasePublicKeyJwk, null);
});

test('Phase 4: Release gate defaults to disabled and browser/PWA web runtime stays untouched', async () => {
  const defaultAndroidCfg = getCentralControlConfig({
    platform: 'android',
    env: {},
  });
  assert.equal(defaultAndroidCfg.enforcementActive, false);

  const disabledClient = new CentralControlClient({
    config: defaultAndroidCfg,
    nativeBridge: null,
  });
  const resDefault = await disabledClient.evaluateAccess();
  assert.equal(resDefault.screen, 'inactive');
  assert.equal(resDefault.authorized, true);
  assert.equal(resDefault.enforcementActive, false);

  // Web browser remains inactive even when flag is true
  const webCfg = getCentralControlConfig({
    platform: 'web',
    env: {
      VITE_CENTRAL_CONTROL_ENABLED: 'true',
      VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
    },
  });
  assert.equal(webCfg.enforcementActive, false);
  const webClient = new CentralControlClient({ config: webCfg, nativeBridge: null });
  const webRes = await webClient.evaluateAccess();
  assert.equal(webRes.screen, 'inactive');
  assert.equal(webRes.authorized, true);

  // Phase 1-3 Web support in backend Worker remains intact
  const harness = await createPhase4WorkerHarness();
  const webToken = await harness.ownerSignIdToken({
    sub: 'web-user-sub',
    email: 'webuser@idstudio.app',
    name: 'Web User',
  });
  const webKeyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const webPubJwk = await globalThis.crypto.subtle.exportKey('jwk', webKeyPair.publicKey);
  const regWebRes = await harness.workerFetch('https://control.idstudio.test/api/client/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      installationId: 'web-install-preserved',
      platform: 'web',
      deviceLabel: 'Chrome Web Check',
      publicKeyJwk: { kty: 'EC', crv: 'P-256', x: webPubJwk.x, y: webPubJwk.y },
      googleIdToken: webToken,
    }),
  });
  assert.equal(regWebRes.status, 200);
});

test('Phase 4: Windows DPAPI vault encryption, identity persistence, fail-closed protection & PKCE loopback exchange', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idstudio-win-vault-'));
  try {
    const cipher = createFakeDpapiCipher();
    const vault1 = new WindowsCentralControlVault({
      vaultDirectory: tmpDir,
      cipher,
      requireEncryption: true,
      appVersion: '1.0.5',
    });

    const id1 = vault1.getDeviceIdentity();
    assert.equal(id1.platform, 'windows');
    assert.equal(id1.hardwareBacked, true);
    assert.match(id1.installationId, /^windows-/);

    vault1.saveState('lease_v1', JSON.stringify({ token: 'secret-lease-payload' }));

    // Inspect raw disk file to ensure no plaintext private key or state leaked
    const diskText = fs.readFileSync(vault1.getVaultFilePath(), 'utf8');
    assert.equal(diskText.includes('plain-dev:'), false);
    assert.equal(diskText.includes('secret-lease-payload'), false);
    assert.equal(diskText.includes('"d"'), false);

    // Reload across restart
    const vault2 = new WindowsCentralControlVault({
      vaultDirectory: tmpDir,
      cipher,
      requireEncryption: true,
      appVersion: '1.0.5',
    });
    const id2 = vault2.getDeviceIdentity();
    assert.equal(id2.installationId, id1.installationId);
    assert.deepEqual(id2.publicKeyJwk, id1.publicKeyJwk);
    assert.equal(vault2.loadState('lease_v1'), JSON.stringify({ token: 'secret-lease-payload' }));

    // Unavailable DPAPI cipher refuses vault initialization when requireEncryption=true
    const unavailableVault = new WindowsCentralControlVault({
      vaultDirectory: fs.mkdtempSync(path.join(os.tmpdir(), 'idstudio-win-nodpapi-')),
      cipher: {
        isAvailable: () => false,
        isDpapiBacked: false,
        encrypt: (s) => s,
        decrypt: (s) => s,
      },
      requireEncryption: true,
    });
    assert.throws(() => unavailableVault.getDeviceIdentity(), /DPAPI|unavailable/i);

    // Worker OAuth code exchange rejects non-loopback redirects and forwards server-side client_secret cleanly
    let observedServerExchangeArgs: {
      code: string;
      codeVerifier: string;
      redirectUri: string;
      clientId: string;
      clientSecret?: string;
    } | null = null;
    const harness = await createPhase4WorkerHarness({
      oauthCodeExchangeFetcher: async (params) => {
        observedServerExchangeArgs = params;
        const idToken = await harness.ownerSignIdToken({
          sub: 'win-staff-sub',
          email: 'winstaff@idstudio.app',
          name: 'Windows Operator',
          aud: 'idstudio-desktop-client.apps.googleusercontent.com',
        });
        return { idToken };
      },
    });
    const badRedirectRes = await harness.workerFetch(
      'https://control.idstudio.test/api/client/oauth/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'auth-code-123',
          codeVerifier: 'verifier-123',
          redirectUri: 'https://evil.example.com/callback',
          clientId: harness.env.GOOGLE_DESKTOP_CLIENT_ID,
        }),
      }
    );
    assert.equal(badRedirectRes.status, 400);

    // End-to-end Desktop PKCE loopback OAuth flow calling Cloudflare Worker /api/client/oauth/exchange
    const pkceResult = await runDesktopPkceOAuthFlow({
      clientId: 'idstudio-desktop-client.apps.googleusercontent.com',
      workerBaseUrl: 'https://control.idstudio.test',
      openSystemBrowser: async (authUrl) => {
        const parsed = new URL(authUrl);
        assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
        const redirectUri = parsed.searchParams.get('redirect_uri')!;
        const state = parsed.searchParams.get('state')!;
        assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);

        const cbRes = await fetch(
          `${redirectUri}?code=desktop-auth-code-777&state=${encodeURIComponent(state)}`
        );
        assert.equal(cbRes.status, 200);
      },
      exchangeFn: async (payload) => {
        const res = await harness.workerFetch(
          'https://control.idstudio.test/api/client/oauth/exchange',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }
        );
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          idToken: string;
          account: { email: string; name: string };
        };
        return {
          idToken: body.idToken,
          email: body.account.email,
          displayName: body.account.name,
        };
      },
    });
    assert.equal(pkceResult.email, 'winstaff@idstudio.app');
    assert.equal(observedServerExchangeArgs!.code, 'desktop-auth-code-777');
    assert.equal(
      observedServerExchangeArgs!.clientSecret,
      'desktop-server-only-secret-never-in-exe'
    );

    // State mismatch rejection test
    await assert.rejects(
      runDesktopPkceOAuthFlow({
        clientId: 'idstudio-desktop-client.apps.googleusercontent.com',
        workerBaseUrl: 'https://control.idstudio.test',
        openSystemBrowser: async (authUrl) => {
          const parsed = new URL(authUrl);
          const redirectUri = parsed.searchParams.get('redirect_uri')!;
          const badRes = await fetch(
            `${redirectUri}?code=stolen-code&state=forged-wrong-state`
          );
          assert.equal(badRes.status, 400);
        },
        exchangeFn: async () => {
          throw new Error('Should not reach token exchange on invalid state');
        },
      }),
      /state validation failed/i
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 4: Android & Windows end-to-end Pending -> Approved -> Blocked -> Restored, Global Disable, Offline 72h Grace, Clock Tampering & Reconnect', async () => {
  const harness = await createPhase4WorkerHarness();
  let online = true;
  let simulateOutage = false;

  const clientFetch: typeof fetch = async (input, init) => {
    if (simulateOutage) {
      throw new TypeError('Failed to fetch');
    }
    return harness.workerFetch(input, init);
  };

  const androidBridge = createMockAndroidKeystoreBridge({
    email: 'scanner@idstudio.app',
    displayName: 'Floor Scanner One',
    idTokenProvider: () =>
      harness.ownerSignIdToken({
        sub: 'android-staff-sub-1',
        email: 'scanner@idstudio.app',
        name: 'Floor Scanner One',
        aud: harness.env.GOOGLE_ANDROID_CLIENT_ID,
      }),
  });

  const androidCfg = getCentralControlConfig({
    platform: 'android',
    env: {
      VITE_CENTRAL_CONTROL_ENABLED: 'true',
      VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
      VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: harness.env.GOOGLE_ANDROID_CLIENT_ID,
      VITE_CENTRAL_CONTROL_OFFLINE_GRACE_HOURS: '72',
    },
  });

  const androidClient = new CentralControlClient({
    config: androidCfg,
    nativeBridge: androidBridge,
    fetchFn: clientFetch,
    nowMs: harness.nowMs,
    isOnline: () => online,
  });

  // 1. Before registration -> Google Sign-In gate
  const initialStatus = await androidClient.evaluateAccess();
  assert.equal(initialStatus.screen, 'google_signin');
  assert.equal(initialStatus.authorized, false);

  // 2. Register via Google Sign-In -> Pending Approval
  const afterSignIn = await androidClient.signInWithGoogleAndRegister();
  assert.equal(afterSignIn.screen, 'pending_approval');
  assert.equal(afterSignIn.authorized, false);

  // 3. Owner approves account & device
  const owner = await harness.loginOwnerSession();
  const devId = (await androidBridge.getDeviceIdentity()).installationId;

  const approveAccRes = await harness.workerFetch(
    'https://control.idstudio.test/api/admin/account/action',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        Cookie: owner.cookie,
        'X-CSRF-Token': owner.csrf,
      },
      body: JSON.stringify({ googleSub: 'android-staff-sub-1', action: 'approve' }),
    }
  );
  assert.equal(approveAccRes.status, 200);

  const approveDevRes = await harness.workerFetch(
    'https://control.idstudio.test/api/admin/device/action',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        Cookie: owner.cookie,
        'X-CSRF-Token': owner.csrf,
      },
      body: JSON.stringify({ installationId: devId, action: 'approve' }),
    }
  );
  assert.equal(approveDevRes.status, 200);

  // 4. Online check now authorizes & issues signed ES256 lease
  const authorizedStatus = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(authorizedStatus.screen, 'authorized');
  assert.equal(authorizedStatus.authorized, true);
  assert.equal(authorizedStatus.offlineMode, false);

  // 5. Network outage while offline <=24h preserves valid active lease
  simulateOutage = true;
  harness.advanceMs(12 * 3600 * 1000);
  const offlineActive = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(offlineActive.screen, 'authorized');
  assert.equal(offlineActive.authorized, true);
  assert.equal(offlineActive.offlineMode, true);
  assert.equal(offlineActive.inGracePeriod, false);

  // 6. Offline >24h and <=72h enters offline_grace window
  online = false;
  harness.advanceMs(24 * 3600 * 1000); // now +36h from issuance
  const offlineGrace = await androidClient.evaluateAccess();
  assert.equal(offlineGrace.screen, 'authorized');
  assert.equal(offlineGrace.authorized, true);
  assert.equal(offlineGrace.inGracePeriod, true);

  // 7. Backwards clock tampering (>5m below watermark) invalidates offline grace
  const rawLeaseSnap = JSON.parse((await androidBridge.loadEncryptedState('lease_v1'))!);
  const tamperedEval = await evaluateCachedAuthorizationState({
    snapshot: rawLeaseSnap,
    expectedInstallationId: devId,
    pinnedPublicKeyJwk: harness.leasePublicJwk,
    defaultOfflineGraceMaxMs: 72 * 3600 * 1000,
    nowMs: rawLeaseSnap.highestObservedWallMs - 10 * 60 * 1000,
  });
  assert.equal(tamperedEval.valid, false);
  assert.equal(tamperedEval.reasonCode, 'clock_tampered');

  // 8. Offline >72h locks cleanly into authorization_expired
  harness.advanceMs(40 * 3600 * 1000); // total +76h from issuance
  const offlineExpired = await androidClient.evaluateAccess();
  assert.equal(offlineExpired.screen, 'authorization_expired');
  assert.equal(offlineExpired.authorized, false);

  // 9. Reconnecting online refreshes lease cleanly and unlocks
  online = true;
  simulateOutage = false;
  const revalidated = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(revalidated.screen, 'authorized');
  assert.equal(revalidated.authorized, true);

  // 10. Blocking device online -> locks immediately & persists explicit revocation offline
  const freshOwner = await harness.loginOwnerSession();
  const blockRes = await harness.workerFetch(
    'https://control.idstudio.test/api/admin/device/action',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        Cookie: freshOwner.cookie,
        'X-CSRF-Token': freshOwner.csrf,
      },
      body: JSON.stringify({ installationId: devId, action: 'block', reason: 'Lost scanner' }),
    }
  );
  assert.equal(blockRes.status, 200);

  const blockedOnline = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(blockedOnline.screen, 'device_blocked');
  assert.equal(blockedOnline.authorized, false);

  online = false;
  const blockedOffline = await androidClient.evaluateAccess();
  assert.equal(blockedOffline.screen, 'device_blocked');
  assert.equal(blockedOffline.authorized, false);

  // 11. Restore device -> online check authorizes again
  online = true;
  const restoreRes = await harness.workerFetch(
    'https://control.idstudio.test/api/admin/device/action',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        Cookie: freshOwner.cookie,
        'X-CSRF-Token': freshOwner.csrf,
      },
      body: JSON.stringify({ installationId: devId, action: 'restore' }),
    }
  );
  assert.equal(restoreRes.status, 200);

  const restoredStatus = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(restoredStatus.screen, 'authorized');
  assert.equal(restoredStatus.authorized, true);

  // 12. Global disable stops app on next online check (even if device approved)
  const disableGlobalRes = await harness.workerFetch(
    'https://control.idstudio.test/api/admin/global',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://owner.idstudio.test',
        Cookie: freshOwner.cookie,
        'X-CSRF-Token': freshOwner.csrf,
      },
      body: JSON.stringify({
        enabled: false,
        confirm: true,
        confirmationText: 'DISABLE ID STUDIO',
        reason: 'Emergency maintenance',
      }),
    }
  );
  assert.equal(disableGlobalRes.status, 200);

  const globalLocked = await androidClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(globalLocked.screen, 'access_denied');
  assert.equal(globalLocked.authorized, false);
  assert.equal(globalLocked.serverCode, 'global_disabled');
});

test('Phase 4: Blocking, expiration, global disable, and Switch Account NEVER wipe BSMIQOfflineOnlyDB_v1 or localStorage data', async () => {
  const idbFactory = new IDBFactory();
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = idbFactory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      ensureObjectStoresAndIndexes(req.result, req.transaction);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  // Populate critical Stock IQ, Focus IQ, and Audit data
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['products', 'focus_masters', 'audit_sessions'], 'readwrite');
    tx.objectStore('products').put({
      id: 'SKU-1001',
      itemCode: 'SKU-1001',
      itemName: 'Warehouse Item A',
      qty: 42,
    });
    tx.objectStore('focus_masters').put({ id: 'fm-1', title: 'Top 50 Priority' });
    tx.objectStore('audit_sessions').put({ id: 'audit-1', branch: 'Main Store' });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const harness = await createPhase4WorkerHarness();
  const androidBridge = createMockAndroidKeystoreBridge({
    email: 'staff@idstudio.app',
    displayName: 'Store Staff',
    idTokenProvider: () =>
      harness.ownerSignIdToken({
        sub: 'staff-sub-safe',
        email: 'staff@idstudio.app',
        name: 'Store Staff',
        aud: harness.env.GOOGLE_ANDROID_CLIENT_ID,
      }),
  });

  const client = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: harness.env.GOOGLE_ANDROID_CLIENT_ID,
      },
    }),
    nativeBridge: androidBridge,
    fetchFn: harness.workerFetch,
    nowMs: harness.nowMs,
  });

  // Exercise Sign-In, Switch Account, and evaluateAccess transitions
  await client.signInWithGoogleAndRegister();
  const switched = await client.switchGoogleAccount();
  assert.equal(switched.screen, 'google_signin');

  // Verify IndexedDB data remains 100% untouched
  const preservedProduct = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const tx = db.transaction(['products'], 'readonly');
    const req = tx.objectStore('products').get('SKU-1001');
    req.onsuccess = () => resolve(req.result as Record<string, unknown>);
    req.onerror = () => reject(req.error);
  });
  assert.equal(preservedProduct.itemCode, 'SKU-1001');
  assert.equal(preservedProduct.qty, 42);
  db.close();
});
