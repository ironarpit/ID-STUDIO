import { contextBridge, ipcRenderer } from 'electron';

export interface ElectronCentralControlBridge {
  getDeviceIdentity: () => Promise<{
    installationId: string;
    platform: 'windows';
    deviceLabel: string;
    osVersion: string;
    appVersion: string;
    publicKeyJwk: JsonWebKey;
    hardwareBacked: boolean;
  }>;
  signChallenge: (payload: string) => Promise<{ signature: string }>;
  saveEncryptedState: (key: string, value: string) => Promise<{ ok: boolean }>;
  loadEncryptedState: (key: string) => Promise<{ value: string | null }>;
  clearEncryptedState: (key: string) => Promise<{ ok: boolean }>;
  signInWithGoogle: (params: {
    clientId: string;
    workerBaseUrl: string;
  }) => Promise<{
    idToken: string;
    email: string;
    displayName: string;
    picture?: string | null;
  }>;
}

export interface ElectronBridgeAPI {
  isElectron: boolean;
  platform: NodeJS.Platform;
  openExternalUrl: (url: string) => Promise<{ ok: boolean; error?: string }>;
  centralControl: ElectronCentralControlBridge;
}

const electronAPI: ElectronBridgeAPI = {
  isElectron: true,
  platform: process.platform,
  openExternalUrl: (url: string) =>
    ipcRenderer.invoke('idstudio:open-external-url', { url }),
  centralControl: {
    getDeviceIdentity: () => ipcRenderer.invoke('idstudio-control:get-device-identity'),
    signChallenge: (payload: string) =>
      ipcRenderer.invoke('idstudio-control:sign-challenge', { payload }),
    saveEncryptedState: (key: string, value: string) =>
      ipcRenderer.invoke('idstudio-control:save-state', { key, value }),
    loadEncryptedState: (key: string) =>
      ipcRenderer.invoke('idstudio-control:load-state', { key }),
    clearEncryptedState: (key: string) =>
      ipcRenderer.invoke('idstudio-control:clear-state', { key }),
    signInWithGoogle: (params: { clientId: string; workerBaseUrl: string }) =>
      ipcRenderer.invoke('idstudio-control:google-oauth-pkce', params),
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
