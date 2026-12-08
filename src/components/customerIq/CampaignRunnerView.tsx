import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ExternalLink,
  CheckCircle2,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Square,
  AlertTriangle,
  Copy,
  Check,
  RefreshCw,
  FileText,
} from 'lucide-react';
import {
  CampaignRecipient,
  CampaignRecipientStatus,
  WhatsAppCampaignRecord,
} from '../../types';
import {
  computeCampaignSummaryMetrics,
  markRecipientSentManual,
  markRecipientSkipped,
  openWhatsAppForRecipient,
  pauseWhatsAppCampaign,
  resumeWhatsAppCampaign,
  setCampaignCurrentIndex,
  stopWhatsAppCampaign,
} from '../../utils/whatsappCampaigns';
import { copyToClipboard } from '../../utils/copyUtils';

interface CampaignRunnerViewProps {
  campaign: WhatsAppCampaignRecord;
  initialLaunchError?: string | null;
  isDarkMode?: boolean;
  onBackToDashboard: () => void;
  onOpenDetails: (campaign: WhatsAppCampaignRecord) => void;
  onCampaignUpdated: (updated: WhatsAppCampaignRecord) => void;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

type QueueFilter = 'all' | CampaignRecipientStatus;

function formatRecipientStatusLabel(status: CampaignRecipientStatus): string {
  if (status === 'sent') return 'Confirmed Sent';
  if (status === 'opened') return 'WhatsApp Opened (Awaiting Confirmation)';
  if (status === 'skipped') return 'Skipped';
  if (status === 'failed') return 'Failed / Blocked';
  return 'Pending';
}

function getRecipientStatusTextClass(status: CampaignRecipientStatus): string {
  if (status === 'sent') return 'text-emerald-600 dark:text-emerald-400';
  if (status === 'opened') return 'text-indigo-600 dark:text-indigo-400';
  if (status === 'skipped') return 'text-amber-600 dark:text-amber-400';
  if (status === 'failed') return 'text-rose-600 dark:text-rose-400';
  return 'text-slate-600 dark:text-slate-300';
}

export const CampaignRunnerView: React.FC<CampaignRunnerViewProps> = ({
  campaign,
  initialLaunchError = null,
  isDarkMode = false,
  onBackToDashboard,
  onOpenDetails,
  onCampaignUpdated,
  showToast,
}) => {
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [isBusy, setIsBusy] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(initialLaunchError);
  const [copiedMessage, setCopiedMessage] = useState(false);

  useEffect(() => {
    setLaunchError(initialLaunchError || null);
  }, [campaign.id, initialLaunchError]);

  const metrics = useMemo(() => computeCampaignSummaryMetrics(campaign), [campaign]);

  const totalCount = campaign.recipients.length;
  const safeIndex =
    totalCount > 0 ? Math.max(0, Math.min(campaign.currentIndex, totalCount - 1)) : 0;
  const currentRecipient: CampaignRecipient | null =
    totalCount > 0 ? campaign.recipients[safeIndex] : null;

  const progressPct =
    metrics.totalRecipients > 0
      ? Math.round(
          ((metrics.confirmedSentCount + metrics.skippedCount) / metrics.totalRecipients) * 100
        )
      : 0;

  const isPaused = campaign.status === 'paused';
  const isCompleted = campaign.status === 'completed';

  const filteredQueue = useMemo(() => {
    return campaign.recipients
      .map((recipient, idx) => ({ recipient, idx }))
      .filter(({ recipient }) => queueFilter === 'all' || recipient.status === queueFilter);
  }, [campaign.recipients, queueFilter]);

  const handleOpenWhatsApp = async () => {
    if (!currentRecipient || isPaused || isBusy) return;
    setLaunchError(null);
    setIsBusy(true);
    try {
      const res = await openWhatsAppForRecipient(campaign.id, currentRecipient.customerId);
      onCampaignUpdated(res.campaign);
      if (!res.ok) {
        const msg = res.error || 'Unable to open WhatsApp link for this customer.';
        setLaunchError(msg);
        showToast?.(msg, 'error');
      } else {
        showToast?.(
          `WhatsApp opened for ${currentRecipient.customerName}. Send the message in WhatsApp, then click MARK AS SENT.`,
          'info'
        );
      }
    } catch (err: any) {
      const msg = err?.message || 'Error launching WhatsApp.';
      setLaunchError(msg);
      showToast?.(msg, 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleMarkAsSent = async () => {
    if (!currentRecipient || isBusy) return;
    setLaunchError(null);
    setIsBusy(true);
    try {
      const updated = await markRecipientSentManual(campaign.id, currentRecipient.customerId);
      onCampaignUpdated(updated);
      showToast?.(`Marked sent for ${currentRecipient.customerName}.`, 'success');
    } catch (err: any) {
      showToast?.(err?.message || 'Could not confirm sent status.', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSkip = async () => {
    if (!currentRecipient || isBusy) return;
    setLaunchError(null);
    setIsBusy(true);
    try {
      const updated = await markRecipientSkipped(campaign.id, currentRecipient.customerId);
      onCampaignUpdated(updated);
      showToast?.(`Skipped ${currentRecipient.customerName}.`, 'info');
    } catch (err: any) {
      showToast?.(err?.message || 'Could not skip customer.', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleStep = async (targetIndex: number) => {
    if (isBusy || targetIndex < 0 || targetIndex >= totalCount) return;
    setLaunchError(null);
    setIsBusy(true);
    try {
      const updated = await setCampaignCurrentIndex(campaign.id, targetIndex);
      if (updated) onCampaignUpdated(updated);
    } finally {
      setIsBusy(false);
    }
  };

  const handlePause = async () => {
    if (isBusy) return;
    setIsBusy(true);
    try {
      const updated = await pauseWhatsAppCampaign(campaign.id);
      onCampaignUpdated(updated);
      showToast?.('Campaign paused. Progress saved locally.', 'info');
    } finally {
      setIsBusy(false);
    }
  };

  const handleResume = async () => {
    if (isBusy) return;
    setLaunchError(null);
    setIsBusy(true);
    try {
      const updated = await resumeWhatsAppCampaign(campaign.id);
      onCampaignUpdated(updated);
      showToast?.('Campaign resumed at next pending customer. Click OPEN WHATSAPP when ready.', 'info');
    } finally {
      setIsBusy(false);
    }
  };

  const handleStop = async () => {
    if (isBusy) return;
    setIsBusy(true);
    try {
      const updated = await stopWhatsAppCampaign(campaign.id);
      onCampaignUpdated(updated);
      showToast?.('Campaign stopped safely.', 'info');
      onBackToDashboard();
    } finally {
      setIsBusy(false);
    }
  };

  const handleCopyPersonalized = async () => {
    if (!currentRecipient) return;
    const ok = await copyToClipboard(currentRecipient.personalizedMessage);
    if (ok) {
      setCopiedMessage(true);
      setTimeout(() => setCopiedMessage(false), 1800);
    }
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Top Bar */}
      <div
        className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex items-start gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToDashboard}
            className="min-h-[44px] min-w-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer shrink-0"
            title="Back to Campaigns"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
                {campaign.name}
              </h1>
              <span className="text-xs font-semibold text-violet-600 dark:text-violet-400">
                · {isCompleted ? 'Completed' : isPaused ? 'Paused' : 'In Progress'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Opening WhatsApp never counts as sent — confirm manually after sending each chat
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isPaused ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={handleResume}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-4 h-4" />
              <span>RESUME CAMPAIGN</span>
            </button>
          ) : !isCompleted ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={handlePause}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Pause className="w-4 h-4" />
              <span>PAUSE CAMPAIGN</span>
            </button>
          ) : null}

          <button
            type="button"
            disabled={isBusy}
            onClick={handleStop}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
          >
            <Square className="w-3.5 h-3.5" />
            <span>STOP CAMPAIGN</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenDetails(campaign)}
            className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
          >
            <FileText className="w-4 h-4" />
            <span>Report</span>
          </button>
        </div>
      </div>

      {/* Progress & Metrics */}
      <div
        className={`p-4 rounded-xl border space-y-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-200">
            Campaign Progress
          </span>
          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {metrics.confirmedSentCount + metrics.skippedCount} / {metrics.totalRecipients} resolved ({progressPct}%)
          </span>
        </div>

        <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex">
          {metrics.totalRecipients > 0 && (
            <>
              <div
                style={{
                  width: `${(metrics.confirmedSentCount / metrics.totalRecipients) * 100}%`,
                }}
                className="bg-emerald-600 h-full transition-all"
              />
              <div
                style={{
                  width: `${(metrics.skippedCount / metrics.totalRecipients) * 100}%`,
                }}
                className="bg-amber-500 h-full transition-all"
              />
              <div
                style={{
                  width: `${(metrics.awaitingConfirmationCount / metrics.totalRecipients) * 100}%`,
                }}
                className="bg-indigo-500 h-full transition-all"
              />
            </>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono tabular-nums">
          <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Total Selected</p>
            <p className="text-base font-bold text-slate-900 dark:text-white">
              {metrics.totalRecipients}
            </p>
          </div>
          <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Opened</p>
            <p className="text-base font-bold text-indigo-600 dark:text-indigo-400">
              {metrics.openedCount}
            </p>
          </div>
          <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">
              Manually Confirmed Sent
            </p>
            <p className="text-base font-bold text-emerald-600 dark:text-emerald-400">
              {metrics.confirmedSentCount}
            </p>
          </div>
          <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
            <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Skipped</p>
            <p className="text-base font-bold text-amber-600 dark:text-amber-400">
              {metrics.skippedCount}
            </p>
          </div>
          <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 col-span-2 sm:col-span-1">
            <p className="text-[11px] font-sans text-slate-500 dark:text-slate-400">Pending</p>
            <p className="text-base font-bold text-slate-900 dark:text-white">
              {metrics.pendingTotalCount}
            </p>
          </div>
        </div>
      </div>

      {/* Active Recipient Card */}
      {currentRecipient && (
        <div
          className={`p-4 sm:p-5 rounded-xl border space-y-4 ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <p className="text-xs font-mono tabular-nums font-semibold text-violet-600 dark:text-violet-400">
                Customer {safeIndex + 1} of {totalCount}
              </p>
              <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white mt-0.5">
                {currentRecipient.customerName}
              </h2>
              <p className="text-sm font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {currentRecipient.displayMobile}
              </p>
            </div>

            <div className="text-left sm:text-right space-y-0.5">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Recipient Status</p>
              <p className={`text-xs font-bold ${getRecipientStatusTextClass(currentRecipient.status)}`}>
                {formatRecipientStatusLabel(currentRecipient.status)}
              </p>
            </div>
          </div>

          {isPaused && (
            <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>Campaign is currently paused. Click RESUME CAMPAIGN to continue manual sending.</span>
              <button
                type="button"
                onClick={handleResume}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer self-start sm:self-center"
              >
                RESUME CAMPAIGN
              </button>
            </div>
          )}

          {(launchError || currentRecipient.errorReason) && (
            <div
              role="alert"
              className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{launchError || currentRecipient.errorReason}</span>
              </div>
              {!isPaused && currentRecipient.status !== 'sent' && (
                <div className="flex flex-wrap items-center gap-2 self-start sm:self-center shrink-0">
                  {currentRecipient.whatsappUrl?.startsWith('https://wa.me/') && (
                    <a
                      href={currentRecipient.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[36px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open WhatsApp Directly</span>
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={handleOpenWhatsApp}
                    className="min-h-[36px] px-3 py-1 rounded-lg border border-rose-400 dark:border-rose-700 font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Open</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div
            className={`p-3.5 rounded-xl border space-y-2 ${
              isDarkMode ? 'bg-slate-950 border-slate-800' : 'bg-slate-50 border-slate-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Personalized Message Preview
              </span>
              <button
                type="button"
                onClick={handleCopyPersonalized}
                className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1 cursor-pointer"
              >
                {copiedMessage ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedMessage ? 'Copied' : 'Copy Text'}</span>
              </button>
            </div>
            <p className="text-sm whitespace-pre-wrap break-words text-slate-900 dark:text-slate-100 leading-relaxed">
              {currentRecipient.personalizedMessage}
            </p>
          </div>

          {/* Primary Sequential Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              disabled={isPaused || isBusy}
              onClick={handleOpenWhatsApp}
              className="min-h-[48px] px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <ExternalLink className="w-4 h-4 shrink-0" />
              <span>OPEN WHATSAPP</span>
            </button>

            <button
              type="button"
              disabled={isBusy || currentRecipient.status === 'sent'}
              onClick={handleMarkAsSent}
              className={`min-h-[48px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 ${
                currentRecipient.status === 'opened'
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'border border-emerald-600 dark:border-emerald-500 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                {currentRecipient.status === 'sent' ? 'SENT CONFIRMED' : 'MARK AS SENT'}
              </span>
            </button>

            <button
              type="button"
              disabled={isBusy || currentRecipient.status === 'sent'}
              onClick={handleSkip}
              className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <SkipForward className="w-4 h-4 shrink-0" />
              <span>SKIP</span>
            </button>
          </div>

          {!isPaused && currentRecipient.whatsappUrl?.startsWith('https://wa.me/') && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Did browser popup blocker prevent WhatsApp from opening? Use the direct chat link:
              </span>
              <a
                href={currentRecipient.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-violet-600 dark:text-violet-400 hover:underline inline-flex items-center gap-1"
              >
                <ExternalLink className="w-3 h-3" />
                <span>Open WhatsApp Directly (+91 {currentRecipient.normalizedMobile})</span>
              </a>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={isBusy || safeIndex <= 0}
              onClick={() => handleStep(safeIndex - 1)}
              className="min-h-[44px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>PREVIOUS CUSTOMER</span>
            </button>

            <button
              type="button"
              disabled={isBusy || safeIndex >= totalCount - 1}
              onClick={() => handleStep(safeIndex + 1)}
              className="min-h-[44px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <span>NEXT CUSTOMER</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Recipient Queue */}
      <div
        className={`rounded-xl border overflow-hidden ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Campaign Recipient Queue
          </h3>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ['all', `All (${campaign.recipients.length})`],
                ['pending', `Pending (${metrics.pendingUnopenedCount})`],
                ['opened', `Opened (${metrics.awaitingConfirmationCount})`],
                ['sent', `Sent (${metrics.confirmedSentCount})`],
                ['skipped', `Skipped (${metrics.skippedCount})`],
                ['failed', `Failed (${metrics.failedCount})`],
              ] as Array<[QueueFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setQueueFilter(key)}
                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                  queueFilter === key
                    ? 'bg-violet-600 text-white'
                    : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[300px] overflow-y-auto">
          {filteredQueue.length === 0 ? (
            <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No recipients in this status filter.
            </div>
          ) : (
            filteredQueue.map(({ recipient, idx }) => {
              const isCurrent = idx === safeIndex;
              return (
                <button
                  key={recipient.customerId}
                  type="button"
                  onClick={() => handleStep(idx)}
                  className={`w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                    isCurrent
                      ? 'bg-violet-50/70 dark:bg-violet-950/30'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                      <span className="font-mono tabular-nums text-slate-400 mr-2">#{idx + 1}</span>
                      {recipient.customerName}
                    </p>
                    <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {recipient.displayMobile}
                      {recipient.errorReason ? ` · ${recipient.errorReason}` : ''}
                    </p>
                  </div>
                  <span
                    className={`text-[11px] font-semibold shrink-0 ${getRecipientStatusTextClass(
                      recipient.status
                    )}`}
                  >
                    {formatRecipientStatusLabel(recipient.status)}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
