import type { AdminOverviewPayload, ApprovalPolicyState, OwnerPublicConfig } from './types';

const API_BASE = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_OWNER_CONTROL_API_BASE ?? '').replace(/\/+$/, '');

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function buildUrl(path: string): string {
  return `${API_BASE}${path}`;
}

async function parseResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
    const message =
      typeof data.message === 'string'
        ? data.message
        : `Request failed with status ${res.status} (${code}).`;
    throw new ApiRequestError(code, message, res.status);
  }

  return data as unknown as T;
}

export async function fetchOwnerConfig(): Promise<OwnerPublicConfig> {
  const res = await fetch(buildUrl('/api/admin/config'), {
    method: 'GET',
    credentials: 'include',
  });
  return parseResponse<OwnerPublicConfig>(res);
}

export async function signInWithGoogleCredential(credential: string): Promise<{
  authenticated: boolean;
  ownerSubPinned: boolean;
}> {
  const res = await fetch(buildUrl('/api/admin/session'), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }),
  });
  return parseResponse(res);
}

export async function fetchAdminOverview(): Promise<AdminOverviewPayload> {
  const res = await fetch(buildUrl('/api/admin/overview'), {
    method: 'GET',
    credentials: 'include',
  });
  return parseResponse<AdminOverviewPayload>(res);
}

export async function signOutOwner(csrfToken: string): Promise<void> {
  const res = await fetch(buildUrl('/api/admin/logout'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({}),
  });
  await parseResponse(res);
}

export async function updateGlobalControl(params: {
  csrfToken: string;
  enabled: boolean;
  reason: string;
  confirmationText?: string;
  confirm?: boolean;
  reauthCredential?: string;
}): Promise<void> {
  const res = await fetch(buildUrl('/api/admin/global'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': params.csrfToken,
    },
    body: JSON.stringify({
      enabled: params.enabled,
      reason: params.reason,
      confirmationText: params.confirmationText,
      confirm: params.confirm,
      reauthCredential: params.reauthCredential,
    }),
  });
  await parseResponse(res);
}

export async function fetchApprovalPolicy(): Promise<{
  ok: boolean;
  approvalPolicy: ApprovalPolicyState;
}> {
  const res = await fetch(buildUrl('/api/admin/approval-policy'), {
    method: 'GET',
    credentials: 'include',
  });
  return parseResponse(res);
}

export async function updateApprovalPolicy(params: {
  csrfToken: string;
  autoApproveAccounts?: boolean;
  autoApproveDevices?: boolean;
  reason?: string;
}): Promise<{ ok: boolean; approvalPolicy: ApprovalPolicyState }> {
  const res = await fetch(buildUrl('/api/admin/approval-policy'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': params.csrfToken,
    },
    body: JSON.stringify({
      autoApproveAccounts: params.autoApproveAccounts,
      autoApproveDevices: params.autoApproveDevices,
      reason: params.reason,
    }),
  });
  return parseResponse(res);
}

export async function performDeviceAction(params: {
  csrfToken: string;
  installationId: string;
  action: 'approve' | 'reject' | 'block' | 'restore' | 'reset';
  reason: string;
}): Promise<void> {
  const res = await fetch(buildUrl('/api/admin/device/action'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': params.csrfToken,
    },
    body: JSON.stringify({
      installationId: params.installationId,
      action: params.action,
      reason: params.reason,
    }),
  });
  await parseResponse(res);
}

export async function preApproveAccount(params: {
  csrfToken: string;
  email: string;
  reason?: string;
}): Promise<void> {
  const res = await fetch(buildUrl('/api/admin/account/preapprove'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': params.csrfToken,
    },
    body: JSON.stringify({
      email: params.email,
      reason: params.reason,
    }),
  });
  await parseResponse(res);
}

export async function performAccountAction(params: {
  csrfToken: string;
  googleSub?: string | null;
  accountId?: string;
  email?: string;
  action: 'approve' | 'reject' | 'revoke' | 'restore' | 'reset';
  reason: string;
}): Promise<void> {
  const res = await fetch(buildUrl('/api/admin/account/action'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': params.csrfToken,
    },
    body: JSON.stringify({
      googleSub: params.googleSub,
      accountId: params.accountId,
      email: params.email,
      action: params.action,
      reason: params.reason,
    }),
  });
  await parseResponse(res);
}
