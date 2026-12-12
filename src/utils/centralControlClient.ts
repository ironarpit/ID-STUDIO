import {
  CentralControlRuntimeConfig,
  getCentralControlConfig,
} from './centralControlConfig';
import {
  CachedAuthorizationSnapshot,
  evaluateCachedAuthorizationState,
  LeaseEvaluationResult,
  sanitizePublicVerifyJwk,
  verifyClientAsymmetricLeaseToken,
} from './centralControlLease';
import {
  CentralControlNativeBridge,
  NativeDeviceIdentity,
  resolveDefaultNativeBridge,
} from './centralControlNativeBridge';

export type CentralControlScreen =
  | 'inactive'
  | 'checking'
  | 'authorized'
  | 'google_signin'
  | 'pending_approval'
  | 'access_denied'
  | 'device_blocked'
  | 'connection_required'
  | 'authorization_expired';

export interface CentralControlStatusSnapshot {
  screen: CentralControlScreen;
  enforcementActive: boolean;
  authorized: boolean;
  offlineMode: boolean;
  inGracePeriod: boolean;
  message: string;
  serverCode?: string | null;
  installationId?: string;
  platform?: 'android' | 'windows' | 'web';
  deviceLabel?: string;
  accountEmail?: string | null;
  accountName?: string | null;
  hardwareBacked?: boolean;
  leaseExpiresAtMs?: number;
  graceExpiresAtMs?: number;
  lastCheckedAtMs?: number;
}

interface StoredProfileState {
  registered: boolean;
  accountEmail: string;
  accountName: string;
  lastServerCode?: string | null;
  lastServerMessage?: string | null;
}

const VAULT_PROFILE_KEY = 'profile_v1';
const VAULT_LEASE_KEY = 'lease_v1';
const ONLINE_REVALIDATE_INTERVAL_MS = 30 * 60 * 1000;
const AUTHORITATIVE_DENIAL_CODES = new Set([
  'global_disabled',
  'device_blocked',
  'device_rejected',
  'device_pending',
  'account_pending',
  'account_pre_approved',
  'account_rejected',
  'account_revoked',
  'account_required',
  'account_mismatch',
]);

class NetworkUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkUnavailableError';
  }
}

export interface CentralControlClientDeps {
  config?: CentralControlRuntimeConfig;
  nativeBridge?: CentralControlNativeBridge | null;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  isOnline?: () => boolean;
  requestTimeoutMs?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;

export class CentralControlClient {
  private readonly config: CentralControlRuntimeConfig;
  private readonly nativeBridge: CentralControlNativeBridge | null;
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;
  private readonly isOnlineFn: () => boolean;
  private readonly requestTimeoutMs: number;
  private cachedIdentity: NativeDeviceIdentity | null = null;
  private discoveredClientIds: { android?: string | null; windows?: string | null } = {};
  private discoveredLeasePublicKeyJwk: JsonWebKey | null = null;
  private inFlightOnlineEvaluation: Promise<CentralControlStatusSnapshot> | null = null;
  private stateEpoch = 0;
  private performanceMetrics = {
    lastLocalAuthMs: 0,
    lastBackgroundRefreshMs: 0,
    onlineRequestCount: 0,
  };

  constructor(deps?: CentralControlClientDeps) {
    this.config = deps?.config ?? getCentralControlConfig();
    this.nativeBridge =
      deps?.nativeBridge !== undefined ? deps.nativeBridge : resolveDefaultNativeBridge();
    this.fetchFn = deps?.fetchFn ?? ((input, init) => fetch(input, init));
    this.nowMs = deps?.nowMs ?? (() => Date.now());
    this.isOnlineFn =
      deps?.isOnline ?? (() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));
    this.requestTimeoutMs = deps?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  public isEnforcementActive(): boolean {
    return this.config.enforcementActive;
  }

  public getPerformanceMetrics(): {
    lastLocalAuthMs: number;
    lastBackgroundRefreshMs: number;
    onlineRequestCount: number;
  } {
    return { ...this.performanceMetrics };
  }

  private async ensureIdentity(): Promise<NativeDeviceIdentity> {
    if (this.cachedIdentity) return this.cachedIdentity;
    if (!this.nativeBridge) {
      throw new Error(
        `Native Central Control bridge is unavailable on platform '${this.config.targetPlatform}'.`
      );
    }
    this.cachedIdentity = await this.nativeBridge.getDeviceIdentity();
    return this.cachedIdentity;
  }

  private async readLocalAuthContext(): Promise<{
    identity: NativeDeviceIdentity;
    profile: StoredProfileState | null;
    snapshot: CachedAuthorizationSnapshot | null;
  }> {
    const [identity, profile, snapshot] = await Promise.all([
      this.ensureIdentity(),
      this.loadProfile(),
      this.loadLeaseSnapshot(),
    ]);
    return { identity, profile, snapshot };
  }

