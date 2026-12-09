import React, { useMemo, useState } from 'react';
import {
  MessageSquare,
  Plus,
  Play,
  Eye,
  Copy,
  Trash2,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  AnalyticsViewType,
  CustomerRecord,
  WhatsAppCampaignRecord,
} from '../../types';
import {
  computeCampaignManagerDashboardStats,
  computeCampaignSummaryMetrics,
  deleteWhatsAppCampaign,
  duplicateWhatsAppCampaign,
  resumeWhatsAppCampaign,
  startCampaignAndOpenFirstRecipient,
} from '../../utils/whatsappCampaigns';
import { CampaignBuilderView } from './CampaignBuilderView';
import { CampaignRunnerView } from './CampaignRunnerView';
import { CampaignDetailView } from './CampaignDetailView';
import { formatDateTimeReadable } from './CustomerDetailModal';

interface WhatsAppCampaignManagerViewProps {
  customers: CustomerRecord[];
  campaigns: WhatsAppCampaignRecord[];
  onNavigateView: (view: AnalyticsViewType) => void;
  onReloadCampaigns: () => Promise<void>;
  isDarkMode?: boolean;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

type ManagerMode = 'dashboard' | 'create' | 'runner' | 'detail';

function campaignStatusLabel(status: WhatsAppCampaignRecord['status']): string {
  if (status === 'completed') return 'Completed';
  if (status === 'paused') return 'Paused';
  if (status === 'in_progress') return 'In Progress';
  return 'Draft';
}

function campaignStatusClass(status: WhatsAppCampaignRecord['status']): string {
  if (status === 'completed') return 'text-emerald-600 dark:text-emerald-400';
  if (status === 'paused') return 'text-amber-600 dark:text-amber-400';
  if (status === 'in_progress') return 'text-violet-600 dark:text-violet-400';
  return 'text-slate-600 dark:text-slate-300';
}

export const WhatsAppCampaignManagerView: React.FC<WhatsAppCampaignManagerViewProps> = ({
  customers,
  campaigns,
  onNavigateView,
  onReloadCampaigns,
  isDarkMode = false,
  showToast,
}) => {
  const [mode, setMode] = useState<ManagerMode>('dashboard');
  const [activeCampaignId, setActiveCampaignId] = useState<string | null>(null);
  const [activeCampaignSnapshot, setActiveCampaignSnapshot] =
    useState<WhatsAppCampaignRecord | null>(null);
  const [initialRunnerError, setInitialRunnerError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const dashboardStats = useMemo(
    () => computeCampaignManagerDashboardStats(campaigns),
    [campaigns]
  );

  const activeCampaign = useMemo(() => {
    if (!activeCampaignId) return null;
    const fromList = campaigns.find((c) => c.id === activeCampaignId) || null;
    if (fromList && activeCampaignSnapshot && fromList.id === activeCampaignSnapshot.id) {
      const listTime = new Date(fromList.updatedAt || fromList.createdAt).getTime();
      const snapTime = new Date(
        activeCampaignSnapshot.updatedAt || activeCampaignSnapshot.createdAt
      ).getTime();
      return snapTime > listTime ? activeCampaignSnapshot : fromList;
    }
    return fromList || (activeCampaignSnapshot?.id === activeCampaignId ? activeCampaignSnapshot : null);
  }, [campaigns, activeCampaignId, activeCampaignSnapshot]);

  const eligibleCustomerCount = useMemo(
    () =>
      customers.filter(
        (c) => c.status !== 'inactive' && c.whatsappConsent === 'yes'
      ).length,
    [customers]
  );

  const handleResumeCampaign = async (campaign: WhatsAppCampaignRecord) => {
    try {
      if (campaign.status === 'draft') {
        const res = await startCampaignAndOpenFirstRecipient(campaign.id);
        setActiveCampaignSnapshot(res.campaign);
        setActiveCampaignId(res.campaign.id);
        setInitialRunnerError(res.ok ? null : res.error || 'Unable to open WhatsApp.');
        setMode('runner');
        await onReloadCampaigns();
        if (!res.ok && res.error) {
          showToast?.(res.error, 'error');
        }
        return;
      }

      const resumed = await resumeWhatsAppCampaign(campaign.id);
      setActiveCampaignSnapshot(resumed);
      setActiveCampaignId(resumed.id);
      setInitialRunnerError(null);
      setMode('runner');
      await onReloadCampaigns();
    } catch (err: any) {
      showToast?.(err?.message || 'Unable to start/resume campaign.', 'error');
    }
  };

  const handleDuplicate = async (campaign: WhatsAppCampaignRecord) => {
    try {
      const { campaign: copy, excludedCount } = await duplicateWhatsAppCampaign(
        campaign,
        customers
      );
      setActiveCampaignSnapshot(copy);
      setActiveCampaignId(copy.id);
      setInitialRunnerError(null);
      setMode('detail');
      await onReloadCampaigns();
      showToast?.(
        excludedCount > 0
          ? `Duplicated "${copy.name}" (${copy.recipients.length} eligible, ${excludedCount} excluded).`
          : `Duplicated "${copy.name}" (${copy.recipients.length} recipients).`,
        'success'
      );
    } catch (err: any) {
      showToast?.(err?.message || 'Unable to duplicate campaign.', 'error');
    }
  };

  const handleDelete = async (campaignId: string) => {
    try {
      await deleteWhatsAppCampaign(campaignId);
      setConfirmDeleteId(null);
      if (activeCampaignId === campaignId) {
        setActiveCampaignId(null);
        setActiveCampaignSnapshot(null);
      }
      await onReloadCampaigns();
      showToast?.('Campaign removed from this device.', 'info');
    } catch (err: any) {
      showToast?.(err?.message || 'Unable to delete campaign.', 'error');
    }
  };

  if (mode === 'create') {
    return (
      <CampaignBuilderView
        customers={customers}
        isDarkMode={isDarkMode}
        onBack={() => setMode('dashboard')}
        onCampaignCreated={async (created, startRunner, launchErr) => {
          setActiveCampaignSnapshot(created);
          setActiveCampaignId(created.id);
          setInitialRunnerError(launchErr || null);
          setMode(startRunner ? 'runner' : 'detail');
          await onReloadCampaigns();
        }}
        showToast={showToast}
      />
    );
  }

  if (mode === 'runner' && activeCampaign) {
    return (
      <CampaignRunnerView
        campaign={activeCampaign}
        initialLaunchError={initialRunnerError}
        isDarkMode={isDarkMode}
        onBackToDashboard={() => {
          setInitialRunnerError(null);
          setMode('dashboard');
        }}
        onOpenDetails={(c) => {
          setActiveCampaignSnapshot(c);
          setActiveCampaignId(c.id);
          setInitialRunnerError(null);
          setMode('detail');
        }}
        onCampaignUpdated={async (updated) => {
          setActiveCampaignSnapshot(updated);
          setInitialRunnerError(null);
          await onReloadCampaigns();
        }}
        showToast={showToast}
      />
    );
  }

  if (mode === 'detail' && activeCampaign) {
    return (
      <CampaignDetailView
        campaign={activeCampaign}
        customers={customers}
        isDarkMode={isDarkMode}
        onBack={() => setMode('dashboard')}
        onOpenRunner={(c) => {
          setActiveCampaignSnapshot(c);
          setActiveCampaignId(c.id);
          setInitialRunnerError(null);
          setMode('runner');
        }}
        onDuplicated={async (copy) => {
          setActiveCampaignSnapshot(copy);
          setActiveCampaignId(copy.id);
          setMode('detail');
          await onReloadCampaigns();
        }}
        onDeleted={async () => {
          setActiveCampaignId(null);
          setActiveCampaignSnapshot(null);
          setMode('dashboard');
          await onReloadCampaigns();
        }}
        showToast={showToast}
      />
    );
  }

  // Dashboard Mode
  const kpiCards = [
    {
      label: 'Total Campaigns',
      value: dashboardStats.totalCampaigns,
      sub: 'Stored locally on this PC/device',
      accent: 'text-violet-600 dark:text-violet-400',
    },
    {
      label: 'Total Selected Recipients',
      value: dashboardStats.totalSelectedRecipients,
      sub: `${eligibleCustomerCount.toLocaleString('en-IN')} eligible customers opted in`,
      accent: 'text-indigo-600 dark:text-indigo-400',
    },
    {
      label: 'Manually Confirmed Sent',
      value: dashboardStats.totalConfirmedSent,
      sub: 'Confirmed after manual WhatsApp send',
      accent: 'text-emerald-600 dark:text-emerald-400',
    },
    {
      label: 'Pending Recipients',
      value: dashboardStats.totalPendingRecipients,
      sub: 'Unopened, awaiting confirmation, or retry',
      accent: 'text-slate-900 dark:text-white',
    },
  ];

  return (
    <div className="space-y-4 sm:space-y-5 animate-fade-in">
      {/* Header */}
      <div
        className={`p-4 sm:p-5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight">
              WHATSAPP CAMPAIGN MANAGER
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Official Click-to-Chat campaigns for consented customers · Manual one-by-one confirmation · Local campaign history
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMode('create')}
            disabled={customers.length === 0}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 active:bg-violet-800 text-white text-xs sm:text-sm font-semibold cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-50"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>CREATE NEW CAMPAIGN</span>
          </button>
        </div>
      </div>

      {/* Compliance Guardrail Notice */}
      <div
        className={`p-3.5 rounded-xl border flex items-start gap-2.5 text-xs ${
          isDarkMode
            ? 'bg-slate-900 border-slate-800 text-slate-300'
            : 'bg-slate-50 border-slate-200 text-slate-700'
        }`}
      >
        <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
        <p>
          <strong>Consent & Manual Send Policy:</strong> Only customers with active status and explicit WhatsApp Consent = Yes are eligible. ID STUDIO never auto-sends messages — each chat opens officially in WhatsApp so you send and confirm manually.
        </p>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        {kpiCards.map((kpi) => (
          <div
            key={kpi.label}
            className={`p-3.5 sm:p-4 rounded-xl border ${
              isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
            }`}
          >
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
              {kpi.label}
            </p>
            <p className={`text-2xl font-bold font-mono tabular-nums mt-1 ${kpi.accent}`}>
              {kpi.value.toLocaleString('en-IN')}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
              {kpi.sub}
            </p>
          </div>
        ))}
      </div>

      {/* Recent Campaigns */}
      <div
        className={`rounded-xl border overflow-hidden ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">
              Recent Campaigns (Local PC / Device)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Each ID STUDIO installation tracks its own independent campaign history
            </p>
          </div>
          {customers.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigateView('customer_list')}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              Customer Database ({customers.length.toLocaleString('en-IN')})
            </button>
          )}
        </div>

        {customers.length === 0 ? (
          <div className="p-6 text-center space-y-3">
            <Users className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Add customers before creating a campaign
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Register customers with WhatsApp marketing consent or import a customer file from another PC.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => onNavigateView('customer_register')}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
              >
                Register Customer
              </button>
              <button
                type="button"
                onClick={() => onNavigateView('customer_import_export')}
                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Import Customers
              </button>
            </div>
          </div>
        ) : campaigns.length === 0 ? (
          <div className="p-6 text-center space-y-3">
            <MessageSquare className="w-8 h-8 text-violet-500 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                No WhatsApp campaigns created on this device yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Select consented customers, compose a Gujarati or English message with {'{CustomerName}'}, and open chats one by one.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMode('create')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              <span>CREATE NEW CAMPAIGN</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {campaigns.map((campaign) => {
              const metrics = computeCampaignSummaryMetrics(campaign);
              const resolvedCount = metrics.confirmedSentCount + metrics.skippedCount;
              const pct =
                metrics.totalRecipients > 0
                  ? Math.round((resolvedCount / metrics.totalRecipients) * 100)
                  : 0;
              const isCompleted = campaign.status === 'completed';

              return (
                <div
                  key={campaign.id}
                  className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                        {campaign.name}
                      </span>
                      <span className={`text-xs font-semibold ${campaignStatusClass(campaign.status)}`}>
                        · {campaignStatusLabel(campaign.status)}
                      </span>
                    </div>

                    <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-1">
                      {campaign.messageTemplate}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span>{formatDateTimeReadable(campaign.createdAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Recipients: {metrics.totalRecipients}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-indigo-600 dark:text-indigo-400">
                        Opened: {metrics.openedCount}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                        Confirmed Sent: {metrics.confirmedSentCount}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Pending: {metrics.pendingTotalCount}</span>
                    </div>

                    <div className="w-full max-w-md h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        style={{ width: `${pct}%` }}
                        className="h-full bg-emerald-600 transition-all"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!isCompleted && (
                      <button
                        type="button"
                        onClick={() => handleResumeCampaign(campaign)}
                        className="min-h-[40px] px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>{campaign.status === 'draft' ? 'Start' : 'Resume'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setActiveCampaignId(campaign.id);
                        setMode('detail');
                      }}
                      className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Details</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDuplicate(campaign)}
                      className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Duplicate</span>
                    </button>

                    {confirmDeleteId === campaign.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleDelete(campaign.id)}
                          className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(campaign.id)}
                        className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        title="Delete campaign"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
