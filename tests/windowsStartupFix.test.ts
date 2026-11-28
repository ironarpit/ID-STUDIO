import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  isTrustedElectronAppUrl,
  WindowsCentralControlVault,
} from '../electron/centralControlNative';
import { signAsymmetricLeasePayload, toBase64Url } from '../owner-control/worker/src/crypto';
import { evaluateAccessWithTimeout } from '../src/components/centralControl/CentralControlAppShell';
import { CentralControlClient } from '../src/utils/centralControlClient';
import { getCentralControlConfig } from '../src/utils/centralControlConfig';
import type { CentralControlNativeBridge } from '../src/utils/centralControlNativeBridge';

test('Electron isTrustedElectronAppUrl accepts app://idstudio URLs despite Node URL.origin returning null and rejects untrusted origins', () => {
  // Confirm Node's WHATWG URL.origin quirk for non-special app: scheme
  assert.equal(new URL('app://idstudio/index.html').origin, 'null');

  // Trusted packaged Electron origins
  assert.equal(isTrustedElectronAppUrl('app://idstudio/index.html'), true);
  assert.equal(isTrustedElectronAppUrl('app://idstudio/'), true);
  assert.equal(isTrustedElectronAppUrl('app://idstudio'), true);
  assert.equal(
    isTrustedElectronAppUrl('http://localhost:3000/dashboard', {
      devOrigin: 'http://localhost:3000',
    }),
    true
  );

  // Untrusted / spoofed origins must remain rejected
  assert.equal(isTrustedElectronAppUrl(''), false);
  assert.equal(isTrustedElectronAppUrl('app://otherhost/index.html'), false);
  assert.equal(isTrustedElectronAppUrl('app://idstudio:8080/index.html'), false);
  assert.equal(isTrustedElectronAppUrl('app://evil@idstudio/index.html'), false);
  assert.equal(isTrustedElectronAppUrl('https://evil.example/index.html'), false);
  assert.equal(isTrustedElectronAppUrl('file:///C:/app/index.html'), false);
});

