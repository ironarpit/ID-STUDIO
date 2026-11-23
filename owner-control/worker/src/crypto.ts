import type { SignedLeasePayload } from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64Url(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(value: string): Uint8Array {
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

export function toBufferSource(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function generateRandomTokenHex(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    const aByte = i < aBytes.length ? aBytes[i] : 0;
    const bByte = i < bBytes.length ? bBytes[i] : 0;
    diff |= aByte ^ bByte;
  }
  return diff === 0;
}

export async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  const bytes = new Uint8Array(sig);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function signAsymmetricLeasePayload(
  payload: SignedLeasePayload,
  privateJwkInput: string | JsonWebKey
): Promise<string> {
  const jwk =
    typeof privateJwkInput === 'string'
      ? (JSON.parse(privateJwkInput) as JsonWebKey)
      : privateJwkInput;
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.d !== 'string' || !jwk.d) {
    throw new Error('LEASE_SIGNING_PRIVATE_JWK must be a valid ECDSA P-256 private JWK.');
  }
  const signingKey = await crypto.subtle.importKey(
    'jwk',
    { ...jwk, key_ops: ['sign'], ext: false },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const headerB64 = toBase64Url(
    encoder.encode(JSON.stringify({ alg: 'ES256', typ: 'IDSTUDIO_LEASE' }))
  );
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    encoder.encode(signingInput)
  );
  return `${signingInput}.${toBase64Url(signature)}`;
}

export function extractPublicJwkFromPrivateJwk(privateJwkInput: string | JsonWebKey): JsonWebKey {
  const jwk =
    typeof privateJwkInput === 'string'
      ? (JSON.parse(privateJwkInput) as JsonWebKey)
      : privateJwkInput;
  return validateEcdsaP256Jwk({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  });
}

export async function verifyAsymmetricLeaseToken(
  token: string,
  publicJwkInput: string | JsonWebKey,
  nowMs = Date.now()
): Promise<SignedLeasePayload> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed lease token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(decoder.decode(fromBase64Url(headerB64))) as {
    alg?: string;
    typ?: string;
  };
  if (header.alg !== 'ES256') {
    throw new Error('Unsupported or unsigned lease token algorithm (expected ES256).');
  }
  const parsedJwk =
    typeof publicJwkInput === 'string'
      ? (JSON.parse(publicJwkInput) as JsonWebKey)
      : publicJwkInput;
  const cleanPublicJwk = validateEcdsaP256Jwk(parsedJwk);
  const verifyKey = await crypto.subtle.importKey(
    'jwk',
    cleanPublicJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );
  const signingInput = encoder.encode(`${headerB64}.${payloadB64}`);
  const sigBytes = fromBase64Url(sigB64);
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verifyKey,
    toBufferSource(sigBytes),
    signingInput
  );
  if (!ok) {
    throw new Error('Invalid asymmetric lease token signature.');
  }
  const payload = JSON.parse(decoder.decode(fromBase64Url(payloadB64))) as SignedLeasePayload;
  if (typeof payload.issuedAt !== 'number' || typeof payload.expiresAt !== 'number') {
    throw new Error('Lease token missing timestamps.');
  }
  if (payload.expiresAt <= nowMs) {
    throw new Error('Lease token has expired.');
  }
  return payload;
}

