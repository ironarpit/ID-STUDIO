import React from 'react';
import {
  Ban,
  Clock,
  LockKeyhole,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import type { CentralControlStatusSnapshot } from '../../utils/centralControlClient';

interface CentralControlGateProps {
  snapshot: CentralControlStatusSnapshot;
  busy: boolean;
  actionError: string | null;
  onGoogleSignIn: () => void;
  onRetryCheck: () => void;
  onSwitchAccount: () => void;
}

function maskInstallationId(id?: string): string {
  if (!id) return 'Unassigned';
  if (id.length <= 16) return id;
  return `${id.slice(0, 10)}…${id.slice(-6)}`;
}

export const CentralControlGate: React.FC<CentralControlGateProps> = ({
  snapshot,
  busy,
  actionError,
  onGoogleSignIn,
  onRetryCheck,
  onSwitchAccount,
}) => {
  const screenConfig = (() => {
    switch (snapshot.screen) {
      case 'google_signin':
        return {
          title: 'Sign In to Authorize This Device',
          subtitle:
            snapshot.platform === 'android'
              ? 'Sign in with Google via Android Credential Manager to register this device.'
              : 'Sign in in your browser with Google to authorize this Windows installation.',
          icon: <LockKeyhole className="h-6 w-6 text-indigo-600 dark:text-indigo-400" />,
          tone: 'indigo',
        };
      case 'pending_approval':
        return {
          title: 'Pending Owner Approval',
          subtitle:
            'This installation is registered and awaiting approval in the ID STUDIO Owner Console.',
          icon: <Clock className="h-6 w-6 text-amber-600 dark:text-amber-400" />,
          tone: 'amber',
        };
      case 'device_blocked':
        return {
          title: 'Device Access Blocked',
          subtitle:
            'This installation has been blocked by the ID STUDIO owner. Re-enablement requires owner action.',
          icon: <Ban className="h-6 w-6 text-rose-600 dark:text-rose-400" />,
          tone: 'rose',
        };
      case 'connection_required':
        return {
          title: 'Internet Connection Required',
          subtitle:
            'Connect to the internet to complete device authorization verification with Cloudflare.',
          icon: <WifiOff className="h-6 w-6 text-amber-600 dark:text-amber-400" />,
          tone: 'amber',
        };
      case 'authorization_expired':
        return {
          title: 'Offline Authorization Expired',
          subtitle:
            'The offline authorization window has elapsed or requires clock revalidation. Reconnect to renew access.',
          icon: <Clock className="h-6 w-6 text-rose-600 dark:text-rose-400" />,
          tone: 'rose',
        };
      case 'access_denied':
      default:
        return {
          title: 'Access Denied',
          subtitle: 'ID STUDIO authorization was declined by the current owner policy.',
          icon: <ShieldAlert className="h-6 w-6 text-rose-600 dark:text-rose-400" />,
          tone: 'rose',
        };
    }
  })();

  return (
    <div className="min-h-screen flex flex-col justify-between bg-slate-50 dark:bg-[#0b0f19] text-slate-900 dark:text-slate-100 px-4 py-8">
      <div className="max-w-md w-full mx-auto my-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131927] p-6 sm:p-7 shadow-sm space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="h-11 w-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 flex items-center justify-center shrink-0">
            {screenConfig.icon}
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              ID STUDIO Central Control
            </p>
            <h1 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
              {screenConfig.title}
            </h1>
          </div>
        </div>

        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          {snapshot.message || screenConfig.subtitle}
        </p>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3.5 text-xs space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Platform</span>
            <span className="font-semibold uppercase text-slate-800 dark:text-slate-200">
              {snapshot.platform || 'native'}
            </span>
          </div>
          {snapshot.deviceLabel && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Device</span>
              <span className="font-medium text-slate-800 dark:text-slate-200 truncate max-w-[210px]">
                {snapshot.deviceLabel}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Installation ID</span>
            <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
              {maskInstallationId(snapshot.installationId)}
            </span>
          </div>
          {snapshot.accountEmail && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Google Account</span>
              <span className="font-medium text-slate-800 dark:text-slate-200 truncate max-w-[210px]">
                {snapshot.accountEmail}
              </span>
            </div>
          )}
        </div>

        {actionError && (
          <div
            role="alert"
            className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-800 dark:text-rose-200"
          >
            {actionError}
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          {snapshot.screen === 'google_signin' ? (
            <button
              type="button"
              disabled={busy}
              onClick={onGoogleSignIn}
              className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <LockKeyhole className="h-4 w-4" />
              {busy
                ? 'Completing Google Sign-In…'
                : snapshot.platform === 'android'
                  ? 'Continue with Google'
                  : 'Sign In via Browser with Google'}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onRetryCheck}
              className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
              {busy ? 'Checking Authorization…' : 'Check Authorization Status'}
            </button>
          )}

          {snapshot.screen !== 'google_signin' && (
            <button
              type="button"
              disabled={busy}
              onClick={onSwitchAccount}
              className="w-full py-2 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              Switch Google Account
            </button>
          )}
        </div>

        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Offline Data Protected: Stock reports, barcode masters, audit history, and local backups in{' '}
            <code className="font-mono">BSMIQOfflineOnlyDB_v1</code> are never cleared or altered by authorization checks.
          </span>
        </div>
      </div>
    </div>
  );
};
