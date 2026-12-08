import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckSquare,
  Square,
  Search,
  Send,
  Save,
  Filter,
  MessageSquare,
  Sparkles,
  Lock,
  AlertCircle,
  X,
} from 'lucide-react';
import {
  CustomerRecord,
  WhatsAppCampaignRecord,
  WhatsAppChannelStatus,
  WhatsAppGroupStatus,
} from '../../types';
import { normalizeMobileSearchQuery } from '../../utils/customerStorage';
import {
  buildWhatsAppClickToChatUrl,
  createWhatsAppCampaign,
  evaluateCustomerCampaignEligibility,
  openWhatsAppForRecipient,
  partitionCampaignCustomers,
  personalizeCampaignMessage,
} from '../../utils/whatsappCampaigns';
import { formatChannelLabel, formatDateTimeReadable, formatGroupLabel } from './CustomerDetailModal';

interface CampaignBuilderViewProps {
  customers: CustomerRecord[];
  isDarkMode?: boolean;
  onBack: () => void;
  onCampaignCreated: (
    campaign: WhatsAppCampaignRecord,
    startRunner: boolean,
    initialLaunchError?: string | null
  ) => void | Promise<void>;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

type ConsentFilterOption = 'yes' | 'all' | 'no';
type DatePresetOption = 'all' | 'today' | 'this_month' | 'custom';

const SAMPLE_TEMPLATES = [
  {
    id: 'gujarati_offer',
    label: 'Gujarati Offer',
    text: 'નમસ્તે {CustomerName} જી, બંસલ સુપર માર્કેટ તરફથી ખાસ ઓફર! આજે જ અમારા સ્ટોર પર નવી સ્કીમ્સ અને બચતનો લાભ લો. 🙏🛒',
  },
  {
    id: 'english_offer',
    label: 'English Offer',
    text: 'Hello {CustomerName}, thank you for shopping at Bansal Super Market! Visit us this week for fresh arrivals and special store savings.',
  },
  {
    id: 'mixed_festive',
    label: 'Mixed Gujarati + English',
    text: 'Namaste {CustomerName}! બંસલ સુપર માર્કેટમાં નવા Offers શરૂ થઈ ગયા છે. Visit today for great deals on groceries & daily needs!',
  },
];

function toLocalYmd(isoOrDate: string | Date): string {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export const CampaignBuilderView: React.FC<CampaignBuilderViewProps> = ({
  customers,
  isDarkMode = false,
  onBack,
  onCampaignCreated,
  showToast,
}) => {
  const [campaignName, setCampaignName] = useState('');
  const [messageTemplate, setMessageTemplate] = useState(
    'Hello {CustomerName}, greetings from Bansal Super Market! Check out our latest in-store offers today.'
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const c of customers) {
      if (evaluateCustomerCampaignEligibility(c).eligible) {
        initial.add(c.id);
      }
    }
    return initial;
  });

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [consentFilter, setConsentFilter] = useState<ConsentFilterOption>('yes');
  const [channelFilter, setChannelFilter] = useState<'all' | WhatsAppChannelStatus>('all');
  const [groupFilter, setGroupFilter] = useState<'all' | WhatsAppGroupStatus>('all');
  const [datePreset, setDatePreset] = useState<DatePresetOption>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  const [previewCustomerId, setPreviewCustomerId] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const hasUserModifiedSelectionRef = useRef(false);
  const campaignNameInputRef = useRef<HTMLInputElement | null>(null);
  const messageTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const partitionedAll = useMemo(() => partitionCampaignCustomers(customers), [customers]);

  useEffect(() => {
    const eligibleIds = new Set(partitionedAll.eligible.map((c) => c.id));
    setSelectedIds((prev) => {
      if (!hasUserModifiedSelectionRef.current) {
        return eligibleIds;
      }
      const pruned = new Set<string>();
      for (const id of prev) {
        if (eligibleIds.has(id)) pruned.add(id);
      }
      return pruned;
    });
  }, [partitionedAll.eligible]);

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const mobileDigits = q ? normalizeMobileSearchQuery(q) : '';
    const todayYmd = toLocalYmd(new Date());
    const monthPrefix = todayYmd.slice(0, 7);

