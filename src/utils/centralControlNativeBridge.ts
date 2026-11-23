import { registerPlugin } from '@capacitor/core';
import { getAppPlatform } from './platform';

export interface NativeDeviceIdentity {
  installationId: string;
  platform: 'android' | 'windows';
  deviceLabel: string;
  osVersion: string;
  appVersion: string;
  publicKeyJwk: JsonWebKey;
  hardwareBacked: boolean;
}

export interface NativeGoogleSignInResult {
  idToken: string;
  email: string;
  displayName: string;
  picture?: string | null;
}

export interface CentralControlNativeBridge {
  getDeviceIdentity: () => Promise<NativeDeviceIdentity>;
  signChallenge: (payload: string) => Promise<string>;
  signInWithGoogle: (params: {
    androidServerClientId?: string;
    windowsDesktopClientId?: string;
    workerBaseUrl: string;
  }) => Promise<NativeGoogleSignInResult>;
  saveEncryptedState: (key: string, value: string) => Promise<void>;
  loadEncryptedState: (key: string) => Promise<string | null>;
  clearEncryptedState: (key: string) => Promise<void>;
}

interface AndroidCentralControlCapacitorPlugin {
  getDeviceIdentity: () => Promise<NativeDeviceIdentity>;
  signChallenge: (opts: { payload: string }) => Promise<{ signature: string }>;
  signInWithGoogle: (opts: {
    serverClientId: string;
    filterByAuthorizedAccounts?: boolean;
  }) => Promise<NativeGoogleSignInResult>;
  saveEncryptedState: (opts: { key: string; value: string }) => Promise<{ ok: boolean }>;
  loadEncryptedState: (opts: { key: string }) => Promise<{ value: string | null }>;
  clearEncryptedState: (opts: { key: string }) => Promise<{ ok: boolean }>;
}

const AndroidCentralControl =
  registerPlugin<AndroidCentralControlCapacitorPlugin>('IDStudioCentralControl');

export function resolveDefaultNativeBridge(): CentralControlNativeBridge | null {
  const platform = getAppPlatform();

  if (platform === 'android') {
    return {
      getDeviceIdentity: () => AndroidCentralControl.getDeviceIdentity(),
      signChallenge: async (payload: string) => {
        const res = await AndroidCentralControl.signChallenge({ payload });
        return res.signature;
      },
      signInWithGoogle: async ({ androidServerClientId }) => {
        if (!androidServerClientId) {
          throw new Error('Android Google OAuth server client ID is not configured.');
        }
        return AndroidCentralControl.signInWithGoogle({
          serverClientId: androidServerClientId,
          filterByAuthorizedAccounts: false,
        });
      },
      saveEncryptedState: async (key: string, value: string) => {
        await AndroidCentralControl.saveEncryptedState({ key, value });
      },
      loadEncryptedState: async (key: string) => {
        const res = await AndroidCentralControl.loadEncryptedState({ key });
        return res?.value ?? null;
      },
      clearEncryptedState: async (key: string) => {
        await AndroidCentralControl.clearEncryptedState({ key });
      },
    };
  }

  if (platform === 'electron' && typeof window !== 'undefined' && window.electronAPI?.centralControl) {
    const bridge = window.electronAPI.centralControl;
    return {
      getDeviceIdentity: () => bridge.getDeviceIdentity(),
      signChallenge: async (payload: string) => {
        const res = await bridge.signChallenge(payload);
        return res.signature;
      },
      signInWithGoogle: async ({ windowsDesktopClientId, workerBaseUrl }) => {
        if (!windowsDesktopClientId) {
          throw new Error('Windows Desktop Google OAuth Client ID is not configured.');
        }
        return bridge.signInWithGoogle({
          clientId: windowsDesktopClientId,
          workerBaseUrl,
        });
      },
      saveEncryptedState: async (key: string, value: string) => {
        await bridge.saveEncryptedState(key, value);
      },
      loadEncryptedState: async (key: string) => {
        const res = await bridge.loadEncryptedState(key);
        return res?.value ?? null;
      },
      clearEncryptedState: async (key: string) => {
        await bridge.clearEncryptedState(key);
      },
    };
  }

  return null;
}
