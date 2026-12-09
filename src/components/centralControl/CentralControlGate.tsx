import React from 'react';
import { Ban, Clock, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react';
import type { CentralControlStatusSnapshot } from '../../utils/centralControlClient';

interface CentralControlGateProps {
  snapshot: CentralControlStatusSnapshot;
  busy: boolean;
  actionError: string | null;
  onGoogleSignIn: () => void;
  onRetryCheck: () => void;
  onSwitchAccount: () => void;
}

const GoogleMark: React.FC = () => (
  <svg
    className="h-4 w-4 shrink-0"
    viewBox="0 0 24 24"
    aria-hidden="true"
  >
    <path
      fill="#4285F4"
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
    />
    <path
      fill="#34A853"
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
    />
    <path
      fill="#FBBC05"
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
    />
    <path
      fill="#EA4335"
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
    />
  </svg>
);

export const CentralControlGate: React.FC<CentralControlGateProps> = ({
  snapshot,
  busy,
  actionError,
  onGoogleSignIn,
  onRetryCheck,
  onSwitchAccount,
}) => {
  if (snapshot.screen === 'google_signin') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F1F3F5] dark:bg-[#0B0F19] text-[#171D2A] dark:text-[#F8FAFC] px-4 py-8">
        <div className="max-w-sm w-full rounded-2xl border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#171D2A] p-7 sm:p-8 shadow-sm text-center space-y-6">
          <div className="space-y-1.5">
            <p className="text-xs font-semibold tracking-[0.2em] uppercase text-[#64748B] dark:text-[#CBD5E1]">
              ID STUDIO
            </p>
            <h1 className="text-xl font-bold tracking-tight text-[#171D2A] dark:text-[#F8FAFC]">
              Welcome to ID STUDIO
            </h1>
          </div>

          {actionError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-left text-rose-800 dark:text-rose-200"
            >
              {actionError}
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              disabled={busy}
              onClick={onGoogleSignIn}
              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl border border-[#E2E8F0] dark:border-[#334155] bg-white hover:bg-[#F1F3F5] dark:bg-[#131927] dark:hover:bg-slate-800 text-[#171D2A] dark:text-[#F8FAFC] text-sm font-semibold flex items-center justify-center gap-2.5 transition-colors disabled:opacity-50 cursor-pointer"
            >
              <GoogleMark />
              <span>{busy ? 'Signing in…' : 'Continue with Google'}</span>
            </button>

            <p className="text-xs text-[#64748B] dark:text-[#CBD5E1]">
              Sign in securely to continue.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const screenConfig = (() => {
    switch (snapshot.screen) {
      case 'pending_approval':
        return {
          title: 'Pending Approval',
          subtitle: 'Your access request is awaiting approval from the owner.',
          primaryLabel: busy ? 'Checking…' : 'Check Status',
          icon: <Clock className="h-5 w-5 text-amber-600 dark:text-amber-400" />,
        };
      case 'device_blocked':
      case 'access_denied':
        return {
          title: 'Access Restricted',
          subtitle: 'Access to ID STUDIO is currently restricted by the owner.',
          primaryLabel: busy ? 'Checking…' : 'Retry',
          icon:
            snapshot.screen === 'device_blocked' ? (
              <Ban className="h-5 w-5 text-rose-600 dark:text-rose-400" />
            ) : (
              <ShieldAlert className="h-5 w-5 text-rose-600 dark:text-rose-400" />
            ),
        };
      case 'authorization_expired':
        return {
          title: 'Session Expired',
          subtitle: 'Your offline access window has expired. Connect to the internet to continue.',
          primaryLabel: busy ? 'Checking…' : 'Retry',
          icon: <Clock className="h-5 w-5 text-rose-600 dark:text-rose-400" />,
        };
      case 'connection_required':
      default:
        return {
          title: 'Connection Required',
          subtitle: 'Connect to the internet to continue.',
          primaryLabel: busy ? 'Retrying…' : 'Retry',
          icon: <WifiOff className="h-5 w-5 text-amber-600 dark:text-amber-400" />,
        };
    }
  })();

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#F1F3F5] dark:bg-[#0B0F19] text-[#171D2A] dark:text-[#F8FAFC] px-4 py-8">
      <div className="max-w-sm w-full rounded-2xl border border-[#E2E8F0] dark:border-[#334155] bg-white dark:bg-[#171D2A] p-7 sm:p-8 shadow-sm space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="h-10 w-10 rounded-xl border border-[#E2E8F0] dark:border-[#334155] bg-[#F1F3F5] dark:bg-[#131927] flex items-center justify-center shrink-0">
            {screenConfig.icon}
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#64748B] dark:text-[#CBD5E1]">
              ID STUDIO
            </p>
            <h1 className="text-lg font-bold text-[#171D2A] dark:text-[#F8FAFC] mt-0.5">
              {screenConfig.title}
            </h1>
          </div>
        </div>

        <div className="space-y-1.5">
          <p className="text-xs leading-relaxed text-[#64748B] dark:text-[#CBD5E1]">
            {snapshot.message || screenConfig.subtitle}
          </p>
          {snapshot.accountEmail && (
            <p className="text-xs text-[#64748B] dark:text-[#CBD5E1] truncate">
              {snapshot.accountEmail}
            </p>
          )}
        </div>

        {actionError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200"
          >
            {actionError}
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onRetryCheck}
            className="w-full min-h-[44px] py-2.5 px-4 rounded-xl id-btn-primary text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            <span>{screenConfig.primaryLabel}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={onSwitchAccount}
            className="w-full min-h-[44px] py-2 px-4 rounded-xl border border-[#E2E8F0] dark:border-[#334155] text-xs font-medium text-[#171D2A] dark:text-[#CBD5E1] hover:bg-[#F1F3F5] dark:hover:bg-slate-800 transition-colors disabled:opacity-50 cursor-pointer"
          >
            Switch Google Account
          </button>
        </div>
      </div>
    </div>
  );
};
