import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Play,
  Copy,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Clock,
} from 'lucide-react';
import {
  CampaignRecipientStatus,
  CustomerRecord,
  WhatsAppCampaignRecord,
} from '../../types';
import {
  computeCampaignSummaryMetrics,
  deleteWhatsAppCampaign,
  duplicateWhatsAppCampaign,
  resumeWhatsAppCampaign,
} from '../../utils/whatsappCampaigns';
import { formatDateTimeReadable } from './CustomerDetailModal';

interface CampaignDetailViewProps {
  campaign: WhatsAppCampaignRecord;
  customers: CustomerRecord[];
  isDarkMode?: boolean;
  onBack: () => void;
  onOpenRunner: (campaign: WhatsAppCampaignRecord) => void;
  onDuplicated: (campaign: WhatsAppCampaignRecord) => void;
  onDeleted: () => void;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

type DetailFilter = 'all' | CampaignRecipientStatus;

function statusDisplayLabel(status: CampaignRecipientStatus): string {
  if (status === 'sent') return 'Confirmed Sent';
  if (status === 'opened') return 'WhatsApp Opened';
  if (status === 'skipped') return 'Skipped';
  if (status === 'failed') return 'Failed / Blocked';
  return 'Pending';
}

function statusTextColor(status: CampaignRecipientStatus): string {
  if (status === 'sent') return 'text-emerald-600 dark:text-emerald-400';
  if (status === 'opened') return 'text-indigo-600 dark:text-indigo-400';
  if (status === 'skipped') return 'text-amber-600 dark:text-amber-400';
  if (status === 'failed') return 'text-rose-600 dark:text-rose-400';
  return 'text-slate-600 dark:text-slate-300';
}

export const CampaignDetailView: React.FC<CampaignDetailViewProps> = ({
  campaign,
  customers,
  isDarkMode = false,
  onBack,
  onOpenRunner,
  onDuplicated,
  onDeleted,
  showToast,
}) => {
  const [filterStatus, setFilterStatus] = useState<DetailFilter>('all');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isWorking, setIsWorking] = useState(false);

  const metrics = useMemo(() => computeCampaignSummaryMetrics(campaign), [campaign]);

  const filteredRecipients = useMemo(() => {
    return campaign.recipients.filter(
      (r) => filterStatus === 'all' || r.status === filterStatus
    );
  }, [campaign.recipients, filterStatus]);

  const handleResume = async () => {
    setIsWorking(true);
    try {
      const resumed = await resumeWhatsAppCampaign(campaign.id);
      onOpenRunner(resumed);
    } catch (err: any) {
      showToast?.(err?.message || 'Unable to resume campaign.', 'error');
    } finally {
      setIsWorking(false);
    }
  };

  const handleDuplicate = async () => {
    setIsWorking(true);
    try {
      const { campaign: copy, excludedCount } = await duplicateWhatsAppCampaign(
        campaign,
        customers
      );
      showToast?.(
        excludedCount > 0
          ? `Duplicated "${copy.name}" (${copy.recipients.length} eligible, ${excludedCount} excluded without active consent).`
          : `Duplicated "${copy.name}" (${copy.recipients.length} recipients).`,
        'success'
      );
      onDuplicated(copy);
    } catch (err: any) {
      showToast?.(err?.message || 'Could not duplicate campaign.', 'error');
    } finally {
      setIsWorking(false);
    }
  };

  const handleDelete = async () => {
    setIsWorking(true);
    try {
      await deleteWhatsAppCampaign(campaign.id);
      showToast?.(`Campaign "${campaign.name}" deleted.`, 'info');
      onDeleted();
    } catch (err: any) {
      showToast?.(err?.message || 'Failed to delete campaign.', 'error');
    } finally {
      setIsWorking(false);
    }
  };

