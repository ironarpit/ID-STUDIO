export interface ClientLeasePayload {
  version: 1;
  installationId: string;
  platform: 'android' | 'windows' | 'web';
  accountSub: string;
  issuedAt: number;
  expiresAt: number;
  offlineGraceMaxSeconds: number;
  appEnabled: boolean;
}

export interface CachedAuthorizationSnapshot {
  installationId: string;
  accountEmail: string;
  accountName: string;
  leaseToken: string;
  leasePublicKeyJwk: JsonWebKey | null;
  lastVerifiedServerTimeMs: number;
  highestObservedWallMs: number;
  explicitRevocationCode?: string | null;
  explicitRevocationMessage?: string | null;
}

export interface LeaseEvaluationResult {
  valid: boolean;
  mode: 'active_lease' | 'offline_grace' | 'invalid';
  reasonCode:
    | 'valid_lease'
    | 'within_offline_grace'
    | 'missing_lease'
    | 'explicit_revocation'
    | 'clock_tampered'
    | 'invalid_signature'
    | 'installation_mismatch'
    | 'lease_disabled'
    | 'grace_expired';
  message: string;
  payload?: ClientLeasePayload;
  leaseExpiresAtMs?: number;
  graceExpiresAtMs?: number;
}

const BACKWARDS_CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLength);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function sanitizePublicVerifyJwk(jwk: unknown): JsonWebKey {
  if (!jwk || typeof jwk !== 'object') {
    throw new Error('Public verification key must be an object.');
  }
  const obj = jwk as Record<string, unknown>;
  if (obj.kty !== 'EC' || obj.crv !== 'P-256' || typeof obj.x !== 'string' || typeof obj.y !== 'string') {
    throw new Error('Public verification key must be ECDSA P-256.');
  }
  if ('d' in obj && obj.d !== undefined) {
    throw new Error('Client verification key must never contain private key component d.');
  }
  return {
    kty: 'EC',
    crv: 'P-256',
    x: obj.x,
    y: obj.y,
    ext: true,
    key_ops: ['verify'],
  };
}

export async function verifyClientAsymmetricLeaseToken(params: {
  token: string;
  publicKeyJwk: JsonWebKey;
  expectedInstallationId: string;
}): Promise<ClientLeasePayload> {
  const parts = params.token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed lease token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(decoder.decode(fromBase64Url(headerB64))) as { alg?: string };
  if (header.alg !== 'ES256') {
    throw new Error('Rejected lease token: only ES256 asymmetric signatures are accepted offline.');
  }

  const cleanJwk = sanitizePublicVerifyJwk(params.publicKeyJwk);
  const key = await crypto.subtle.importKey(
    'jwk',
    cleanJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );

  const signingInput = encoder.encode(`${headerB64}.${payloadB64}`);
  const sigBytes = fromBase64Url(sigB64);
  const sigCopy = new Uint8Array(sigBytes.byteLength);
  sigCopy.set(sigBytes);

  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    sigCopy.buffer,
    signingInput
  );
  if (!verified) {
    throw new Error('Asymmetric lease signature verification failed.');
  }

  const payload = JSON.parse(decoder.decode(fromBase64Url(payloadB64))) as ClientLeasePayload;
  if (payload.installationId !== params.expectedInstallationId) {
    throw new Error('Lease installationId mismatch.');
  }
  if (!payload.appEnabled) {
    throw new Error('Lease indicates global application access is disabled.');
  }
  if (typeof payload.issuedAt !== 'number' || typeof payload.expiresAt !== 'number') {
    throw new Error('Lease payload missing timestamps.');
  }
  return payload;
}

