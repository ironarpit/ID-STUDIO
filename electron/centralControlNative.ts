import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export function isTrustedElectronAppUrl(
  rawUrl: string,
  options?: { appScheme?: string; appHost?: string; devOrigin?: string | null }
): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const appScheme = (options?.appScheme ?? 'app').toLowerCase();
  const appHost = (options?.appHost ?? 'idstudio').toLowerCase();
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol === `${appScheme}:` &&
      parsed.hostname.toLowerCase() === appHost &&
      parsed.port === '' &&
      !parsed.username &&
      !parsed.password
    ) {
      return true;
    }
    return Boolean(options?.devOrigin && parsed.origin === options.devOrigin);
  } catch {
    return false;
  }
}

export interface SecureVaultCipherAdapter {
  isAvailable: () => boolean;
  encrypt: (plaintext: string) => string;
  decrypt: (encoded: string) => string;
  isDpapiBacked: boolean;
}

export interface PersistedControlVault {
  version: 1;
  installationId: string;
  publicKeyJwk: JsonWebKey;
  encryptedPrivateKeyPkcs8: string;
  dpapiProtected: boolean;
  createdAt: string;
  encryptedStates: Record<string, string>;
}

export interface WindowsDeviceIdentity {
  installationId: string;
  platform: 'windows';
  deviceLabel: string;
  osVersion: string;
  appVersion: string;
  publicKeyJwk: JsonWebKey;
  hardwareBacked: boolean;
}