export async function signLeasePayload(
  payload: SignedLeasePayload,
  leaseSigningSecret: string
): Promise<string> {
  if (!leaseSigningSecret || leaseSigningSecret.length < 16) {
    throw new Error('LEASE_SIGNING_SECRET is missing or too short.');
  }
  const headerB64 = toBase64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'IDSTUDIO_LEASE' })));
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(leaseSigningSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(signature)}`;
}

export async function verifySignedLeaseToken(
  token: string,
  leaseSigningSecret: string,
  nowMs = Date.now()
): Promise<SignedLeasePayload> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed lease token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(leaseSigningSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const signingInput = encoder.encode(`${headerB64}.${payloadB64}`);
  const sigBytes = fromBase64Url(sigB64);
  const ok = await crypto.subtle.verify('HMAC', key, toBufferSource(sigBytes), signingInput);
  if (!ok) {
    throw new Error('Invalid lease token signature.');
  }
  const payload = JSON.parse(decoder.decode(fromBase64Url(payloadB64))) as SignedLeasePayload;
  if (typeof payload.expiresAt !== 'number' || payload.expiresAt <= nowMs) {
    throw new Error('Lease token has expired.');
  }
  return payload;
}

export function validateEcdsaP256Jwk(jwk: unknown): JsonWebKey {
  if (!jwk || typeof jwk !== 'object') {
    throw new Error('publicKeyJwk must be an object.');
  }
  const record = jwk as Record<string, unknown>;
  if (record.kty !== 'EC' || record.crv !== 'P-256') {
    throw new Error('publicKeyJwk must use EC curve P-256.');
  }
  if (typeof record.x !== 'string' || !record.x || typeof record.y !== 'string' || !record.y) {
    throw new Error('publicKeyJwk missing public coordinates x/y.');
  }
  if ('d' in record && record.d !== undefined) {
    throw new Error('Private key material must NEVER be sent in publicKeyJwk.');
  }
  return {
    kty: 'EC',
    crv: 'P-256',
    x: record.x,
    y: record.y,
    ext: true,
    key_ops: ['verify'],
  };
}

export function canonicalJwkFingerprint(jwk: JsonWebKey): string {
  return `${jwk.kty ?? ''}:${jwk.crv ?? ''}:${jwk.x ?? ''}:${jwk.y ?? ''}`;
}

export function buildChallengeSigningPayload(params: {
  challengeId: string;
  installationId: string;
  nonce: string;
  issuedAt: number;
}): string {
  return `idstudio:auth:v1:${params.challengeId}:${params.installationId}:${params.nonce}:${params.issuedAt}`;
}

/**
 * Normalizes ECDSA P-256 signatures: accepts either raw 64-byte IEEE P1363 (WebCrypto default)
 * or ASN.1 DER-encoded ECDSA signatures (Android Keystore / OpenSSL / Node default if DER).
 */
function normalizeP256Signature(sigBytes: Uint8Array): Uint8Array | null {
  if (sigBytes.length === 64) {
    return sigBytes;
  }
  // Check minimal ASN.1 SEQUENCE (0x30 len 0x02 rLen r 0x02 sLen s)
  if (sigBytes.length < 8 || sigBytes[0] !== 0x30) {
    return null;
  }
  let offset = 2;
  if (sigBytes[1] & 0x80) {
    const lenBytes = sigBytes[1] & 0x7f;
    offset = 2 + lenBytes;
  }
  if (sigBytes[offset] !== 0x02) return null;
  const rLen = sigBytes[offset + 1];
  const rStart = offset + 2;
  const rEnd = rStart + rLen;
  if (sigBytes[rEnd] !== 0x02) return null;
  const sLen = sigBytes[rEnd + 1];
  const sStart = rEnd + 2;
  const sEnd = sStart + sLen;
  if (sEnd > sigBytes.length) return null;

  const rRaw = sigBytes.subarray(rStart, rEnd);
  const sRaw = sigBytes.subarray(sStart, sEnd);
  const rTrimmed = rRaw[0] === 0 ? rRaw.subarray(1) : rRaw;
  const sTrimmed = sRaw[0] === 0 ? sRaw.subarray(1) : sRaw;
  if (rTrimmed.length > 32 || sTrimmed.length > 32) return null;

  const p1363 = new Uint8Array(64);
  p1363.set(rTrimmed, 32 - rTrimmed.length);
  p1363.set(sTrimmed, 64 - sTrimmed.length);
  return p1363;
}

export async function verifyClientChallengeSignature(params: {
  publicKeyJwk: JsonWebKey;
  signingPayload: string;
  signatureBase64Url: string;
}): Promise<boolean> {
  try {
    const cleanJwk = validateEcdsaP256Jwk(params.publicKeyJwk);
    const sigBytes = fromBase64Url(params.signatureBase64Url);
    const normalizedSig = normalizeP256Signature(sigBytes);
    if (!normalizedSig) return false;

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      cleanJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoKey,
      toBufferSource(normalizedSig),
      encoder.encode(params.signingPayload)
    );
  } catch {
    return false;
  }
}
