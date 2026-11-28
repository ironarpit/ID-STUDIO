import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Globe,
  Monitor,
  Smartphone,
  XCircle,
} from 'lucide-react';
import type { AccountStatus, AuditOutcome, DeviceStatus, PlatformType } from '../types';

export function formatTimestamp(value: string | number | null | undefined): string {
  if (!value) return 'Never';
  const date = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return 'Invalid date';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function DeviceStatusLabel({ status }: { status: DeviceStatus }) {
  if (status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Approved
      </span>
    );
  }
  if (status === 'pending') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-amber-700 dark:text-amber-400">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Pending
      </span>
    );
  }
  if (status === 'blocked') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-rose-700 dark:text-rose-400">
        <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Blocked
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-600 dark:text-slate-400">
      <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Rejected
    </span>
  );
}

export function AccountStatusLabel({ status }: { status: AccountStatus }) {
  if (status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Approved
      </span>
    );
  }
  if (status === 'pre_approved') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-indigo-700 dark:text-indigo-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Pre-Approved
      </span>
    );
  }
  if (status === 'pending') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-amber-700 dark:text-amber-400">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Pending
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-600 dark:text-slate-400">
        <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Rejected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold tracking-wide text-rose-700 dark:text-rose-400">
      <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Revoked
    </span>
  );
}

export function AuditOutcomeLabel({ outcome }: { outcome: AuditOutcome }) {
  if (outcome === 'allowed') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Allowed
      </span>
    );
  }
  if (outcome === 'denied') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 dark:text-rose-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Denied
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      Error
    </span>
  );
}

export function PlatformLabel({ platform }: { platform: PlatformType }) {
  if (platform === 'android') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
        <Smartphone className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
        Android APK
      </span>
    );
  }
  if (platform === 'windows') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
        <Monitor className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
        Windows EXE
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
      <Globe className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
      Web / PWA
    </span>
  );
}