test('Windows startup: unregistered device immediately surfaces google_signin (never hangs on checking)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idstudio-win-startup-'));
  try {
    const vault = new WindowsCentralControlVault({
      vaultDirectory: tmpDir,
      requireEncryption: false,
      appVersion: '1.0.12',
      cipher: {
        isAvailable: () => true,
        isDpapiBacked: true,
        encrypt: (s) => `dpapi:${Buffer.from(s, 'utf8').toString('base64')}`,
        decrypt: (s) => Buffer.from(s.slice('dpapi:'.length), 'base64').toString('utf8'),
      },
    });

    const bridge: CentralControlNativeBridge = {
      getDeviceIdentity: async () => vault.getDeviceIdentity(),
      signChallenge: async (payload) => vault.signChallenge(payload),
      signInWithGoogle: async () => {
        throw new Error('signInWithGoogle not expected on initial evaluateAccess');
      },
      saveEncryptedState: async (k, v) => vault.saveState(k, v),
      loadEncryptedState: async (k) => vault.loadState(k),
      clearEncryptedState: async (k) => vault.clearState(k),
    };

    const client = new CentralControlClient({
      config: getCentralControlConfig({
        platform: 'windows',
        env: {
          VITE_CENTRAL_CONTROL_ENABLED: 'true',
          VITE_OWNER_CONTROL_URL: 'https://id-studio-owner-control.ironarpit.workers.dev',
          VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID: '123456-desktop.apps.googleusercontent.com',
        },
      }),
      nativeBridge: bridge,
      // Even if Worker is unreachable at startup, an unregistered device must go straight to Google Sign-In
      fetchFn: async () => {
        throw new Error('Network must not block unregistered startup check');
      },
      isOnline: () => true,
    });

    const res = await evaluateAccessWithTimeout(client, {
      forceOnlineRefresh: true,
      timeoutMs: 1000,
    });
    assert.equal(res.screen, 'google_signin');
    assert.equal(res.authorized, false);
    assert.equal(res.platform, 'windows');
    assert.match(res.installationId ?? '', /^windows-/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Windows startup: approved device with valid signed offline lease unlocks cleanly; connection failure without lease shows connection_required', async () => {
  const { privateKey: leasePriv, publicKey: leasePub } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const leasePrivateJwk = leasePriv.export({ format: 'jwk' }) as JsonWebKey;
  const leasePublicJwk = leasePub.export({ format: 'jwk' }) as JsonWebKey;
  const { publicKey: devPub } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const devPubJwk = devPub.export({ format: 'jwk' }) as JsonWebKey;
  const now = 1_785_100_000_000;

  const store = new Map<string, string>();
  const installationId = 'windows-approved-startup-1';
  const leaseToken = await signAsymmetricLeasePayload(
    {
      version: 1,
      installationId,
      platform: 'windows',
      accountSub: 'sub-approved',
      issuedAt: now - 60_000,
      expiresAt: now + 24 * 3600 * 1000,
      offlineGraceMaxSeconds: 72 * 3600,
      appEnabled: true,
    },
    leasePrivateJwk
  );

  store.set(
    'profile_v1',
    JSON.stringify({ registered: true, accountEmail: 'op@idstudio.app', accountName: 'Operator' })
  );
  store.set(
    'lease_v1',
    JSON.stringify({
      installationId,
      accountEmail: 'op@idstudio.app',
      accountName: 'Operator',
      leaseToken,
      leasePublicKeyJwk: leasePublicJwk,
      lastVerifiedServerTimeMs: now - 60_000,
      highestObservedWallMs: now - 60_000,
    })
  );

  const bridge: CentralControlNativeBridge = {
    getDeviceIdentity: async () => ({
      installationId,
      platform: 'windows',
      deviceLabel: 'WAREHOUSE-PC',
      osVersion: 'Windows 11',
      appVersion: '1.0.12',
      publicKeyJwk: { kty: 'EC', crv: 'P-256', x: devPubJwk.x, y: devPubJwk.y },
      hardwareBacked: true,
    }),
    signChallenge: async (p) => toBase64Url(Buffer.from(p)),
    signInWithGoogle: async () => {
      throw new Error('Unused');
    },
    saveEncryptedState: async (k, v) => {
      store.set(k, v);
    },
    loadEncryptedState: async (k) => store.get(k) ?? null,
    clearEncryptedState: async (k) => {
      store.delete(k);
    },
  };

  // 1. Valid lease unlocks immediately (even within <30m or when server times out)
  const approvedClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'windows',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
        VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY: JSON.stringify(leasePublicJwk),
      },
    }),
    nativeBridge: bridge,
    fetchFn: async (_url, init) => {
      // Simulate stalled socket that triggers AbortController timeout cleanly
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    },
    nowMs: () => now,
    isOnline: () => true,
    requestTimeoutMs: 40,
  });

  const unlocked = await approvedClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(unlocked.authorized, true);
  assert.equal(unlocked.screen, 'authorized');
  assert.equal(unlocked.offlineMode, true);

  // 2. Registered device WITHOUT a valid lease when server times out -> connection_required (never hangs!)
  store.delete('lease_v1');
  const blockedOfflineClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'windows',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
      },
    }),
    nativeBridge: bridge,
    fetchFn: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    nowMs: () => now,
    isOnline: () => true,
    requestTimeoutMs: 40,
  });

  const connReq = await blockedOfflineClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(connReq.authorized, false);
  assert.equal(connReq.screen, 'connection_required');
  assert.match(connReq.message, /timed out|connection|required/i);
});

test('Windows startup: native identity failures and evaluateAccessWithTimeout prevent infinite checking screen', async () => {
  const failingClient = new CentralControlClient({
    config: getCentralControlConfig({
      platform: 'windows',
      env: {
        VITE_CENTRAL_CONTROL_ENABLED: 'true',
        VITE_OWNER_CONTROL_URL: 'https://control.idstudio.test',
      },
    }),
    nativeBridge: {
      getDeviceIdentity: async () => {
        throw new Error('Windows DPAPI / Electron safeStorage encryption is unavailable.');
      },
      signChallenge: async () => '',
      signInWithGoogle: async () => ({ idToken: '', email: '', displayName: '' }),
      saveEncryptedState: async () => {},
      loadEncryptedState: async () => null,
      clearEncryptedState: async () => {},
    },
  });

  const failedIdentityStatus = await failingClient.evaluateAccess({ forceOnlineRefresh: true });
  assert.equal(failedIdentityStatus.authorized, false);
  assert.equal(failedIdentityStatus.screen, 'connection_required');
  assert.equal(failedIdentityStatus.serverCode, 'native_identity_error');
  assert.match(failedIdentityStatus.message, /DPAPI|safeStorage/i);

  // Bounded watchdog rejects hung promises cleanly rather than hanging 'checking' forever
  await assert.rejects(
    evaluateAccessWithTimeout(
      {
        evaluateAccess: () => new Promise(() => {}),
      },
      { forceOnlineRefresh: true, timeoutMs: 30 }
    ),
    /timed out/i
  );

  // Structural check ensuring CentralControlAppShell exits 'checking' screen when evaluateAccess throws
  const appShellSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/centralControl/CentralControlAppShell.tsx'),
    'utf8'
  );
  assert.match(appShellSrc, /evaluateAccessWithTimeout/);
  assert.match(appShellSrc, /prev\.screen === 'checking'[\s\S]*connection_required/);
});
