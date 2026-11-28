import type { AssetFetcher, DurableObjectNamespace } from './env';

export type PlatformType = 'android' | 'windows' | 'web';
export type DeviceStatus = 'pending' | 'approved' | 'rejected' | 'blocked';
export type AccountStatus = 'pending' | 'pre_approved' | 'approved' | 'rejected' | 'revoked';
export type ApprovalMethod = 'automatic' | 'owner' | 'pre_approved';

export interface GlobalControlState {
  appEnabled: boolean;
  updatedAt: string;
  updatedBySub: string;
  updatedByEmail: string;
  reason: string;
}

export interface ApprovalPolicyState {
  autoApproveAccounts: boolean;
  autoApproveDevices: boolean;
  updatedAt: string;
  updatedBySub: string;
  updatedByEmail: string;
  reason: string;
}

export interface AccountRecord {
  accountId: string;
  googleSub: string | null;
  email: string;
  displayName: string;
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
  firstSeenAt?: string | null;
  lastSeenAt: string | null;
  lastPlatform?: PlatformType | null;
  approvalMethod?: ApprovalMethod | null;
  statusReason: string;
  preApprovedAt?: string | null;
  preApprovedByEmail?: string | null;
}

export interface DeviceRecord {
  installationId: string;
  platform: PlatformType;
  deviceLabel: string;
  osVersion: string;
  appVersion: string;
  publicKeyJwk: JsonWebKey;
  status: DeviceStatus;
  linkedAccountSub: string | null;
  accountEmail: string | null;
  registeredAt: string;
  updatedAt: string;
  firstSeenAt?: string | null;
  lastSeenAt: string | null;
  lastChallengeAt: string | null;
  leaseExpiresAt: string | null;
  approvalMethod?: Exclude<ApprovalMethod, 'pre_approved'> | null;
  statusReason: string;
}

export interface ChallengeRecord {
  challengeId: string;
  installationId: string;
  nonce: string;
  signingPayload: string;
  issuedAt: number;
  expiresAt: number;
  used: boolean;
}

export interface AdminSessionRecord {
  sessionHash: string;
  ownerSub: string;
  ownerEmail: string;
  ownerName: string;
  ownerPicture: string | null;
  csrfToken: string;
  createdAt: number;
  freshAuthAt: number;
  expiresAt: number;
  revoked: boolean;
  userAgentHash: string;
}

export type AuditOutcome = 'allowed' | 'denied' | 'error';

export interface AuditEventRecord {
  id: string;
  timestamp: string;
  actorType: 'owner' | 'client' | 'system';
  actorSub: string;
  actorEmail: string;
  action: string;
  targetType: 'session' | 'global' | 'device' | 'account' | 'client' | 'rate_limit';
  targetId: string;
  detail: string;
  outcome: AuditOutcome;
  ipHash: string;
}

export interface VerifiedGoogleClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
  aud: string;
  iss: string;
  iat: number;
  exp: number;
}

export interface SignedLeasePayload {
  version: 1;
  installationId: string;
  platform: PlatformType;
  accountSub: string;
  issuedAt: number;
  expiresAt: number;
  offlineGraceMaxSeconds: number;
  appEnabled: boolean;
}

export interface WorkerEnv {
  OWNER_CONTROL_DO: DurableObjectNamespace;
  ASSETS?: AssetFetcher;
  APP_ENV?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_ANDROID_CLIENT_ID?: string;
  GOOGLE_DESKTOP_CLIENT_ID?: string;
  GOOGLE_DESKTOP_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_IDS?: string;
  OWNER_GOOGLE_SUB?: string;
  OWNER_GOOGLE_EMAIL?: string;
  SESSION_SECRET?: string;
  LEASE_SIGNING_SECRET?: string;
  LEASE_SIGNING_PRIVATE_JWK?: string;
  LEASE_SIGNING_PUBLIC_JWK?: string;
  ALLOWED_DASHBOARD_ORIGINS?: string;
  SESSION_TTL_SECONDS?: string;
  FRESH_AUTH_MAX_AGE_SECONDS?: string;
  LEASE_TTL_SECONDS?: string;
  OFFLINE_GRACE_MAX_SECONDS?: string;
  CHALLENGE_TTL_SECONDS?: string;
}

export interface GoogleJwksProvider {
  fetchJwks: () => Promise<JsonWebKey[]>;
}

export type OAuthCodeExchangeFetcher = (params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret?: string;
}) => Promise<{ idToken: string }>;

export interface WorkerRuntimeOverrides {
  jwksProvider?: GoogleJwksProvider;
  oauthCodeExchangeFetcher?: OAuthCodeExchangeFetcher;
  nowMs?: () => number;
}
