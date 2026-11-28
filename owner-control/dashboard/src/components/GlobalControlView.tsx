import { useEffect, useState } from 'react';
import { Lock, ShieldAlert, ShieldCheck, Unlock } from 'lucide-react';
import type { AdminOverviewPayload } from '../types';
import { GoogleIdentityButton } from './GoogleSignInGate';
import { formatTimestamp } from './StatusIndicator';

export function GlobalControlView({
  data,
  busy,
  onUpdateGlobal,
  onUpdateApprovalPolicy,
}: {
  data: AdminOverviewPayload;
  busy: boolean;
  onUpdateGlobal: (params: {
    enabled: boolean;
    reason: string;
    confirmationText?: string;
    confirm?: boolean;
    reauthCredential?: string;
  }) => Promise<void>;
  onUpdateApprovalPolicy: (params: {
    autoApproveAccounts: boolean;
    autoApproveDevices: boolean;
    reason?: string;
  }) => Promise<void>;
}) {
  const { globalControl, approvalPolicy, session, config } = data;
  const [confirmMode, setConfirmMode] = useState<'enable' | 'disable' | null>(null);
  const [confirmationPhrase, setConfirmationPhrase] = useState('');
  const [reason, setReason] = useState('');
  const [reauthToken, setReauthToken] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [localError, setLocalError] = useState<string | null>(null);

  const [autoAccountsDraft, setAutoAccountsDraft] = useState<boolean>(
    Boolean(approvalPolicy?.autoApproveAccounts)
  );
  const [autoDevicesDraft, setAutoDevicesDraft] = useState<boolean>(
    Boolean(approvalPolicy?.autoApproveDevices)
  );
  const [policyReason, setPolicyReason] = useState('');

  useEffect(() => {
    setAutoAccountsDraft(Boolean(approvalPolicy?.autoApproveAccounts));
    setAutoDevicesDraft(Boolean(approvalPolicy?.autoApproveDevices));
  }, [approvalPolicy?.autoApproveAccounts, approvalPolicy?.autoApproveDevices]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  const freshAuthRemainingSec = Math.max(
    0,
    Math.floor((session.freshAuthExpiresAt - nowMs) / 1000)
  );
  const needsFreshReauth = freshAuthRemainingSec === 0 && !reauthToken;

  const envClientId =
    ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  const resolvedClientId = config.googleClientId || envClientId;

  const startWorkflow = (mode: 'enable' | 'disable') => {
    setLocalError(null);
    setConfirmationPhrase('');
    setReauthToken(null);
    setReason(
      mode === 'disable'
        ? 'Emergency global access pause triggered by owner'
        : 'Authorized global access restored by owner'
    );
    setConfirmMode(mode);
  };

  const handleConfirmSubmit = async () => {
    setLocalError(null);
    if (confirmMode === 'disable') {
      if (confirmationPhrase.trim().toUpperCase() !== 'DISABLE ID STUDIO') {
        setLocalError('Please type "DISABLE ID STUDIO" exactly to confirm global disablement.');
        return;
      }
      if (needsFreshReauth) {
        setLocalError(
          'Your 5-minute fresh authentication window has expired. Please re-authenticate with Google below before disabling globally.'
        );
        return;
      }
      await onUpdateGlobal({
        enabled: false,
        reason: reason.trim() || 'Global access disabled by owner',
        confirmationText: confirmationPhrase.trim(),
        ...(reauthToken ? { reauthCredential: reauthToken } : {}),
      });
      setConfirmMode(null);
      setReauthToken(null);
      return;
    }

    if (confirmMode === 'enable') {
      await onUpdateGlobal({
        enabled: true,
        reason: reason.trim() || 'Global access enabled by owner',
        confirm: true,
      });
      setConfirmMode(null);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Current Global State Card */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            {globalControl.appEnabled ? (
              <div className="h-11 w-11 rounded-lg bg-emerald-600/10 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <ShieldCheck className="h-6 w-6" />
              </div>
            ) : (
              <div className="h-11 w-11 rounded-lg bg-rose-600/10 text-rose-700 dark:text-rose-400 flex items-center justify-center shrink-0">
                <ShieldAlert className="h-6 w-6" />
              </div>
            )}
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Global ID STUDIO Authorization Policy
              </p>
              <h2
                className={`mt-1 font-display text-xl font-bold ${
                  globalControl.appEnabled
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {globalControl.appEnabled
                  ? 'Enabled — Authorized Devices May Obtain Leases'
                  : 'Disabled Globally — Authorizations Denied'}
              </h2>
              <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
                Reason: {globalControl.reason}
              </p>
              <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Last changed: {formatTimestamp(globalControl.updatedAt)} by {globalControl.updatedByEmail}
              </p>
            </div>
          </div>

          <div className="shrink-0">
            {globalControl.appEnabled ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => startWorkflow('disable')}
                className="inline-flex items-center gap-2 rounded-md bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <Lock className="h-3.5 w-3.5" />
                Disable Access Globally
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => startWorkflow('enable')}
                className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Unlock className="h-3.5 w-3.5" />
                Enable Access Globally
              </button>
            )}
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-600 dark:text-slate-300">
          <div>
            <span className="font-medium text-slate-900 dark:text-white">Fresh Auth Window:</span>{' '}
            {freshAuthRemainingSec > 0 ? (
              <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {Math.floor(freshAuthRemainingSec / 60)}m {freshAuthRemainingSec % 60}s remaining
              </span>
            ) : (
              <span className="font-medium text-amber-700 dark:text-amber-400">
                Expired — re-authentication required before global disable
              </span>
            )}
          </div>
          <div>
            <span className="font-medium text-slate-900 dark:text-white">Offline Grace Behavior:</span>{' '}
            Already-offline devices cannot receive remote revocations until their short-lived lease expires.
          </div>
        </div>
      </div>

      {/* Explicit Confirmation Workflow Panel */}
      {confirmMode && (
        <div className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111827] p-6 space-y-4">
          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            {confirmMode === 'disable'
              ? 'Confirm Global Disablement'
              : 'Confirm Global Re-Activation'}
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {confirmMode === 'disable'
              ? 'Disabling global access causes /api/client/authorize to reject all lease requests across Android, Windows, and Web once Phase 2 client enforcement is enabled. Local user databases, IndexedDB stores, and backups on devices are never deleted.'
              : 'Enabling global access allows approved devices linked to approved Google accounts to obtain signed short-lived leases again.'}
          </p>

          <div>
            <label
              htmlFor="global-reason-input"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Audit Reason
            </label>
            <input
              id="global-reason-input"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={240}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
            />
          </div>

          {confirmMode === 'disable' && (
            <>
              <div>
                <label
                  htmlFor="disable-confirm-phrase"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Type <code className="font-mono font-semibold">DISABLE ID STUDIO</code> to confirm
                </label>
                <input
                  id="disable-confirm-phrase"
                  type="text"
                  value={confirmationPhrase}
                  onChange={(e) => setConfirmationPhrase(e.target.value)}
                  placeholder="DISABLE ID STUDIO"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs text-slate-900 dark:text-white"
                />
              </div>

              {needsFreshReauth && resolvedClientId && (
                <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 space-y-2.5">
                  <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                    Fresh Google Re-Authentication Required
                  </p>
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    Your recent sign-in is older than 5 minutes. Complete Google verification below to
                    authorize global disablement:
                  </p>
                  <GoogleIdentityButton
                    clientId={resolvedClientId}
                    text="continue_with"
                    onCredential={(token) => {
                      setReauthToken(token);
                      setLocalError(null);
                    }}
                    onError={(msg) => setLocalError(msg)}
                  />
                </div>
              )}

              {reauthToken && (
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  Fresh Google verification captured. Ready to submit global disablement.
                </p>
              )}
            </>
          )}

          {localError && (
            <div
              role="alert"
              className="rounded-md border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs text-rose-800 dark:text-rose-200"
            >
              {localError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmMode(null)}
              className="px-3.5 py-2 rounded-md text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmSubmit()}
              className={`px-4 py-2 rounded-md text-xs font-semibold text-white disabled:opacity-50 ${
                confirmMode === 'disable'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {busy
                ? 'Updating Policy…'
                : confirmMode === 'disable'
                  ? 'Execute Global Disable'
                  : 'Confirm Global Enable'}
            </button>
          </div>
        </div>
      )}

      {/* Automatic Approval Policies Card */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Enrollment Automation Policy
            </p>
            <h2 className="mt-1 font-display text-lg font-bold text-slate-900 dark:text-white">
              Automatic Approval Policies
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Allow new Android APK and Windows Electron EXE users to sign in with Google and receive
              immediate authorization without waiting for manual review. Changes apply to future
              registrations only; explicit owner blocks, rejections, or account revocations always
              override automatic approval.
            </p>
          </div>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800 border-y border-slate-200 dark:border-slate-800">
          {/* Switch 1: Auto-Approve New Google Accounts */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-slate-900 dark:text-white">
                Auto-Approve New Google Accounts
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                When ON, verified new Google sign-ins create an approved account automatically. Rejected
                or revoked accounts are never auto-approved.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoAccountsDraft}
              aria-label="Auto-Approve New Google Accounts"
              disabled={busy}
              onClick={() => setAutoAccountsDraft((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50 ${
                autoAccountsDraft ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
              }`}
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  autoAccountsDraft ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {/* Switch 2: Auto-Approve New Devices */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-slate-900 dark:text-white">
                Auto-Approve New Devices
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                When ON, new Android and Windows installations signed in with a non-restricted Google
                account are approved automatically. Previously blocked or rejected devices stay blocked.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoDevicesDraft}
              aria-label="Auto-Approve New Devices"
              disabled={busy}
              onClick={() => setAutoDevicesDraft((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50 ${
                autoDevicesDraft ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-700'
              }`}
            >
              <span
                aria-hidden="true"
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
                  autoDevicesDraft ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div className="sm:col-span-2">
            <label
              htmlFor="approval-policy-reason"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Policy Change Audit Note (Optional)
            </label>
            <input
              id="approval-policy-reason"
              type="text"
              maxLength={240}
              value={policyReason}
              onChange={(e) => setPolicyReason(e.target.value)}
              placeholder="e.g., Enable self-service onboarding for new store staff"
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
            />
          </div>
          <div className="flex sm:justify-end">
            <button
              type="button"
              disabled={
                busy ||
                (autoAccountsDraft === Boolean(approvalPolicy?.autoApproveAccounts) &&
                  autoDevicesDraft === Boolean(approvalPolicy?.autoApproveDevices))
              }
              onClick={() =>
                void onUpdateApprovalPolicy({
                  autoApproveAccounts: autoAccountsDraft,
                  autoApproveDevices: autoDevicesDraft,
                  reason:
                    policyReason.trim() ||
                    `Auto-Approve Accounts=${autoAccountsDraft ? 'ON' : 'OFF'}, Devices=${autoDevicesDraft ? 'ON' : 'OFF'}`,
                }).then(() => setPolicyReason(''))
              }
              className="w-full sm:w-auto px-4 py-2 rounded-md text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {busy ? 'Saving Policy…' : 'Save Approval Policy'}
            </button>
          </div>
        </div>

        {approvalPolicy?.updatedAt && (
          <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Active policy: Accounts {approvalPolicy.autoApproveAccounts ? 'AUTO' : 'MANUAL'} · Devices{' '}
            {approvalPolicy.autoApproveDevices ? 'AUTO' : 'MANUAL'} · Updated{' '}
            {formatTimestamp(approvalPolicy.updatedAt)} by {approvalPolicy.updatedByEmail}
          </p>
        )}
      </section>

      {/* Safety Guarantees */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-5 text-xs text-slate-600 dark:text-slate-300 space-y-2">
        <p className="font-semibold text-slate-900 dark:text-white">
          Local Offline Data Safety Guarantee
        </p>
        <p>
          Global disablement and device blocking only deny authorization tokens in the control plane.
          Neither Phase 1 nor Phase 2 ever wipes, resets, or alters <code className="font-mono">BSMIQOfflineOnlyDB_v1</code>,
          user stock reports, barcode mappings, or offline backups.
        </p>
      </div>
    </div>
  );
}
