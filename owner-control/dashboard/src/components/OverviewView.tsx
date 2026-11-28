import {
  Activity,
  Ban,
  CheckCircle2,
  Clock,
  Globe,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import type { AdminOverviewPayload } from '../types';
import { AuditOutcomeLabel, formatTimestamp } from './StatusIndicator';

export function OverviewView({
  data,
  onNavigate,
}: {
  data: AdminOverviewPayload;
  onNavigate: (tab: 'overview' | 'devices' | 'accounts' | 'global' | 'audit') => void;
}) {
  const { globalControl, approvalPolicy, stats, auditLogs, config } = data;
  const totalPlatformCount =
    stats.byPlatform.android + stats.byPlatform.windows + stats.byPlatform.web;

  const pct = (value: number) =>
    totalPlatformCount > 0 ? Math.round((value / totalPlatformCount) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/25 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
          <div className="text-xs leading-relaxed">
            <p className="font-semibold text-slate-900 dark:text-white">
              Owner Control Plane Active — Policy & Enrollment Ready
            </p>
            <p className="text-slate-600 dark:text-slate-300 mt-0.5">
              Existing ID STUDIO Android, Windows, and Web installations and local{' '}
              <code className="font-mono">BSMIQOfflineOnlyDB_v1</code> data remain untouched.
            </p>
          </div>
        </div>
        {!config.ownerSubPinned && (
          <span className="text-xs font-semibold text-amber-700 dark:text-amber-300 shrink-0">
            Action recommended: Pin OWNER_GOOGLE_SUB ({data.session.ownerSub})
          </span>
        )}
      </div>

      {/* Primary KPI Grid */}
      <section aria-label="Control Plane Metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('global')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Global Application Policy</span>
            {globalControl.appEnabled ? (
              <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <p
            className={`mt-2 font-display text-2xl font-bold ${
              globalControl.appEnabled
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {globalControl.appEnabled ? 'Enabled' : 'Disabled Globally'}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 truncate">
            Auto Accounts: {approvalPolicy?.autoApproveAccounts ? 'ON' : 'OFF'} · Auto Devices:{' '}
            {approvalPolicy?.autoApproveDevices ? 'ON' : 'OFF'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('devices')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Registered Installations</span>
            <Smartphone className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {stats.totalDevices}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {stats.approvedDevices} approved · {stats.pendingDevices} pending · {stats.blockedDevices} blocked
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('devices')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Pending Device Approvals</span>
            <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-400">
            {stats.pendingDevices}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            {approvalPolicy?.autoApproveDevices
              ? 'New verified devices auto-approve'
              : 'New devices require explicit owner approval'}
          </p>
        </button>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Approved Devices</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {stats.approvedDevices}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {stats.autoApprovedDevices ?? 0} automatic ·{' '}
            {Math.max(0, stats.approvedDevices - (stats.autoApprovedDevices ?? 0))} owner-approved
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Blocked / Rejected Devices</span>
            <Ban className="h-4 w-4 text-rose-600 dark:text-rose-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {stats.blockedDevices + stats.rejectedDevices}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {stats.blockedDevices} blocked · {stats.rejectedDevices} rejected
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('accounts')}
          className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
        >
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Google Accounts</span>
            <Users className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {stats.totalAccounts}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {stats.approvedAccounts} approved · {stats.preApprovedAccounts ?? 0} pre-approved ·{' '}
            {stats.pendingAccounts} pending · {stats.rejectedAccounts ?? 0} rejected ·{' '}
            {stats.revokedAccounts} revoked
          </p>
        </button>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Platform Breakdown */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Platform Coverage
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Installations segmented by client target
          </p>

          <div className="mt-5 space-y-4">
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                  <Smartphone className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  Android APK
                </span>
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {stats.byPlatform.android} ({pct(stats.byPlatform.android)}%)
                </span>
              </div>
              <div className="h-2 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-600"
                  style={{ width: `${pct(stats.byPlatform.android)}%` }}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                  <Monitor className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  Windows Electron EXE
                </span>
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {stats.byPlatform.windows} ({pct(stats.byPlatform.windows)}%)
                </span>
              </div>
              <div className="h-2 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-600"
                  style={{ width: `${pct(stats.byPlatform.windows)}%` }}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                  <Globe className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  Web / PWA
                </span>
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {stats.byPlatform.web} ({pct(stats.byPlatform.web)}%)
                </span>
              </div>
              <div className="h-2 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-amber-500"
                  style={{ width: `${pct(stats.byPlatform.web)}%` }}
                />
              </div>
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1">
            <p>
              Recommended lease TTL:{' '}
              <span className="font-mono text-slate-700 dark:text-slate-300">
                {Math.round(config.leaseTtlSeconds / 3600)}h
              </span>
            </p>
            <p>
              Recommended max offline grace:{' '}
              <span className="font-mono text-slate-700 dark:text-slate-300">
                {Math.round(config.offlineGraceMaxSeconds / 3600)}h
              </span>
            </p>
          </div>
        </section>

        {/* Recent Security Events */}
        <section className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Recent Security Events
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              View full audit log →
            </button>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-8 text-center">
              No security events recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {auditLogs.slice(0, 7).map((evt) => (
                <div
                  key={evt.id}
                  className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <AuditOutcomeLabel outcome={evt.outcome} />
                      <span className="font-mono font-medium text-slate-900 dark:text-slate-100">
                        {evt.action}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-600 dark:text-slate-300 truncate">
                        {evt.actorEmail}
                      </span>
                    </div>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {evt.detail}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                    {formatTimestamp(evt.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
