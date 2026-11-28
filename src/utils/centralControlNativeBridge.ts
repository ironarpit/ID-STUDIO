import { registerPlugin } from '@capacitor/core';
import { isLikelyGoogleOAuthClientId, sanitizeOAuthClientId } from './centralControlConfig';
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

function extractNativeError(err: unknown, fallback: string): Error {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const msg = err.message?.trim();
    if (msg) {
      return new Error(typeof code === 'string' && code && !msg.includes(code) ? `${msg} [${code}]` : msg);
    }
  }
  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const rawMsg =
      (typeof obj.message === 'string' && obj.message.trim()) ||
      (typeof obj.errorMessage === 'string' && obj.errorMessage.trim()) ||
      '';
    const code = typeof obj.code === 'string' ? obj.code.trim() : '';
    if (rawMsg) {
      return new Error(code && !rawMsg.includes(code) ? `${rawMsg} [${code}]` : rawMsg);
    }
  }
  if (typeof err === 'string' && err.trim()) {
    return new Error(err.trim());
  }
  return new Error(fallback);
}

export function resolveDefaultNativeBridge(): CentralControlNativeBridge | null {
  const platform = getAppPlatform();

  if (platform === 'android') {
    return {
      getDeviceIdentity: async () => {
        try {
          return await AndroidCentralControl.getDeviceIdentity();
        } catch (err) {
          throw extractNativeError(err, 'Failed to read Android Keystore device identity.');
        }
      },
      signChallenge: async (payload: string) => {
        try {
          const res = await AndroidCentralControl.signChallenge({ payload });
          return res.signature;
        } catch (err) {
          throw extractNativeError(err, 'Failed to sign device authorization challenge.');
        }
      },
      signInWithGoogle: async ({ androidServerClientId }) => {
        const cleanId = sanitizeOAuthClientId(androidServerClientId);
        if (!cleanId) {
          throw new Error(
            'Android Google OAuth Web Client ID is not configured (VITE_GOOGLE_ANDROID_WEB_CLIENT_ID).'
          );
        }
        if (!isLikelyGoogleOAuthClientId(cleanId)) {
          throw new Error(
            'Android Google OAuth Web Client ID is malformed; expected a *.apps.googleusercontent.com Web Client ID.'
          );
        }
        try {
          const result = await AndroidCentralControl.signInWithGoogle({
            serverClientId: cleanId,
            filterByAuthorizedAccounts: false,
          });
          if (!result || typeof result.idToken !== 'string' || !result.idToken.trim()) {
            throw new Error('Android Credential Manager returned an empty Google ID token.');
          }
          return result;
        } catch (err) {
          throw extractNativeError(err, 'Android Google Sign-In failed.');
        }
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
        const cleanId = sanitizeOAuthClientId(windowsDesktopClientId);
        if (!cleanId) {
          throw new Error(
            'Windows Desktop Google OAuth Client ID is not configured (VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID).'
          );
        }
        if (!isLikelyGoogleOAuthClientId(cleanId)) {
          throw new Error(
            'Windows Desktop Google OAuth Client ID is malformed; expected a *.apps.googleusercontent.com Desktop Client ID.'
          );
        }
        try {
          return await bridge.signInWithGoogle({
            clientId: cleanId,
            workerBaseUrl,
          });
        } catch (err) {
          throw extractNativeError(err, 'Windows Google Sign-In failed.');
        }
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