  const isCompleted = campaign.status === 'completed';

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header */}
      <div
        className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex items-start gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[44px] min-w-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer shrink-0"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-slate-900 dark:text-white truncate">
              {campaign.name}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              Status: {campaign.status.replace('_', ' ')} · Created {formatDateTimeReadable(campaign.createdAt)}
              {campaign.completedAt ? ` · Completed ${formatDateTimeReadable(campaign.completedAt)}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isCompleted && (
            <button
              type="button"
              disabled={isWorking}
              onClick={handleResume}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-4 h-4" />
              <span>Resume Sending</span>
            </button>
          )}
          <button
            type="button"
            disabled={isWorking}
            onClick={handleDuplicate}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
          >
            <Copy className="w-4 h-4" />
            <span>Duplicate</span>
          </button>
          {!confirmDelete ? (
            <button
              type="button"
              disabled={isWorking}
              onClick={() => setConfirmDelete(true)}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-rose-300 dark:border-rose-800 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Delete</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={isWorking}
                onClick={handleDelete}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
              >
                Confirm Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Template + KPIs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div
          className={`lg:col-span-5 p-4 rounded-xl border space-y-2 ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Campaign Message Template
          </h2>
          <div
            className={`p-3 rounded-lg border text-xs whitespace-pre-wrap break-words leading-relaxed ${
              isDarkMode
                ? 'bg-slate-950 border-slate-800 text-slate-200'
                : 'bg-slate-50 border-slate-200 text-slate-800'
            }`}
          >
            {campaign.messageTemplate}
          </div>
          {campaign.excludedNoConsentCount > 0 && (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">
              {campaign.excludedNoConsentCount.toLocaleString('en-IN')} non-consenting / ineligible customers were excluded at creation.
            </p>
          )}
        </div>

        <div
          className={`lg:col-span-7 p-4 rounded-xl border space-y-3 ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Delivery Tracking Summary
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono tabular-nums">
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Total Recipients</p>
              <p className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">
                {metrics.totalRecipients}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Opened in WhatsApp</p>
              <p className="text-xl font-bold text-indigo-600 dark:text-indigo-400 mt-0.5">
                {metrics.openedCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Manually Confirmed Sent</p>
              <p className="text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                {metrics.confirmedSentCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Skipped</p>
              <p className="text-xl font-bold text-amber-600 dark:text-amber-400 mt-0.5">
                {metrics.skippedCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Failed / Blocked</p>
              <p className="text-xl font-bold text-rose-600 dark:text-rose-400 mt-0.5">
                {metrics.failedCount}
              </p>
            </div>
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Pending</p>
              <p className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">
                {metrics.pendingTotalCount}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Recipient Audit List */}
      <div
        className={`rounded-xl border overflow-hidden ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Recipient-Wise Results
          </h3>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ['all', `All (${campaign.recipients.length})`],
                ['sent', `Sent (${metrics.confirmedSentCount})`],
                ['opened', `Opened (${metrics.awaitingConfirmationCount})`],
                ['pending', `Pending (${metrics.pendingUnopenedCount})`],
                ['skipped', `Skipped (${metrics.skippedCount})`],
                ['failed', `Failed (${metrics.failedCount})`],
              ] as Array<[DetailFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterStatus(key)}
                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                  filterStatus === key
                    ? 'bg-violet-600 text-white'
                    : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {filteredRecipients.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No recipients match this status filter.
            </div>
          ) : (
            filteredRecipients.map((r) => (
              <div
                key={r.customerId}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {r.customerName}
                    </span>
                    <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {r.displayMobile}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    <span className={`font-sans font-semibold ${statusTextColor(r.status)}`}>
                      {statusDisplayLabel(r.status)}
                    </span>
                    {r.openedAt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Opened: {formatDateTimeReadable(r.openedAt)}
                        </span>
                      </>
                    )}
                    {r.sentConfirmedAt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="w-3 h-3" />
                          Confirmed: {formatDateTimeReadable(r.sentConfirmedAt)}
                        </span>
                      </>
                    )}
                    {r.errorReason && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-sans">
                          <AlertTriangle className="w-3 h-3" />
                          {r.errorReason}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