    return customers.filter((c) => {
      if (q) {
        const matchesName = c.name.toLowerCase().includes(q);
        const matchesId = c.id.toLowerCase().includes(q);
        const matchesMobile =
          (mobileDigits && c.normalizedMobile.includes(mobileDigits)) ||
          c.displayMobile.toLowerCase().includes(q);
        if (!matchesName && !matchesId && !matchesMobile) return false;
      }

      if (consentFilter === 'yes' && c.whatsappConsent !== 'yes') return false;
      if (consentFilter === 'no' && c.whatsappConsent !== 'no') return false;
      if (channelFilter !== 'all' && c.whatsappChannelStatus !== channelFilter) return false;
      if (groupFilter !== 'all' && c.whatsappGroupStatus !== groupFilter) return false;

      const regYmd = toLocalYmd(c.registrationDate || c.createdAt);
      if (datePreset === 'today' && regYmd !== todayYmd) return false;
      if (datePreset === 'this_month' && !regYmd.startsWith(monthPrefix)) return false;
      if (datePreset === 'custom') {
        if (customFrom && regYmd < customFrom) return false;
        if (customTo && regYmd > customTo) return false;
      }
      return true;
    });
  }, [
    customers,
    searchQuery,
    consentFilter,
    channelFilter,
    groupFilter,
    datePreset,
    customFrom,
    customTo,
  ]);

  const selectedCustomers = useMemo(() => {
    return partitionedAll.eligible.filter((c) => selectedIds.has(c.id));
  }, [partitionedAll.eligible, selectedIds]);

  const visibleEligibleCustomers = useMemo(() => {
    return filteredCustomers.filter((c) => evaluateCustomerCampaignEligibility(c).eligible);
  }, [filteredCustomers]);

  const previewTargetCustomer = useMemo(() => {
    if (previewCustomerId) {
      const found = selectedCustomers.find((c) => c.id === previewCustomerId);
      if (found) return found;
    }
    return selectedCustomers[0] || partitionedAll.eligible[0] || customers[0] || null;
  }, [previewCustomerId, selectedCustomers, partitionedAll.eligible, customers]);

  const previewPersonalizedText = useMemo(() => {
    return personalizeCampaignMessage(
      messageTemplate,
      previewTargetCustomer?.name || 'Ramesh Patel'
    );
  }, [messageTemplate, previewTargetCustomer]);

  const previewWaUrl = useMemo(() => {
    const mobile =
      previewTargetCustomer?.normalizedMobile || previewTargetCustomer?.mobileRaw || '9876543210';
    return buildWhatsAppClickToChatUrl(mobile, previewPersonalizedText);
  }, [previewTargetCustomer, previewPersonalizedText]);

  const toggleCustomerSelection = (customer: CustomerRecord) => {
    if (!evaluateCustomerCampaignEligibility(customer).eligible) return;
    hasUserModifiedSelectionRef.current = true;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(customer.id)) next.delete(customer.id);
      else next.add(customer.id);
      return next;
    });
  };

  const handleSelectAllEligible = () => {
    hasUserModifiedSelectionRef.current = true;
    setSelectedIds(new Set(partitionedAll.eligible.map((c) => c.id)));
  };

  const handleSelectVisibleEligible = () => {
    hasUserModifiedSelectionRef.current = true;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const c of visibleEligibleCustomers) {
        next.add(c.id);
      }
      return next;
    });
  };

  const handleDeselectAll = () => {
    hasUserModifiedSelectionRef.current = true;
    setSelectedIds(new Set());
  };

  const insertCustomerNameToken = () => {
    setMessageTemplate((prev) => {
      const suffix = prev.endsWith(' ') || prev.endsWith('\n') || prev.length === 0 ? '' : ' ';
      return `${prev}${suffix}{CustomerName}`;
    });
  };

  const reportValidationError = (
    message: string,
    focusTarget?: 'name' | 'message'
  ) => {
    setFormError(message);
    showToast?.(message, 'error');
    if (focusTarget === 'name' && campaignNameInputRef.current) {
      campaignNameInputRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      campaignNameInputRef.current.focus();
    } else if (focusTarget === 'message' && messageTextareaRef.current) {
      messageTextareaRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      messageTextareaRef.current.focus();
    }
  };

  const handleSubmitCampaign = async (startImmediately: boolean) => {
    if (isSaving) return;
    setFormError(null);

    if (!campaignName.trim()) {
      reportValidationError('Enter a campaign name before starting or saving.', 'name');
      return;
    }
    if (!messageTemplate.trim()) {
      reportValidationError('Enter the WhatsApp message text before continuing.', 'message');
      return;
    }
    if (selectedCustomers.length === 0) {
      if (partitionedAll.eligible.length === 0) {
        const noConsentCount = partitionedAll.excluded.filter((e) =>
          e.reason.toLowerCase().includes('consent')
        ).length;
        const invalidMobileCount = partitionedAll.excluded.filter((e) =>
          e.reason.toLowerCase().includes('mobile')
        ).length;
        const inactiveCount = partitionedAll.excluded.filter((e) =>
          e.reason.toLowerCase().includes('inactive')
        ).length;
        const parts: string[] = [];
        if (noConsentCount > 0) parts.push(`${noConsentCount} without WhatsApp opt-in`);
        if (invalidMobileCount > 0) parts.push(`${invalidMobileCount} with invalid mobile number`);
        if (inactiveCount > 0) parts.push(`${inactiveCount} inactive`);
        const detail = parts.length > 0 ? ` (${parts.join(', ')})` : '';
        reportValidationError(
          `Cannot start campaign: 0 eligible customers${detail}. Update customer consent or mobile numbers first.`
        );
      } else {
        reportValidationError(
          'Select at least one eligible customer with WhatsApp marketing consent before continuing.'
        );
      }
      return;
    }

    setIsSaving(true);
    try {
      const created = await createWhatsAppCampaign({
        name: campaignName.trim(),
        messageTemplate,
        selectedCustomers,
        startImmediately,
        excludedNoConsentCount: partitionedAll.excluded.length,
      });

      if (!startImmediately) {
        showToast?.(`Campaign draft "${created.name}" saved.`, 'success');
        await onCampaignCreated(created, false, null);
        return;
      }

      const firstRecipient = created.recipients[0];
      if (!firstRecipient) {
        await onCampaignCreated(created, true, null);
        return;
      }

      const openRes = await openWhatsAppForRecipient(created.id, firstRecipient.customerId);
      if (openRes.ok) {
        showToast?.(
          `Campaign "${openRes.campaign.name}" started. Opened WhatsApp for ${firstRecipient.customerName} — send in WhatsApp, then click MARK AS SENT.`,
          'success'
        );
        await onCampaignCreated(openRes.campaign, true, null);
      } else {
        const errMsg =
          openRes.error || 'Unable to open the first WhatsApp chat automatically.';
        showToast?.(errMsg, 'error');
        await onCampaignCreated(openRes.campaign, true, errMsg);
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to start campaign.';
      setFormError(errMsg);
      showToast?.(errMsg, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    consentFilter !== 'yes' ||
    channelFilter !== 'all' ||
    groupFilter !== 'all' ||
    datePreset !== 'all';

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
            title="Back to WhatsApp Campaigns"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight">
              Create WhatsApp Campaign
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Only active customers with explicit WhatsApp consent (Yes) are selectable · Stored locally on this device
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs font-mono tabular-nums">
          <span className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200">
            Total: {customers.length.toLocaleString('en-IN')}
          </span>
          <span className="px-2.5 py-1 rounded-md border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300">
            Eligible: {partitionedAll.eligible.length.toLocaleString('en-IN')}
          </span>
          <span className="px-2.5 py-1 rounded-md border border-violet-200 dark:border-violet-800 bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 font-semibold">
            Selected: {selectedCustomers.length.toLocaleString('en-IN')}
          </span>
          <span className="px-2.5 py-1 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300">
            Excluded: {partitionedAll.excluded.length.toLocaleString('en-IN')}
          </span>
        </div>
      </div>

      {formError && (
        <div className="p-3.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200 text-xs font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      {/* Campaign Name & Composer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Message Composer */}
        <div
          className={`lg:col-span-5 p-4 rounded-xl border space-y-3.5 ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <div className="space-y-1.5">
            <label
              htmlFor="campaign-name-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Campaign Name
            </label>
            <input
              ref={campaignNameInputRef}
              id="campaign-name-input"
              type="text"
              value={campaignName}
              onChange={(e) => {
                setCampaignName(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="e.g. Sunday Mega Savings — Store Broadcast"
              className={`w-full px-3 py-2.5 rounded-lg border text-sm min-h-[44px] ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                  : 'bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400'
              }`}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="campaign-message-textarea"
                className="text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                WhatsApp Message (Unicode · Gujarati · English · Emojis)
              </label>
              <button
                type="button"
                onClick={insertCustomerNameToken}
                className="px-2.5 py-1 rounded-md border border-violet-300 dark:border-violet-700 bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 text-[11px] font-semibold cursor-pointer hover:bg-violet-100 dark:hover:bg-violet-900/50"
              >
                + Insert {'{CustomerName}'}
              </button>
            </div>

            <textarea
              ref={messageTextareaRef}
              id="campaign-message-textarea"
              rows={6}
              value={messageTemplate}
              onChange={(e) => {
                setMessageTemplate(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="Type your message here. Use {CustomerName} for customer name personalization..."
              className={`w-full px-3 py-2.5 rounded-lg border text-sm leading-relaxed ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                  : 'bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400'
              }`}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>Use {'{CustomerName}'} to personalize each message</span>
              <span className="font-mono tabular-nums">{messageTemplate.length} chars</span>
            </div>
          </div>

          {/* Starter Templates */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-violet-500" />
              Quick Starter Templates
            </p>
            <div className="flex flex-wrap gap-1.5">
              {SAMPLE_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setMessageTemplate(tpl.text)}
                  className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>

          {/* Individual Preview */}
          <div
            className={`p-3 rounded-lg border space-y-2 ${
              isDarkMode ? 'bg-slate-950 border-slate-800' : 'bg-slate-50 border-slate-200'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Live Customer Preview
              </span>
              {selectedCustomers.length > 0 && (
                <select
                  aria-label="Preview message as customer"
                  value={previewTargetCustomer?.id || ''}
                  onChange={(e) => setPreviewCustomerId(e.target.value)}
                  className={`text-xs px-2 py-1 rounded border max-w-full sm:max-w-[200px] ${
                    isDarkMode
                      ? 'bg-slate-900 border-slate-700 text-slate-200'
                      : 'bg-white border-slate-300 text-slate-800'
                  }`}
                >
                  {selectedCustomers.slice(0, 50).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.displayMobile})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div
              className={`p-2.5 rounded border text-xs whitespace-pre-wrap break-words leading-relaxed ${
                isDarkMode
                  ? 'bg-slate-900 border-slate-800 text-slate-100'
                  : 'bg-white border-slate-200 text-slate-800'
              }`}
            >
              {previewPersonalizedText || 'Type a message above to see live preview.'}
            </div>

            {previewTargetCustomer && (
              <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                Recipient: {previewTargetCustomer.displayMobile} · Click-to-Chat:{' '}
                {previewWaUrl.ok ? 'wa.me/91 Ready' : previewWaUrl.error}
              </p>
            )}
          </div>
        </div>

        {/* Right: Customer Selection */}
        <div
          className={`lg:col-span-7 p-4 rounded-xl border space-y-3 flex flex-col ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Select Recipients
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Consent = No or Inactive customers are automatically excluded from sending
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleSelectAllEligible}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-violet-300 dark:border-violet-700 bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 text-xs font-semibold cursor-pointer"
              >
                Select All Eligible ({partitionedAll.eligible.length})
              </button>
              {visibleEligibleCustomers.length !== partitionedAll.eligible.length && (
                <button
                  type="button"
                  onClick={handleSelectVisibleEligible}
                  className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  + Visible ({visibleEligibleCustomers.length})
                </button>
              )}
              <button
                type="button"
                onClick={handleDeselectAll}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Deselect All
              </button>
            </div>
          </div>

          {/* Search + Filters */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by customer name or mobile (+91 / 10 digits)..."
                className={`w-full pl-9 pr-3 py-2 rounded-lg border text-sm min-h-[44px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                    : 'bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400'
                }`}
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <select
                aria-label="Filter by WhatsApp consent"
                value={consentFilter}
                onChange={(e) => setConsentFilter(e.target.value as ConsentFilterOption)}
                className={`px-2.5 py-2 rounded-lg border text-xs min-h-[40px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-slate-200'
                    : 'bg-slate-50 border-slate-300 text-slate-800'
                }`}
              >
                <option value="yes">Consent: Eligible Only (Yes)</option>
                <option value="all">Consent: Show All (w/ Excluded)</option>
                <option value="no">Consent: Excluded Only (No)</option>
              </select>

              <select
                aria-label="Filter by Channel status"
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value as 'all' | WhatsAppChannelStatus)}
                className={`px-2.5 py-2 rounded-lg border text-xs min-h-[40px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-slate-200'
                    : 'bg-slate-50 border-slate-300 text-slate-800'
                }`}
              >
                <option value="all">Channel: All</option>
                <option value="following">Channel: Following</option>
                <option value="not_following">Channel: Not Following</option>
                <option value="unknown">Channel: Unknown</option>
              </select>

              <select
                aria-label="Filter by Group status"
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value as 'all' | WhatsAppGroupStatus)}
                className={`px-2.5 py-2 rounded-lg border text-xs min-h-[40px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-slate-200'
                    : 'bg-slate-50 border-slate-300 text-slate-800'
                }`}
              >
                <option value="all">Group: All</option>
                <option value="joined">Group: Joined</option>
                <option value="not_joined">Group: Not Joined</option>
                <option value="unknown">Group: Unknown</option>
              </select>

              <select
                aria-label="Filter by registration date"
                value={datePreset}
                onChange={(e) => setDatePreset(e.target.value as DatePresetOption)}
                className={`px-2.5 py-2 rounded-lg border text-xs min-h-[40px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-slate-200'
                    : 'bg-slate-50 border-slate-300 text-slate-800'
                }`}
              >
                <option value="all">Reg Date: Any</option>
                <option value="today">Registered Today</option>
                <option value="this_month">This Month</option>
                <option value="custom">Custom Date Range</option>
              </select>
            </div>

            {datePreset === 'custom' && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className={`px-2.5 py-2 rounded-lg border text-xs min-h-[40px] ${
                    isDarkMode
                      ? 'bg-slate-950 border-slate-700 text-slate-200'
                      : 'bg-slate-50 border-slate-300 text-slate-800'
                  }`}
                />
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className={`px-2.5 py-2 rounded-lg border text-xs min-h-[40px] ${
                    isDarkMode
                      ? 'bg-slate-950 border-slate-700 text-slate-200'
                      : 'bg-slate-50 border-slate-300 text-slate-800'
                  }`}
                />
              </div>
            )}

            {hasActiveFilters && (
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1">
                  <Filter className="w-3 h-3" />
                  Showing {filteredCustomers.length.toLocaleString('en-IN')} filtered customers
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setConsentFilter('yes');
                    setChannelFilter('all');
                    setGroupFilter('all');
                    setDatePreset('all');
                    setCustomFrom('');
                    setCustomTo('');
                  }}
                  className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  Reset Filters
                </button>
              </div>
            )}
          </div>

          {/* Recipient List */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden max-h-[380px] overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
            {filteredCustomers.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No customers match the current filter criteria.
              </div>
            ) : (
              filteredCustomers.map((c) => {
                const eligibility = evaluateCustomerCampaignEligibility(c);
                const isSelected = eligibility.eligible && selectedIds.has(c.id);

                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={!eligibility.eligible}
                    onClick={() => toggleCustomerSelection(c)}
                    className={`w-full px-3 py-2.5 flex items-start gap-3 text-left transition-colors ${
                      eligibility.eligible
                        ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        : 'cursor-not-allowed opacity-70 bg-slate-50/60 dark:bg-slate-950/60'
                    }`}
                  >
                    <span className="pt-0.5 shrink-0">
                      {!eligibility.eligible ? (
                        <Lock className="w-4 h-4 text-amber-500" />
                      ) : isSelected ? (
                        <CheckSquare className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                      ) : (
                        <Square className="w-4 h-4 text-slate-400" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {c.name}
                        </span>
                        <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                          {c.displayMobile}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span
                          className={
                            eligibility.eligible
                              ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                              : 'text-amber-600 dark:text-amber-400 font-semibold'
                          }
                        >
                          {eligibility.eligible ? 'Consent: Yes' : eligibility.reason}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Channel: {formatChannelLabel(c.whatsappChannelStatus)}</span>
                        <span aria-hidden="true">·</span>
                        <span>Group: {formatGroupLabel(c.whatsappGroupStatus)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatDateTimeReadable(c.registrationDate)}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Bottom Submit Bar */}
      <div
        className={`p-4 rounded-xl border space-y-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        {formError && (
          <div
            role="alert"
            className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200 text-xs font-medium flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {selectedCustomers.length.toLocaleString('en-IN')} eligible recipients selected · Official WhatsApp Click-to-Chat opens one customer at a time for manual sending.
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSubmitCampaign(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Save className="w-4 h-4" />
              <span>Save Draft</span>
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => handleSubmitCampaign(true)}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Send className="w-4 h-4" />
              <span>
                {isSaving
                  ? 'Starting Campaign...'
                  : `Start Campaign (${selectedCustomers.length})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
