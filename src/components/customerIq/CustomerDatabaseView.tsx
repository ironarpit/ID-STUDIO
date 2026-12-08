import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  UserPlus,
  Users,
  ArrowUpDown,
  Filter,
  X,
  Phone,
  Calendar,
} from 'lucide-react';
import {
  AnalyticsViewType,
  CustomerRecord,
  CustomerStatus,
  WhatsAppConsentStatus,
} from '../../types';
import { normalizeMobileSearchQuery } from '../../utils/customerStorage';
import {
  CustomerDetailModal,
  formatChannelLabel,
  formatDateTimeReadable,
  formatGroupLabel,
} from './CustomerDetailModal';

interface CustomerDatabaseViewProps {
  customers: CustomerRecord[];
  initialSearchQuery?: string;
  onNavigateView: (view: AnalyticsViewType) => void;
  onReloadCustomers: () => Promise<void>;
  isDarkMode?: boolean;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

type SortOption = 'date_desc' | 'date_asc' | 'name_asc' | 'name_desc';
type DateFilterPreset = 'all' | 'today' | 'this_month' | 'custom';
type CommunityFilter = 'all' | 'channel_following' | 'group_joined' | 'unknown_only';

function toLocalYmd(isoOrDate: string | Date): string {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export const CustomerDatabaseView: React.FC<CustomerDatabaseViewProps> = ({
  customers,
  initialSearchQuery = '',
  onNavigateView,
  onReloadCustomers,
  isDarkMode = false,
  showToast,
}) => {
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);
  const [sortBy, setSortBy] = useState<SortOption>('date_desc');
  const [consentFilter, setConsentFilter] = useState<'all' | WhatsAppConsentStatus>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | CustomerStatus>('all');
  const [communityFilter, setCommunityFilter] = useState<CommunityFilter>('all');
  const [datePreset, setDatePreset] = useState<DateFilterPreset>('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord | null>(null);
  const [openInEditMode, setOpenInEditMode] = useState(false);

  useEffect(() => {
    if (initialSearchQuery) {
      setSearchQuery(initialSearchQuery);
    }
  }, [initialSearchQuery]);

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const mobileDigits = q ? normalizeMobileSearchQuery(q) : '';
    const todayYmd = toLocalYmd(new Date());
    const monthPrefix = todayYmd.slice(0, 7);

    const list = customers.filter((c) => {
      if (q) {
        const matchesName = c.name.toLowerCase().includes(q);
        const matchesId = c.id.toLowerCase().includes(q);
        const matchesMob =
          (mobileDigits && c.normalizedMobile.includes(mobileDigits)) ||
          c.displayMobile.toLowerCase().includes(q);
        if (!matchesName && !matchesId && !matchesMob) return false;
      }

      if (consentFilter !== 'all' && c.whatsappConsent !== consentFilter) return false;
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;

      if (communityFilter === 'channel_following' && c.whatsappChannelStatus !== 'following') {
        return false;
      }
      if (communityFilter === 'group_joined' && c.whatsappGroupStatus !== 'joined') {
        return false;
      }
      if (
        communityFilter === 'unknown_only' &&
        (c.whatsappChannelStatus !== 'unknown' || c.whatsappGroupStatus !== 'unknown')
      ) {
        return false;
      }

      const regYmd = toLocalYmd(c.registrationDate || c.createdAt);
      if (datePreset === 'today' && regYmd !== todayYmd) return false;
      if (datePreset === 'this_month' && !regYmd.startsWith(monthPrefix)) return false;
      if (datePreset === 'custom') {
        if (customFrom && regYmd < customFrom) return false;
        if (customTo && regYmd > customTo) return false;
      }

      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'name_asc') return a.name.localeCompare(b.name);
      if (sortBy === 'name_desc') return b.name.localeCompare(a.name);
      const tA = new Date(a.registrationDate || a.createdAt).getTime();
      const tB = new Date(b.registrationDate || b.createdAt).getTime();
      return sortBy === 'date_asc' ? tA - tB : tB - tA;
    });

    return list;
  }, [
    customers,
    searchQuery,
    consentFilter,
    statusFilter,
    communityFilter,
    datePreset,
    customFrom,
    customTo,
    sortBy,
  ]);

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    consentFilter !== 'all' ||
    statusFilter !== 'all' ||
    communityFilter !== 'all' ||
    datePreset !== 'all';

  const clearFilters = () => {
    setSearchQuery('');
    setConsentFilter('all');
    setStatusFilter('all');
    setCommunityFilter('all');
    setDatePreset('all');
    setCustomFrom('');
    setCustomTo('');
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Top Bar */}
      <div
        className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
            <span>All Customers ({filteredCustomers.length.toLocaleString('en-IN')})</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Search, filter promotional consent, review WhatsApp statuses & manage authorized updates
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateView('customer_register')}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <UserPlus className="w-4 h-4" />
          <span>Register Customer</span>
        </button>
      </div>

      {/* Search & Filters */}
      <div
        className={`p-3.5 sm:p-4 rounded-xl border space-y-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          {/* Search Input */}
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, mobile, or Customer ID..."
              className={`w-full pl-9 pr-8 py-2 rounded-lg border text-sm min-h-[42px] ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                  : 'bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400'
              }`}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Consent Filter */}
          <div className="md:col-span-3">
            <select
              aria-label="Filter by WhatsApp consent"
              value={consentFilter}
              onChange={(e) => setConsentFilter(e.target.value as any)}
              className={`w-full px-3 py-2 rounded-lg border text-xs font-medium min-h-[42px] ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white'
                  : 'bg-white border-slate-300 text-slate-800'
              }`}
            >
              <option value="all">WhatsApp Consent: All</option>
              <option value="yes">Promotional Consent: Yes Only</option>
              <option value="no">No Consent Only</option>
              <option value="unknown">Consent Unknown Only</option>
            </select>
          </div>

          {/* Status Filter */}
          <div className="md:col-span-2">
            <select
              aria-label="Filter by customer status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className={`w-full px-3 py-2 rounded-lg border text-xs font-medium min-h-[42px] ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white'
                  : 'bg-white border-slate-300 text-slate-800'
              }`}
            >
              <option value="all">Status: All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>

          {/* Sort */}
          <div className="md:col-span-2 relative">
            <select
              aria-label="Sort customers"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className={`w-full px-3 py-2 rounded-lg border text-xs font-medium min-h-[42px] ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white'
                  : 'bg-white border-slate-300 text-slate-800'
              }`}
            >
              <option value="date_desc">Newest First</option>
              <option value="date_asc">Oldest First</option>
              <option value="name_asc">Name A–Z</option>
              <option value="name_desc">Name Z–A</option>
            </select>
          </div>
        </div>

        {/* Second row: Registration Date + Community Filters */}
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
          <div className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
            <Filter className="w-3.5 h-3.5" />
            <span>Date:</span>
          </div>

          <select
            aria-label="Filter by registration date"
            value={datePreset}
            onChange={(e) => setDatePreset(e.target.value as DateFilterPreset)}
            className={`px-2.5 py-1.5 rounded-lg border text-xs min-h-[36px] ${
              isDarkMode
                ? 'bg-slate-950 border-slate-700 text-white'
                : 'bg-white border-slate-300 text-slate-800'
            }`}
          >
            <option value="all">All Dates</option>
            <option value="today">Today</option>
            <option value="this_month">This Month</option>
            <option value="custom">Custom Range</option>
          </select>

          {datePreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="date"
                aria-label="From date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className={`px-2 py-1 rounded-lg border text-xs font-mono min-h-[36px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white'
                    : 'bg-white border-slate-300 text-slate-800'
                }`}
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                aria-label="To date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className={`px-2 py-1 rounded-lg border text-xs font-mono min-h-[36px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white'
                    : 'bg-white border-slate-300 text-slate-800'
                }`}
              />
            </div>
          )}

          <select
            aria-label="Filter by WhatsApp community status"
            value={communityFilter}
            onChange={(e) => setCommunityFilter(e.target.value as CommunityFilter)}
            className={`px-2.5 py-1.5 rounded-lg border text-xs min-h-[36px] ${
              isDarkMode
                ? 'bg-slate-950 border-slate-700 text-white'
                : 'bg-white border-slate-300 text-slate-800'
            }`}
          >
            <option value="all">Community: All</option>
            <option value="channel_following">Channel: Following</option>
            <option value="group_joined">Group: Joined</option>
            <option value="unknown_only">Channel & Group: Unknown</option>
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* Empty State */}
      {filteredCustomers.length === 0 ? (
        <div
          className={`p-8 rounded-xl border text-center space-y-3 ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <Users className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            {customers.length === 0
              ? 'Customer database is empty'
              : 'No customers match your search or filters'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {customers.length === 0
              ? 'Register your first customer or import a JSON/CSV customer file.'
              : 'Adjust filters or clear your search query to view customers.'}
          </p>
          <div className="flex justify-center gap-2 pt-1">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Clear Filters
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigateView('customer_register')}
                className="min-h-[42px] px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
              >
                Register Customer
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div
            className={`hidden md:block rounded-xl border overflow-hidden ${
              isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
            }`}
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr
                    className={`border-b text-[11px] font-semibold text-slate-500 dark:text-slate-400 ${
                      isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <th className="py-2.5 px-3.5">Customer</th>
                    <th className="py-2.5 px-3">Mobile</th>
                    <th className="py-2.5 px-3">Registered</th>
                    <th className="py-2.5 px-3">WA Consent</th>
                    <th className="py-2.5 px-3">Channel</th>
                    <th className="py-2.5 px-3">Group</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredCustomers.map((cust) => (
                    <tr
                      key={cust.id}
                      onClick={() => {
                        setOpenInEditMode(false);
                        setSelectedCustomer(cust);
                      }}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                    >
                      <td className="py-2.5 px-3.5">
                        <p className="font-semibold text-slate-900 dark:text-white text-sm">
                          {cust.name}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {cust.id}
                        </p>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {cust.displayMobile}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {formatDateTimeReadable(cust.registrationDate)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            cust.whatsappConsent === 'yes'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : cust.whatsappConsent === 'no'
                              ? 'text-slate-500 dark:text-slate-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {cust.whatsappConsent === 'yes' ? 'Yes' : cust.whatsappConsent === 'no' ? 'No' : 'Unknown'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatChannelLabel(cust.whatsappChannelStatus)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {formatGroupLabel(cust.whatsappGroupStatus)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            cust.status === 'active'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {cust.status === 'active' ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td
                        className="py-2.5 px-3.5 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setOpenInEditMode(false);
                            setSelectedCustomer(cust);
                          }}
                          className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline cursor-pointer mr-3"
                        >
                          View
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenInEditMode(true);
                            setSelectedCustomer(cust);
                          }}
                          className="text-slate-700 dark:text-slate-300 font-semibold hover:underline cursor-pointer"
                        >
                          Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Responsive Card List (320px-430px safe, zero overflow) */}
          <div className="md:hidden space-y-2">
            {filteredCustomers.map((cust) => (
              <div
                key={cust.id}
                onClick={() => {
                  setOpenInEditMode(false);
                  setSelectedCustomer(cust);
                }}
                className={`p-3.5 rounded-xl border space-y-2 cursor-pointer ${
                  isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {cust.name}
                    </h3>
                    <p className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 flex items-center gap-1 mt-0.5">
                      <Phone className="w-3 h-3 shrink-0 text-slate-400" />
                      <span>{cust.displayMobile}</span>
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold shrink-0 ${
                      cust.status === 'active'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {cust.status === 'active' ? 'Active' : 'Inactive'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono tabular-nums flex items-center gap-1">
                    <Calendar className="w-3 h-3" />
                    {formatDateTimeReadable(cust.registrationDate)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Consent:{' '}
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
            ))}
          </div>
        </>
      )}

      {/* Detail / Edit Modal */}
      <CustomerDetailModal
        customer={selectedCustomer}
        isOpen={Boolean(selectedCustomer)}
        initialEditMode={openInEditMode}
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
