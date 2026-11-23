import { fromBase64Url, toBufferSource } from './crypto';
import type { GoogleJwksProvider, VerifiedGoogleClaims, WorkerEnv } from './types';

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const VALID_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CLOCK_SKEW_SECONDS = 60;

interface CachedJwks {
  keys: JsonWebKey[];
  expiresAtMs: number;
}

let jwksCache: CachedJwks | null = null;

function isPlaceholder(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const upper = trimmed.toUpperCase();
  return (
    upper.startsWith('REPLACE_WITH_') ||
    upper.includes('YOUR_CLIENT_ID') ||
    upper.includes('PLACEHOLDER')
  );
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 300;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return 300;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : 300;
}

async function fetchGoogleJwks(nowMs: number, provider?: GoogleJwksProvider): Promise<JsonWebKey[]> {
  if (provider) {
    return provider.fetchJwks();
  }
  if (jwksCache && nowMs < jwksCache.expiresAtMs) {
    return jwksCache.keys;
  }
  const response = await fetch(GOOGLE_JWKS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch Google OAuth JWKS (${response.status}).`);
  }
  const data = (await response.json()) as { keys?: JsonWebKey[] };
  if (!Array.isArray(data.keys) || data.keys.length === 0) {
    throw new Error('Google OAuth JWKS response contained no keys.');
  }
  const maxAgeSec = parseMaxAgeSeconds(response.headers.get('cache-control'));
  jwksCache = {
    keys: data.keys,
    expiresAtMs: nowMs + maxAgeSec * 1000,
  };
  return data.keys;
}

export function clearGoogleJwksCache(): void {
  jwksCache = null;
}

export class GoogleAuthError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(code: string, message: string, status = 401) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientIdConfig: string | undefined,
  options?: {
    jwksProvider?: GoogleJwksProvider;
    nowMs?: () => number;
  }
): Promise<VerifiedGoogleClaims> {
  if (isPlaceholder(expectedClientIdConfig)) {
    throw new GoogleAuthError(
      'google_client_not_configured',
      'Server GOOGLE_CLIENT_ID is not configured yet.',
      503
    );
  }

  const allowedAudiences = expectedClientIdConfig!
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw new GoogleAuthError('missing_google_token', 'Google ID token is required.', 401);
  }

  const segments = idToken.trim().split('.');
  if (segments.length !== 3) {
    throw new GoogleAuthError('malformed_google_token', 'Malformed Google ID token.', 401);
  }

  const [headerB64, payloadB64, signatureB64] = segments;
  const decoder = new TextDecoder();

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(decoder.decode(fromBase64Url(headerB64)));
    payload = JSON.parse(decoder.decode(fromBase64Url(payloadB64)));
  } catch {
    throw new GoogleAuthError('malformed_google_token', 'Unable to decode Google ID token.', 401);
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new GoogleAuthError(
      'invalid_token_header',
      'Google ID token must be signed with RS256 and include a valid kid.',
      401
    );
  }

  const nowMs = options?.nowMs ? options.nowMs() : Date.now();
  const keys = await fetchGoogleJwks(nowMs, options?.jwksProvider);
  const matchingJwk = keys.find(
    (k) => (k as Record<string, unknown>).kid === header.kid && k.kty === 'RSA'
  );

  if (!matchingJwk) {
    throw new GoogleAuthError(
      'unknown_signing_key',
      'Google ID token signing key could not be matched against JWKS.',
      401
    );
  }

  let signatureValid = false;
  try {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      matchingJwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const sigBytes = fromBase64Url(signatureB64);
    signatureValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      toBufferSource(sigBytes),
      signingInput
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    throw new GoogleAuthError(
      'invalid_token_signature',
      'Google ID token signature verification failed.',
      401
    );
  }

  const nowSec = Math.floor(nowMs / 1000);
  const iss = typeof payload.iss === 'string' ? payload.iss : '';
  if (!VALID_ISSUERS.has(iss)) {
    throw new GoogleAuthError('invalid_issuer', 'Google ID token issuer is invalid.', 401);
  }

  const aud = typeof payload.aud === 'string' ? payload.aud : '';
  if (!allowedAudiences.includes(aud)) {
    throw new GoogleAuthError(
      'invalid_audience',
      'Google ID token audience does not match this ID STUDIO OAuth Client ID.',
      401
    );
  }

  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  if (!exp || nowSec - CLOCK_SKEW_SECONDS > exp) {
    throw new GoogleAuthError('token_expired', 'Google ID token has expired.', 401);
  }

  if (typeof payload.nbf === 'number' && nowSec + CLOCK_SKEW_SECONDS < payload.nbf) {
    throw new GoogleAuthError('token_not_active', 'Google ID token is not valid yet.', 401);
  }

  const iat = typeof payload.iat === 'number' ? payload.iat : 0;
  if (iat && iat > nowSec + CLOCK_SKEW_SECONDS) {
    throw new GoogleAuthError('invalid_iat', 'Google ID token issued-at timestamp is invalid.', 401);
  }

  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified = payload.email_verified === true;

  if (!sub) {
    throw new GoogleAuthError('missing_sub', 'Google ID token missing subject (sub).', 401);
  }
  if (!email || !emailVerified) {
    throw new GoogleAuthError(
      'email_not_verified',
      'Google account email must be verified.',
      401
    );
  }

  return {
    sub,
    email,
    emailVerified,
    name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : email,
    picture: typeof payload.picture === 'string' && payload.picture.startsWith('https://') ? payload.picture : null,
    aud,
    iss,
    iat,
    exp,
  };
}

export interface OwnerAuthorizationCheckResult {
  authorized: boolean;
  reason: string;
  matchedBy: 'sub' | 'email_bootstrap';
  subPinned: boolean;
}

export function authorizeOwnerClaims(
  claims: VerifiedGoogleClaims,
  env: Pick<WorkerEnv, 'OWNER_GOOGLE_SUB' | 'OWNER_GOOGLE_EMAIL'>
): OwnerAuthorizationCheckResult {
  const configuredSub = !isPlaceholder(env.OWNER_GOOGLE_SUB) ? env.OWNER_GOOGLE_SUB!.trim() : '';
  const configuredEmail = !isPlaceholder(env.OWNER_GOOGLE_EMAIL)
    ? env.OWNER_GOOGLE_EMAIL!.trim().toLowerCase()
    : '';

  if (!configuredSub && !configuredEmail) {
    throw new GoogleAuthError(
      'owner_not_configured',
      'Server OWNER_GOOGLE_SUB or OWNER_GOOGLE_EMAIL is not configured.',
      503
    );
  }

  if (configuredSub) {
    if (claims.sub !== configuredSub) {
      return {
        authorized: false,
        reason: 'Google subject does not match configured ID STUDIO owner.',
        matchedBy: 'sub',
        subPinned: true,
      };
    }
    if (configuredEmail && claims.email !== configuredEmail) {
      return {
        authorized: false,
        reason: 'Google account email does not match configured owner email.',
        matchedBy: 'sub',
        subPinned: true,
      };
    }
    return {
      authorized: true,
      reason: 'Matched immutable owner Google sub.',
      matchedBy: 'sub',
      subPinned: true,
    };
  }

  // Bootstrap mode when OWNER_GOOGLE_SUB has not yet been pinned
  if (claims.email !== configuredEmail) {
    return {
      authorized: false,
      reason: 'Google account does not match configured owner identity.',
      matchedBy: 'email_bootstrap',
      subPinned: false,
    };
  }

  return {
    authorized: true,
    reason: 'Matched owner email (bootstrap mode — pin OWNER_GOOGLE_SUB for maximum security).',
    matchedBy: 'email_bootstrap',
    subPinned: false,
  };
}

export function getOwnerConfigSummary(env: Pick<WorkerEnv, 'GOOGLE_CLIENT_ID' | 'OWNER_GOOGLE_SUB' | 'OWNER_GOOGLE_EMAIL'>) {
  return {
    googleClientConfigured: !isPlaceholder(env.GOOGLE_CLIENT_ID),
    ownerSubPinned: !isPlaceholder(env.OWNER_GOOGLE_SUB),
    ownerEmailConfigured: !isPlaceholder(env.OWNER_GOOGLE_EMAIL),
  };
}