  private async loadProfile(): Promise<StoredProfileState | null> {
    if (!this.nativeBridge) return null;
    try {
      const raw = await this.nativeBridge.loadEncryptedState(VAULT_PROFILE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as StoredProfileState;
    } catch {
      return null;
    }
  }

  private async saveProfile(profile: StoredProfileState): Promise<void> {
    if (!this.nativeBridge) return;
    await this.nativeBridge.saveEncryptedState(VAULT_PROFILE_KEY, JSON.stringify(profile));
  }

  private async loadLeaseSnapshot(): Promise<CachedAuthorizationSnapshot | null> {
    if (!this.nativeBridge) return null;
    try {
      const raw = await this.nativeBridge.loadEncryptedState(VAULT_LEASE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as CachedAuthorizationSnapshot;
    } catch {
      return null;
    }
  }

  private async saveLeaseSnapshot(snapshot: CachedAuthorizationSnapshot): Promise<void> {
    if (!this.nativeBridge) return;
    await this.nativeBridge.saveEncryptedState(VAULT_LEASE_KEY, JSON.stringify(snapshot));
  }

  private async apiJson<T>(
    path: string,
    init?: RequestInit
  ): Promise<{ status: number; data: T }> {
    const base = this.config.workerBaseUrl;
    if (!base) {
      throw new Error('VITE_OWNER_CONTROL_URL is not configured.');
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && this.requestTimeoutMs > 0
        ? setTimeout(() => controller.abort(), this.requestTimeoutMs)
        : null;
    let response: Response;
    try {
      response = await this.fetchFn(`${base}${path}`, {
        ...init,
        signal: init?.signal ?? controller?.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(init?.headers ?? {}),
        },
      });
    } catch (err) {
      const isAbort =
        controller?.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError');
      throw new NetworkUnavailableError(
        isAbort
          ? 'Central Control server request timed out.'
          : err instanceof Error
            ? err.message
            : 'Network connection unavailable.'
      );
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    if (response.status === 429 || response.status >= 500) {
      throw new NetworkUnavailableError(`Server temporarily unavailable (${response.status}).`);
    }

    const data = (await response.json().catch(() => ({}))) as T;
    return { status: response.status, data };
  }

  private async ensureRemotePublicConfig(): Promise<void> {
    if (!this.config.workerBaseUrl) return;
    if (
      (this.config.pinnedLeasePublicKeyJwk || this.discoveredLeasePublicKeyJwk) &&
      (this.config.targetPlatform === 'android'
        ? this.config.androidServerClientId || this.discoveredClientIds.android
        : this.config.windowsDesktopClientId || this.discoveredClientIds.windows)
    ) {
      return;
    }

    const { status, data } = await this.apiJson<{
      leasePublicKeyJwk?: JsonWebKey | null;
      googleClientIds?: { android?: string | null; windows?: string | null };
    }>('/api/client/config', { method: 'GET' });

    if (status === 200) {
      if (data.leasePublicKeyJwk && !this.config.pinnedLeasePublicKeyJwk) {
        this.discoveredLeasePublicKeyJwk = sanitizePublicVerifyJwk(data.leasePublicKeyJwk);
      }
      if (data.googleClientIds) {
        this.discoveredClientIds = data.googleClientIds;
      }
    }
  }

  private mapDenialCodeToScreen(code?: string | null): CentralControlScreen {
    if (code === 'device_blocked') return 'device_blocked';
    if (code === 'device_pending' || code === 'account_pending' || code === 'account_pre_approved') {
      return 'pending_approval';
    }
    return 'access_denied';
  }

  private async evaluateOfflineFallback(
    identity: NativeDeviceIdentity,
    profile: StoredProfileState | null,
    snapshot: CachedAuthorizationSnapshot | null,
    contextNote?: string
  ): Promise<CentralControlStatusSnapshot> {
    const now = this.nowMs();
    const evaluation: LeaseEvaluationResult = await evaluateCachedAuthorizationState({
      snapshot,
      expectedInstallationId: identity.installationId,
      pinnedPublicKeyJwk: this.config.pinnedLeasePublicKeyJwk ?? this.discoveredLeasePublicKeyJwk,
      defaultOfflineGraceMaxMs: this.config.offlineGraceMaxMs,
      nowMs: now,
    });

    if (evaluation.valid && snapshot) {
      // Advance monotonic watermark cleanly so subsequent backwards clock shifts are detected
      if (now > snapshot.highestObservedWallMs) {
        await this.saveLeaseSnapshot({
          ...snapshot,
          highestObservedWallMs: now,
        });
      }
      return {
        screen: 'authorized',
        enforcementActive: true,
        authorized: true,
        offlineMode: true,
        inGracePeriod: evaluation.mode === 'offline_grace',
        message: contextNote || evaluation.message,
        serverCode: evaluation.reasonCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: snapshot.accountEmail || profile?.accountEmail || null,
        accountName: snapshot.accountName || profile?.accountName || null,
        hardwareBacked: identity.hardwareBacked,
        leaseExpiresAtMs: evaluation.leaseExpiresAtMs,
        graceExpiresAtMs: evaluation.graceExpiresAtMs,
        lastCheckedAtMs: now,
      };
    }

    if (snapshot?.explicitRevocationCode) {
      return {
        screen: this.mapDenialCodeToScreen(snapshot.explicitRevocationCode),
        enforcementActive: true,
        authorized: false,
        offlineMode: true,
        inGracePeriod: false,
        message:
          snapshot.explicitRevocationMessage ||
          'Access restricted by ID STUDIO owner policy.',
        serverCode: snapshot.explicitRevocationCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: snapshot.accountEmail || profile?.accountEmail || null,
        accountName: snapshot.accountName || profile?.accountName || null,
        hardwareBacked: identity.hardwareBacked,
        lastCheckedAtMs: now,
      };
    }

    if (
      evaluation.reasonCode === 'grace_expired' ||
      evaluation.reasonCode === 'clock_tampered'
    ) {
      return {
        screen: 'authorization_expired',
        enforcementActive: true,
        authorized: false,
        offlineMode: true,
        inGracePeriod: false,
        message: evaluation.message,
        serverCode: evaluation.reasonCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: snapshot?.accountEmail || profile?.accountEmail || null,
        accountName: snapshot?.accountName || profile?.accountName || null,
        hardwareBacked: identity.hardwareBacked,
        leaseExpiresAtMs: evaluation.leaseExpiresAtMs,
        graceExpiresAtMs: evaluation.graceExpiresAtMs,
        lastCheckedAtMs: now,
      };
    }

    if (profile?.lastServerCode === 'device_pending' || profile?.lastServerCode === 'account_pending') {
      return {
        screen: 'pending_approval',
        enforcementActive: true,
        authorized: false,
        offlineMode: true,
        inGracePeriod: false,
        message:
          profile.lastServerMessage ||
          'Awaiting owner approval in the ID STUDIO Owner Console.',
        serverCode: profile.lastServerCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: profile.accountEmail,
        accountName: profile.accountName,
        hardwareBacked: identity.hardwareBacked,
        lastCheckedAtMs: now,
      };
    }

    return {
      screen: profile?.registered ? 'connection_required' : 'google_signin',
      enforcementActive: true,
      authorized: false,
      offlineMode: true,
      inGracePeriod: false,
      message:
        contextNote ||
        (profile?.registered
          ? 'Internet connection required to verify device authorization.'
          : 'Sign in with your Google account to register this device.'),
      serverCode: evaluation.reasonCode,
      installationId: identity.installationId,
      platform: identity.platform,
      deviceLabel: identity.deviceLabel,
      accountEmail: profile?.accountEmail ?? null,
      accountName: profile?.accountName ?? null,
      hardwareBacked: identity.hardwareBacked,
      lastCheckedAtMs: now,
    };
  }

  private async runChallengeAndAuthorize(params: {
    identity: NativeDeviceIdentity;
    profile: StoredProfileState;
    challenge?: { challengeId: string; signingPayload: string };
    googleIdToken?: string | null;
    expectedEpoch?: number;
  }): Promise<CentralControlStatusSnapshot> {
    if (!this.nativeBridge) {
      throw new Error('Native Central Control bridge unavailable.');
    }

    let activeChallenge = params.challenge;
    if (!activeChallenge) {
      const chgRes = await this.apiJson<{
        challengeId?: string;
        signingPayload?: string;
        error?: string;
        message?: string;
      }>('/api/client/challenge', {
        method: 'POST',
        body: JSON.stringify({ installationId: params.identity.installationId }),
      });

      if (params.expectedEpoch !== undefined && params.expectedEpoch !== this.stateEpoch) {
        return this.evaluateLocalAccess();
      }

      if (chgRes.status === 404 || chgRes.data.error === 'device_not_registered') {
        await this.saveProfile({
          ...params.profile,
          registered: false,
          lastServerCode: 'device_not_registered',
          lastServerMessage: 'Device is not registered yet.',
        });
        return {
          screen: 'google_signin',
          enforcementActive: true,
          authorized: false,
          offlineMode: false,
          inGracePeriod: false,
          message: 'Sign in securely to continue.',
          serverCode: 'device_not_registered',
          installationId: params.identity.installationId,
          platform: params.identity.platform,
          deviceLabel: params.identity.deviceLabel,
          accountEmail: params.profile.accountEmail,
          accountName: params.profile.accountName,
          hardwareBacked: params.identity.hardwareBacked,
          lastCheckedAtMs: this.nowMs(),
        };
      }

      if (chgRes.status !== 200 || !chgRes.data.challengeId || !chgRes.data.signingPayload) {
        throw new Error(chgRes.data.message || chgRes.data.error || 'Failed to obtain auth challenge.');
      }
      activeChallenge = {
        challengeId: chgRes.data.challengeId,
        signingPayload: chgRes.data.signingPayload,
      };
    }

    const signature = await this.nativeBridge.signChallenge(activeChallenge.signingPayload);
    const authRes = await this.apiJson<{
      authorized?: boolean;
      code?: string;
      error?: string;
      message?: string;
      leaseAlg?: string;
      leaseToken?: string;
      leasePublicKeyJwk?: JsonWebKey | null;
      serverTime?: number;
    }>('/api/client/authorize', {
      method: 'POST',
      body: JSON.stringify({
        installationId: params.identity.installationId,
        challengeId: activeChallenge.challengeId,
        signature,
        ...(params.googleIdToken ? { googleIdToken: params.googleIdToken } : {}),
      }),
    });

    if (params.expectedEpoch !== undefined && params.expectedEpoch !== this.stateEpoch) {
      return this.evaluateLocalAccess();
    }

    const now = this.nowMs();

    if (authRes.status === 200 && authRes.data.authorized && authRes.data.leaseToken) {
      const verificationKey =
        this.config.pinnedLeasePublicKeyJwk ??
        (authRes.data.leasePublicKeyJwk
          ? sanitizePublicVerifyJwk(authRes.data.leasePublicKeyJwk)
          : this.discoveredLeasePublicKeyJwk);

      if (!verificationKey) {
        throw new Error(
          'Server issued a lease without a verifiable ECDSA P-256 public verification key.'
        );
      }

      const verifiedPayload = await verifyClientAsymmetricLeaseToken({
        token: authRes.data.leaseToken,
        publicKeyJwk: verificationKey,
        expectedInstallationId: params.identity.installationId,
      });

      if (params.expectedEpoch !== undefined && params.expectedEpoch !== this.stateEpoch) {
        return this.evaluateLocalAccess();
      }

      const serverTime =
        typeof authRes.data.serverTime === 'number' ? authRes.data.serverTime : now;
      const existingSnap = await this.loadLeaseSnapshot();
      const watermark = Math.max(
        now,
        serverTime,
        existingSnap?.highestObservedWallMs ?? 0
      );

      const newSnapshot: CachedAuthorizationSnapshot = {
        installationId: params.identity.installationId,
        accountEmail: params.profile.accountEmail,
        accountName: params.profile.accountName,
        leaseToken: authRes.data.leaseToken,
        leasePublicKeyJwk: verificationKey,
        lastVerifiedServerTimeMs: serverTime,
        highestObservedWallMs: watermark,
        explicitRevocationCode: null,
        explicitRevocationMessage: null,
      };
      await this.saveLeaseSnapshot(newSnapshot);
      await this.saveProfile({
        ...params.profile,
        registered: true,
        lastServerCode: 'authorized',
        lastServerMessage: 'Authorized',
      });

      const graceExpiresAtMs =
        verifiedPayload.issuedAt +
        Math.min(
          verifiedPayload.offlineGraceMaxSeconds * 1000,
          this.config.offlineGraceMaxMs
        );

      return {
        screen: 'authorized',
        enforcementActive: true,
        authorized: true,
        offlineMode: false,
        inGracePeriod: false,
        message: 'Authorized by ID STUDIO Owner Control.',
        serverCode: 'authorized',
        installationId: params.identity.installationId,
        platform: params.identity.platform,
        deviceLabel: params.identity.deviceLabel,
        accountEmail: params.profile.accountEmail,
        accountName: params.profile.accountName,
        hardwareBacked: params.identity.hardwareBacked,
        leaseExpiresAtMs: verifiedPayload.expiresAt,
        graceExpiresAtMs,
        lastCheckedAtMs: now,
      };
    }

    // Distinguish authoritative policy denials from transient/retryable challenge errors
    const serverCode = authRes.data.code || authRes.data.error || 'access_denied';
    if (
      authRes.status !== 403 &&
      !AUTHORITATIVE_DENIAL_CODES.has(serverCode) &&
      (serverCode === 'challenge_expired' || serverCode === 'challenge_already_used')
    ) {
      throw new NetworkUnavailableError('Authorization challenge expired; retry check when ready.');
    }

    const serverMsg =
      authRes.data.message ||
      (serverCode === 'device_pending'
        ? 'This device is awaiting approval from the ID STUDIO owner.'
        : serverCode === 'account_pending'
          ? 'Your Google account is awaiting approval from the ID STUDIO owner.'
          : serverCode === 'account_rejected'
            ? 'Your Google account request was rejected by the ID STUDIO owner.'
            : serverCode === 'account_revoked'
              ? 'Your Google account authorization was revoked by the ID STUDIO owner.'
              : serverCode === 'device_blocked'
                ? 'This device has been blocked by the ID STUDIO owner.'
                : serverCode === 'global_disabled'
                  ? 'ID STUDIO access has been disabled globally by the owner.'
                  : 'Authorization denied.');

    const isAuthoritativePolicyDenial =
      authRes.status === 403 || AUTHORITATIVE_DENIAL_CODES.has(serverCode);

    if (isAuthoritativePolicyDenial) {
      // Advance epoch so any concurrent stale response can never overwrite this restriction
      this.stateEpoch += 1;

      await this.saveProfile({
        ...params.profile,
        registered: true,
        lastServerCode: serverCode,
        lastServerMessage: serverMsg,
      });

      const existingSnap = await this.loadLeaseSnapshot();
      const isPending =
        serverCode === 'device_pending' ||
        serverCode === 'account_pending' ||
        serverCode === 'account_pre_approved';
      if (existingSnap) {
        await this.saveLeaseSnapshot({
          ...existingSnap,
          leaseToken: '',
          explicitRevocationCode: isPending ? null : serverCode,
          explicitRevocationMessage: isPending ? null : serverMsg,
        });
      } else if (!isPending) {
        await this.saveLeaseSnapshot({
          installationId: params.identity.installationId,
          accountEmail: params.profile.accountEmail,
          accountName: params.profile.accountName,
          leaseToken: '',
          leasePublicKeyJwk: this.config.pinnedLeasePublicKeyJwk ?? null,
          lastVerifiedServerTimeMs: now,
          highestObservedWallMs: now,
          explicitRevocationCode: serverCode,
          explicitRevocationMessage: serverMsg,
        });
      }
    }

    return {
      screen: this.mapDenialCodeToScreen(serverCode),
      enforcementActive: true,
      authorized: false,
      offlineMode: false,
      inGracePeriod: false,
      message: serverMsg,
      serverCode,
      installationId: params.identity.installationId,
      platform: params.identity.platform,
      deviceLabel: params.identity.deviceLabel,
      accountEmail: params.profile.accountEmail,
      accountName: params.profile.accountName,
      hardwareBacked: params.identity.hardwareBacked,
      lastCheckedAtMs: now,
    };
  }

  /**
   * Zero-network local verification used during app launch so returning authorized users
   * enter ID STUDIO immediately without waiting for Cloudflare roundtrips, while never
   * exposing protected data on missing, expired, clock-tampered, or revoked devices.
   */
  public async evaluateLocalAccess(): Promise<CentralControlStatusSnapshot> {
    const startedMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const recordLatency = (res: CentralControlStatusSnapshot): CentralControlStatusSnapshot => {
      const endedMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.performanceMetrics.lastLocalAuthMs = Math.max(0, endedMs - startedMs);
      return res;
    };

    if (!this.config.enforcementActive) {
      return recordLatency({
        screen: 'inactive',
        enforcementActive: false,
        authorized: true,
        offlineMode: false,
        inGracePeriod: false,
        message: 'Central Owner Control enforcement is inactive in this release configuration.',
      });
    }

    let identity: NativeDeviceIdentity;
    let profile: StoredProfileState | null;
    let snapshot: CachedAuthorizationSnapshot | null;
    try {
      const ctx = await this.readLocalAuthContext();
      identity = ctx.identity;
      profile = ctx.profile;
      snapshot = ctx.snapshot;
    } catch (err) {
      return recordLatency({
        screen: 'connection_required',
        enforcementActive: true,
        authorized: false,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: false,
        message:
          err instanceof Error
            ? err.message
            : 'Unable to initialize native device credentials.',
        serverCode: 'native_identity_error',
        platform: this.config.targetPlatform,
        lastCheckedAtMs: this.nowMs(),
      });
    }

    const now = this.nowMs();

    if (!this.config.workerBaseUrl) {
      return recordLatency({
        screen: 'connection_required',
        enforcementActive: true,
        authorized: false,
        offlineMode: true,
        inGracePeriod: false,
        message:
          'Central Control is enabled but VITE_OWNER_CONTROL_URL is not configured in this build.',
        serverCode: 'worker_url_missing',
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: profile?.accountEmail ?? null,
        accountName: profile?.accountName ?? null,
        hardwareBacked: identity.hardwareBacked,
        lastCheckedAtMs: now,
      });
    }

    // Strict owner control: known local revocation/block ALWAYS stays locked immediately
    if (snapshot?.explicitRevocationCode) {
      return recordLatency({
        screen: this.mapDenialCodeToScreen(snapshot.explicitRevocationCode),
        enforcementActive: true,
        authorized: false,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: false,
        message:
          snapshot.explicitRevocationMessage ||
          'Access restricted by ID STUDIO owner policy.',
        serverCode: snapshot.explicitRevocationCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: snapshot.accountEmail || profile?.accountEmail || null,
        accountName: snapshot.accountName || profile?.accountName || null,
        hardwareBacked: identity.hardwareBacked,
        lastCheckedAtMs: now,
      });
    }

    if (!profile?.registered) {
      return recordLatency({
        screen: 'google_signin',
        enforcementActive: true,
        authorized: false,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: false,
        message: 'Sign in securely to continue.',
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        hardwareBacked: identity.hardwareBacked,
        lastCheckedAtMs: now,
      });
    }

    const evaluation = await evaluateCachedAuthorizationState({
      snapshot,
      expectedInstallationId: identity.installationId,
      pinnedPublicKeyJwk: this.config.pinnedLeasePublicKeyJwk ?? this.discoveredLeasePublicKeyJwk,
      defaultOfflineGraceMaxMs: this.config.offlineGraceMaxMs,
      nowMs: now,
    });

    if (evaluation.valid && snapshot) {
      if (now > snapshot.highestObservedWallMs + 30_000) {
        await this.saveLeaseSnapshot({
          ...snapshot,
          highestObservedWallMs: now,
        });
      }
      return recordLatency({
        screen: 'authorized',
        enforcementActive: true,
        authorized: true,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: evaluation.mode === 'offline_grace',
        message:
          evaluation.mode === 'offline_grace'
            ? evaluation.message
            : 'Authorized via verified local lease.',
        serverCode: evaluation.reasonCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: snapshot.accountEmail || profile.accountEmail,
        accountName: snapshot.accountName || profile.accountName,
        hardwareBacked: identity.hardwareBacked,
        leaseExpiresAtMs: evaluation.leaseExpiresAtMs,
        graceExpiresAtMs: evaluation.graceExpiresAtMs,
        lastCheckedAtMs: now,
      });
    }

    if (evaluation.reasonCode === 'grace_expired' || evaluation.reasonCode === 'clock_tampered') {
      return recordLatency({
        screen: 'authorization_expired',
        enforcementActive: true,
        authorized: false,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: false,
        message: evaluation.message,
        serverCode: evaluation.reasonCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: snapshot?.accountEmail || profile.accountEmail,
        accountName: snapshot?.accountName || profile.accountName,
        hardwareBacked: identity.hardwareBacked,
        leaseExpiresAtMs: evaluation.leaseExpiresAtMs,
        graceExpiresAtMs: evaluation.graceExpiresAtMs,
        lastCheckedAtMs: now,
      });
    }

    if (
      profile.lastServerCode === 'device_pending' ||
      profile.lastServerCode === 'account_pending' ||
      profile.lastServerCode === 'account_pre_approved'
    ) {
      return recordLatency({
        screen: 'pending_approval',
        enforcementActive: true,
        authorized: false,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: false,
        message:
          profile.lastServerMessage ||
          'Awaiting approval from the ID STUDIO owner.',
        serverCode: profile.lastServerCode,
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: profile.accountEmail,
        accountName: profile.accountName,
        hardwareBacked: identity.hardwareBacked,
        lastCheckedAtMs: now,
      });
    }

    return recordLatency({
      screen: 'connection_required',
      enforcementActive: true,
      authorized: false,
      offlineMode: !this.isOnlineFn(),
      inGracePeriod: false,
      message: 'Connect to the internet to verify device authorization.',
      serverCode: evaluation.reasonCode,
      installationId: identity.installationId,
      platform: identity.platform,
      deviceLabel: identity.deviceLabel,
      accountEmail: profile.accountEmail,
      accountName: profile.accountName,
      hardwareBacked: identity.hardwareBacked,
      lastCheckedAtMs: now,
    });
  }

  public async evaluateAccess(options?: {
    forceOnlineRefresh?: boolean;
  }): Promise<CentralControlStatusSnapshot> {
    if (!this.config.enforcementActive) {
      return {
        screen: 'inactive',
        enforcementActive: false,
        authorized: true,
        offlineMode: false,
        inGracePeriod: false,
        message: 'Central Owner Control enforcement is inactive in this release configuration.',
      };
    }

    if (options?.forceOnlineRefresh && this.inFlightOnlineEvaluation) {
      return this.inFlightOnlineEvaluation;
    }

    let identity: NativeDeviceIdentity;
    let profile: StoredProfileState | null;
    let snapshot: CachedAuthorizationSnapshot | null;
    try {
      const ctx = await this.readLocalAuthContext();
      identity = ctx.identity;
      profile = ctx.profile;
      snapshot = ctx.snapshot;
    } catch (err) {
      return {
        screen: 'connection_required',
        enforcementActive: true,
        authorized: false,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: false,
        message:
          err instanceof Error
            ? err.message
            : 'Unable to initialize native device credentials.',
        serverCode: 'native_identity_error',
        platform: this.config.targetPlatform,
        lastCheckedAtMs: this.nowMs(),
      };
    }

    if (!this.config.workerBaseUrl) {
      return {
        screen: 'connection_required',
        enforcementActive: true,
        authorized: false,
        offlineMode: true,
        inGracePeriod: false,
        message:
          'Central Control is enabled but VITE_OWNER_CONTROL_URL is not configured in this build.',
        serverCode: 'worker_url_missing',
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        accountEmail: profile?.accountEmail ?? null,
        accountName: profile?.accountName ?? null,
        hardwareBacked: identity.hardwareBacked,
      };
    }

    if (!profile?.registered) {
      return {
        screen: 'google_signin',
        enforcementActive: true,
        authorized: false,
        offlineMode: !this.isOnlineFn(),
        inGracePeriod: false,
        message: 'Sign in securely to continue.',
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        hardwareBacked: identity.hardwareBacked,
      };
    }

    if (!this.isOnlineFn()) {
      return this.evaluateOfflineFallback(identity, profile, snapshot);
    }

    // Online check: always refresh if forceOnlineRefresh, revoked, >30m since last server check, or lease within 2h of expiry
    const now = this.nowMs();
    if (!options?.forceOnlineRefresh && snapshot && !snapshot.explicitRevocationCode) {
      const cachedCheck = await evaluateCachedAuthorizationState({
        snapshot,
        expectedInstallationId: identity.installationId,
        pinnedPublicKeyJwk: this.config.pinnedLeasePublicKeyJwk ?? this.discoveredLeasePublicKeyJwk,
        defaultOfflineGraceMaxMs: this.config.offlineGraceMaxMs,
        nowMs: now,
      });
      const recentlyVerifiedOnline =
        snapshot.lastVerifiedServerTimeMs > 0 &&
        now >= snapshot.lastVerifiedServerTimeMs &&
        now - snapshot.lastVerifiedServerTimeMs < ONLINE_REVALIDATE_INTERVAL_MS;
      if (
        recentlyVerifiedOnline &&
        cachedCheck.valid &&
        cachedCheck.mode === 'active_lease' &&
        cachedCheck.leaseExpiresAtMs &&
        cachedCheck.leaseExpiresAtMs - now > 2 * 60 * 60 * 1000
      ) {
        if (now > snapshot.highestObservedWallMs) {
          await this.saveLeaseSnapshot({
            ...snapshot,
            highestObservedWallMs: now,
          });
        }
        return {
          screen: 'authorized',
          enforcementActive: true,
          authorized: true,
          offlineMode: false,
          inGracePeriod: false,
          message: 'Authorized via active verified lease.',
          serverCode: 'authorized',
          installationId: identity.installationId,
          platform: identity.platform,
          deviceLabel: identity.deviceLabel,
          accountEmail: snapshot.accountEmail,
          accountName: snapshot.accountName,
          hardwareBacked: identity.hardwareBacked,
          leaseExpiresAtMs: cachedCheck.leaseExpiresAtMs,
          graceExpiresAtMs: cachedCheck.graceExpiresAtMs,
          lastCheckedAtMs: now,
        };
      }
    }

    if (this.inFlightOnlineEvaluation) {
      return this.inFlightOnlineEvaluation;
    }

    const requestEpoch = this.stateEpoch;
    const onlineStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.performanceMetrics.onlineRequestCount += 1;

    const task = (async (): Promise<CentralControlStatusSnapshot> => {
      try {
        await this.ensureRemotePublicConfig();
        return await this.runChallengeAndAuthorize({
          identity,
          profile,
          expectedEpoch: requestEpoch,
        });
      } catch (err) {
        if (requestEpoch !== this.stateEpoch) {
          return this.evaluateLocalAccess();
        }
        if (err instanceof NetworkUnavailableError) {
          return this.evaluateOfflineFallback(
            identity,
            profile,
            snapshot,
            snapshot
              ? 'Unable to reach Central Control server; using verified offline state.'
              : err.message || 'Unable to reach Central Control server.'
          );
        }
        return this.evaluateOfflineFallback(
          identity,
          profile,
          snapshot,
          err instanceof Error ? err.message : 'Authorization check failed.'
        );
      } finally {
        const onlineEndMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.performanceMetrics.lastBackgroundRefreshMs = Math.max(0, onlineEndMs - onlineStartMs);
        if (this.inFlightOnlineEvaluation === task) {
          this.inFlightOnlineEvaluation = null;
        }
      }
    })();

    this.inFlightOnlineEvaluation = task;
    return task;
  }

  public async signInWithGoogleAndRegister(): Promise<CentralControlStatusSnapshot> {
    console.info('[CentralControl] Authentication started');
    if (!this.config.enforcementActive) {
      return this.evaluateAccess();
    }
    if (!this.nativeBridge) {
      throw new Error('Native Central Control bridge unavailable.');
    }

    this.stateEpoch += 1;
    this.inFlightOnlineEvaluation = null;

    const identity = await this.ensureIdentity();
    console.info('[CentralControl] Device identity loaded:', identity.installationId);
    if (!this.isOnlineFn()) {
      return {
        screen: 'connection_required',
        enforcementActive: true,
        authorized: false,
        offlineMode: true,
        inGracePeriod: false,
        message: 'Internet connectivity is required to sign in.',
        installationId: identity.installationId,
        platform: identity.platform,
        deviceLabel: identity.deviceLabel,
        hardwareBacked: identity.hardwareBacked,
      };
    }

    let androidServerClientId = this.config.androidServerClientId;
    let windowsDesktopClientId = this.config.windowsDesktopClientId;

    const targetClientId =
      this.config.targetPlatform === 'android' ? androidServerClientId : windowsDesktopClientId;

    // Only block on /api/client/config if the target platform's OAuth client ID was not baked into the build.
    if (!targetClientId) {
      await this.ensureRemotePublicConfig();
      androidServerClientId =
        androidServerClientId || this.discoveredClientIds.android || '';
      windowsDesktopClientId =
        windowsDesktopClientId || this.discoveredClientIds.windows || '';
    }

    const googleAuth = await this.nativeBridge.signInWithGoogle({
      androidServerClientId,
      windowsDesktopClientId,
      workerBaseUrl: this.config.workerBaseUrl,
    });

    const signInEpoch = ++this.stateEpoch;

    let regRes: {
      status: number;
      data: {
        installationId?: string;
        status?: string;
        accountStatus?: string;
        globalAppEnabled?: boolean;
        challenge?: { challengeId: string; signingPayload: string };
        leasePublicKeyJwk?: JsonWebKey | null;
        error?: string;
        message?: string;
      };
    };
    try {
      console.info('[CentralControl] Registration request sent for installationId:', identity.installationId);
      regRes = await this.apiJson('/api/client/register', {
        method: 'POST',
        body: JSON.stringify({
          installationId: identity.installationId,
          platform: identity.platform,
          deviceLabel: identity.deviceLabel,
          osVersion: identity.osVersion,
          appVersion: identity.appVersion,
          publicKeyJwk: identity.publicKeyJwk,
          googleIdToken: googleAuth.idToken,
        }),
      });
      console.info('[CentralControl] Backend response received, status:', regRes.status);
    } catch (err) {
      console.error('[CentralControl] Registration request failed:', err);
      if (err instanceof NetworkUnavailableError) {
        throw new Error(
          `Google Sign-In succeeded, but ID STUDIO could not reach the authorization server. Check your internet connection and retry. (${err.message})`
        );
      }
      throw err;
    }

    if (regRes.status !== 200 || !regRes.data.challenge) {
      console.warn('[CentralControl] Registration rejected by server:', regRes.data);
      throw new Error(regRes.data.message || regRes.data.error || 'Device registration failed.');
    }

    console.info('[CentralControl] Registration accepted, status:', regRes.data.status);

    if (regRes.data.leasePublicKeyJwk && !this.config.pinnedLeasePublicKeyJwk) {
      this.discoveredLeasePublicKeyJwk = sanitizePublicVerifyJwk(regRes.data.leasePublicKeyJwk);
    }

    const profile: StoredProfileState = {
      registered: true,
      accountEmail: googleAuth.email,
      accountName: googleAuth.displayName || googleAuth.email,
    };
    await this.saveProfile(profile);

    const authResult = await this.runChallengeAndAuthorize({
      identity,
      profile,
      challenge: regRes.data.challenge,
      googleIdToken: googleAuth.idToken,
      expectedEpoch: signInEpoch,
    });
    console.info('[CentralControl] Authentication succeeded');
    return authResult;
  }

  public async switchGoogleAccount(): Promise<CentralControlStatusSnapshot> {
    this.stateEpoch += 1;
    this.inFlightOnlineEvaluation = null;
    if (this.nativeBridge) {
      await Promise.all([
        this.nativeBridge.clearEncryptedState(VAULT_PROFILE_KEY),
        this.nativeBridge.clearEncryptedState(VAULT_LEASE_KEY),
      ]);
    }
    return this.evaluateLocalAccess();
  }
}
