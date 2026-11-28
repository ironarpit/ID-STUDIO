import {
  buildChallengeSigningPayload,
  canonicalJwkFingerprint,
  extractPublicJwkFromPrivateJwk,
  generateRandomTokenHex,
  signAsymmetricLeasePayload,
  signLeasePayload,
  timingSafeEqualStrings,
  validateEcdsaP256Jwk,
  verifyClientChallengeSignature,
} from './crypto';
import type { DurableObjectState } from './env';
import type {
  AccountRecord,
  AccountStatus,
  AdminSessionRecord,
  ApprovalMethod,
  ApprovalPolicyState,
  AuditEventRecord,
  AuditOutcome,
  ChallengeRecord,
  DeviceRecord,
  DeviceStatus,
  GlobalControlState,
  PlatformType,
  SignedLeasePayload,
  WorkerEnv,
  WorkerRuntimeOverrides,
} from './types';

const VALID_PLATFORMS = new Set<PlatformType>(['android', 'windows', 'web']);
const INSTALLATION_ID_REGEX = /^[a-zA-Z0-9_-]{16,128}$/;
const EMAIL_REGEX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const MAX_AUDIT_LOGS = 500;

function normalizeAndValidateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/[\u0000-\u001F\u007F]/.test(raw)) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return null;
  if (!EMAIL_REGEX.test(trimmed)) return null;
  return trimmed;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
}

