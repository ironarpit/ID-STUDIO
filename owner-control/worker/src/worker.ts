import {
  extractPublicJwkFromPrivateJwk,
  generateRandomTokenHex,
  hmacSha256Hex,
  sha256Hex,
  validateEcdsaP256Jwk,
} from './crypto';
import { OwnerControlDurableObject } from './durableObject';
import {
  authorizeOwnerClaims,
  getOwnerConfigSummary,
  GoogleAuthError,
  verifyGoogleIdToken,
} from './googleAuth';
import type { WorkerEnv, WorkerRuntimeOverrides } from './types';

export { OwnerControlDurableObject };

const SESSION_COOKIE_NAME = 'idstudio_owner_session';
const DO_SINGLETON_NAME = 'id-studio-owner-control-primary';

function cleanConfigValue(raw: string | undefined): string {
  if (typeof raw !== 'string') return '';
  let cleaned = raw.trim();
  while (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function isConfiguredValue(raw: string | undefined): boolean {
  const trimmed = cleanConfigValue(raw);
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  return !upper.startsWith('REPLACE_WITH_') && !upper.includes('PLACEHOLDER');
}

function getAllowedClientAudiences(env: WorkerEnv): string | undefined {
  const collected = new Set<string>();
  const addList = (raw: string | undefined) => {
    if (!isConfiguredValue(raw)) return;
    for (const part of cleanConfigValue(raw).split(',')) {
      const cleaned = cleanConfigValue(part);
      if (cleaned && isConfiguredValue(cleaned)) collected.add(cleaned);
    }
  };
  addList(env.GOOGLE_CLIENT_ID);
  addList(env.GOOGLE_ANDROID_CLIENT_ID);
  addList(env.GOOGLE_DESKTOP_CLIENT_ID);
  addList(env.GOOGLE_CLIENT_IDS);
  return collected.size > 0 ? Array.from(collected).join(',') : env.GOOGLE_CLIENT_ID;
}

function resolveLeasePublicKeyJwk(env: WorkerEnv): JsonWebKey | null {
  if (isConfiguredValue(env.LEASE_SIGNING_PRIVATE_JWK)) {
    try {
      return extractPublicJwkFromPrivateJwk(env.LEASE_SIGNING_PRIVATE_JWK!);
    } catch {
      return null;
    }
  }
  if (isConfiguredValue(env.LEASE_SIGNING_PUBLIC_JWK)) {
    try {
      return validateEcdsaP256Jwk(JSON.parse(env.LEASE_SIGNING_PUBLIC_JWK!));
    } catch {
      return null;
    }
  }
  return null;
}

function isAllowedDesktopLoopbackRedirect(redirectUri: string): boolean {
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol !== 'http:') return false;
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false;
    if (!parsed.port || Number(parsed.port) < 1024 || Number(parsed.port) > 65535) return false;
    return parsed.pathname === '/oauth2callback';
  } catch {
    return false;
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
}

function getAllowedOrigins(env: WorkerEnv, requestUrl: URL): Set<string> {
  const allowed = new Set<string>([requestUrl.origin]);
  if (env.ALLOWED_DASHBOARD_ORIGINS) {
    for (const entry of env.ALLOWED_DASHBOARD_ORIGINS.split(',')) {
      const trimmed = entry.trim();
      if (trimmed && trimmed !== '*') {
        try {
          allowed.add(new URL(trimmed).origin);
        } catch {
          // Ignore malformed origin strings
        }
      }
    }
  }
  return allowed;
}

const NATIVE_CLIENT_ALLOWED_ORIGINS = new Set<string>([
  'https://localhost',
  'http://localhost',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'capacitor://localhost',
  'app://idstudio',
]);

function isOriginAllowed(request: Request, env: WorkerEnv): { ok: boolean; corsOrigin: string | null } {
  const requestUrl = new URL(request.url);
  const allowed = getAllowedOrigins(env, requestUrl);
  const originHeader = request.headers.get('origin');

  if (originHeader) {
    if (allowed.has(originHeader)) {
      return { ok: true, corsOrigin: originHeader };
    }
    return { ok: false, corsOrigin: null };
  }

  // Fallback for referer check if browser omits Origin on same-origin POST in certain environments
  const referer = request.headers.get('referer');
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (allowed.has(refOrigin)) {
        return { ok: true, corsOrigin: refOrigin };
      }
      return { ok: false, corsOrigin: null };
    } catch {
      return { ok: false, corsOrigin: null };
    }
  }

  // Non-browser direct callers (integration tests / curl without Origin) are allowed for Origin check;
  // session cookie + CSRF header still gate authenticated browser/admin routes.
  return { ok: true, corsOrigin: null };
}

