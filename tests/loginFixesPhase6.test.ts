import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  buildDesktopGoogleAuthUrl,
  runDesktopPkceOAuthFlow,
  sanitizeDesktopClientId,
} from '../electron/centralControlNative';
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
import {
  getCentralControlConfig,
  isLikelyGoogleOAuthClientId,
  sanitizeOAuthClientId,
} from '../src/utils/centralControlConfig';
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
    const out = new Map<string, T>();
    let entries = Array.from(this.store.entries()).sort(([a], [b]) => a.localeCompare(b));
    if (options?.prefix) entries = entries.filter(([k]) => k.startsWith(options.prefix!));
    if (typeof options?.limit === 'number') entries = entries.slice(0, options.limit);
    for (const [k, v] of entries) out.set(k, this.clone(v as T));
    return out;
  }
}

async function createMinimalWorker(envOverrides?: Partial<WorkerEnv>) {
  clearGoogleJwksCache();
  const now = 1_785_000_000_000;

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
  rsaPub.kid = 'fix-kid';
  rsaPub.use = 'sig';
  rsaPub.alg = 'RS256';

  const { privateKey: leasePriv } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const leasePrivJwk = leasePriv.export({ format: 'jwk' }) as JsonWebKey;

  const storage = new InMemoryStorage();
  const id: DurableObjectId = {
    name: 'id-studio-owner-control-primary',
    toString: () => 'do-login-fix',
    equals: (o) => o.toString() === 'do-login-fix',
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
    GOOGLE_CLIENT_ID: '123456-webdashboard.apps.googleusercontent.com',
    GOOGLE_DESKTOP_CLIENT_ID: '123456-windowsdesktop.apps.googleusercontent.com',
    GOOGLE_DESKTOP_CLIENT_SECRET: 'desktop-secret',
    OWNER_GOOGLE_SUB: 'owner-sub',
    SESSION_SECRET: 'session-secret-0123456789abcdef01',
    LEASE_SIGNING_PRIVATE_JWK: JSON.stringify(leasePrivJwk),
    ...envOverrides,
  };

  const handler = createOwnerControlHandler({
    nowMs: () => now,
    jwksProvider: { fetchJwks: async () => [rsaPub] },
    oauthCodeExchangeFetcher: async ({ clientId }) => {
      const enc = new TextEncoder();
      const nowSec = Math.floor(now / 1000);
      const header = toBase64Url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'fix-kid' })));
      const payload = toBase64Url(
        enc.encode(
          JSON.stringify({
            iss: 'https://accounts.google.com',
            aud: clientId,
            sub: 'user-1',
            email: 'staff@idstudio.app',
            email_verified: true,
            name: 'Staff',
            iat: nowSec - 5,
            exp: nowSec + 3600,
          })
        )
      );
      const sig = await globalThis.crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        rsa.privateKey,
        enc.encode(`${header}.${payload}`)
      );
      return { idToken: `${header}.${payload}.${toBase64Url(sig)}` };
    },
  });

  const signToken = async (aud: string, sub = 'android-user-1', email = 'android@idstudio.app') => {
    const enc = new TextEncoder();
    const nowSec = Math.floor(now / 1000);
    const header = toBase64Url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'fix-kid' })));
    const payload = toBase64Url(
      enc.encode(
        JSON.stringify({
          iss: 'https://accounts.google.com',
          aud,
          sub,
          email,
          email_verified: true,
          name: 'Android User',
          iat: nowSec - 5,
          exp: nowSec + 3600,
        })
      )
    );
    const sig = await globalThis.crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      rsa.privateKey,
      enc.encode(`${header}.${payload}`)
    );
    return `${header}.${payload}.${toBase64Url(sig)}`;
  };

  const workerFetch: typeof fetch = (input, init) =>
    handler.fetch(input instanceof Request ? input : new Request(input, init), env);

  return { env, workerFetch, signToken, now };
}