function sanitizeLabel(input: unknown, maxLen: number, fallback: string): string {
  if (typeof input !== 'string') return fallback;
  const cleaned = input.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export class OwnerControlDurableObject {
  private readonly state: DurableObjectState;
  private readonly env: WorkerEnv;
  private readonly nowMs: () => number;

  constructor(
    state: DurableObjectState,
    env: WorkerEnv,
    overrides?: Pick<WorkerRuntimeOverrides, 'nowMs'>
  ) {
    this.state = state;
    this.env = env;
    this.nowMs = overrides?.nowMs ?? (() => Date.now());
  }

  private async getGlobalState(): Promise<GlobalControlState> {
    const existing = await this.state.storage.get<GlobalControlState>('meta:global');
    if (existing) return existing;
    const initial: GlobalControlState = {
      appEnabled: true,
      updatedAt: new Date(this.nowMs()).toISOString(),
      updatedBySub: 'system',
      updatedByEmail: 'system',
      reason: 'Initial Phase 1 baseline (enforcement inactive on clients)',
    };
    await this.state.storage.put('meta:global', initial);
    return initial;
  }

  private async getApprovalPolicy(): Promise<ApprovalPolicyState> {
    const existing = await this.state.storage.get<ApprovalPolicyState>('meta:approval_policy');
    if (existing) return existing;
    const initial: ApprovalPolicyState = {
      autoApproveAccounts: false,
      autoApproveDevices: false,
      updatedAt: new Date(this.nowMs()).toISOString(),
      updatedBySub: 'system',
      updatedByEmail: 'system',
      reason: 'Initial manual approval policy baseline',
    };
    await this.state.storage.put('meta:approval_policy', initial);
    return initial;
  }

  private async appendAudit(params: {
    actorType: AuditEventRecord['actorType'];
    actorSub: string;
    actorEmail: string;
    action: string;
    targetType: AuditEventRecord['targetType'];
    targetId: string;
    detail: string;
    outcome: AuditOutcome;
    ipHash: string;
  }): Promise<AuditEventRecord> {
    const currentSeq = (await this.state.storage.get<number>('meta:audit_seq')) ?? 0;
    const nextSeq = currentSeq + 1;
    const padded = String(nextSeq).padStart(10, '0');
    const id = `evt_${nextSeq}_${generateRandomTokenHex(4)}`;
    const record: AuditEventRecord = {
      id,
      timestamp: new Date(this.nowMs()).toISOString(),
      actorType: params.actorType,
      actorSub: params.actorSub,
      actorEmail: params.actorEmail,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId,
      detail: params.detail,
      outcome: params.outcome,
      ipHash: params.ipHash,
    };

    await this.state.storage.put('meta:audit_seq', nextSeq);
    await this.state.storage.put(`audit:${padded}_${id}`, record);

    if (nextSeq > MAX_AUDIT_LOGS) {
      const oldest = await this.state.storage.list<AuditEventRecord>({
        prefix: 'audit:',
        limit: nextSeq - MAX_AUDIT_LOGS,
      });
      const keysToDelete = Array.from(oldest.keys());
      if (keysToDelete.length > 0) {
        await this.state.storage.delete(keysToDelete);
      }
    }

    return record;
  }

  private async checkRateLimitInternal(params: {
    bucket: string;
    limit: number;
    windowSeconds: number;
    ipHash: string;
  }): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const now = this.nowMs();
    const key = `rate:${params.bucket}`;
    const existing = await this.state.storage.get<RateBucket>(key);

    if (!existing || now >= existing.resetAt) {
      const resetAt = now + params.windowSeconds * 1000;
      await this.state.storage.put(key, { count: 1, resetAt });
      return {
        allowed: true,
        remaining: Math.max(0, params.limit - 1),
        retryAfterSeconds: params.windowSeconds,
      };
    }

    if (existing.count >= params.limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    const updated: RateBucket = { count: existing.count + 1, resetAt: existing.resetAt };
    await this.state.storage.put(key, updated);
    return {
      allowed: true,
      remaining: Math.max(0, params.limit - updated.count),
      retryAfterSeconds: Math.max(1, Math.ceil((updated.resetAt - now) / 1000)),
    };
  }

  private async getValidSession(sessionHash: string): Promise<{
    valid: boolean;
    reason?: string;
    session?: AdminSessionRecord;
  }> {
    if (!sessionHash) {
      return { valid: false, reason: 'missing_session' };
    }
    const key = `session:${sessionHash}`;
    const record = await this.state.storage.get<AdminSessionRecord>(key);
    if (!record) {
      return { valid: false, reason: 'session_not_found' };
    }
    if (record.revoked) {
      return { valid: false, reason: 'session_revoked' };
    }
    if (this.nowMs() >= record.expiresAt) {
      await this.state.storage.delete(key);
      return { valid: false, reason: 'session_expired' };
    }
    return { valid: true, session: record };
  }

  private async issueChallengeForDevice(installationId: string): Promise<ChallengeRecord> {
    const now = this.nowMs();
    const challengeTtlSec = parsePositiveInt(this.env.CHALLENGE_TTL_SECONDS, 120);
    const challengeId = `chg_${generateRandomTokenHex(12)}`;
    const nonce = generateRandomTokenHex(24);
    const signingPayload = buildChallengeSigningPayload({
      challengeId,
      installationId,
      nonce,
      issuedAt: now,
    });
    const challenge: ChallengeRecord = {
      challengeId,
      installationId,
      nonce,
      signingPayload,
      issuedAt: now,
      expiresAt: now + challengeTtlSec * 1000,
      used: false,
    };
    await this.state.storage.put(`challenge:${challengeId}`, challenge);
    return challenge;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    return this.state.blockConcurrencyWhile(async () => {
      try {
        if (method === 'POST' && path === '/internal/rate-limit') {
          const body = (await request.json()) as {
            bucket: string;
            limit: number;
            windowSeconds: number;
            ipHash: string;
          };
          const res = await this.checkRateLimitInternal(body);
          if (!res.allowed) {
            await this.appendAudit({
              actorType: 'system',
              actorSub: 'rate-limiter',
              actorEmail: 'system',
              action: 'rate_limit.exceeded',
              targetType: 'rate_limit',
              targetId: body.bucket,
              detail: `Rate limit exceeded (${body.limit}/${body.windowSeconds}s)`,
              outcome: 'denied',
              ipHash: body.ipHash,
            });
          }
          return jsonResponse(res, res.allowed ? 200 : 429);
        }

        if (method === 'POST' && path === '/internal/audit') {
          const body = (await request.json()) as Parameters<OwnerControlDurableObject['appendAudit']>[0];
          const evt = await this.appendAudit(body);
          return jsonResponse({ ok: true, event: evt }, 201);
        }

        if (method === 'POST' && path === '/internal/admin/session/create') {
          const body = (await request.json()) as {
            sessionHash: string;
            ownerSub: string;
            ownerEmail: string;
            ownerName: string;
            ownerPicture: string | null;
            userAgentHash: string;
            ipHash: string;
            subPinned: boolean;
          };
          const now = this.nowMs();
          const ttlSec = parsePositiveInt(this.env.SESSION_TTL_SECONDS, 43200);
          const session: AdminSessionRecord = {
            sessionHash: body.sessionHash,
            ownerSub: body.ownerSub,
            ownerEmail: body.ownerEmail,
            ownerName: body.ownerName,
            ownerPicture: body.ownerPicture,
            csrfToken: generateRandomTokenHex(24),
            createdAt: now,
            freshAuthAt: now,
            expiresAt: now + ttlSec * 1000,
            revoked: false,
            userAgentHash: body.userAgentHash,
          };
          await this.state.storage.put(`session:${body.sessionHash}`, session);
          await this.appendAudit({
            actorType: 'owner',
            actorSub: body.ownerSub,
            actorEmail: body.ownerEmail,
            action: 'owner.session.created',
            targetType: 'session',
            targetId: body.sessionHash.slice(0, 12),
            detail: body.subPinned
              ? 'Owner authenticated via pinned Google sub'
              : 'Owner authenticated via bootstrap email (OWNER_GOOGLE_SUB not pinned yet)',
            outcome: 'allowed',
            ipHash: body.ipHash,
          });
          return jsonResponse({
            ok: true,
            session: {
              ownerSub: session.ownerSub,
              ownerEmail: session.ownerEmail,
              ownerName: session.ownerName,
              ownerPicture: session.ownerPicture,
              csrfToken: session.csrfToken,
              createdAt: session.createdAt,
              freshAuthAt: session.freshAuthAt,
              expiresAt: session.expiresAt,
            },
          });
        }

        if (method === 'POST' && path === '/internal/admin/session/refresh-fresh-auth') {
          const body = (await request.json()) as {
            sessionHash: string;
            ownerSub: string;
            ownerEmail: string;
            ipHash: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          if (check.session.ownerSub !== body.ownerSub) {
            return jsonResponse({ error: 'owner_mismatch' }, 403);
          }
          const updated: AdminSessionRecord = {
            ...check.session,
            freshAuthAt: this.nowMs(),
          };
          await this.state.storage.put(`session:${body.sessionHash}`, updated);
          await this.appendAudit({
            actorType: 'owner',
            actorSub: body.ownerSub,
            actorEmail: body.ownerEmail,
            action: 'owner.session.reauthenticated',
            targetType: 'session',
            targetId: body.sessionHash.slice(0, 12),
            detail: 'Owner refreshed fresh authentication timestamp',
            outcome: 'allowed',
            ipHash: body.ipHash,
          });
          return jsonResponse({ ok: true, freshAuthAt: updated.freshAuthAt });
        }

        if (method === 'POST' && path === '/internal/admin/session/verify') {
          const body = (await request.json()) as {
            sessionHash: string;
            requireCsrf?: boolean;
            csrfToken?: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ valid: false, reason: check.reason }, 401);
          }
          if (body.requireCsrf) {
            if (!body.csrfToken || !timingSafeEqualStrings(check.session.csrfToken, body.csrfToken)) {
              return jsonResponse({ valid: false, reason: 'invalid_csrf_token' }, 403);
            }
          }
          return jsonResponse({
            valid: true,
            session: {
              ownerSub: check.session.ownerSub,
              ownerEmail: check.session.ownerEmail,
              ownerName: check.session.ownerName,
              ownerPicture: check.session.ownerPicture,
              csrfToken: check.session.csrfToken,
              createdAt: check.session.createdAt,
              freshAuthAt: check.session.freshAuthAt,
              expiresAt: check.session.expiresAt,
            },
          });
        }

        if (method === 'POST' && path === '/internal/admin/logout') {
          const body = (await request.json()) as {
            sessionHash: string;
            csrfToken?: string;
            ipHash: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          if (!body.csrfToken || !timingSafeEqualStrings(check.session.csrfToken, body.csrfToken)) {
            return jsonResponse({ error: 'invalid_csrf_token' }, 403);
          }
          const revokedRecord: AdminSessionRecord = {
            ...check.session,
            revoked: true,
          };
          await this.state.storage.put(`session:${body.sessionHash}`, revokedRecord);
          await this.appendAudit({
            actorType: 'owner',
            actorSub: check.session.ownerSub,
            actorEmail: check.session.ownerEmail,
            action: 'owner.session.logout',
            targetType: 'session',
            targetId: body.sessionHash.slice(0, 12),
            detail: 'Owner signed out and revoked session',
            outcome: 'allowed',
            ipHash: body.ipHash,
          });
          return jsonResponse({ ok: true });
        }

        if (method === 'GET' && path === '/internal/admin/overview') {
          const sessionHash = url.searchParams.get('sessionHash') ?? '';
          const check = await this.getValidSession(sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }

          const globalControl = await this.getGlobalState();
          const approvalPolicy = await this.getApprovalPolicy();
          const deviceMap = await this.state.storage.list<DeviceRecord>({ prefix: 'device:' });
          const accountMap = await this.state.storage.list<AccountRecord>({ prefix: 'account:' });
          const auditMap = await this.state.storage.list<AuditEventRecord>({
            prefix: 'audit:',
            reverse: true,
            limit: 120,
          });

          const devices = Array.from(deviceMap.values()).sort((a, b) =>
            b.updatedAt.localeCompare(a.updatedAt)
          );
          const accounts = Array.from(accountMap.values()).sort((a, b) =>
            b.updatedAt.localeCompare(a.updatedAt)
          );
          const auditLogs = Array.from(auditMap.values());

          const stats = {
            totalDevices: devices.length,
            approvedDevices: devices.filter((d) => d.status === 'approved').length,
            autoApprovedDevices: devices.filter(
              (d) => d.status === 'approved' && d.approvalMethod === 'automatic'
            ).length,
            pendingDevices: devices.filter((d) => d.status === 'pending').length,
            blockedDevices: devices.filter((d) => d.status === 'blocked').length,
            rejectedDevices: devices.filter((d) => d.status === 'rejected').length,
            totalAccounts: accounts.length,
            approvedAccounts: accounts.filter((a) => a.status === 'approved').length,
            autoApprovedAccounts: accounts.filter(
              (a) => a.status === 'approved' && a.approvalMethod === 'automatic'
            ).length,
            preApprovedAccounts: accounts.filter((a) => a.status === 'pre_approved').length,
            pendingAccounts: accounts.filter((a) => a.status === 'pending').length,
            rejectedAccounts: accounts.filter((a) => a.status === 'rejected').length,
            revokedAccounts: accounts.filter((a) => a.status === 'revoked').length,
            byPlatform: {
              android: devices.filter((d) => d.platform === 'android').length,
              windows: devices.filter((d) => d.platform === 'windows').length,
              web: devices.filter((d) => d.platform === 'web').length,
            },
          };

          const freshAuthMaxAgeMs =
            parsePositiveInt(this.env.FRESH_AUTH_MAX_AGE_SECONDS, 300) * 1000;

          return jsonResponse({
            globalControl,
            approvalPolicy,
            stats,
            devices,
            accounts,
            auditLogs,
            session: {
              ownerSub: check.session.ownerSub,
              ownerEmail: check.session.ownerEmail,
              ownerName: check.session.ownerName,
              ownerPicture: check.session.ownerPicture,
              csrfToken: check.session.csrfToken,
              createdAt: check.session.createdAt,
              freshAuthAt: check.session.freshAuthAt,
              freshAuthExpiresAt: check.session.freshAuthAt + freshAuthMaxAgeMs,
              expiresAt: check.session.expiresAt,
            },
            serverTime: this.nowMs(),
          });
        }

        if (method === 'GET' && path === '/internal/admin/approval-policy') {
          const sessionHash = url.searchParams.get('sessionHash') ?? '';
          const check = await this.getValidSession(sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          const approvalPolicy = await this.getApprovalPolicy();
          return jsonResponse({ ok: true, approvalPolicy, serverTime: this.nowMs() });
        }

        if (method === 'POST' && path === '/internal/admin/approval-policy') {
          const body = (await request.json()) as {
            sessionHash: string;
            csrfToken?: string;
            autoApproveAccounts?: unknown;
            autoApproveDevices?: unknown;
            reason?: string;
            ipHash: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          if (!body.csrfToken || !timingSafeEqualStrings(check.session.csrfToken, body.csrfToken)) {
            return jsonResponse({ error: 'invalid_csrf_token' }, 403);
          }

          const hasAccountsFlag = body.autoApproveAccounts !== undefined;
          const hasDevicesFlag = body.autoApproveDevices !== undefined;
          if (
            (!hasAccountsFlag && !hasDevicesFlag) ||
            (hasAccountsFlag && typeof body.autoApproveAccounts !== 'boolean') ||
            (hasDevicesFlag && typeof body.autoApproveDevices !== 'boolean')
          ) {
            return jsonResponse(
              {
                error: 'invalid_approval_policy',
                message:
                  'autoApproveAccounts and autoApproveDevices must be explicit booleans.',
              },
              400
            );
          }

          const current = await this.getApprovalPolicy();
          const nextAccounts = hasAccountsFlag
            ? (body.autoApproveAccounts as boolean)
            : current.autoApproveAccounts;
          const nextDevices = hasDevicesFlag
            ? (body.autoApproveDevices as boolean)
            : current.autoApproveDevices;

          const nowIso = new Date(this.nowMs()).toISOString();
          const reason = sanitizeLabel(
            body.reason,
            240,
            `Policy updated by ${check.session.ownerEmail}`
          );

          const updatedPolicy: ApprovalPolicyState = {
            autoApproveAccounts: nextAccounts,
            autoApproveDevices: nextDevices,
            updatedAt: nowIso,
            updatedBySub: check.session.ownerSub,
            updatedByEmail: check.session.ownerEmail,
            reason,
          };

          // CRITICAL: Updating policy switches only affects future enrollment checks.
          // Existing pending, approved, blocked, rejected, or revoked identities are never mutated.
          await this.state.storage.put('meta:approval_policy', updatedPolicy);
          await this.appendAudit({
            actorType: 'owner',
            actorSub: check.session.ownerSub,
            actorEmail: check.session.ownerEmail,
            action: 'policy.approval.updated',
            targetType: 'global',
            targetId: 'approvalPolicy',
            detail: `autoApproveAccounts=${nextAccounts}, autoApproveDevices=${nextDevices}: ${reason}`,
            outcome: 'allowed',
            ipHash: body.ipHash,
          });

          return jsonResponse({ ok: true, approvalPolicy: updatedPolicy });
        }

        if (method === 'POST' && path === '/internal/admin/global') {
          const body = (await request.json()) as {
            sessionHash: string;
            csrfToken?: string;
            enabled: boolean;
            reason?: string;
            confirmationText?: string;
            confirm?: boolean;
            ipHash: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          if (!body.csrfToken || !timingSafeEqualStrings(check.session.csrfToken, body.csrfToken)) {
            return jsonResponse({ error: 'invalid_csrf_token' }, 403);
          }
          if (typeof body.enabled !== 'boolean') {
            return jsonResponse({ error: 'invalid_enabled_flag' }, 400);
          }

          const now = this.nowMs();
          const freshAuthMaxAgeMs =
            parsePositiveInt(this.env.FRESH_AUTH_MAX_AGE_SECONDS, 300) * 1000;

          if (body.enabled === false) {
            if (now - check.session.freshAuthAt > freshAuthMaxAgeMs) {
              await this.appendAudit({
                actorType: 'owner',
                actorSub: check.session.ownerSub,
                actorEmail: check.session.ownerEmail,
                action: 'global.disable.rejected_stale_auth',
                targetType: 'global',
                targetId: 'appEnabled',
                detail: 'Blocked global disable because fresh authentication window expired',
                outcome: 'denied',
                ipHash: body.ipHash,
              });
              return jsonResponse(
                {
                  error: 'reauth_required',
                  message:
                    'Disabling access globally requires fresh Google re-authentication within the last 5 minutes.',
                },
                401
              );
            }

            if ((body.confirmationText ?? '').trim().toUpperCase() !== 'DISABLE ID STUDIO') {
              return jsonResponse(
                {
                  error: 'confirmation_required',
                  message: 'Type "DISABLE ID STUDIO" to confirm global access disablement.',
                },
                400
              );
            }
          } else if (body.confirm !== true && (body.confirmationText ?? '').trim().toUpperCase() !== 'ENABLE ID STUDIO') {
            return jsonResponse(
              {
                error: 'confirmation_required',
                message: 'Explicit confirmation is required to change global access.',
              },
              400
            );
          }

          const reason = sanitizeLabel(
            body.reason,
            240,
            body.enabled ? 'Global access enabled by owner' : 'Global access disabled by owner'
          );

          const updatedGlobal: GlobalControlState = {
            appEnabled: body.enabled,
            updatedAt: new Date(now).toISOString(),
            updatedBySub: check.session.ownerSub,
            updatedByEmail: check.session.ownerEmail,
            reason,
          };

          await this.state.storage.put('meta:global', updatedGlobal);
          await this.appendAudit({
            actorType: 'owner',
            actorSub: check.session.ownerSub,
            actorEmail: check.session.ownerEmail,
            action: body.enabled ? 'global.access.enabled' : 'global.access.disabled',
            targetType: 'global',
            targetId: 'appEnabled',
            detail: reason,
            outcome: 'allowed',
            ipHash: body.ipHash,
          });

          return jsonResponse({ ok: true, globalControl: updatedGlobal });
        }

        if (method === 'POST' && path === '/internal/admin/device/action') {
          const body = (await request.json()) as {
            sessionHash: string;
            csrfToken?: string;
            installationId: string;
            action: 'approve' | 'reject' | 'block' | 'restore' | 'reset';
            reason?: string;
            ipHash: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          if (!body.csrfToken || !timingSafeEqualStrings(check.session.csrfToken, body.csrfToken)) {
            return jsonResponse({ error: 'invalid_csrf_token' }, 403);
          }

          if (!body.installationId || !INSTALLATION_ID_REGEX.test(body.installationId)) {
            return jsonResponse({ error: 'invalid_installation_id' }, 400);
          }

          const deviceKey = `device:${body.installationId}`;
          const device = await this.state.storage.get<DeviceRecord>(deviceKey);
          if (!device) {
            return jsonResponse({ error: 'device_not_found' }, 404);
          }

          let nextStatus: DeviceStatus;
          let nextApprovalMethod: DeviceRecord['approvalMethod'] = device.approvalMethod ?? null;
          if (body.action === 'approve') {
            if (device.status !== 'pending' && device.status !== 'rejected') {
              return jsonResponse(
                { error: 'invalid_transition', message: `Cannot approve device in ${device.status} state.` },
                409
              );
            }
            nextStatus = 'approved';
            nextApprovalMethod = 'owner';
          } else if (body.action === 'reject') {
            if (device.status !== 'pending') {
              return jsonResponse(
                { error: 'invalid_transition', message: `Cannot reject device in ${device.status} state.` },
                409
              );
            }
            nextStatus = 'rejected';
            nextApprovalMethod = null;
          } else if (body.action === 'block') {
            if (device.status === 'blocked') {
              return jsonResponse({ ok: true, device });
            }
            nextStatus = 'blocked';
            nextApprovalMethod = null;
          } else if (body.action === 'restore') {
            if (device.status !== 'blocked' && device.status !== 'rejected') {
              return jsonResponse(
                { error: 'invalid_transition', message: `Cannot restore device in ${device.status} state.` },
                409
              );
            }
            nextStatus = 'approved';
            nextApprovalMethod = 'owner';
          } else if (body.action === 'reset') {
            nextStatus = 'pending';
            nextApprovalMethod = null;
          } else {
            return jsonResponse({ error: 'invalid_action' }, 400);
          }

          const nowIso = new Date(this.nowMs()).toISOString();
          const reason = sanitizeLabel(
            body.reason,
            240,
            `Device ${body.action} by ${check.session.ownerEmail}`
          );
          const updatedDevice: DeviceRecord = {
            ...device,
            status: nextStatus,
            updatedAt: nowIso,
            firstSeenAt: device.firstSeenAt ?? device.registeredAt,
            approvalMethod: nextApprovalMethod,
            statusReason: reason,
            ...(nextStatus !== 'approved' ? { leaseExpiresAt: null } : {}),
          };

          await this.state.storage.put(deviceKey, updatedDevice);
          await this.appendAudit({
            actorType: 'owner',
            actorSub: check.session.ownerSub,
            actorEmail: check.session.ownerEmail,
            action: `device.${body.action}`,
            targetType: 'device',
            targetId: device.installationId,
            detail: `${device.platform} (${device.deviceLabel}) -> ${nextStatus}: ${reason}`,
            outcome: 'allowed',
            ipHash: body.ipHash,
          });

          return jsonResponse({ ok: true, device: updatedDevice });
        }

        if (method === 'POST' && path === '/internal/admin/account/preapprove') {
          const body = (await request.json()) as {
            sessionHash: string;
            csrfToken?: string;
            email?: string;
            reason?: string;
            ipHash: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          if (!body.csrfToken || !timingSafeEqualStrings(check.session.csrfToken, body.csrfToken)) {
            return jsonResponse({ error: 'invalid_csrf_token' }, 403);
          }

          const normalizedEmail = normalizeAndValidateEmail(body.email);
          if (!normalizedEmail) {
            return jsonResponse(
              { error: 'invalid_email', message: 'Enter a valid Google account email address.' },
              400
            );
          }

          const nowIso = new Date(this.nowMs()).toISOString();
          const reason = sanitizeLabel(
            body.reason,
            240,
            `Pre-approved by ${check.session.ownerEmail} (devices still require separate approval)`
          );

          // Check if a signed-in Google account with this verified email already exists
          const existingAccounts = await this.state.storage.list<AccountRecord>({ prefix: 'account:' });
          let matchedSignedInKey: string | null = null;
          let matchedSignedInAccount: AccountRecord | null = null;
          for (const [key, acct] of existingAccounts.entries()) {
            if (!key.startsWith('account:pre:') && acct.googleSub && acct.email.toLowerCase() === normalizedEmail) {
              matchedSignedInKey = key;
              matchedSignedInAccount = acct;
              break;
            }
          }

          if (matchedSignedInKey && matchedSignedInAccount) {
            const updated: AccountRecord = {
              ...matchedSignedInAccount,
              status: 'approved',
              updatedAt: nowIso,
              firstSeenAt: matchedSignedInAccount.firstSeenAt ?? matchedSignedInAccount.createdAt,
              approvalMethod: 'owner',
              statusReason: reason,
              preApprovedAt: matchedSignedInAccount.preApprovedAt ?? nowIso,
              preApprovedByEmail: check.session.ownerEmail,
            };
            await this.state.storage.put(matchedSignedInKey, updated);
            await this.state.storage.delete(`account:pre:${normalizedEmail}`);
            await this.appendAudit({
              actorType: 'owner',
              actorSub: check.session.ownerSub,
              actorEmail: check.session.ownerEmail,
              action: 'account.preapprove',
              targetType: 'account',
              targetId: matchedSignedInAccount.googleSub ?? normalizedEmail,
              detail: `${normalizedEmail} -> approved (existing signed-in account): ${reason}`,
              outcome: 'allowed',
              ipHash: body.ipHash,
            });
            return jsonResponse({ ok: true, account: updated });
          }

          const preKey = `account:pre:${normalizedEmail}`;
          const existingPre = await this.state.storage.get<AccountRecord>(preKey);
          const preAccount: AccountRecord = {
            accountId: existingPre?.accountId ?? `acct_${generateRandomTokenHex(8)}`,
            googleSub: null,
            email: normalizedEmail,
            displayName: existingPre?.displayName ?? normalizedEmail,
            status: 'pre_approved',
            createdAt: existingPre?.createdAt ?? nowIso,
            updatedAt: nowIso,
            firstSeenAt: existingPre?.firstSeenAt ?? existingPre?.createdAt ?? nowIso,
            lastSeenAt: existingPre?.lastSeenAt ?? null,
            lastPlatform: existingPre?.lastPlatform ?? null,
            approvalMethod: 'pre_approved',
            statusReason: reason,
            preApprovedAt: nowIso,
            preApprovedByEmail: check.session.ownerEmail,
          };

          await this.state.storage.put(preKey, preAccount);
          await this.appendAudit({
            actorType: 'owner',
            actorSub: check.session.ownerSub,
            actorEmail: check.session.ownerEmail,
            action: 'account.preapprove',
            targetType: 'account',
            targetId: normalizedEmail,
            detail: `${normalizedEmail} -> pre_approved: ${reason}`,
            outcome: 'allowed',
            ipHash: body.ipHash,
          });

          return jsonResponse({ ok: true, account: preAccount });
        }

        if (method === 'POST' && path === '/internal/admin/account/action') {
          const body = (await request.json()) as {
            sessionHash: string;
            csrfToken?: string;
            googleSub?: string | null;
            accountId?: string;
            email?: string;
            action: 'approve' | 'reject' | 'revoke' | 'restore' | 'reset';
            reason?: string;
            ipHash: string;
          };
          const check = await this.getValidSession(body.sessionHash);
          if (!check.valid || !check.session) {
            return jsonResponse({ error: check.reason || 'unauthorized' }, 401);
          }
          if (!body.csrfToken || !timingSafeEqualStrings(check.session.csrfToken, body.csrfToken)) {
            return jsonResponse({ error: 'invalid_csrf_token' }, 403);
          }

          let accountKey: string | null = null;
          let account: AccountRecord | undefined;

          if (typeof body.googleSub === 'string' && body.googleSub.trim()) {
            const sub = body.googleSub.trim();
            const key = `account:${sub}`;
            const found = await this.state.storage.get<AccountRecord>(key);
            if (found) {
              accountKey = key;
              account = found;
            }
          }

          if (!account && typeof body.email === 'string' && body.email.trim()) {
            const normalized = body.email.trim().toLowerCase();
            const preKey = `account:pre:${normalized}`;
            const preFound = await this.state.storage.get<AccountRecord>(preKey);
            if (preFound && (!body.accountId || preFound.accountId === body.accountId)) {
              accountKey = preKey;
              account = preFound;
            } else {
              const all = await this.state.storage.list<AccountRecord>({ prefix: 'account:' });
              for (const [k, a] of all.entries()) {
                if (a.email.toLowerCase() === normalized && (!body.accountId || a.accountId === body.accountId)) {
                  accountKey = k;
                  account = a;
                  break;
                }
              }
            }
          }

          if (!account && typeof body.accountId === 'string' && body.accountId.trim()) {
            const targetAcctId = body.accountId.trim();
            const all = await this.state.storage.list<AccountRecord>({ prefix: 'account:' });
            for (const [k, a] of all.entries()) {
              if (a.accountId === targetAcctId) {
                accountKey = k;
                account = a;
                break;
              }
            }
          }

          if (!accountKey || !account) {
            if (!body.googleSub && !body.email && !body.accountId) {
              return jsonResponse({ error: 'invalid_google_sub' }, 400);
            }
            return jsonResponse({ error: 'account_not_found' }, 404);
          }

          let nextStatus: AccountStatus;
          let nextApprovalMethod: ApprovalMethod | null = account.approvalMethod ?? null;
          if (body.action === 'approve') {
            if (!account.googleSub) {
              return jsonResponse(
                {
                  error: 'invalid_transition',
                  message:
                    'Pre-approved account has not signed in with Google yet and cannot be marked Approved until Google verification completes.',
                },
                409
              );
            }
            nextStatus = 'approved';
            nextApprovalMethod = 'owner';
          } else if (body.action === 'reject') {
            if (account.status === 'rejected') {
              return jsonResponse({ ok: true, account });
            }
            nextStatus = 'rejected';
            nextApprovalMethod = null;
          } else if (body.action === 'revoke') {
            nextStatus = 'revoked';
            nextApprovalMethod = null;
          } else if (body.action === 'restore') {
            if (account.status !== 'revoked' && account.status !== 'rejected') {
              return jsonResponse(
                { error: 'invalid_transition', message: `Cannot restore account in ${account.status} state.` },
                409
              );
            }
            nextStatus = account.googleSub ? 'approved' : 'pre_approved';
            nextApprovalMethod = account.googleSub ? 'owner' : 'pre_approved';
          } else if (body.action === 'reset') {
            nextStatus = 'pending';
            nextApprovalMethod = null;
          } else {
            return jsonResponse({ error: 'invalid_action' }, 400);
          }

          const nowIso = new Date(this.nowMs()).toISOString();
          const reason = sanitizeLabel(
            body.reason,
            240,
            `Account ${body.action} by ${check.session.ownerEmail}`
          );
          const updatedAccount: AccountRecord = {
            ...account,
            status: nextStatus,
            updatedAt: nowIso,
            firstSeenAt: account.firstSeenAt ?? account.createdAt,
            approvalMethod: nextApprovalMethod,
            statusReason: reason,
          };

          await this.state.storage.put(accountKey, updatedAccount);

          let affectedDevices = 0;
          if (
            (nextStatus === 'revoked' || nextStatus === 'rejected' || nextStatus === 'pending') &&
            account.googleSub
          ) {
            const deviceMap = await this.state.storage.list<DeviceRecord>({ prefix: 'device:' });
            for (const [devKey, dev] of deviceMap.entries()) {
              if (dev.linkedAccountSub === account.googleSub && dev.leaseExpiresAt) {
                await this.state.storage.put(devKey, {
                  ...dev,
                  leaseExpiresAt: null,
                  updatedAt: nowIso,
                });
                affectedDevices += 1;
              }
            }
          }

          await this.appendAudit({
            actorType: 'owner',
            actorSub: check.session.ownerSub,
            actorEmail: check.session.ownerEmail,
            action: `account.${body.action}`,
            targetType: 'account',
            targetId: account.googleSub ?? account.email,
            detail: `${account.email} -> ${nextStatus}: ${reason}${
              affectedDevices > 0 ? ` (${affectedDevices} linked device lease(s) invalidated)` : ''
            }`,
            outcome: 'allowed',
            ipHash: body.ipHash,
          });

          return jsonResponse({ ok: true, account: updatedAccount, affectedDevices });
        }

        if (method === 'POST' && path === '/internal/client/register') {
          const body = (await request.json()) as {
            installationId?: string;
            platform?: PlatformType;
            deviceLabel?: string;
            osVersion?: string;
            appVersion?: string;
            publicKeyJwk?: unknown;
            verifiedAccount?: {
              sub: string;
              email: string;
              name: string;
            } | null;
            ipHash: string;
          };

          if (!body.installationId || !INSTALLATION_ID_REGEX.test(body.installationId)) {
            return jsonResponse(
              { error: 'invalid_installation_id', message: 'installationId must be a valid 16-128 char identifier.' },
              400
            );
          }
          if (!body.platform || !VALID_PLATFORMS.has(body.platform)) {
            return jsonResponse(
              { error: 'invalid_platform', message: 'platform must be android, windows, or web.' },
              400
            );
          }

          let validatedJwk: JsonWebKey;
          try {
            validatedJwk = validateEcdsaP256Jwk(body.publicKeyJwk);
          } catch (err) {
            return jsonResponse(
              {
                error: 'invalid_public_key',
                message: err instanceof Error ? err.message : 'Invalid ECDSA P-256 public key.',
              },
              400
            );
          }

          const nowIso = new Date(this.nowMs()).toISOString();
          const deviceKey = `device:${body.installationId}`;
          const existingDevice = await this.state.storage.get<DeviceRecord>(deviceKey);

          if (existingDevice) {
            const existingFp = canonicalJwkFingerprint(existingDevice.publicKeyJwk);
            const incomingFp = canonicalJwkFingerprint(validatedJwk);
            if (existingFp !== incomingFp) {
              await this.appendAudit({
                actorType: 'client',
                actorSub: body.verifiedAccount?.sub ?? body.installationId,
                actorEmail: body.verifiedAccount?.email ?? 'unauthenticated',
                action: 'client.register.key_mismatch',
                targetType: 'device',
                targetId: body.installationId,
                detail: 'Rejected re-registration attempting to change device public key',
                outcome: 'denied',
                ipHash: body.ipHash,
              });
              return jsonResponse(
                {
                  error: 'public_key_mismatch',
                  message: 'Registered installationId already binds a different cryptographic public key.',
                },
                409
              );
            }
          }

          const approvalPolicy = await this.getApprovalPolicy();

          // Track verified Google account atomically in DO if provided (never trusting unverified client fields).
          // Explicit restrictions (rejected/revoked) ALWAYS override automatic approval.
          // Existing pending/approved/restricted records keep their current status when policy switches change.
          let accountRecord: AccountRecord | null = null;
          if (body.verifiedAccount?.sub) {
            const normalizedEmail = body.verifiedAccount.email.trim().toLowerCase();
            const accountKey = `account:${body.verifiedAccount.sub}`;
            const existingAccount = await this.state.storage.get<AccountRecord>(accountKey);
            if (existingAccount) {
              accountRecord = {
                ...existingAccount,
                email: normalizedEmail,
                displayName: sanitizeLabel(body.verifiedAccount.name, 120, existingAccount.displayName),
                firstSeenAt: existingAccount.firstSeenAt ?? existingAccount.createdAt,
                lastSeenAt: nowIso,
                lastPlatform: body.platform,
                updatedAt: nowIso,
              };
              await this.state.storage.put(accountKey, accountRecord);
            } else {
              const preKey = `account:pre:${normalizedEmail}`;
              const preRecord = await this.state.storage.get<AccountRecord>(preKey);

              // Also check if another record with the exact same verified email was explicitly restricted
              let restrictedEmailRecord: AccountRecord | null = null;
              if (!preRecord || (preRecord.status !== 'revoked' && preRecord.status !== 'rejected')) {
                const allAccounts = await this.state.storage.list<AccountRecord>({ prefix: 'account:' });
                for (const acct of allAccounts.values()) {
                  if (
                    acct.email.toLowerCase() === normalizedEmail &&
                    (acct.status === 'revoked' || acct.status === 'rejected')
                  ) {
                    restrictedEmailRecord = acct;
                    break;
                  }
                }
              }

              if (restrictedEmailRecord) {
                accountRecord = {
                  accountId: `acct_${generateRandomTokenHex(8)}`,
                  googleSub: body.verifiedAccount.sub,
                  email: normalizedEmail,
                  displayName: sanitizeLabel(body.verifiedAccount.name, 120, normalizedEmail),
                  status: restrictedEmailRecord.status,
                  createdAt: nowIso,
                  updatedAt: nowIso,
                  firstSeenAt: nowIso,
                  lastSeenAt: nowIso,
                  lastPlatform: body.platform,
                  approvalMethod: null,
                  statusReason: `Restricted email override (${restrictedEmailRecord.status}): ${restrictedEmailRecord.statusReason}`,
                  preApprovedAt: null,
                  preApprovedByEmail: null,
                };
                await this.state.storage.put(accountKey, accountRecord);
              } else if (preRecord && preRecord.status === 'pre_approved') {
                accountRecord = {
                  accountId: preRecord.accountId,
                  googleSub: body.verifiedAccount.sub,
                  email: normalizedEmail,
                  displayName: sanitizeLabel(body.verifiedAccount.name, 120, normalizedEmail),
                  status: 'approved',
                  createdAt: preRecord.createdAt,
                  updatedAt: nowIso,
                  firstSeenAt: nowIso,
                  lastSeenAt: nowIso,
                  lastPlatform: body.platform,
                  approvalMethod: 'pre_approved',
                  statusReason: preRecord.preApprovedByEmail
                    ? `Pre-approved by ${preRecord.preApprovedByEmail}; verified via Google sign-in`
                    : 'Pre-approved by owner; verified via Google sign-in',
                  preApprovedAt: preRecord.preApprovedAt ?? preRecord.createdAt,
                  preApprovedByEmail: preRecord.preApprovedByEmail ?? null,
                };
                await this.state.storage.put(accountKey, accountRecord);
                await this.state.storage.delete(preKey);
                await this.appendAudit({
                  actorType: 'client',
                  actorSub: body.verifiedAccount.sub,
                  actorEmail: normalizedEmail,
                  action: 'account.preapproval_activated',
                  targetType: 'account',
                  targetId: body.verifiedAccount.sub,
                  detail: `Verified Google sign-in matched owner pre-approval for ${normalizedEmail}`,
                  outcome: 'allowed',
                  ipHash: body.ipHash,
                });
              } else if (
                preRecord &&
                (preRecord.status === 'revoked' || preRecord.status === 'rejected')
              ) {
                accountRecord = {
                  accountId: preRecord.accountId,
                  googleSub: body.verifiedAccount.sub,
                  email: normalizedEmail,
                  displayName: sanitizeLabel(body.verifiedAccount.name, 120, normalizedEmail),
                  status: preRecord.status,
                  createdAt: preRecord.createdAt,
                  updatedAt: nowIso,
                  firstSeenAt: nowIso,
                  lastSeenAt: nowIso,
                  lastPlatform: body.platform,
                  approvalMethod: null,
                  statusReason: preRecord.statusReason,
                  preApprovedAt: preRecord.preApprovedAt ?? null,
                  preApprovedByEmail: preRecord.preApprovedByEmail ?? null,
                };
                await this.state.storage.put(accountKey, accountRecord);
                await this.state.storage.delete(preKey);
              } else if (approvalPolicy.autoApproveAccounts) {
                accountRecord = {
                  accountId: `acct_${generateRandomTokenHex(8)}`,
                  googleSub: body.verifiedAccount.sub,
                  email: normalizedEmail,
                  displayName: sanitizeLabel(body.verifiedAccount.name, 120, normalizedEmail),
                  status: 'approved',
                  createdAt: nowIso,
                  updatedAt: nowIso,
                  firstSeenAt: nowIso,
                  lastSeenAt: nowIso,
                  lastPlatform: body.platform,
                  approvalMethod: 'automatic',
                  statusReason: 'Automatically approved by owner policy',
                  preApprovedAt: null,
                  preApprovedByEmail: null,
                };
                await this.state.storage.put(accountKey, accountRecord);
                await this.appendAudit({
                  actorType: 'client',
                  actorSub: body.verifiedAccount.sub,
                  actorEmail: normalizedEmail,
                  action: 'account.auto_approved',
                  targetType: 'account',
                  targetId: body.verifiedAccount.sub,
                  detail: `Automatically approved verified Google account ${normalizedEmail} (${body.platform})`,
                  outcome: 'allowed',
                  ipHash: body.ipHash,
                });
              } else {
                accountRecord = {
                  accountId: `acct_${generateRandomTokenHex(8)}`,
                  googleSub: body.verifiedAccount.sub,
                  email: normalizedEmail,
                  displayName: sanitizeLabel(body.verifiedAccount.name, 120, normalizedEmail),
                  status: preRecord?.status === 'pending' ? 'pending' : 'pending',
                  createdAt: preRecord?.createdAt ?? nowIso,
                  updatedAt: nowIso,
                  firstSeenAt: nowIso,
                  lastSeenAt: nowIso,
                  lastPlatform: body.platform,
                  approvalMethod: null,
                  statusReason: 'Awaiting owner approval',
                  preApprovedAt: null,
                  preApprovedByEmail: null,
                };
                await this.state.storage.put(accountKey, accountRecord);
                if (preRecord) {
                  await this.state.storage.delete(preKey);
                }
              }
            }
          }

          const deviceLabel = sanitizeLabel(
            body.deviceLabel,
            100,
            `${body.platform.toUpperCase()} Device`
          );
          const osVersion = sanitizeLabel(body.osVersion, 60, 'unknown');
          const appVersion = sanitizeLabel(body.appVersion, 40, 'unknown');

          // CRITICAL: Never allow /register calls to alter linkedAccountSub on a bound device
          // or mutate blocked/rejected devices, and never auto-approve existing pending devices.
          const isBlockedOrRejected =
            existingDevice?.status === 'blocked' || existingDevice?.status === 'rejected';
          const isMismatchedAccount = Boolean(
            existingDevice?.linkedAccountSub &&
              accountRecord?.googleSub &&
              existingDevice.linkedAccountSub !== accountRecord.googleSub
          );

          const accountExplicitlyRestricted =
            accountRecord?.status === 'revoked' || accountRecord?.status === 'rejected';

          const canAutoApproveNewDevice =
            !existingDevice &&
            approvalPolicy.autoApproveDevices === true &&
            Boolean(accountRecord?.googleSub) &&
            !accountExplicitlyRestricted;

          const deviceRecord: DeviceRecord = existingDevice
            ? isBlockedOrRejected || isMismatchedAccount
              ? existingDevice
              : {
                  ...existingDevice,
                  deviceLabel,
                  osVersion,
                  appVersion,
                  linkedAccountSub: existingDevice.linkedAccountSub ?? accountRecord?.googleSub ?? null,
                  accountEmail: existingDevice.linkedAccountSub
                    ? existingDevice.accountEmail
                    : accountRecord?.email ?? existingDevice.accountEmail,
                  firstSeenAt: existingDevice.firstSeenAt ?? existingDevice.registeredAt,
                  lastSeenAt: nowIso,
                  updatedAt: nowIso,
                }
            : {
                installationId: body.installationId,
                platform: body.platform,
                deviceLabel,
                osVersion,
                appVersion,
                publicKeyJwk: validatedJwk,
                status: canAutoApproveNewDevice ? 'approved' : 'pending',
                linkedAccountSub: accountRecord?.googleSub ?? null,
                accountEmail: accountRecord?.email ?? null,
                registeredAt: nowIso,
                updatedAt: nowIso,
                firstSeenAt: nowIso,
                lastSeenAt: nowIso,
                lastChallengeAt: null,
                leaseExpiresAt: null,
                approvalMethod: canAutoApproveNewDevice ? 'automatic' : null,
                statusReason: canAutoApproveNewDevice
                  ? 'Automatically approved by owner policy'
                  : accountExplicitlyRestricted
                    ? 'Linked Google account is restricted; device requires owner review'
                    : 'Awaiting owner approval',
              };

          if (!existingDevice || (!isBlockedOrRejected && !isMismatchedAccount)) {
            await this.state.storage.put(deviceKey, deviceRecord);
          }
          const challenge = await this.issueChallengeForDevice(deviceRecord.installationId);
          const globalControl = await this.getGlobalState();

          if (!existingDevice) {
            await this.appendAudit({
              actorType: 'client',
              actorSub: accountRecord?.googleSub ?? deviceRecord.installationId,
              actorEmail: accountRecord?.email ?? 'unauthenticated',
              action: canAutoApproveNewDevice
                ? 'client.device.auto_approved'
                : 'client.device.registered',
              targetType: 'device',
              targetId: deviceRecord.installationId,
              detail: canAutoApproveNewDevice
                ? `Auto-approved ${deviceRecord.platform} (${deviceRecord.deviceLabel})`
                : `Registered ${deviceRecord.platform} (${deviceRecord.deviceLabel}) in pending state`,
              outcome: 'allowed',
              ipHash: body.ipHash,
            });
          }

          return jsonResponse({
            installationId: deviceRecord.installationId,
            status: deviceRecord.status,
            accountStatus: accountRecord?.status ?? null,
            approvalMethod: {
              account: accountRecord?.approvalMethod ?? null,
              device: deviceRecord.approvalMethod ?? null,
            },
            globalAppEnabled: globalControl.appEnabled,
            challenge: {
              challengeId: challenge.challengeId,
              nonce: challenge.nonce,
              signingPayload: challenge.signingPayload,
              expiresAt: challenge.expiresAt,
            },
          });
        }

        if (method === 'POST' && path === '/internal/client/challenge') {
          const body = (await request.json()) as {
            installationId?: string;
          };
          if (!body.installationId || !INSTALLATION_ID_REGEX.test(body.installationId)) {
            return jsonResponse({ error: 'invalid_installation_id' }, 400);
          }
          const device = await this.state.storage.get<DeviceRecord>(`device:${body.installationId}`);
          if (!device) {
            return jsonResponse({ error: 'device_not_registered' }, 404);
          }
          const challenge = await this.issueChallengeForDevice(device.installationId);
          return jsonResponse({
            challengeId: challenge.challengeId,
            nonce: challenge.nonce,
            signingPayload: challenge.signingPayload,
            expiresAt: challenge.expiresAt,
          });
        }

        if (method === 'POST' && path === '/internal/client/authorize') {
          const body = (await request.json()) as {
            installationId?: string;
            challengeId?: string;
            signature?: string;
            verifiedAccount?: {
              sub: string;
              email: string;
              name: string;
            } | null;
            ipHash: string;
          };

          if (!body.installationId || !INSTALLATION_ID_REGEX.test(body.installationId)) {
            return jsonResponse({ authorized: false, error: 'invalid_installation_id' }, 400);
          }
          if (!body.challengeId || !body.signature) {
            return jsonResponse(
              { authorized: false, error: 'missing_challenge_signature' },
              400
            );
          }

          const deviceKey = `device:${body.installationId}`;
          const device = await this.state.storage.get<DeviceRecord>(deviceKey);
          if (!device) {
            return jsonResponse({ authorized: false, error: 'device_not_registered' }, 404);
          }

          const challengeKey = `challenge:${body.challengeId}`;
          const challenge = await this.state.storage.get<ChallengeRecord>(challengeKey);
          if (!challenge || challenge.installationId !== device.installationId) {
            return jsonResponse({ authorized: false, error: 'challenge_not_found' }, 401);
          }
          if (challenge.used) {
            await this.appendAudit({
              actorType: 'client',
              actorSub: device.linkedAccountSub ?? device.installationId,
              actorEmail: device.accountEmail ?? 'unauthenticated',
              action: 'client.authorize.challenge_replay',
              targetType: 'device',
              targetId: device.installationId,
              detail: 'Rejected replayed client challenge signature',
              outcome: 'denied',
              ipHash: body.ipHash,
            });
            return jsonResponse({ authorized: false, error: 'challenge_already_used' }, 401);
          }

          const now = this.nowMs();
          if (now > challenge.expiresAt) {
            await this.state.storage.delete(challengeKey);
            return jsonResponse({ authorized: false, error: 'challenge_expired' }, 401);
          }

          // Mark single-use BEFORE evaluating signature to prevent replay races
          await this.state.storage.put(challengeKey, { ...challenge, used: true });

          const sigOk = await verifyClientChallengeSignature({
            publicKeyJwk: device.publicKeyJwk,
            signingPayload: challenge.signingPayload,
            signatureBase64Url: body.signature,
          });
          if (!sigOk) {
            await this.appendAudit({
              actorType: 'client',
              actorSub: device.linkedAccountSub ?? device.installationId,
              actorEmail: device.accountEmail ?? 'unauthenticated',
              action: 'client.authorize.invalid_signature',
              targetType: 'device',
              targetId: device.installationId,
              detail: 'Client proof-of-possession signature verification failed',
              outcome: 'denied',
              ipHash: body.ipHash,
            });
            return jsonResponse({ authorized: false, error: 'invalid_device_signature' }, 401);
          }

          const nowIso = new Date(now).toISOString();

          // If verified Google ID token was provided, check identity consistency AFTER signature proof-of-possession
          let effectiveSub = device.linkedAccountSub;
          if (body.verifiedAccount?.sub) {
            if (device.linkedAccountSub && device.linkedAccountSub !== body.verifiedAccount.sub) {
              if (device.status === 'pending') {
                effectiveSub = body.verifiedAccount.sub;
                await this.state.storage.put(deviceKey, {
                  ...device,
                  linkedAccountSub: body.verifiedAccount.sub,
                  accountEmail: body.verifiedAccount.email,
                  updatedAt: nowIso,
                });
              } else {
                return jsonResponse(
                  {
                    authorized: false,
                    code: 'account_mismatch',
                    error: 'account_mismatch',
                    message: 'This device is bound to a different Google account.',
                  },
                  403
                );
              }
            } else {
              effectiveSub = body.verifiedAccount.sub;
            }
          }

          const account = effectiveSub
            ? await this.state.storage.get<AccountRecord>(`account:${effectiveSub}`)
            : undefined;
          const globalControl = await this.getGlobalState();

          if (!globalControl.appEnabled) {
            await this.state.storage.put(deviceKey, {
              ...device,
              lastSeenAt: nowIso,
              lastChallengeAt: nowIso,
            });
            await this.appendAudit({
              actorType: 'client',
              actorSub: effectiveSub ?? device.installationId,
              actorEmail: account?.email ?? device.accountEmail ?? 'unauthenticated',
              action: 'client.authorize.denied',
              targetType: 'device',
              targetId: device.installationId,
              detail: 'Denied authorization: global application access disabled',
              outcome: 'denied',
              ipHash: body.ipHash,
            });
            return jsonResponse(
              {
                authorized: false,
                code: 'global_disabled',
                message: globalControl.reason || 'ID STUDIO access is globally disabled by owner.',
              },
              403
            );
          }

          if (device.status !== 'approved') {
            await this.state.storage.put(deviceKey, {
              ...device,
              lastSeenAt: nowIso,
              lastChallengeAt: nowIso,
            });
            await this.appendAudit({
              actorType: 'client',
              actorSub: effectiveSub ?? device.installationId,
              actorEmail: account?.email ?? device.accountEmail ?? 'unauthenticated',
              action: 'client.authorize.denied',
              targetType: 'device',
              targetId: device.installationId,
              detail: `Denied authorization: device status is ${device.status}`,
              outcome: 'denied',
              ipHash: body.ipHash,
            });
            return jsonResponse(
              {
                authorized: false,
                code: `device_${device.status}`,
                message: `Device is currently ${device.status}.`,
              },
              403
            );
          }

          if (!account || account.status !== 'approved' || !account.googleSub) {
            const acctCode = account ? `account_${account.status}` : 'account_required';
            await this.state.storage.put(deviceKey, {
              ...device,
              lastSeenAt: nowIso,
              lastChallengeAt: nowIso,
            });
            await this.appendAudit({
              actorType: 'client',
              actorSub: effectiveSub ?? device.installationId,
              actorEmail: account?.email ?? device.accountEmail ?? 'unauthenticated',
              action: 'client.authorize.denied',
              targetType: 'device',
              targetId: device.installationId,
              detail: `Denied authorization: ${acctCode}`,
              outcome: 'denied',
              ipHash: body.ipHash,
            });
            return jsonResponse(
              {
                authorized: false,
                code: acctCode,
                message: account
                  ? `Linked Google account is ${account.status}.`
                  : 'An approved Google account is required.',
              },
              403
            );
          }

          const approvedSub = account.googleSub;
          const leaseTtlSec = parsePositiveInt(this.env.LEASE_TTL_SECONDS, 86400);
          const offlineGraceMaxSec = parsePositiveInt(this.env.OFFLINE_GRACE_MAX_SECONDS, 259200);
          const leaseExpiresAtMs = now + leaseTtlSec * 1000;

          const leasePayload: SignedLeasePayload = {
            version: 1,
            installationId: device.installationId,
            platform: device.platform,
            accountSub: approvedSub,
            issuedAt: now,
            expiresAt: leaseExpiresAtMs,
            offlineGraceMaxSeconds: offlineGraceMaxSec,
            appEnabled: true,
          };

          let leaseToken: string;
          let leaseAlg: 'ES256' | 'HS256';
          let leasePublicKeyJwk: JsonWebKey | null = null;

          const privateJwk = (this.env.LEASE_SIGNING_PRIVATE_JWK ?? '').trim();
          if (privateJwk && !privateJwk.toUpperCase().startsWith('REPLACE_WITH_')) {
            leaseToken = await signAsymmetricLeasePayload(leasePayload, privateJwk);
            leaseAlg = 'ES256';
            leasePublicKeyJwk = extractPublicJwkFromPrivateJwk(privateJwk);
          } else {
            const leaseSecret = this.env.LEASE_SIGNING_SECRET ?? '';
            leaseToken = await signLeasePayload(leasePayload, leaseSecret);
            leaseAlg = 'HS256';
          }

          await this.state.storage.put(deviceKey, {
            ...device,
            linkedAccountSub: approvedSub,
            accountEmail: account.email,
            firstSeenAt: device.firstSeenAt ?? device.registeredAt,
            lastSeenAt: nowIso,
            lastChallengeAt: nowIso,
            leaseExpiresAt: new Date(leaseExpiresAtMs).toISOString(),
            updatedAt: nowIso,
          });
          await this.state.storage.put(`account:${approvedSub}`, {
            ...account,
            firstSeenAt: account.firstSeenAt ?? account.createdAt,
            lastPlatform: device.platform,
            lastSeenAt: nowIso,
          });
          await this.appendAudit({
            actorType: 'client',
            actorSub: approvedSub,
            actorEmail: account.email,
            action: 'client.authorize.issued_lease',
            targetType: 'device',
            targetId: device.installationId,
            detail: `Issued ${leaseTtlSec}s ${leaseAlg} lease for ${device.platform} (${device.deviceLabel})`,
            outcome: 'allowed',
            ipHash: body.ipHash,
          });

          return jsonResponse({
            authorized: true,
            code: 'authorized',
            leaseAlg,
            leaseToken,
            lease: leasePayload,
            leasePublicKeyJwk,
            serverTime: now,
          });
        }

        return jsonResponse({ error: 'internal_not_found' }, 404);
      } catch (err) {
        return jsonResponse(
          {
            error: 'internal_error',
            message: err instanceof Error ? err.message : 'Unexpected Durable Object error.',
          },
          500
        );
      }
    });
  }
}
