import React, { useMemo, useState } from 'react';
import {
  UserPlus,
  Search,
  Users,
  Upload,
  Download,
  ArrowRight,
  MessageSquare,
  Calendar,
  CheckCircle2,
  Phone,
  Zap,
} from 'lucide-react';
import {
  AnalyticsViewType,
  CustomerDashboardStats,
  CustomerRecord,
} from '../../types';
import {
  normalizeMobileSearchQuery,
} from '../../utils/customerStorage';
import { CustomerDetailModal, formatChannelLabel, formatDateTimeReadable, formatGroupLabel } from './CustomerDetailModal';

interface CustomerIQDashboardProps {
  customers: CustomerRecord[];
  stats: CustomerDashboardStats;
  activeCampaignsCount?: number;
  onNavigateView: (view: AnalyticsViewType) => void;
  onOpenSearchInDatabase: (query: string) => void;
  onReloadCustomers: () => Promise<void>;
  isDarkMode?: boolean;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

export const CustomerIQDashboard: React.FC<CustomerIQDashboardProps> = ({
  customers,
  stats,
  activeCampaignsCount = 0,
  onNavigateView,
  onOpenSearchInDatabase,
  onReloadCustomers,
  isDarkMode = false,
  showToast,
}) => {
  const [quickQuery, setQuickQuery] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord | null>(null);

  const quickResults = useMemo(() => {
    const q = quickQuery.trim().toLowerCase();
    if (!q) return [];
    const mobileQuery = normalizeMobileSearchQuery(q);
    return customers
      .filter((c) => {
        if (c.name.toLowerCase().includes(q)) return true;
        if (c.id.toLowerCase().includes(q)) return true;
        if (mobileQuery && c.normalizedMobile.includes(mobileQuery)) return true;
        if (c.displayMobile.toLowerCase().includes(q)) return true;
        return false;
      })
      .slice(0, 6);
  }, [customers, quickQuery]);

  const recentRegistrations = useMemo(() => {
    return [...customers]
      .sort(
        (a, b) =>
          new Date(b.registrationDate || b.createdAt).getTime() -
          new Date(a.registrationDate || a.createdAt).getTime()
      )
      .slice(0, 8);
  }, [customers]);

  const kpiCards = [
    {
      label: 'Total Unique Customers',
      value: stats.totalCustomers,
      sub: `${stats.activeCustomers} active · ${stats.inactiveCustomers} inactive`,
      accent: 'text-indigo-600 dark:text-indigo-400',
    },
    {
      label: 'New Customers Today',
      value: stats.newTodayCount,
      sub: 'Registered today (local)',
      accent: 'text-emerald-600 dark:text-emerald-400',
    },
    {
      label: 'New This Month',
      value: stats.newThisMonthCount,
      sub: 'Current calendar month',
      accent: 'text-violet-600 dark:text-violet-400',
    },
    {
      label: 'WhatsApp Consent Given',
      value: stats.whatsappConsentCount,
      sub:
        stats.totalCustomers > 0
          ? `${Math.round((stats.whatsappConsentCount / stats.totalCustomers) * 100)}% opted in`
          : 'Explicit opt-in tracked',
      accent: 'text-emerald-600 dark:text-emerald-400',
    },
    {
      label: 'Channel Followers',
      value: stats.channelFollowingCount,
      sub: `Manual · ${stats.groupJoinedCount} group joined`,
      accent: 'text-slate-900 dark:text-white',
    },
  ];

  return (
    <div className="space-y-4 sm:space-y-5 animate-fade-in">
      {/* Module Header */}
      <div
        className={`p-4 sm:p-5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight">
              CONNECT IQ
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Customer database, quick registration, customer engagement &amp; WhatsApp communication · Offline-first
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigateView('customer_quick_entry')}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 active:bg-violet-800 text-white text-xs sm:text-sm font-semibold cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Zap className="w-4 h-4 shrink-0" />
            <span>Quick Entry (POS)</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateView('customer_register')}
            className={`w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border text-xs sm:text-sm font-semibold cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap ${
              isDarkMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-750 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
            }`}
          >
            <UserPlus className="w-4 h-4 shrink-0 text-violet-600 dark:text-violet-400" />
            <span>Full Registration</span>
          </button>
        </div>
      </div>

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3">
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

      {/* Quick Search + Main Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4">
        {/* Fast Billing Counter Search */}
        <div
          className={`lg:col-span-7 p-4 rounded-xl border space-y-3 ${
            isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">
              Search Customer
            </h2>
            <button
              type="button"
              onClick={() => onOpenSearchInDatabase(quickQuery)}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              Open Full Search
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && quickQuery.trim()) {
                    onOpenSearchInDatabase(quickQuery.trim());
                  }
                }}
                placeholder="Search by mobile (+91 / 0 / 10 digits) or customer name..."
                className={`w-full pl-9 pr-3 py-2.5 rounded-lg border text-sm min-h-[44px] ${
                  isDarkMode
                    ? 'bg-[#131927] border-[#334155] text-[#F8FAFC] placeholder-[#94A3B8]'
                    : 'bg-white border-[#E2E8F0] text-[#171D2A] placeholder-[#64748B]'
                }`}
              />
            </div>
            <button
              type="button"
              onClick={() => onOpenSearchInDatabase(quickQuery.trim())}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer whitespace-nowrap shrink-0"
            >
              Search All
            </button>
          </div>

          {quickQuery.trim() && (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-2.5">
              {quickResults.length === 0 ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 py-1">
                  <span>No matching customer found for "{quickQuery.trim()}".</span>
                  <button
                    type="button"
                    onClick={() => onNavigateView('customer_register')}
                    className="text-violet-600 dark:text-violet-400 font-semibold hover:underline cursor-pointer text-left sm:text-right"
                  >
                    Register New Customer
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {quickResults.map((cust) => (
                    <button
                      key={cust.id}
                      type="button"
                      onClick={() => setSelectedCustomer(cust)}
                      className="w-full py-2 px-1.5 flex items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 rounded-lg transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {cust.name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                          {cust.displayMobile} · Consent: {cust.whatsappConsent === 'yes' ? 'Yes' : cust.whatsappConsent === 'no' ? 'No' : 'Unknown'}
                        </p>
                      </div>
                      <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Quick Module Actions */}
        <div
          className={`lg:col-span-5 p-4 rounded-xl border space-y-2.5 ${
            isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
          }`}
        >
          <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">
            Quick Actions
          </h2>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onNavigateView('customer_quick_entry')}
              className="col-span-2 min-h-[48px] p-3 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold flex items-center justify-between gap-2 cursor-pointer text-left"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Zap className="w-4 h-4 shrink-0" />
                <span className="truncate">Counter Quick Entry (POS)</span>
              </span>
              <span className="text-[11px] font-mono opacity-90 shrink-0">Keyboard-First</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateView('customer_register')}
              className={`min-h-[48px] p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer text-left ${
                isDarkMode
                  ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-750'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <UserPlus className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
              <span className="truncate">Full Form</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateView('customer_list')}
              className={`min-h-[48px] p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer text-left ${
                isDarkMode
                  ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-750'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <Users className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span className="truncate">All Customers</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateView('customer_import_export')}
              className={`min-h-[48px] p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer text-left ${
                isDarkMode
                  ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-750'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <Upload className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="truncate">Import Customers</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateView('customer_import_export')}
              className={`min-h-[48px] p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 cursor-pointer text-left ${
                isDarkMode
                  ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-750'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <Download className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
              <span className="truncate">Export Customers</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateView('customer_campaigns')}
              className={`col-span-2 min-h-[48px] p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 cursor-pointer text-left ${
                isDarkMode
                  ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-750'
                  : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <MessageSquare className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
                <span className="truncate">WhatsApp Campaigns</span>
              </span>
              <span className="text-[11px] font-mono tabular-nums text-violet-600 dark:text-violet-400 shrink-0">
                {activeCampaignsCount > 0 ? `${activeCampaignsCount} active` : 'Open Manager'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Recent Registrations */}
      <div
        className={`rounded-xl border overflow-hidden ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-white">
              Recent Registrations
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Latest unique customers stored locally on this device
            </p>
          </div>
          {customers.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigateView('customer_list')}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              View All ({customers.length.toLocaleString('en-IN')})
            </button>
          )}
        </div>

        {recentRegistrations.length === 0 ? (
          <div className="p-6 text-center space-y-3">
            <Users className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                No customers registered yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Register your first customer at the billing counter or import a customer list from another ID STUDIO device.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onNavigateView('customer_register')}
                className="min-h-[42px] px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
              >
                Register First Customer
              </button>
              <button
                type="button"
                onClick={() => onNavigateView('customer_import_export')}
                className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Import Customer File
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {recentRegistrations.map((cust) => (
              <button
                key={cust.id}
                type="button"
                onClick={() => setSelectedCustomer(cust)}
                className="w-full px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {cust.name}
                    </span>
                    <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0 flex items-center gap-1">
                      <Phone className="w-3 h-3 text-slate-400" />
                      {cust.displayMobile}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums flex items-center gap-1">
                      <Calendar className="w-3 h-3" />
                      {formatDateTimeReadable(cust.registrationDate)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      WhatsApp Consent:{' '}
                      <strong
                        className={
                          cust.whatsappConsent === 'yes'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : cust.whatsappConsent === 'no'
                            ? 'text-slate-600 dark:text-slate-300'
                            : 'text-amber-600 dark:text-amber-400'
                        }
                      >
                        {cust.whatsappConsent === 'yes' ? 'Yes' : cust.whatsappConsent === 'no' ? 'No' : 'Unknown'}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Channel: {formatChannelLabel(cust.whatsappChannelStatus)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Group: {formatGroupLabel(cust.whatsappGroupStatus)}</span>
                  </div>
                </div>
                <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 shrink-0 self-start sm:self-center">
                  Details
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Shared Customer Detail Modal */}
      <CustomerDetailModal
        customer={selectedCustomer}
        isOpen={Boolean(selectedCustomer)}
        isDarkMode={isDarkMode}
        onClose={() => setSelectedCustomer(null)}
        onCustomerUpdated={async (updated) => {
          setSelectedCustomer(updated);
          await onReloadCustomers();
        }}
        onCustomerDeleted={async () => {
          setSelectedCustomer(null);
          await onReloadCustomers();
        }}
        showToast={showToast}
      />
    </div>
  );
};