test('Google OAuth Client IDs sanitize surrounding quotes/whitespace and reject malformed inputs', () => {
  assert.equal(
    sanitizeOAuthClientId('  "123456-abc.apps.googleusercontent.com"  '),
    '123456-abc.apps.googleusercontent.com'
  );
  assert.equal(
    sanitizeDesktopClientId("'123456-desk.apps.googleusercontent.com'"),
    '123456-desk.apps.googleusercontent.com'
  );
  assert.equal(sanitizeOAuthClientId('REPLACE_WITH_CLIENT_ID'), '');
  assert.equal(isLikelyGoogleOAuthClientId('123456-abc.apps.googleusercontent.com'), true);
  assert.equal(isLikelyGoogleOAuthClientId('not-a-google-client'), false);

  const cfg = getCentralControlConfig({
    platform: 'windows',
    env: {
      VITE_CENTRAL_CONTROL_ENABLED: 'true',
      VITE_OWNER_CONTROL_URL: ' "https://id-studio-owner-control.ironarpit.workers.dev/" ',
      VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID: '"123456-desk.apps.googleusercontent.com"',
      VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: "'123456-web.apps.googleusercontent.com'",
    },
  });
  assert.equal(cfg.workerBaseUrl, 'https://id-studio-owner-control.ironarpit.workers.dev');
  assert.equal(cfg.windowsDesktopClientId, '123456-desk.apps.googleusercontent.com');
  assert.equal(cfg.androidServerClientId, '123456-web.apps.googleusercontent.com');
});

test('Windows PKCE OAuth rejects malformed Client ID before opening Chrome and enforces S256 loopback callback', async () => {
  assert.throws(
    () =>
      buildDesktopGoogleAuthUrl({
        clientId: 'bad-client-id',
        redirectUri: 'http://127.0.0.1:45123/oauth2callback',
        codeChallenge: 'abc',
        state: 'state1',
        nonce: 'nonce1',
      }),
    /malformed/i
  );

  let openedBrowser = false;
  await assert.rejects(
    runDesktopPkceOAuthFlow({
      clientId: 'invalid-no-suffix',
      workerBaseUrl: 'https://id-studio-owner-control.ironarpit.workers.dev',
      openSystemBrowser: () => {
        openedBrowser = true;
      },
    }),
    /malformed/i
  );
  assert.equal(openedBrowser, false);

  let focused = false;
  const authResult = await runDesktopPkceOAuthFlow({
    clientId: ' "999999-winclient.apps.googleusercontent.com" ',
    workerBaseUrl: 'https://id-studio-owner-control.ironarpit.workers.dev',
    focusAppWindow: () => {
      focused = true;
    },
    openSystemBrowser: async (authUrl) => {
      const parsed = new URL(authUrl);
      assert.equal(parsed.origin, 'https://accounts.google.com');
      assert.equal(parsed.pathname, '/o/oauth2/v2/auth');
      assert.equal(parsed.searchParams.get('client_id'), '999999-winclient.apps.googleusercontent.com');
      assert.equal(parsed.searchParams.get('response_type'), 'code');
      assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(parsed.searchParams.get('prompt'), 'select_account');
      const redirectUri = parsed.searchParams.get('redirect_uri')!;
      assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
      const res = await fetch(
        `${redirectUri}?code=pkce-code&state=${encodeURIComponent(parsed.searchParams.get('state')!)}`
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('connection'), 'close');
    },
    exchangeFn: async ({ clientId }) => {
      assert.equal(clientId, '999999-winclient.apps.googleusercontent.com');
      return { idToken: 'tok', email: 'win@idstudio.app', displayName: 'Win User' };
    },
  });
  assert.equal(focused, true);
  assert.equal(authResult.email, 'win@idstudio.app');
});

test('Worker /api/client/oauth/exchange requires GOOGLE_DESKTOP_CLIENT_ID explicitly without falling back to Web GOOGLE_CLIENT_ID', async () => {
  const withoutDesktop = await createMinimalWorker({
    GOOGLE_DESKTOP_CLIENT_ID: undefined,
  });
  const missingRes = await withoutDesktop.workerFetch(
    'https://control.idstudio.test/api/client/oauth/exchange',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'c1',
        codeVerifier: 'v1',
        redirectUri: 'http://127.0.0.1:49000/oauth2callback',
        clientId: '123456-webdashboard.apps.googleusercontent.com',
      }),
    }
  );
  assert.equal(missingRes.status, 503);
  const missingBody = (await missingRes.json()) as { error: string };
  assert.equal(missingBody.error, 'desktop_oauth_not_configured');

  const withQuotedDesktop = await createMinimalWorker({
    GOOGLE_DESKTOP_CLIENT_ID: '"123456-windowsdesktop.apps.googleusercontent.com"',
  });
  const okRes = await withQuotedDesktop.workerFetch(
    'https://control.idstudio.test/api/client/oauth/exchange',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'c2',
        codeVerifier: 'v2',
        redirectUri: 'http://127.0.0.1:49001/oauth2callback',
        clientId: '123456-windowsdesktop.apps.googleusercontent.com',
      }),
    }
  );
  assert.equal(okRes.status, 200);
});

