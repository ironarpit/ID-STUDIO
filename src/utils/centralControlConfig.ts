import { getAppPlatform } from './platform';

export type ClientControlPlatform = 'android' | 'windows' | 'web';

export interface CentralControlRuntimeConfig {
  enabledByReleaseFlag: boolean;
  targetPlatform: ClientControlPlatform;
  enforcementActive: boolean;
  workerBaseUrl: string;
  pinnedLeasePublicKeyJwk: JsonWebKey | null;
  androidServerClientId: string;
  windowsDesktopClientId: string;
  offlineGraceMaxMs: number;
  refreshIntervalMs: number;
}

export interface CentralControlEnvLike {
  VITE_CENTRAL_CONTROL_ENABLED?: string;
  VITE_OWNER_CONTROL_URL?: string;
  VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY?: string;
  VITE_GOOGLE_ANDROID_WEB_CLIENT_ID?: string;
  VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID?: string;
  VITE_CENTRAL_CONTROL_OFFLINE_GRACE_HOURS?: string;
}

const DEFAULT_OFFLINE_GRACE_HOURS = 72;
const DEFAULT_REFRESH_HOURS = 24;

function isPlaceholderValue(raw: string): boolean {
  const upper = raw.toUpperCase();
  return (
    upper.startsWith('REPLACE_WITH_') ||
    upper.includes('PLACEHOLDER') ||
    upper.includes('YOUR_CLIENT_ID')
  );
}

export function sanitizeOAuthClientId(raw: string | undefined): string {
  if (typeof raw !== 'string') return '';
  let cleaned = raw.trim();
  while (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || isPlaceholderValue(cleaned)) return '';
  return cleaned;
}

export function isLikelyGoogleOAuthClientId(clientId: string): boolean {
  const cleaned = sanitizeOAuthClientId(clientId);
  return /^[a-zA-Z0-9._-]+\.apps\.googleusercontent\.com$/.test(cleaned);
}

function parsePublicKeyJwk(raw: string | undefined): JsonWebKey | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw.trim()) as Record<string, unknown>;
    if (
      parsed.kty === 'EC' &&
      parsed.crv === 'P-256' &&
      typeof parsed.x === 'string' &&
      typeof parsed.y === 'string' &&
      !('d' in parsed)
    ) {
      return {
        kty: 'EC',
        crv: 'P-256',
        x: parsed.x,
        y: parsed.y,
        ext: true,
        key_ops: ['verify'],
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function resolveClientControlPlatform(appPlatform = getAppPlatform()): ClientControlPlatform {
  if (appPlatform === 'android') return 'android';
  if (appPlatform === 'electron') return 'windows';
  return 'web';
}

export function isCentralControlTargetPlatform(platform: ClientControlPlatform): boolean {
  // Phase 4 integrates native Android APK & Windows Electron EXE ONLY.
  // Browser/PWA runtime remains untouched in this phase.
  return platform === 'android' || platform === 'windows';
}

export function getCentralControlConfig(options?: {
  env?: CentralControlEnvLike;
  platform?: ClientControlPlatform;
}): CentralControlRuntimeConfig {
  const env = options?.env ?? ((import.meta as unknown as { env?: CentralControlEnvLike }).env ?? {});
  const targetPlatform = options?.platform ?? resolveClientControlPlatform();
  const enabledByReleaseFlag = env.VITE_CENTRAL_CONTROL_ENABLED === 'true';

  const graceHoursRaw = Number(env.VITE_CENTRAL_CONTROL_OFFLINE_GRACE_HOURS);
  const graceHours =
    Number.isFinite(graceHoursRaw) && graceHoursRaw > 0
      ? graceHoursRaw
      : DEFAULT_OFFLINE_GRACE_HOURS;

  const rawWorkerBase =
    typeof env.VITE_OWNER_CONTROL_URL === 'string'
      ? sanitizeOAuthClientId(env.VITE_OWNER_CONTROL_URL).replace(/\/+$/, '')
      : '';
  const workerBaseUrl = (() => {
    if (!rawWorkerBase) return '';
    try {
      const parsed = new URL(rawWorkerBase);
      const isLoopbackHttp =
        parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
      return parsed.protocol === 'https:' || isLoopbackHttp ? parsed.toString().replace(/\/+$/, '') : '';
    } catch {
      return '';
    }
  })();

  return {
    enabledByReleaseFlag,
    targetPlatform,
    enforcementActive: enabledByReleaseFlag && isCentralControlTargetPlatform(targetPlatform),
    workerBaseUrl,
    pinnedLeasePublicKeyJwk: parsePublicKeyJwk(env.VITE_OWNER_CONTROL_LEASE_PUBLIC_KEY),
    androidServerClientId: sanitizeOAuthClientId(env.VITE_GOOGLE_ANDROID_WEB_CLIENT_ID),
    windowsDesktopClientId: sanitizeOAuthClientId(env.VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID),
    offlineGraceMaxMs: graceHours * 60 * 60 * 1000,
    refreshIntervalMs: DEFAULT_REFRESH_HOURS * 60 * 60 * 1000,
  };
}