export interface WindowsGoogleAuthResult {
  idToken: string;
  email: string;
  displayName: string;
  picture?: string | null;
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function timingSafeEquals(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export class WindowsCentralControlVault {
  private readonly vaultFilePath: string;
  private readonly cipher: SecureVaultCipherAdapter;
  private readonly requireEncryption: boolean;
  private readonly appVersion: string;
  private cachedVault: PersistedControlVault | null | undefined = undefined;
  private readonly cachedDecryptedStates = new Map<string, string | null>();
  private cachedPrivateKey: crypto.KeyObject | null = null;

  constructor(options: {
    vaultDirectory: string;
    cipher: SecureVaultCipherAdapter;
    requireEncryption: boolean;
    appVersion?: string;
  }) {
    this.vaultFilePath = path.join(options.vaultDirectory, 'idstudio-central-control.v1.json');
    this.cipher = options.cipher;
    this.requireEncryption = options.requireEncryption;
    this.appVersion = options.appVersion || '1.0.0';
  }

  private ensureCipherReady(): void {
    if (this.requireEncryption && !this.cipher.isAvailable()) {
      throw new Error(
        'Windows DPAPI / Electron safeStorage encryption is unavailable on this host.'
      );
    }
  }

  private readVault(): PersistedControlVault | null {
    if (this.cachedVault !== undefined) {
      return this.cachedVault;
    }
    if (!fs.existsSync(this.vaultFilePath)) {
      this.cachedVault = null;
      return null;
    }
    try {
      const raw = fs.readFileSync(this.vaultFilePath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedControlVault;
      if (
        parsed?.version === 1 &&
        typeof parsed.installationId === 'string' &&
        parsed.publicKeyJwk &&
        typeof parsed.encryptedPrivateKeyPkcs8 === 'string'
      ) {
        this.cachedVault = {
          ...parsed,
          encryptedStates:
            parsed.encryptedStates && typeof parsed.encryptedStates === 'object'
              ? parsed.encryptedStates
              : {},
        };
        return this.cachedVault;
      }
      this.cachedVault = null;
      return null;
    } catch {
      this.cachedVault = null;
      return null;
    }
  }

  private writeVault(vault: PersistedControlVault): void {
    const dir = path.dirname(this.vaultFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.vaultFilePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(vault, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.vaultFilePath);
    this.cachedVault = vault;
  }

  private getOrCreateVault(): PersistedControlVault {
    const existing = this.readVault();
    if (existing) {
      return existing;
    }
    this.ensureCipherReady();

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    const fullPublicJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
    const publicKeyJwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: fullPublicJwk.x,
      y: fullPublicJwk.y,
    };

    const privateDerB64 = (privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString(
      'base64'
    );
    const encryptedPrivateKeyPkcs8 = this.cipher.isAvailable()
      ? this.cipher.encrypt(privateDerB64)
      : `plain-dev:${privateDerB64}`;

    const vault: PersistedControlVault = {
      version: 1,
      installationId: `windows-${crypto.randomUUID()}`,
      publicKeyJwk,
      encryptedPrivateKeyPkcs8,
      dpapiProtected: this.cipher.isAvailable() && this.cipher.isDpapiBacked,
      createdAt: new Date().toISOString(),
      encryptedStates: {},
    };
    this.writeVault(vault);
    return vault;
  }

  private decryptPrivateKey(vault: PersistedControlVault): crypto.KeyObject {
    if (this.cachedPrivateKey) {
      return this.cachedPrivateKey;
    }
    let derB64: string;
    if (vault.encryptedPrivateKeyPkcs8.startsWith('plain-dev:')) {
      if (this.requireEncryption) {
        throw new Error('Refusing unencrypted key material in protected mode.');
      }
      derB64 = vault.encryptedPrivateKeyPkcs8.slice('plain-dev:'.length);
    } else {
      this.ensureCipherReady();
      derB64 = this.cipher.decrypt(vault.encryptedPrivateKeyPkcs8);
    }
    this.cachedPrivateKey = crypto.createPrivateKey({
      key: Buffer.from(derB64, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    return this.cachedPrivateKey;
  }

  getDeviceIdentity(): WindowsDeviceIdentity {
    const vault = this.getOrCreateVault();
    return {
      installationId: vault.installationId,
      platform: 'windows',
      deviceLabel: os.hostname() || 'Windows Workstation',
      osVersion: `Windows ${os.release()} (${process.arch})`,
      appVersion: this.appVersion,
      publicKeyJwk: vault.publicKeyJwk,
      hardwareBacked: vault.dpapiProtected,
    };
  }

  signChallenge(payload: string): string {
    if (!payload) {
      throw new Error('Challenge payload is required.');
    }
    const vault = this.getOrCreateVault();
    const privateKey = this.decryptPrivateKey(vault);
    const signer = crypto.createSign('SHA256');
    signer.update(payload, 'utf8');
    signer.end();
    const derSignature = signer.sign(privateKey);
    return toBase64Url(derSignature);
  }

  saveState(key: string, value: string): void {
    const cleanKey = key.trim();
    if (!cleanKey) throw new Error('State key is required.');
    const vault = this.getOrCreateVault();
    this.ensureCipherReady();
    const encrypted = this.cipher.isAvailable()
      ? this.cipher.encrypt(value)
      : `plain-dev:${Buffer.from(value, 'utf8').toString('base64')}`;
    vault.encryptedStates[cleanKey] = encrypted;
    this.writeVault(vault);
    this.cachedDecryptedStates.set(cleanKey, value);
  }

  loadState(key: string): string | null {
    const cleanKey = key.trim();
    if (!cleanKey) return null;
    if (this.cachedDecryptedStates.has(cleanKey)) {
      return this.cachedDecryptedStates.get(cleanKey) ?? null;
    }
    const vault = this.readVault();
    if (!vault) return null;
    const raw = vault.encryptedStates[cleanKey];
    if (!raw) {
      this.cachedDecryptedStates.set(cleanKey, null);
      return null;
    }
    try {
      let decoded: string | null;
      if (raw.startsWith('plain-dev:')) {
        if (this.requireEncryption) return null;
        decoded = Buffer.from(raw.slice('plain-dev:'.length), 'base64').toString('utf8');
      } else {
        if (!this.cipher.isAvailable()) return null;
        decoded = this.cipher.decrypt(raw);
      }
      this.cachedDecryptedStates.set(cleanKey, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  clearState(key: string): void {
    const cleanKey = key.trim();
    const vault = this.readVault();
    if (!cleanKey) return;
    this.cachedDecryptedStates.delete(cleanKey);
    if (!vault) return;
    if (cleanKey in vault.encryptedStates) {
      delete vault.encryptedStates[cleanKey];
      this.writeVault(vault);
    }
  }

  getVaultFilePath(): string {
    return this.vaultFilePath;
  }
}

export function createPkceChallengePair(): {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
  nonce: string;
} {
  const codeVerifier = toBase64Url(crypto.randomBytes(48));
  const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  const state = crypto.randomBytes(24).toString('hex');
  const nonce = crypto.randomBytes(24).toString('hex');
  return { codeVerifier, codeChallenge, state, nonce };
}

export function sanitizeDesktopClientId(raw: string): string {
  let cleaned = typeof raw === 'string' ? raw.trim() : '';
  while (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  const upper = cleaned.toUpperCase();
  if (!cleaned || upper.startsWith('REPLACE_WITH_') || upper.includes('PLACEHOLDER')) {
    return '';
  }
  return cleaned;
}

export function isLikelyGoogleDesktopClientId(clientId: string): boolean {
  const cleaned = sanitizeDesktopClientId(clientId);
  return /^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/.test(cleaned);
}

export function buildDesktopGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  nonce: string;
}): string {
  const cleanClientId = sanitizeDesktopClientId(params.clientId);
  if (!isLikelyGoogleDesktopClientId(cleanClientId)) {
    throw new Error(
      'Windows Desktop Google OAuth Client ID is missing or malformed. Configure a Desktop app OAuth Client ID ending in .apps.googleusercontent.com.'
    );
  }
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', cleanClientId);
  authUrl.searchParams.set('redirect_uri', params.redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('code_challenge', params.codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', params.state);
  authUrl.searchParams.set('nonce', params.nonce);
  authUrl.searchParams.set('prompt', 'select_account');
  return authUrl.toString();
}

const STATIC_OAUTH_SUCCESS_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>ID STUDIO Sign-In</title></head>
<body style="font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
  <div style="max-width:420px;padding:32px;border:1px solid #1e293b;border-radius:12px;background:#111827;text-align:center;">
    <h1 style="font-size:18px;margin:0 0 8px;">Google Sign-In Completed</h1>
    <p style="font-size:14px;color:#94a3b8;margin:0;">You may close this browser tab and return to ID STUDIO.</p>
  </div>
</body>
</html>`;

const STATIC_OAUTH_ERROR_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>ID STUDIO Sign-In</title></head>
<body style="font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
  <div style="max-width:420px;padding:32px;border:1px solid #7f1d1d;border-radius:12px;background:#111827;text-align:center;">
    <h1 style="font-size:18px;margin:0 0 8px;color:#fca5a5;">Sign-In Could Not Be Completed</h1>
    <p style="font-size:14px;color:#94a3b8;margin:0;">Please close this tab and try again from ID STUDIO.</p>
  </div>
</body>
</html>`;

function closeServerCleanly(server: http.Server): void {
  try {
    server.close();
    const withAll = server as http.Server & { closeAllConnections?: () => void };
    withAll.closeAllConnections?.();
  } catch {
    // Ignore close errors if already closed
  }
}

export async function runDesktopPkceOAuthFlow(params: {
  clientId: string;
  workerBaseUrl: string;
  openSystemBrowser: (url: string) => void | Promise<void>;
  focusAppWindow?: () => void;
  timeoutMs?: number;
  exchangeFn?: (payload: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    clientId: string;
  }) => Promise<WindowsGoogleAuthResult>;
}): Promise<WindowsGoogleAuthResult> {
  const clientId = sanitizeDesktopClientId(params.clientId);
  if (!clientId) {
    throw new Error('Desktop Google OAuth Client ID is not configured.');
  }
  if (!isLikelyGoogleDesktopClientId(clientId)) {
    throw new Error(
      'Windows Desktop Google OAuth Client ID is malformed; expected a Google Desktop Client ID ending in .apps.googleusercontent.com.'
    );
  }

  const workerBase = sanitizeDesktopClientId(params.workerBaseUrl).replace(/\/+$/, '');
  if (!workerBase && !params.exchangeFn) {
    throw new Error('Central Control backend URL is not configured for OAuth code exchange.');
  }
  if (workerBase) {
    let parsedWorker: URL;
    try {
      parsedWorker = new URL(workerBase);
    } catch {
      throw new Error('Central Control backend URL is malformed.');
    }
    const isLoopbackHttp =
      parsedWorker.protocol === 'http:' &&
      (parsedWorker.hostname === '127.0.0.1' || parsedWorker.hostname === 'localhost');
    if (parsedWorker.protocol !== 'https:' && !isLoopbackHttp) {
      throw new Error('Central Control backend URL must use HTTPS.');
    }
  }

  const pkce = createPkceChallengePair();
  const timeoutMs = params.timeoutMs ?? 180_000;

  const { code, redirectUri } = await new Promise<{ code: string; redirectUri: string }>(
    (resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let localPort = 0;

      const server = http.createServer((req, res) => {
        if (!req.url) {
          res.writeHead(400, { Connection: 'close' });
          res.end('Bad Request');
          return;
        }
        const parsed = new URL(req.url, `http://127.0.0.1:${localPort}`);
        if (parsed.pathname !== '/oauth2callback') {
          res.writeHead(404, { Connection: 'close' });
          res.end('Not Found');
          return;
        }

        const errorParam = parsed.searchParams.get('error');
        const errorDesc = parsed.searchParams.get('error_description');
        const stateParam = parsed.searchParams.get('state') ?? '';
        const codeParam = parsed.searchParams.get('code') ?? '';

        const finish = (ok: boolean, err?: Error) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          res.writeHead(ok ? 200 : 400, {
            'Content-Type': 'text/html; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
            Connection: 'close',
          });
          res.end(ok ? STATIC_OAUTH_SUCCESS_HTML : STATIC_OAUTH_ERROR_HTML, () => {
            closeServerCleanly(server);
          });
          setTimeout(() => closeServerCleanly(server), 150);
          params.focusAppWindow?.();
          if (ok) {
            resolve({
              code: codeParam,
              redirectUri: `http://127.0.0.1:${localPort}/oauth2callback`,
            });
          } else {
            reject(err ?? new Error('Google Sign-In failed.'));
          }
        };

        if (errorParam) {
          const detail = errorDesc ? `${errorParam} (${errorDesc})` : errorParam;
          finish(false, new Error(`Google OAuth error: ${detail}`));
          return;
        }
        if (!timingSafeEquals(stateParam, pkce.state)) {
          finish(false, new Error('OAuth state validation failed.'));
          return;
        }
        if (!codeParam) {
          finish(false, new Error('Missing authorization code in Google callback.'));
          return;
        }
        finish(true);
      });

      server.on('error', (err) => {
        if (!settled) {
          settled = true;
          if (timer) clearTimeout(timer);
          closeServerCleanly(server);
          reject(err);
        }
      });

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          settled = true;
          closeServerCleanly(server);
          reject(new Error('Failed to bind local OAuth loopback listener.'));
          return;
        }
        localPort = addr.port;
        const redirect = `http://127.0.0.1:${localPort}/oauth2callback`;
        const authUrl = buildDesktopGoogleAuthUrl({
          clientId,
          redirectUri: redirect,
          codeChallenge: pkce.codeChallenge,
          state: pkce.state,
          nonce: pkce.nonce,
        });

        timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            closeServerCleanly(server);
            reject(new Error('Google Sign-In timed out waiting for browser authorization.'));
          }
        }, timeoutMs);

        Promise.resolve(params.openSystemBrowser(authUrl)).catch((openErr) => {
          if (!settled) {
            settled = true;
            if (timer) clearTimeout(timer);
            closeServerCleanly(server);
            reject(openErr);
          }
        });
      });
    }
  );

  if (params.exchangeFn) {
    return params.exchangeFn({
      code,
      codeVerifier: pkce.codeVerifier,
      redirectUri,
      clientId,
    });
  }

  let exchangeRes: Response;
  try {
    exchangeRes = await fetch(`${workerBase}/api/client/oauth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        codeVerifier: pkce.codeVerifier,
        redirectUri,
        clientId,
      }),
    });
  } catch (networkErr) {
    throw new Error(
      `Failed to contact Cloudflare Worker (${workerBase}) to complete Windows Google OAuth exchange: ${networkErr instanceof Error ? networkErr.message : 'network error'}`
    );
  }

  const rawText = await exchangeRes.text().catch(() => '');
  let data: {
    idToken?: string;
    account?: { email?: string; name?: string; picture?: string | null };
    error?: string;
    message?: string;
  } = {};
  try {
    data = rawText ? (JSON.parse(rawText) as typeof data) : {};
  } catch {
    data = {};
  }

  if (!exchangeRes.ok || !data.idToken) {
    if (data.error === 'desktop_oauth_not_configured') {
      throw new Error(
        data.message ||
          'Cloudflare Worker GOOGLE_DESKTOP_CLIENT_ID is not configured. Configure the Google Desktop OAuth Client ID and Client Secret on the Cloudflare Worker.'
      );
    }
    if (data.error === 'invalid_desktop_client_id') {
      throw new Error(
        data.message ||
          'Windows Desktop OAuth Client ID does not match Cloudflare Worker GOOGLE_DESKTOP_CLIENT_ID.'
      );
    }
    throw new Error(
      data.message ||
        data.error ||
        `OAuth code exchange failed (HTTP ${exchangeRes.status}).`
    );
  }

  return {
    idToken: data.idToken,
    email: data.account?.email ?? '',
    displayName: data.account?.name ?? data.account?.email ?? '',
    picture: data.account?.picture ?? null,
  };
}