test('Android signInWithGoogleAndRegister does not block on pre-sign-in /api/client/config when build client ID is set and enters pending_approval', async () => {
  const w = await createMinimalWorker();
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pubJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const store = new Map<string, string>();
  let preLoginConfigRequested = false;
  let googleSignInCompleted = false;

  const bridge: CentralControlNativeBridge = {
    async getDeviceIdentity() {
      return {
        installationId: 'android-fix-test-1',
        platform: 'android',
        deviceLabel: 'Pixel Test',
        osVersion: 'Android 14',
        appVersion: '1.0.10',
        publicKeyJwk: { kty: 'EC', crv: 'P-256', x: pubJwk.x, y: pubJwk.y },
        hardwareBacked: true,
      };
    },
    async signChallenge(payload) {
      const s = crypto.createSign('SHA256');
      s.update(payload, 'utf8');
      s.end();
      return toBase64Url(s.sign(privateKey));
    },
    async signInWithGoogle({ androidServerClientId }) {
      assert.equal(preLoginConfigRequested, false);
      assert.equal(androidServerClientId, w.env.GOOGLE_CLIENT_ID);
      googleSignInCompleted = true;
      return {
        idToken: await w.signToken(w.env.GOOGLE_CLIENT_ID!),
        email: 'android@idstudio.app',
        displayName: 'Android User',
      };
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

  const trackedFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('/api/client/config')) {
      preLoginConfigRequested = true;
      throw new Error('/api/client/config must not run before native sign-in when client ID is baked in');
    }
    return w.workerFetch(input, init);
  };

  const client = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'android',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_GOOGLE_ANDROID_WEB_CLIENT_ID: w.env.GOOGLE_CLIENT_ID,
      },
    }),
    nativeBridge: bridge,
    fetchFn: trackedFetch,
    nowMs: () => w.now,
    isOnline: () => true,
  });

  const status = await client.signInWithGoogleAndRegister();
  assert.equal(googleSignInCompleted, true);
  assert.equal(status.screen, 'pending_approval');
  assert.equal(status.authorized, false);
});

test('Android & Electron native source checks verify Credential Manager, MainActivity registration, and external OAuth guarantees', () => {
  const pluginPath = path.resolve(
    process.cwd(),
    'android/app/src/main/java/com/ironarpit/idstudio/IDStudioCentralControlPlugin.java'
  );
  const pluginSrc = fs.readFileSync(pluginPath, 'utf8');
  assert.match(pluginSrc, /GetSignInWithGoogleOption/);
  assert.match(pluginSrc, /GetGoogleIdOption/);
  assert.match(pluginSrc, /ContextCompat\.getMainExecutor/);
  assert.match(pluginSrc, /runOnUiThread/);
  assert.match(pluginSrc, /AtomicBoolean/);
  assert.match(pluginSrc, /catch\s*\(\s*Throwable/);
  assert.match(pluginSrc, /28444/);

  const mainActivityPath = path.resolve(
    process.cwd(),
    'android/app/src/main/java/com/ironarpit/idstudio/MainActivity.java'
  );
  const mainActivitySrc = fs.readFileSync(mainActivityPath, 'utf8');
  const regIdx = mainActivitySrc.indexOf('registerPlugin(IDStudioCentralControlPlugin.class)');
  const superIdx = mainActivitySrc.indexOf('super.onCreate');
  assert.ok(regIdx !== -1 && superIdx !== -1 && regIdx < superIdx);

  const electronMainSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'electron/main.ts'),
    'utf8'
  );
  assert.match(electronMainSrc, /shell\.openExternal/);
  assert.doesNotMatch(electronMainSrc, /accounts\.google\.com\/gsi/);
});