export async function evaluateCachedAuthorizationState(params: {
  snapshot: CachedAuthorizationSnapshot | null;
  expectedInstallationId: string;
  pinnedPublicKeyJwk?: JsonWebKey | null;
  defaultOfflineGraceMaxMs: number;
  nowMs?: number;
}): Promise<LeaseEvaluationResult> {
  const nowMs = params.nowMs ?? Date.now();
  const snap = params.snapshot;

  if (!snap) {
    return {
      valid: false,
      mode: 'invalid',
      reasonCode: 'missing_lease',
      message: 'No cached authorization lease exists for this device.',
    };
  }

  if (snap.explicitRevocationCode) {
    return {
      valid: false,
      mode: 'invalid',
      reasonCode: 'explicit_revocation',
      message: snap.explicitRevocationMessage || 'Device authorization has been revoked.',
    };
  }

  if (snap.installationId !== params.expectedInstallationId) {
    return {
      valid: false,
      mode: 'invalid',
      reasonCode: 'installation_mismatch',
      message: 'Cached authorization does not match this device identity.',
    };
  }

  // Clock-tampering check: reject if system clock moved backwards past last observed server/monotonic watermark
  const watermark = Math.max(snap.lastVerifiedServerTimeMs || 0, snap.highestObservedWallMs || 0);
  if (watermark > 0 && nowMs + BACKWARDS_CLOCK_SKEW_TOLERANCE_MS < watermark) {
    return {
      valid: false,
      mode: 'invalid',
      reasonCode: 'clock_tampered',
      message:
        'Device system clock appears set backwards. Connect to the internet to revalidate authorization.',
    };
  }

  const verificationKey = params.pinnedPublicKeyJwk ?? snap.leasePublicKeyJwk;
  if (!verificationKey) {
    return {
      valid: false,
      mode: 'invalid',
      reasonCode: 'invalid_signature',
      message: 'Missing public verification key for cached lease.',
    };
  }

  let payload: ClientLeasePayload;
  try {
    payload = await verifyClientAsymmetricLeaseToken({
      token: snap.leaseToken,
      publicKeyJwk: verificationKey,
      expectedInstallationId: params.expectedInstallationId,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid cached lease signature.';
    return {
      valid: false,
      mode: 'invalid',
      reasonCode: msg.includes('disabled')
        ? 'lease_disabled'
        : msg.includes('mismatch')
          ? 'installation_mismatch'
          : 'invalid_signature',
      message: msg,
    };
  }

  if (nowMs + BACKWARDS_CLOCK_SKEW_TOLERANCE_MS < payload.issuedAt) {
    return {
      valid: false,
      mode: 'invalid',
      reasonCode: 'clock_tampered',
      message:
        'Device system clock precedes signed lease issuance time. Connect to the internet to revalidate authorization.',
    };
  }

  const graceMaxMs =
    typeof payload.offlineGraceMaxSeconds === 'number' && payload.offlineGraceMaxSeconds > 0
      ? Math.min(payload.offlineGraceMaxSeconds * 1000, params.defaultOfflineGraceMaxMs)
      : params.defaultOfflineGraceMaxMs;
  const graceExpiresAtMs = payload.issuedAt + graceMaxMs;

  if (nowMs <= payload.expiresAt) {
    return {
      valid: true,
      mode: 'active_lease',
      reasonCode: 'valid_lease',
      message: 'Authorized via signed lease.',
      payload,
      leaseExpiresAtMs: payload.expiresAt,
      graceExpiresAtMs,
    };
  }

  if (nowMs <= graceExpiresAtMs) {
    return {
      valid: true,
      mode: 'offline_grace',
      reasonCode: 'within_offline_grace',
      message: 'Running within 72-hour offline grace window; reconnect when online to refresh lease.',
      payload,
      leaseExpiresAtMs: payload.expiresAt,
      graceExpiresAtMs,
    };
  }

  return {
    valid: false,
    mode: 'invalid',
    reasonCode: 'grace_expired',
    message:
      'Offline authorization grace period (72 hours) has expired. Connect to the internet to renew.',
    payload,
    leaseExpiresAtMs: payload.expiresAt,
    graceExpiresAtMs,
  };
}