function isClientOriginAllowed(
  request: Request,
  env: WorkerEnv
): { ok: boolean; corsOrigin: string | null } {
  const originHeader = request.headers.get('origin');
  if (!originHeader) {
    return { ok: true, corsOrigin: null };
  }
  const normalizedOrigin = originHeader.trim();
  if (NATIVE_CLIENT_ALLOWED_ORIGINS.has(normalizedOrigin)) {
    return { ok: true, corsOrigin: normalizedOrigin };
  }
  const requestUrl = new URL(request.url);
  const dashboardAllowed = getAllowedOrigins(env, requestUrl);
  if (dashboardAllowed.has(normalizedOrigin)) {
    return { ok: true, corsOrigin: normalizedOrigin };
  }
  return { ok: false, corsOrigin: null };
}

function parseCookieHeader(cookieHeader: string | null, targetName: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === targetName) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function buildSessionCookieHeader(params: {
  token: string;
  maxAgeSeconds: number;
  crossOrigin?: boolean;
}): string {
  const sameSite = params.crossOrigin ? 'None' : 'Lax';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(params.token)}; Path=/; Max-Age=${params.maxAgeSeconds}; HttpOnly; Secure; SameSite=${sameSite}`;
}

async function computeSessionHash(rawToken: string, env: WorkerEnv): Promise<string> {
  if (env.SESSION_SECRET && env.SESSION_SECRET.length >= 16) {
    return hmacSha256Hex(env.SESSION_SECRET, rawToken);
  }
  return sha256Hex(`idstudio-session:${rawToken}`);
}

async function computeIpHash(request: Request): Promise<string> {
  const ip =
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown-ip';
  return (await sha256Hex(`ip:${ip}`)).slice(0, 16);
}

async function computeUserAgentHash(request: Request): Promise<string> {
  const ua = request.headers.get('user-agent') ?? 'unknown-ua';
  return (await sha256Hex(`ua:${ua}`)).slice(0, 16);
}

function applySecurityHeaders(
  response: Response,
  corsOrigin: string | null,
  options?: { allowCredentials?: boolean }
): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Cache-Control', 'no-store');
  if (corsOrigin) {
    const allowCredentials = options?.allowCredentials !== false;
    headers.set('Access-Control-Allow-Origin', corsOrigin);
    if (allowCredentials) {
      headers.set('Access-Control-Allow-Credentials', 'true');
      headers.set('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token');
    } else {
      headers.set('Access-Control-Allow-Headers', 'Content-Type');
    }
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Vary', 'Origin');
  }
  return new Response(response.status === 204 ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function apiJson(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function normalizeApiPath(pathname: string): string {
  if (pathname.startsWith('/api/v1/')) {
    return '/api/' + pathname.slice('/api/v1/'.length);
  }
  return pathname;
}

async function enforceRateLimit(params: {
  stub: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
  bucket: string;
  limit: number;
  windowSeconds: number;
  ipHash: string;
}): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const res = await params.stub.fetch('https://do.internal/internal/rate-limit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bucket: params.bucket,
      limit: params.limit,
      windowSeconds: params.windowSeconds,
      ipHash: params.ipHash,
    }),
  });
  const data = (await res.json()) as { allowed: boolean; retryAfterSeconds: number };
  return data;
}

export function createOwnerControlHandler(overrides?: WorkerRuntimeOverrides) {
  return {
    async fetch(request: Request, env: WorkerEnv): Promise<Response> {
      const url = new URL(request.url);
      const path = normalizeApiPath(url.pathname);
      const method = request.method.toUpperCase();

      // Serve built static dashboard assets for non-API routes when bound
      if (!path.startsWith('/api/')) {
        if (env.ASSETS) {
          const assetRes = await env.ASSETS.fetch(request);
          const headers = new Headers(assetRes.headers);
          headers.set('X-Content-Type-Options', 'nosniff');
          headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
          return new Response(assetRes.body, {
            status: assetRes.status,
            statusText: assetRes.statusText,
            headers,
          });
        }
        return new Response('ID STUDIO Owner Control Worker Online', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      const isClientRoute = path === '/api/health' || path.startsWith('/api/client/');
      const originCheck = isClientRoute
        ? isClientOriginAllowed(request, env)
        : isOriginAllowed(request, env);
      const securityHeadersOpts = { allowCredentials: !isClientRoute };

      if (method === 'OPTIONS') {
        if (!originCheck.ok) {
          return applySecurityHeaders(apiJson({ error: 'origin_not_allowed' }, 403), null);
        }
        return applySecurityHeaders(
          new Response(null, { status: 204 }),
          originCheck.corsOrigin,
          securityHeadersOpts
        );
      }

      const isAdminRoute = path.startsWith('/api/admin/');
      if (isAdminRoute && !originCheck.ok) {
        return applySecurityHeaders(apiJson({ error: 'origin_not_allowed' }, 403), null);
      }

      const doId = env.OWNER_CONTROL_DO.idFromName(DO_SINGLETON_NAME);
      const stub = env.OWNER_CONTROL_DO.get(doId);
      const ipHash = await computeIpHash(request);

      try {
        // 1. Public health & safe non-secret config discovery
        if (method === 'GET' && path === '/api/health') {
          return applySecurityHeaders(
            apiJson({
              ok: true,
              service: 'id-studio-owner-control',
              phase: 'phase-4-client-integration',
            }),
            originCheck.corsOrigin,
            securityHeadersOpts
          );
        }

        if (method === 'GET' && path === '/api/admin/config') {
          const summary = getOwnerConfigSummary(env);
          return applySecurityHeaders(
            apiJson({
              ...summary,
              googleClientId: summary.googleClientConfigured ? env.GOOGLE_CLIENT_ID : null,
              freshAuthMaxAgeSeconds: parsePositiveInt(env.FRESH_AUTH_MAX_AGE_SECONDS, 300),
              leaseTtlSeconds: parsePositiveInt(env.LEASE_TTL_SECONDS, 86400),
              offlineGraceMaxSeconds: parsePositiveInt(env.OFFLINE_GRACE_MAX_SECONDS, 259200),
              asymmetricLeaseSigningConfigured: Boolean(resolveLeasePublicKeyJwk(env)),
            }),
            originCheck.corsOrigin
          );
        }

        // Public non-secret client configuration (Android/Windows/Web)
        if (method === 'GET' && path === '/api/client/config') {
          const leasePublicKeyJwk = resolveLeasePublicKeyJwk(env);
          const androidServerClientId = isConfiguredValue(env.GOOGLE_ANDROID_CLIENT_ID)
            ? cleanConfigValue(env.GOOGLE_ANDROID_CLIENT_ID)
            : isConfiguredValue(env.GOOGLE_CLIENT_ID)
              ? cleanConfigValue(env.GOOGLE_CLIENT_ID)
              : null;
          const desktopClientId = isConfiguredValue(env.GOOGLE_DESKTOP_CLIENT_ID)
            ? cleanConfigValue(env.GOOGLE_DESKTOP_CLIENT_ID)
            : null;
          const now = overrides?.nowMs ? overrides.nowMs() : Date.now();
          return applySecurityHeaders(
            apiJson({
              leaseAlg: leasePublicKeyJwk ? 'ES256' : 'HS256',
              leasePublicKeyJwk,
              leaseTtlSeconds: parsePositiveInt(env.LEASE_TTL_SECONDS, 86400),
              offlineGraceMaxSeconds: parsePositiveInt(env.OFFLINE_GRACE_MAX_SECONDS, 259200),
              serverTime: now,
              googleClientIds: {
                android: androidServerClientId,
                windows: desktopClientId,
              },
            }),
            originCheck.corsOrigin,
            securityHeadersOpts
          );
        }

        // 2. POST /api/admin/session — Authenticate owner with Google ID token
        if (method === 'POST' && path === '/api/admin/session') {
          const rl = await enforceRateLimit({
            stub,
            bucket: `admin_auth:${ipHash}`,
            limit: 20,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin
            );
          }

          let body: { credential?: string; idToken?: string } = {};
          try {
            body = (await request.json()) as { credential?: string; idToken?: string };
          } catch {
            return applySecurityHeaders(apiJson({ error: 'invalid_json' }, 400), originCheck.corsOrigin);
          }

          const idToken = body.credential ?? body.idToken ?? '';
          const claims = await verifyGoogleIdToken(idToken, env.GOOGLE_CLIENT_ID, overrides);
          const ownerCheck = authorizeOwnerClaims(claims, env);

          if (!ownerCheck.authorized) {
            await stub.fetch('https://do.internal/internal/audit', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                actorType: 'owner',
                actorSub: claims.sub,
                actorEmail: claims.email,
                action: 'owner.session.denied',
                targetType: 'session',
                targetId: claims.sub,
                detail: ownerCheck.reason,
                outcome: 'denied',
                ipHash,
              }),
            });
            return applySecurityHeaders(
              apiJson(
                {
                  error: 'forbidden_not_owner',
                  message: 'This Google account is not authorized as the ID STUDIO owner.',
                },
                403
              ),
              originCheck.corsOrigin
            );
          }

          const rawSessionToken = generateRandomTokenHex(32);
          const sessionHash = await computeSessionHash(rawSessionToken, env);
          const userAgentHash = await computeUserAgentHash(request);

          const doRes = await stub.fetch('https://do.internal/internal/admin/session/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionHash,
              ownerSub: claims.sub,
              ownerEmail: claims.email,
              ownerName: claims.name,
              ownerPicture: claims.picture,
              userAgentHash,
              ipHash,
              subPinned: ownerCheck.subPinned,
            }),
          });
          const doBody = (await doRes.json()) as {
            ok: boolean;
            session: {
              ownerSub: string;
              ownerEmail: string;
              ownerName: string;
              ownerPicture: string | null;
              csrfToken: string;
              createdAt: number;
              freshAuthAt: number;
              expiresAt: number;
            };
          };

          const ttlSec = parsePositiveInt(env.SESSION_TTL_SECONDS, 43200);
          const crossOrigin = Boolean(
            originCheck.corsOrigin && originCheck.corsOrigin !== url.origin
          );
          const cookieHeader = buildSessionCookieHeader({
            token: rawSessionToken,
            maxAgeSeconds: ttlSec,
            crossOrigin,
          });

          return applySecurityHeaders(
            apiJson(
              {
                authenticated: true,
                ownerSubPinned: ownerCheck.subPinned,
                session: doBody.session,
              },
              200,
              { 'Set-Cookie': cookieHeader }
            ),
            originCheck.corsOrigin
          );
        }

        // Helper to extract session cookie hash
        const getRequestSessionHash = async (): Promise<string | null> => {
          const raw = parseCookieHeader(request.headers.get('cookie'), SESSION_COOKIE_NAME);
          if (!raw) return null;
          return computeSessionHash(raw, env);
        };

        // 3. POST /api/admin/logout — Revoke current session and clear cookie
        if (method === 'POST' && path === '/api/admin/logout') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(
              apiJson({ error: 'unauthorized' }, 401),
              originCheck.corsOrigin
            );
          }
          const csrfToken = request.headers.get('x-csrf-token') ?? '';
          const doRes = await stub.fetch('https://do.internal/internal/admin/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionHash, csrfToken, ipHash }),
          });
          const doBody = await doRes.json();
          if (!doRes.ok) {
            return applySecurityHeaders(apiJson(doBody, doRes.status), originCheck.corsOrigin);
          }

          const crossOrigin = Boolean(
            originCheck.corsOrigin && originCheck.corsOrigin !== url.origin
          );
          const clearCookie = buildSessionCookieHeader({
            token: '',
            maxAgeSeconds: 0,
            crossOrigin,
          });
          return applySecurityHeaders(
            apiJson({ ok: true, authenticated: false }, 200, { 'Set-Cookie': clearCookie }),
            originCheck.corsOrigin
          );
        }

        // 4. GET /api/admin/overview — Dashboard summary, global status, devices, accounts, audit
        if (method === 'GET' && path === '/api/admin/overview') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(
              apiJson({ error: 'unauthorized', authenticated: false }, 401),
              originCheck.corsOrigin
            );
          }
          const doRes = await stub.fetch(
            `https://do.internal/internal/admin/overview?sessionHash=${encodeURIComponent(sessionHash)}`,
            { method: 'GET' }
          );
          const doBody = (await doRes.json()) as Record<string, unknown>;
          if (!doRes.ok) {
            return applySecurityHeaders(
              apiJson({ ...doBody, authenticated: false }, doRes.status),
              originCheck.corsOrigin
            );
          }

          const summary = getOwnerConfigSummary(env);
          return applySecurityHeaders(
            apiJson({
              authenticated: true,
              config: {
                ...summary,
                freshAuthMaxAgeSeconds: parsePositiveInt(env.FRESH_AUTH_MAX_AGE_SECONDS, 300),
                leaseTtlSeconds: parsePositiveInt(env.LEASE_TTL_SECONDS, 86400),
                offlineGraceMaxSeconds: parsePositiveInt(env.OFFLINE_GRACE_MAX_SECONDS, 259200),
              },
              ...doBody,
            }),
            originCheck.corsOrigin
          );
        }

        // 4b. GET & POST /api/admin/approval-policy — Owner-only auto-approval switches
        if (method === 'GET' && path === '/api/admin/approval-policy') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(apiJson({ error: 'unauthorized' }, 401), originCheck.corsOrigin);
          }
          const doRes = await stub.fetch(
            `https://do.internal/internal/admin/approval-policy?sessionHash=${encodeURIComponent(sessionHash)}`,
            { method: 'GET' }
          );
          const doBody = await doRes.json();
          return applySecurityHeaders(apiJson(doBody, doRes.status), originCheck.corsOrigin);
        }

        if (method === 'POST' && path === '/api/admin/approval-policy') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(apiJson({ error: 'unauthorized' }, 401), originCheck.corsOrigin);
          }
          const rl = await enforceRateLimit({
            stub,
            bucket: `admin_write:${ipHash}`,
            limit: 60,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin
            );
          }

          let body: {
            autoApproveAccounts?: unknown;
            autoApproveDevices?: unknown;
            reason?: string;
          } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return applySecurityHeaders(apiJson({ error: 'invalid_json' }, 400), originCheck.corsOrigin);
          }

          const csrfToken = request.headers.get('x-csrf-token') ?? '';
          const doRes = await stub.fetch('https://do.internal/internal/admin/approval-policy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionHash,
              csrfToken,
              autoApproveAccounts: body.autoApproveAccounts,
              autoApproveDevices: body.autoApproveDevices,
              reason: body.reason,
              ipHash,
            }),
          });
          const doBody = await doRes.json();
          return applySecurityHeaders(apiJson(doBody, doRes.status), originCheck.corsOrigin);
        }

        // 5. POST /api/admin/global — Toggle global ON/OFF (fresh auth enforced on disable)
        if (method === 'POST' && path === '/api/admin/global') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(apiJson({ error: 'unauthorized' }, 401), originCheck.corsOrigin);
          }
          const rl = await enforceRateLimit({
            stub,
            bucket: `admin_write:${ipHash}`,
            limit: 60,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin
            );
          }

          let body: {
            enabled?: boolean;
            reason?: string;
            confirmationText?: string;
            confirm?: boolean;
            reauthCredential?: string;
          } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return applySecurityHeaders(apiJson({ error: 'invalid_json' }, 400), originCheck.corsOrigin);
          }

          const csrfToken = request.headers.get('x-csrf-token') ?? '';

          // Verify session + CSRF before doing fresh re-auth check
          const verifyRes = await stub.fetch('https://do.internal/internal/admin/session/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionHash, requireCsrf: true, csrfToken }),
          });
          if (!verifyRes.ok) {
            const errBody = await verifyRes.json();
            return applySecurityHeaders(apiJson(errBody, verifyRes.status), originCheck.corsOrigin);
          }

          // Optional inline fresh Google ID token re-authentication before global disable
          if (body.reauthCredential) {
            const reauthClaims = await verifyGoogleIdToken(
              body.reauthCredential,
              env.GOOGLE_CLIENT_ID,
              overrides
            );
            const ownerCheck = authorizeOwnerClaims(reauthClaims, env);
            if (!ownerCheck.authorized) {
              return applySecurityHeaders(
                apiJson({ error: 'forbidden_not_owner' }, 403),
                originCheck.corsOrigin
              );
            }
            const refreshRes = await stub.fetch(
              'https://do.internal/internal/admin/session/refresh-fresh-auth',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  sessionHash,
                  ownerSub: reauthClaims.sub,
                  ownerEmail: reauthClaims.email,
                  ipHash,
                }),
              }
            );
            if (!refreshRes.ok) {
              const refreshErr = await refreshRes.json();
              return applySecurityHeaders(
                apiJson(refreshErr, refreshRes.status),
                originCheck.corsOrigin
              );
            }
          }

          const doRes = await stub.fetch('https://do.internal/internal/admin/global', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionHash,
              csrfToken,
              enabled: body.enabled,
              reason: body.reason,
              confirmationText: body.confirmationText,
              confirm: body.confirm,
              ipHash,
            }),
          });
          const doBody = await doRes.json();
          return applySecurityHeaders(apiJson(doBody, doRes.status), originCheck.corsOrigin);
        }

        // 6. POST /api/admin/device/action — Approve, reject, block, or restore a device
        if (method === 'POST' && path === '/api/admin/device/action') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(apiJson({ error: 'unauthorized' }, 401), originCheck.corsOrigin);
          }
          const rl = await enforceRateLimit({
            stub,
            bucket: `admin_write:${ipHash}`,
            limit: 60,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin
            );
          }

          let body: { installationId?: string; action?: string; reason?: string } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return applySecurityHeaders(apiJson({ error: 'invalid_json' }, 400), originCheck.corsOrigin);
          }

          const csrfToken = request.headers.get('x-csrf-token') ?? '';
          const doRes = await stub.fetch('https://do.internal/internal/admin/device/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionHash,
              csrfToken,
              installationId: body.installationId,
              action: body.action,
              reason: body.reason,
              ipHash,
            }),
          });
          const doBody = await doRes.json();
          return applySecurityHeaders(apiJson(doBody, doRes.status), originCheck.corsOrigin);
        }

        // 7a. POST /api/admin/account/preapprove — Pre-approve a Google email before first sign-in
        if (method === 'POST' && path === '/api/admin/account/preapprove') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(apiJson({ error: 'unauthorized' }, 401), originCheck.corsOrigin);
          }
          const rl = await enforceRateLimit({
            stub,
            bucket: `admin_write:${ipHash}`,
            limit: 60,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin
            );
          }

          let body: { email?: string; reason?: string } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return applySecurityHeaders(apiJson({ error: 'invalid_json' }, 400), originCheck.corsOrigin);
          }

          const csrfToken = request.headers.get('x-csrf-token') ?? '';
          const doRes = await stub.fetch('https://do.internal/internal/admin/account/preapprove', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionHash,
              csrfToken,
              email: body.email,
              reason: body.reason,
              ipHash,
            }),
          });
          const doBody = await doRes.json();
          return applySecurityHeaders(apiJson(doBody, doRes.status), originCheck.corsOrigin);
        }

        // 7b. POST /api/admin/account/action — Approve, reject, revoke, or restore a Google account
        if (method === 'POST' && path === '/api/admin/account/action') {
          const sessionHash = await getRequestSessionHash();
          if (!sessionHash) {
            return applySecurityHeaders(apiJson({ error: 'unauthorized' }, 401), originCheck.corsOrigin);
          }
          const rl = await enforceRateLimit({
            stub,
            bucket: `admin_write:${ipHash}`,
            limit: 60,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin
            );
          }

          let body: {
            googleSub?: string | null;
            accountId?: string;
            email?: string;
            action?: string;
            reason?: string;
          } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return applySecurityHeaders(apiJson({ error: 'invalid_json' }, 400), originCheck.corsOrigin);
          }

          const csrfToken = request.headers.get('x-csrf-token') ?? '';
          const doRes = await stub.fetch('https://do.internal/internal/admin/account/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionHash,
              csrfToken,
              googleSub: body.googleSub,
              accountId: body.accountId,
              email: body.email,
              action: body.action,
              reason: body.reason,
              ipHash,
            }),
          });
          const doBody = await doRes.json();
          return applySecurityHeaders(apiJson(doBody, doRes.status), originCheck.corsOrigin);
        }

          // Windows Desktop OAuth Authorization Code + PKCE exchange helper
          if (method === 'POST' && path === '/api/client/oauth/exchange') {
            const rl = await enforceRateLimit({
              stub,
              bucket: `client_oauth:${ipHash}`,
              limit: 30,
              windowSeconds: 60,
              ipHash,
            });
            if (!rl.allowed) {
              return applySecurityHeaders(
                apiJson(
                  { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                  429,
                  { 'Retry-After': String(rl.retryAfterSeconds) }
                ),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            let body: {
              code?: string;
              codeVerifier?: string;
              redirectUri?: string;
              clientId?: string;
            } = {};
            try {
              body = (await request.json()) as typeof body;
            } catch {
              return applySecurityHeaders(
                apiJson({ error: 'invalid_json' }, 400),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            if (!body.code || !body.codeVerifier || !body.redirectUri) {
              return applySecurityHeaders(
                apiJson(
                  { error: 'missing_oauth_parameters', message: 'code, codeVerifier, and redirectUri are required.' },
                  400
                ),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            if (!isAllowedDesktopLoopbackRedirect(body.redirectUri)) {
              return applySecurityHeaders(
                apiJson(
                  { error: 'invalid_redirect_uri', message: 'Only loopback http://127.0.0.1:<port>/oauth2callback redirects are allowed.' },
                  400
                ),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            const desktopClientId = isConfiguredValue(env.GOOGLE_DESKTOP_CLIENT_ID)
              ? cleanConfigValue(env.GOOGLE_DESKTOP_CLIENT_ID)
              : '';

            if (!desktopClientId) {
              return applySecurityHeaders(
                apiJson(
                  {
                    error: 'desktop_oauth_not_configured',
                    message:
                      'Cloudflare Worker GOOGLE_DESKTOP_CLIENT_ID is not configured. Add the Desktop OAuth Client ID and GOOGLE_DESKTOP_CLIENT_SECRET to Cloudflare Worker settings.',
                  },
                  503
                ),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            if (body.clientId && cleanConfigValue(body.clientId) !== desktopClientId) {
              return applySecurityHeaders(
                apiJson(
                  {
                    error: 'invalid_desktop_client_id',
                    message:
                      'Windows Desktop OAuth Client ID does not match Cloudflare Worker GOOGLE_DESKTOP_CLIENT_ID.',
                  },
                  400
                ),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            const desktopSecret = isConfiguredValue(env.GOOGLE_DESKTOP_CLIENT_SECRET)
              ? cleanConfigValue(env.GOOGLE_DESKTOP_CLIENT_SECRET)
              : undefined;

            let idToken: string;
            if (overrides?.oauthCodeExchangeFetcher) {
              const exchanged = await overrides.oauthCodeExchangeFetcher({
                code: body.code,
                codeVerifier: body.codeVerifier,
                redirectUri: body.redirectUri,
                clientId: desktopClientId,
                clientSecret: desktopSecret,
              });
              idToken = exchanged.idToken;
            } else {
              const form = new URLSearchParams({
                grant_type: 'authorization_code',
                code: body.code,
                code_verifier: body.codeVerifier,
                redirect_uri: body.redirectUri,
                client_id: desktopClientId,
              });
              if (desktopSecret) {
                form.set('client_secret', desktopSecret);
              }
              const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: form.toString(),
              });
              const tokenData = (await tokenRes.json().catch(() => ({}))) as {
                id_token?: string;
                error?: string;
                error_description?: string;
              };
              if (!tokenRes.ok || !tokenData.id_token) {
                const detail = tokenData.error_description || tokenData.error || 'Failed to exchange Google authorization code.';
                return applySecurityHeaders(
                  apiJson(
                    {
                      error: 'oauth_exchange_failed',
                      message: `Google OAuth token exchange failed (${tokenData.error || tokenRes.status}): ${detail}`,
                    },
                    401
                  ),
                  originCheck.corsOrigin,
                  securityHeadersOpts
                );
              }
              idToken = tokenData.id_token;
            }

            const claims = await verifyGoogleIdToken(
              idToken,
              desktopClientId,
              overrides
            );
            const now = overrides?.nowMs ? overrides.nowMs() : Date.now();
            return applySecurityHeaders(
              apiJson({
                idToken,
                account: {
                  sub: claims.sub,
                  email: claims.email,
                  name: claims.name,
                  picture: claims.picture,
                },
                serverTime: now,
              }),
              originCheck.corsOrigin,
              securityHeadersOpts
            );
          }

          // 8. POST /api/client/register — Register device metadata + public key; issue cryptographic challenge
          if (method === 'POST' && path === '/api/client/register') {
            const rl = await enforceRateLimit({
              stub,
              bucket: `client_reg:${ipHash}`,
              limit: 30,
              windowSeconds: 60,
              ipHash,
            });
            if (!rl.allowed) {
              return applySecurityHeaders(
                apiJson(
                  { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                  429,
                  { 'Retry-After': String(rl.retryAfterSeconds) }
                ),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            let body: {
              installationId?: string;
              platform?: string;
              deviceLabel?: string;
              osVersion?: string;
              appVersion?: string;
              publicKeyJwk?: unknown;
              googleIdToken?: string;
            } = {};
            try {
              body = (await request.json()) as typeof body;
            } catch {
              return applySecurityHeaders(
                apiJson({ error: 'invalid_json' }, 400),
                originCheck.corsOrigin,
                securityHeadersOpts
              );
            }

            let verifiedAccount: { sub: string; email: string; name: string } | null = null;
            if (body.googleIdToken) {
              const claims = await verifyGoogleIdToken(
                body.googleIdToken,
                getAllowedClientAudiences(env),
                overrides
              );
              verifiedAccount = { sub: claims.sub, email: claims.email, name: claims.name };
            }

            const doRes = await stub.fetch('https://do.internal/internal/client/register', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                installationId: body.installationId,
                platform: body.platform,
                deviceLabel: body.deviceLabel,
                osVersion: body.osVersion,
                appVersion: body.appVersion,
                publicKeyJwk: body.publicKeyJwk,
                verifiedAccount,
                ipHash,
              }),
            });
            const doBody = (await doRes.json()) as Record<string, unknown>;
            const leasePublicKeyJwk = resolveLeasePublicKeyJwk(env);
            const now = overrides?.nowMs ? overrides.nowMs() : Date.now();
            return applySecurityHeaders(
              apiJson(
                {
                  ...doBody,
                  ...(leasePublicKeyJwk ? { leasePublicKeyJwk } : {}),
                  serverTime: now,
                },
                doRes.status
              ),
              originCheck.corsOrigin,
              securityHeadersOpts
            );
          }

        // Helper: POST /api/client/challenge — Request fresh nonce for repeat authorization
        if (method === 'POST' && path === '/api/client/challenge') {
          const rl = await enforceRateLimit({
            stub,
            bucket: `client_auth:${ipHash}`,
            limit: 60,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin,
              securityHeadersOpts
            );
          }

          let body: { installationId?: string } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return applySecurityHeaders(
              apiJson({ error: 'invalid_json' }, 400),
              originCheck.corsOrigin,
              securityHeadersOpts
            );
          }

          const doRes = await stub.fetch('https://do.internal/internal/client/challenge', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ installationId: body.installationId }),
          });
          const doBody = await doRes.json();
          return applySecurityHeaders(
            apiJson(doBody, doRes.status),
            originCheck.corsOrigin,
            securityHeadersOpts
          );
        }

        // 9. POST /api/client/authorize — Verify signed challenge, device status, account status & global control
        if (method === 'POST' && path === '/api/client/authorize') {
          const rl = await enforceRateLimit({
            stub,
            bucket: `client_auth:${ipHash}`,
            limit: 60,
            windowSeconds: 60,
            ipHash,
          });
          if (!rl.allowed) {
            return applySecurityHeaders(
              apiJson(
                { authorized: false, error: 'rate_limit_exceeded', retryAfterSeconds: rl.retryAfterSeconds },
                429,
                { 'Retry-After': String(rl.retryAfterSeconds) }
              ),
              originCheck.corsOrigin,
              securityHeadersOpts
            );
          }

          let body: {
            installationId?: string;
            challengeId?: string;
            signature?: string;
            googleIdToken?: string;
          } = {};
          try {
            body = (await request.json()) as typeof body;
          } catch {
            return applySecurityHeaders(
              apiJson({ authorized: false, error: 'invalid_json' }, 400),
              originCheck.corsOrigin,
              securityHeadersOpts
            );
          }

          let verifiedAccount: { sub: string; email: string; name: string } | null = null;
          if (body.googleIdToken) {
            const claims = await verifyGoogleIdToken(
              body.googleIdToken,
              getAllowedClientAudiences(env),
              overrides
            );
            verifiedAccount = { sub: claims.sub, email: claims.email, name: claims.name };
          }

          const doRes = await stub.fetch('https://do.internal/internal/client/authorize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              installationId: body.installationId,
              challengeId: body.challengeId,
              signature: body.signature,
              verifiedAccount,
              ipHash,
            }),
          });
          const doBody = await doRes.json();
          return applySecurityHeaders(
            apiJson(doBody, doRes.status),
            originCheck.corsOrigin,
            securityHeadersOpts
          );
        }

        return applySecurityHeaders(
          apiJson({ error: 'not_found' }, 404),
          originCheck.corsOrigin,
          securityHeadersOpts
        );
      } catch (err) {
        if (err instanceof GoogleAuthError) {
          return applySecurityHeaders(
            apiJson({ error: err.code, message: err.message }, err.status),
            originCheck.corsOrigin,
            securityHeadersOpts
          );
        }
        return applySecurityHeaders(
          apiJson(
            {
              error: 'server_error',
              message: err instanceof Error ? err.message : 'Unexpected server error.',
            },
            500
          ),
          originCheck.corsOrigin,
          securityHeadersOpts
        );
      }
    },
  };
}

const workerHandler = createOwnerControlHandler();
export default workerHandler;
