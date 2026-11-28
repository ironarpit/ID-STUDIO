import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { DeviceRecord, DeviceStatus, PlatformType } from '../types';
import {
  ApprovalMethodLabel,
  DeviceStatusLabel,
  formatTimestamp,
  PlatformLabel,
} from './StatusIndicator';

type DeviceActionType = 'approve' | 'reject' | 'block' | 'restore' | 'reset';

export function DevicesView({
  devices,
  busy,
  onAction,
}: {
  devices: DeviceRecord[];
  busy: boolean;
  onAction: (params: {
    installationId: string;
    action: DeviceActionType;
    reason: string;
  }) => Promise<void>;
}) {
  const [platformFilter, setPlatformFilter] = useState<'all' | PlatformType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | DeviceStatus>('all');
  const [search, setSearch] = useState('');
  const [pendingModal, setPendingModal] = useState<{
    device: DeviceRecord;
    action: DeviceActionType;
  } | null>(null);
  const [reasonInput, setReasonInput] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return devices.filter((d) => {
      if (platformFilter !== 'all' && d.platform !== platformFilter) return false;
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (!q) return true;
      return (
        d.deviceLabel.toLowerCase().includes(q) ||
        d.installationId.toLowerCase().includes(q) ||
        (d.accountEmail ?? '').toLowerCase().includes(q) ||
        d.appVersion.toLowerCase().includes(q)
      );
    });
  }, [devices, platformFilter, statusFilter, search]);

  const openConfirm = (device: DeviceRecord, action: DeviceActionType) => {
    const defaults: Record<DeviceActionType, string> = {
      approve: 'Approved by ID STUDIO owner',
      reject: 'Rejected unrecognized device registration',
      block: 'Blocked access via Owner Console',
      restore: 'Restored access via Owner Console',
      reset: 'Reset device approval to pending via Owner Console',
    };
    setReasonInput(defaults[action]);
    setPendingModal({ device, action });
  };

  const handleSubmitModal = async () => {
    if (!pendingModal) return;
    await onAction({
      installationId: pendingModal.device.installationId,
      action: pendingModal.action,
      reason: reasonInput.trim() || `Device ${pendingModal.action} by owner`,
    });
    setPendingModal(null);
  };

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Platform filter">
          {(['all', 'android', 'windows', 'web'] as const).map((plat) => (
            <button
              key={plat}
              type="button"
              onClick={() => setPlatformFilter(plat)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                platformFilter === plat
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {plat === 'all'
                ? 'All Platforms'
                : plat === 'android'
                  ? 'Android APK'
                  : plat === 'windows'
                    ? 'Windows EXE'
                    : 'Web / PWA'}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <select
            aria-label="Filter by device status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | DeviceStatus)}
            className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
          >
            <option value="all">All Statuses</option>
            <option value="pending">Pending Approval</option>
            <option value="approved">Approved</option>
            <option value="blocked">Blocked</option>
            <option value="rejected">Rejected</option>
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
              placeholder="Search device, ID, email…"
              className="w-full sm:w-64 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400"
            />
          </div>
        </div>
      </div>

      {/* Devices Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No registered installations match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Installation & Platform</th>
                  <th className="py-3 px-4">Linked Google Account</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Last Connection</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {filtered.map((device) => (
                  <tr
                    key={device.installationId}
                    className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30"
                  >
                    <td className="py-3.5 px-4 align-top">
                      <div className="font-medium text-slate-900 dark:text-white">
                        {device.deviceLabel}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-slate-500 dark:text-slate-400 flex-wrap">
                        <PlatformLabel platform={device.platform} />
                        <span>·</span>
                        <span>v{device.appVersion}</span>
                        <span>·</span>
                        <span>{device.osVersion}</span>
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-400 dark:text-slate-500">
                        {device.installationId}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      {device.accountEmail ? (
                        <div>
                          <div className="font-medium text-slate-800 dark:text-slate-200">
                            {device.accountEmail}
                          </div>
                          {device.linkedAccountSub && (
                            <div className="font-mono text-[11px] text-slate-400 mt-0.5">
                              sub: {device.linkedAccountSub}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">Unlinked / Anonymous</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      <div className="flex items-center gap-2 flex-wrap">
                        <DeviceStatusLabel status={device.status} />
                        {device.status === 'approved' && (
                          <ApprovalMethodLabel method={device.approvalMethod} />
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 max-w-[220px]">
                        {device.statusReason}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 align-top font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300 space-y-1">
                      <div>Last seen: {formatTimestamp(device.lastSeenAt)}</div>
                      <div className="text-slate-400">
                        First seen: {formatTimestamp(device.firstSeenAt ?? device.registeredAt)}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 align-top text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        {(device.status === 'pending' || device.status === 'rejected') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openConfirm(device, 'approve')}
                            className="px-2.5 py-1 rounded-md text-xs font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            Approve
                          </button>
                        )}
                        {device.status === 'pending' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openConfirm(device, 'reject')}
                            className="px-2.5 py-1 rounded-md text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                          >
                            Reject
                          </button>
                        )}
                        {(device.status === 'approved' || device.status === 'pending') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openConfirm(device, 'block')}
                            className="px-2.5 py-1 rounded-md text-xs font-medium bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
                          >
                            Block
                          </button>
                        )}
                        {(device.status === 'blocked' || device.status === 'rejected') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openConfirm(device, 'restore')}
                            className="px-2.5 py-1 rounded-md text-xs font-medium border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50"
                          >
                            Restore
                          </button>
                        )}
                        {device.status !== 'pending' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => openConfirm(device, 'reset')}
                            className="px-2.5 py-1 rounded-md text-xs font-medium border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-50"
                          >
                            Reset Approval
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Confirmation Dialog */}
      {pendingModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 shadow-xl space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white capitalize">
              {pendingModal.action === 'reset' ? 'Reset Device Approval' : `${pendingModal.action} Installation`}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Target: <strong className="text-slate-900 dark:text-white">{pendingModal.device.deviceLabel}</strong>{' '}
              (<span className="font-mono">{pendingModal.device.installationId}</span>).{' '}
              {pendingModal.action === 'reset'
                ? 'Resetting approval moves this installation back to Pending Approval, clears active server leases, and requires explicit owner approval before future leases are issued.'
                : 'Blocking or rejecting an installation prevents future authorization tokens without ever deleting local device backups or IndexedDB records.'}
            </p>
            <div>
              <label
                htmlFor="device-action-reason"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Audit Reason
              </label>
              <input
                id="device-action-reason"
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
                onClick={() => void handleSubmitModal()}
                className={`px-3.5 py-2 rounded-md text-xs font-medium text-white disabled:opacity-50 ${
                  pendingModal.action === 'block' || pendingModal.action === 'reject'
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
