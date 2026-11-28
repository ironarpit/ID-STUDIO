import { FormEvent, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Search, UserPlus } from 'lucide-react';
import type { AccountRecord, AccountStatus, DeviceRecord } from '../types';
import {
  AccountStatusLabel,
  ApprovalMethodLabel,
  DeviceStatusLabel,
  formatTimestamp,
  PlatformLabel,
} from './StatusIndicator';

type AccountActionType = 'approve' | 'reject' | 'revoke' | 'restore' | 'reset';

export function AccountsView({
  accounts,
  devices,
  busy,
  onAction,
  onPreApprove,
}: {
  accounts: AccountRecord[];
  devices: DeviceRecord[];
  busy: boolean;
  onAction: (params: {
    googleSub?: string | null;
    accountId?: string;
    email?: string;
    action: AccountActionType;
    reason: string;
  }) => Promise<void>;
  onPreApprove: (params: { email: string; reason?: string }) => Promise<void>;
}) {
  const [statusFilter, setStatusFilter] = useState<'all' | AccountStatus>('all');
  const [search, setSearch] = useState('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [preApproveOpen, setPreApproveOpen] = useState(false);
  const [preApproveEmail, setPreApproveEmail] = useState('');
  const [preApproveReason, setPreApproveReason] = useState('');
  const [preApproveError, setPreApproveError] = useState<string | null>(null);
  const [pendingModal, setPendingModal] = useState<{
    account: AccountRecord;
    action: AccountActionType;
  } | null>(null);
  const [reasonInput, setReasonInput] = useState('');

  const devicesBySub = useMemo(() => {
    const map = new Map<string, DeviceRecord[]>();
    for (const dev of devices) {
      if (!dev.linkedAccountSub) continue;
      const list = map.get(dev.linkedAccountSub) ?? [];
      list.push(dev);
      map.set(dev.linkedAccountSub, list);
    }
    return map;
  }, [devices]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (!q) return true;
      return (
        a.email.toLowerCase().includes(q) ||
        a.displayName.toLowerCase().includes(q) ||
        (a.googleSub ?? '').toLowerCase().includes(q)
      );
    });
  }, [accounts, statusFilter, search]);

  const openConfirm = (account: AccountRecord, action: AccountActionType) => {
    const defaults: Record<AccountActionType, string> = {
      approve: 'Approved Google account for ID STUDIO authorization',
      reject: 'Rejected Google account authorization request',
      revoke: 'Revoked Google account authorization across linked devices',
      restore: account.googleSub
        ? 'Restored Google account authorization'
        : 'Restored Google account pre-approval',
      reset: 'Reset Google account approval to pending via Owner Console',
    };
    setReasonInput(defaults[action]);
    setPendingModal({ account, action });
  };

  const handleSubmit = async () => {
    if (!pendingModal) return;
    await onAction({
      googleSub: pendingModal.account.googleSub,
      accountId: pendingModal.account.accountId,
      email: pendingModal.account.email,
      action: pendingModal.action,
      reason: reasonInput.trim() || `Account ${pendingModal.action} by owner`,
    });
    setPendingModal(null);
  };

  const handlePreApproveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = preApproveEmail.trim().toLowerCase();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setPreApproveError('Enter a valid Google email address.');
      return;
    }
    setPreApproveError(null);
    try {
      await onPreApprove({
        email: cleaned,
        reason: preApproveReason.trim() || undefined,
      });
      setPreApproveEmail('');
      setPreApproveReason('');
      setPreApproveOpen(false);
    } catch (err) {
      setPreApproveError(
        err instanceof Error ? err.message : 'Unable to pre-approve Google email.'
      );
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by account status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | AccountStatus)}
              className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
            >
              <option value="all">All Account Statuses</option>
              <option value="pending">Pending Approval</option>
              <option value="pre_approved">Pre-Approved</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="revoked">Revoked</option>
            </select>

            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPreApproveError(null);
                setPreApproveOpen((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              Pre-Approve User
            </button>
          </div>

          <div className="relative">
            <Search
              className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search email, name, or Google sub…"
              className="w-full sm:w-72 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400"
            />
          </div>
        </div>

        {preApproveOpen && (
          <form
            onSubmit={(e) => void handlePreApproveSubmit(e)}
            className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3"
          >
            <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Pre-authorize a Google email address before the user first signs in.{' '}
              <strong className="text-slate-900 dark:text-white">
                Every new Android or Windows device still requires separate device approval
              </strong>{' '}
              before ID STUDIO unlocks.
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="preapprove-email"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Google Email Address
                </label>
                <input
                  id="preapprove-email"
                  type="email"
                  required
                  value={preApproveEmail}
                  onChange={(e) => setPreApproveEmail(e.target.value)}
                  placeholder="user@company.com"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
                />
              </div>
              <div>
                <label
                  htmlFor="preapprove-reason"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Audit Note (Optional)
                </label>
                <input
                  id="preapprove-reason"
                  type="text"
                  maxLength={240}
                  value={preApproveReason}
                  onChange={(e) => setPreApproveReason(e.target.value)}
                  placeholder="e.g., Floor manager onboarding"
                  className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder:text-slate-400"
                />
              </div>
            </div>
            {preApproveError && (
              <p className="text-xs text-rose-600 dark:text-rose-400">{preApproveError}</p>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPreApproveOpen(false)}
                className="px-3 py-1.5 rounded-md text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-3 py-1.5 rounded-md text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {busy ? 'Saving…' : 'Confirm Pre-Approval'}
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No Google accounts match the current filters.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {filtered.map((account) => {
              const rowKey = account.googleSub ?? `pre:${account.email}`;
              const linked = account.googleSub ? devicesBySub.get(account.googleSub) ?? [] : [];
              const expanded = expandedKey === rowKey;
              const accountPlatforms = Array.from(
                new Set([
                  ...linked.map((d) => d.platform),
                  ...(account.lastPlatform ? [account.lastPlatform] : []),
                ])
              );
              return (
                <div key={account.accountId || rowKey} className="p-4">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="font-medium text-sm text-slate-900 dark:text-white">
                          {account.email}
                        </span>
                        <AccountStatusLabel status={account.status} />
                        {(account.status === 'approved' || account.status === 'pre_approved') && (
                          <ApprovalMethodLabel method={account.approvalMethod} />
                        )}
                        {accountPlatforms.map((plat) => (
                          <span key={plat} className="inline-flex">
                            <PlatformLabel platform={plat} />
                          </span>
                        ))}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 flex-wrap">
                        <span>{account.displayName}</span>
                        <span>·</span>
                        <span className="font-mono text-[11px]">
                          {account.googleSub ? `sub: ${account.googleSub}` : 'Awaiting first Google sign-in'}
                        </span>
                        <span>·</span>
                        <button
                          type="button"
                          onClick={() => setExpandedKey(expanded ? null : rowKey)}
                          className="inline-flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          {linked.length} associated installation{linked.length === 1 ? '' : 's'}
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {account.statusReason} · First seen{' '}
                        <span className="font-mono tabular-nums">
                          {formatTimestamp(account.firstSeenAt ?? account.createdAt)}
                        </span>{' '}
                        · Last seen{' '}
                        <span className="font-mono tabular-nums">
                          {formatTimestamp(account.lastSeenAt)}
                        </span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap shrink-0">
                      {(account.status === 'pending' ||
                        (account.status === 'rejected' && Boolean(account.googleSub))) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openConfirm(account, 'approve')}
                          className="px-3 py-1.5 rounded-md text-xs font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Approve Account
                        </button>
                      )}
                      {(account.status === 'pending' ||
                        account.status === 'pre_approved' ||
                        account.status === 'approved') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openConfirm(account, 'reject')}
                          className="px-3 py-1.5 rounded-md text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      )}
                      {account.status !== 'revoked' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openConfirm(account, 'revoke')}
                          className="px-3 py-1.5 rounded-md text-xs font-medium bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          Revoke
                        </button>
                      )}
                      {(account.status === 'revoked' ||
                        (account.status === 'rejected' && !account.googleSub)) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openConfirm(account, 'restore')}
                          className="px-3 py-1.5 rounded-md text-xs font-medium border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50"
                        >
                          {account.googleSub ? 'Restore Account' : 'Restore Pre-Approval'}
                        </button>
                      )}
                      {account.status !== 'pending' && Boolean(account.googleSub) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openConfirm(account, 'reset')}
                          className="px-3 py-1.5 rounded-md text-xs font-medium border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-50"
                        >
                          Reset Approval
                        </button>
                      )}
                    </div>
                  </div>

                  {expanded && (
                    <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      {linked.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {account.googleSub
                            ? 'No installations currently linked to this Google subject.'
                            : 'This pre-approved account has not signed in from any device yet.'}
                        </p>
                      ) : (
                        linked.map((dev) => (
                          <div
                            key={dev.installationId}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 px-3 py-2 text-xs"
                          >
                            <div className="flex items-center gap-2 flex-wrap">
                              <PlatformLabel platform={dev.platform} />
                              <span className="font-medium text-slate-900 dark:text-slate-100">
                                {dev.deviceLabel}
                              </span>
                              <span className="font-mono text-[11px] text-slate-400">
                                {dev.installationId}
                              </span>
                            </div>
                            <DeviceStatusLabel status={dev.status} />
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {pendingModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 shadow-xl space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white capitalize">
              {pendingModal.action === 'reset'
                ? 'Reset Account Approval'
                : `${pendingModal.action} Google Account`}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Account: <strong className="text-slate-900 dark:text-white">{pendingModal.account.email}</strong>.{' '}
              {pendingModal.action === 'reset'
                ? 'Resetting approval moves this Google account back to Pending Approval and clears active leases on linked installations until explicitly re-approved.'
                : 'Revoking or rejecting an account immediately blocks new lease authorizations across all linked installations without erasing local app databases.'}
            </p>
            <div>
              <label
                htmlFor="account-action-reason"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Audit Reason
              </label>
              <input
                id="account-action-reason"
                type="text"
                value={reasonInput}
                onChange={(e) => setReasonInput(e.target.value)}
                maxLength={240}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingModal(null)}
                className="px-3.5 py-2 rounded-md text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSubmit()}
                className={`px-3.5 py-2 rounded-md text-xs font-medium text-white disabled:opacity-50 ${
                  pendingModal.action === 'revoke' || pendingModal.action === 'reject'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-indigo-600 hover:bg-indigo-700'
                }`}
              >
                {busy ? 'Applying…' : `Confirm ${pendingModal.action}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
