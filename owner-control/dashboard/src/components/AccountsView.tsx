import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import type { AccountRecord, AccountStatus, DeviceRecord } from '../types';
import {
  AccountStatusLabel,
  DeviceStatusLabel,
  formatTimestamp,
  PlatformLabel,
} from './StatusIndicator';

type AccountActionType = 'approve' | 'revoke' | 'restore';

export function AccountsView({
  accounts,
  devices,
  busy,
  onAction,
}: {
  accounts: AccountRecord[];
  devices: DeviceRecord[];
  busy: boolean;
  onAction: (params: {
    googleSub: string;
    action: AccountActionType;
    reason: string;
  }) => Promise<void>;
}) {
  const [statusFilter, setStatusFilter] = useState<'all' | AccountStatus>('all');
  const [search, setSearch] = useState('');
  const [expandedSub, setExpandedSub] = useState<string | null>(null);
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
        a.googleSub.toLowerCase().includes(q)
      );
    });
  }, [accounts, statusFilter, search]);

  const openConfirm = (account: AccountRecord, action: AccountActionType) => {
    const defaults: Record<AccountActionType, string> = {
      approve: 'Approved Google account for ID STUDIO authorization',
      revoke: 'Revoked Google account authorization',
      restore: 'Restored Google account authorization',
    };
    setReasonInput(defaults[action]);
    setPendingModal({ account, action });
  };

  const handleSubmit = async () => {
    if (!pendingModal) return;
    await onAction({
      googleSub: pendingModal.account.googleSub,
      action: pendingModal.action,
      reason: reasonInput.trim() || `Account ${pendingModal.action} by owner`,
    });
    setPendingModal(null);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <select
          aria-label="Filter by account status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | AccountStatus)}
          className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
        >
          <option value="all">All Account Statuses</option>
          <option value="pending">Pending Approval</option>
          <option value="approved">Approved</option>
          <option value="revoked">Revoked</option>
        </select>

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

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No Google accounts match the current filters.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {filtered.map((account) => {
              const linked = devicesBySub.get(account.googleSub) ?? [];
              const expanded = expandedSub === account.googleSub;
              return (
                <div key={account.googleSub} className="p-4">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="font-medium text-sm text-slate-900 dark:text-white">
                          {account.email}
                        </span>
                        <AccountStatusLabel status={account.status} />
                      </div>
                      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 flex-wrap">
                        <span>{account.displayName}</span>
                        <span>·</span>
                        <span className="font-mono text-[11px]">sub: {account.googleSub}</span>
                        <span>·</span>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSub(expanded ? null : account.googleSub)
                          }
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
                        {account.statusReason} · Updated{' '}
                        <span className="font-mono tabular-nums">
                          {formatTimestamp(account.updatedAt)}
                        </span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {account.status === 'pending' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openConfirm(account, 'approve')}
                          className="px-3 py-1.5 rounded-md text-xs font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Approve Account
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
                      {account.status === 'revoked' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => openConfirm(account, 'restore')}
                          className="px-3 py-1.5 rounded-md text-xs font-medium border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50"
                        >
                          Restore Account
                        </button>
                      )}
                    </div>
                  </div>

                  {expanded && (
                    <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                      {linked.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          No installations currently linked to this Google subject.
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
              {pendingModal.action} Google Account
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Account: <strong className="text-slate-900 dark:text-white">{pendingModal.account.email}</strong>.
              Revoking an account immediately prevents new lease authorizations on all linked
              installations without erasing local app databases.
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
                  pendingModal.action === 'revoke'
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
