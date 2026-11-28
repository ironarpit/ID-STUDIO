export type PlatformType = 'android' | 'windows' | 'web';
export type DeviceStatus = 'pending' | 'approved' | 'rejected' | 'blocked';
export type AccountStatus = 'pending' | 'pre_approved' | 'approved' | 'rejected' | 'revoked';
export type AuditOutcome = 'allowed' | 'denied' | 'error';

export interface OwnerPublicConfig {
  googleClientConfigured: boolean;
  googleClientId: string | null;
  ownerSubPinned: boolean;
  ownerEmailConfigured: boolean;
  freshAuthMaxAgeSeconds: number;
  leaseTtlSeconds: number;
  offlineGraceMaxSeconds: number;
}

export interface GlobalControlState {
  appEnabled: boolean;
  updatedAt: string;
  updatedBySub: string;
  updatedByEmail: string;
  reason: string;
}

export interface AdminSessionSummary {
  ownerSub: string;
  ownerEmail: string;
  ownerName: string;
  ownerPicture: string | null;
  csrfToken: string;
  createdAt: number;
  freshAuthAt: number;
  freshAuthExpiresAt: number;
  expiresAt: number;
}

export interface DeviceRecord {
  installationId: string;
  platform: PlatformType;
  deviceLabel: string;
  osVersion: string;
  appVersion: string;
  status: DeviceStatus;
  linkedAccountSub: string | null;
  accountEmail: string | null;
  registeredAt: string;
  updatedAt: string;
  lastSeenAt: string | null;
  lastChallengeAt: string | null;
  leaseExpiresAt: string | null;
  statusReason: string;
}

export interface AccountRecord {
  accountId: string;
  googleSub: string | null;
  email: string;
  displayName: string;
  status: AccountStatus;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string | null;
  statusReason: string;
  preApprovedAt?: string | null;
  preApprovedByEmail?: string | null;
}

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

export interface OverviewStats {
  totalDevices: number;
  approvedDevices: number;
  pendingDevices: number;
  blockedDevices: number;
  rejectedDevices: number;
  totalAccounts: number;
  approvedAccounts: number;
  preApprovedAccounts?: number;
  pendingAccounts: number;
  rejectedAccounts?: number;
  revokedAccounts: number;
  byPlatform: {
    android: number;
    windows: number;
    web: number;
  };
}

export interface AdminOverviewPayload {
  authenticated: boolean;
  config: OwnerPublicConfig;
  globalControl: GlobalControlState;
  stats: OverviewStats;
  devices: DeviceRecord[];
  accounts: AccountRecord[];
  auditLogs: AuditEventRecord[];
  session: AdminSessionSummary;
  serverTime: number;
}
