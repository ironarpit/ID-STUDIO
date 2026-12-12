import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Users,
  Filter,
  X,
  Phone,
  Calendar,
  Upload,
  Download,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  AnalyticsViewType,
  CustomerDashboardStats,
  CustomerImportConflictResolution,
  CustomerImportPreview,
  CustomerImportResult,
  CustomerRecord,
  CustomerStatus,
  CustomerVisitRecord,
  WhatsAppConsentStatus,
} from '../../types';
import { getBusinessDateIST } from '../../utils/businessDay';
import {
  canConfirmCustomerDelete,
  deleteCustomersAuthorized,
  formatBusinessDateDDMMYYYY,
  getUniqueCustomerIdsFromVisits,
  matchesCustomerVisitFilter,
} from '../../utils/customerStorage';
import {
  executeCustomerImport,
  exportCustomersFile,
  formatEntryTimeIST,
  formatFallbackDisplayMobile,
  parseCustomerImportFile,
  previewCustomerImport,
} from '../../utils/customerImportExport';
import { CustomerDetailModal } from './CustomerDetailModal';

interface CustomerDatabaseViewProps {
  customers: CustomerRecord[];
  visits: CustomerVisitRecord[];
  stats: CustomerDashboardStats;
  onNavigateView: (view: AnalyticsViewType) => void;
  onReloadCustomers: () => Promise<void>;
  isDarkMode?: boolean;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

type SortOption = 'date_desc' | 'date_asc' | 'name_asc' | 'name_desc';
type CommunityFilter = 'all' | 'channel_following' | 'group_joined' | 'unknown_only';

interface VisitDisplayRow {
  visit: CustomerVisitRecord;
  customer: CustomerRecord | null;
  displayMobile: string;
  totalVisits: number;
}

interface DeleteDialogState {
  mode: 'single' | 'selected' | 'all';
  customerIds: string[];
  totalVisits: number;
  singleLabel?: string;
  scopeLabel?: string;
}

export const CustomerDatabaseView: React.FC<CustomerDatabaseViewProps> = ({
  customers,
  visits,
  stats,
  onNavigateView,
  onReloadCustomers,
  isDarkMode = false,
  showToast,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectAllDesktopRef = useRef<HTMLInputElement | null>(null);
  const selectAllMobileRef = useRef<HTMLInputElement | null>(null);
  const todayBusinessDate = useMemo(() => getBusinessDateIST(new Date()), []);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('date_desc');
  const [consentFilter, setConsentFilter] = useState<'all' | WhatsAppConsentStatus>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | CustomerStatus>('all');
  const [communityFilter, setCommunityFilter] = useState<CommunityFilter>('all');

  // Shared business-date filter used by both the visit list and the Export button
  const [selectedBusinessDate, setSelectedBusinessDate] = useState(() => getBusinessDateIST(new Date()));
  const [showAllDates, setShowAllDates] = useState(false);

  const [selectedCustomer, setSelectedCustomer] = useState<CustomerRecord | null>(null);
  const [openInEditMode, setOpenInEditMode] = useState(false);

  const [selectedCustomerIds, setSelectedCustomerIds] = useState<Set<string>>(() => new Set());
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isBackingUpBeforeDelete, setIsBackingUpBeforeDelete] = useState(false);
  const [deleteBackupStatus, setDeleteBackupStatus] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const [isExporting, setIsExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ text: string; isEmpty: boolean } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<CustomerImportPreview | null>(null);
  const [conflictResolutions, setConflictResolutions] = useState<
    Record<string, CustomerImportConflictResolution>
  >({});
  const [isImporting, setIsImporting] = useState(false);
  const [importResult, setImportResult] = useState<CustomerImportResult | null>(null);

  const handleExport = async () => {
    const scope = showAllDates ? 'all' : selectedBusinessDate.trim();
    if (!scope) return;
    setExportError(null);
    setExportMessage(null);
    setIsExporting(true);
    try {
      const res = await exportCustomersFile(scope);
      const isEmpty = res.totalExported === 0;
      setExportMessage({ text: res.message, isEmpty });
      showToast?.(res.message, isEmpty ? 'info' : 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to export visits as CSV.';
      setExportError(msg);
      showToast?.(msg, 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    setImportPreview(null);
    setImportResult(null);
    setConflictResolutions({});
    setIsParsing(true);

    try {
      const parsed = await parseCustomerImportFile(file);
      const nextPreview = previewCustomerImport(parsed, customers, file.name);
      const initialChoices: Record<string, CustomerImportConflictResolution> = {};
      for (const item of nextPreview.items) {
        if (item.rowStatus === 'conflict') {
          initialChoices[item.rowKey] = 'skip';
        }
      }
      setConflictResolutions(initialChoices);
      setImportPreview(nextPreview);
    } catch (err: any) {
      setParseError(err?.message || 'Unable to parse selected customer file.');
    } finally {
      setIsParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (!importPreview) return;
    setIsImporting(true);
    setParseError(null);
    try {
      const result = await executeCustomerImport(importPreview, conflictResolutions);
      setImportResult(result);
      await onReloadCustomers();
      showToast?.(
        `Customer import complete: ${result.added} added, ${result.updated} updated, ${result.skipped} skipped.`,
        result.errors > 0 ? 'info' : 'success'
      );
    } catch (err: any) {
      setParseError(err?.message || 'Failed to execute customer import.');
    } finally {
      setIsImporting(false);
    }
  };

  const resetImportFlow = () => {
    setImportPreview(null);
    setImportResult(null);
    setParseError(null);
    setConflictResolutions({});
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const conflictItems = importPreview?.items.filter((i) => i.rowStatus === 'conflict') || [];
  const invalidItems = importPreview?.items.filter((i) => i.rowStatus === 'invalid') || [];

  const { customerById, customerByMobile } = useMemo(() => {
    const byId = new Map<string, CustomerRecord>();
    const byMobile = new Map<string, CustomerRecord>();
    for (const c of customers) {
      if (c.id) byId.set(c.id, c);
      if (c.normalizedMobile) byMobile.set(c.normalizedMobile, c);
    }
    return { customerById: byId, customerByMobile: byMobile };
  }, [customers]);

  const visitCountByKey = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of visits) {
      const key = v.normalized_mobile || v.customer_id;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [visits]);

  const isSearching = Boolean(searchQuery.trim());

  const filteredVisits = useMemo<VisitDisplayRow[]>(() => {
    const filterOptions = {
      searchQuery,
      showAllDates,
      selectedBusinessDate,
      consentFilter,
      statusFilter,
      communityFilter,
    };

    const rows: VisitDisplayRow[] = [];
    for (const v of visits) {
      const customer =
        customerById.get(v.customer_id) ||
        customerByMobile.get(v.normalized_mobile) ||
        null;
      const displayMobile =
        customer?.displayMobile ||
        customer?.mobileRaw ||
        formatFallbackDisplayMobile(v.normalized_mobile);

      if (!matchesCustomerVisitFilter(v, customer, displayMobile, filterOptions)) {
        continue;
      }

      const countKey = v.normalized_mobile || v.customer_id;
      rows.push({
        visit: v,
        customer,
        displayMobile,
        totalVisits: visitCountByKey.get(countKey) || 1,
      });
    }

    rows.sort((a, b) => {
      if (sortBy === 'name_asc') return (a.visit.name || '').localeCompare(b.visit.name || '');
      if (sortBy === 'name_desc') return (b.visit.name || '').localeCompare(a.visit.name || '');
      const tA = new Date(a.visit.registrationDate || a.visit.createdAt).getTime() || 0;
      const tB = new Date(b.visit.registrationDate || b.visit.createdAt).getTime() || 0;
      return sortBy === 'date_asc' ? tA - tB : tB - tA;
    });

    return rows;
  }, [
    visits,
    customerById,
    customerByMobile,
    visitCountByKey,
    searchQuery,
    showAllDates,
    selectedBusinessDate,
    consentFilter,
    statusFilter,
    communityFilter,
    sortBy,
  ]);

  const visibleCustomerIds = useMemo(
    () => getUniqueCustomerIdsFromVisits(filteredVisits.map((row) => row.visit)),
    [filteredVisits]
  );

  const visibleCustomerIdSet = useMemo(() => new Set(visibleCustomerIds), [visibleCustomerIds]);

  useEffect(() => {
    setSelectedCustomerIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleCustomerIdSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [visibleCustomerIdSet]);

  const selectedVisibleIds = useMemo(
    () => visibleCustomerIds.filter((id) => selectedCustomerIds.has(id)),
    [visibleCustomerIds, selectedCustomerIds]
  );

  const allVisibleSelected =
    visibleCustomerIds.length > 0 && selectedVisibleIds.length === visibleCustomerIds.length;
  const someVisibleSelected =
    selectedVisibleIds.length > 0 && selectedVisibleIds.length < visibleCustomerIds.length;

  useEffect(() => {
    if (selectAllDesktopRef.current) {
      selectAllDesktopRef.current.indeterminate = someVisibleSelected;
    }
    if (selectAllMobileRef.current) {
      selectAllMobileRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const countVisitsForCustomerIds = (ids: string[]): number => {
    const idSet = new Set(ids);
    const mobileSet = new Set<string>();
    for (const id of ids) {
      const c = customerById.get(id);
      if (c?.normalizedMobile) mobileSet.add(c.normalizedMobile);
    }
    let count = 0;
    for (const v of visits) {
      if (
        (v.customer_id && idSet.has(v.customer_id)) ||
        (v.normalized_mobile && mobileSet.has(v.normalized_mobile))
      ) {
        count++;
      }
    }
    return count;
  };

  const toggleCustomerSelection = (customerId: string) => {
    if (!customerId) return;
    setSelectedCustomerIds((prev) => {
      const next = new Set(prev);
      if (next.has(customerId)) next.delete(customerId);
      else next.add(customerId);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedCustomerIds(new Set());
    } else {
      setSelectedCustomerIds(new Set(visibleCustomerIds));
    }
  };

  const buildActiveScopeLabel = (): string => {
    const hasNarrowingFilters =
      isSearching ||
      consentFilter !== 'all' ||
      statusFilter !== 'all' ||
      communityFilter !== 'all';
    if (showAllDates && !hasNarrowingFilters) {
      return 'across all dates in Connect IQ';
    }
    if (!isSearching && !showAllDates && !hasNarrowingFilters) {
      return `for business day ${formatBusinessDateDDMMYYYY(selectedBusinessDate)} (IST)`;
    }
    if (isSearching) {
      return 'matching your current search and filters';
    }
    if (showAllDates) {
      return 'matching your active filters across all dates';
    }
    return `matching your active filters for business day ${formatBusinessDateDDMMYYYY(
      selectedBusinessDate
    )} (IST)`;
  };

  const openDeleteDialog = (next: DeleteDialogState) => {
    setDeleteConfirmInput('');
    setDeleteError(null);
    setDeleteBackupStatus(null);
    setDeleteDialog(next);
  };

  const closeDeleteDialog = () => {
    if (isDeleting) return;
    setDeleteDialog(null);
    setDeleteConfirmInput('');
    setDeleteError(null);
    setDeleteBackupStatus(null);
  };

  const openSingleDeleteDialog = (
    visit: CustomerVisitRecord,
    customer: CustomerRecord | null,
    displayMobile: string
  ) => {
    const targetId = (customer?.id || visit.customer_id || '').trim();
    if (!targetId) return;
    openDeleteDialog({
      mode: 'single',
      customerIds: [targetId],
      totalVisits: countVisitsForCustomerIds([targetId]),
      singleLabel: `${customer?.name || visit.name} (${displayMobile})`,
    });
  };

  const openSelectedDeleteDialog = () => {
    if (selectedVisibleIds.length === 0) return;
    openDeleteDialog({
      mode: 'selected',
      customerIds: [...selectedVisibleIds],
      totalVisits: countVisitsForCustomerIds(selectedVisibleIds),
    });
  };

  const openDeleteAllDialog = () => {
    if (visibleCustomerIds.length === 0) return;
    openDeleteDialog({
      mode: 'all',
      customerIds: [...visibleCustomerIds],
      totalVisits: countVisitsForCustomerIds(visibleCustomerIds),
      scopeLabel: buildActiveScopeLabel(),
    });
  };

  const backupExportScope = isSearching || showAllDates ? 'all' : selectedBusinessDate.trim();

  const handleBackupBeforeDelete = async () => {
    if (!backupExportScope) return;
    setIsBackingUpBeforeDelete(true);
    setDeleteBackupStatus(null);
    try {
      const res = await exportCustomersFile(backupExportScope);
      setDeleteBackupStatus({ text: res.message, isError: false });
      showToast?.(res.message, res.totalExported === 0 ? 'info' : 'success');
    } catch (err: any) {
      const msg = err?.message || 'Failed to download backup export.';
      setDeleteBackupStatus({ text: msg, isError: true });
      showToast?.(msg, 'error');
    } finally {
      setIsBackingUpBeforeDelete(false);
    }
  };

  const isDeleteConfirmEnabled = Boolean(
    deleteDialog &&
      !isDeleting &&
      canConfirmCustomerDelete({
        mode: deleteDialog.mode,
        targetCount: deleteDialog.customerIds.length,
        typedText: deleteConfirmInput,
      })
  );

  const handleConfirmDelete = async () => {
    if (!deleteDialog || !isDeleteConfirmEnabled) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const result = await deleteCustomersAuthorized(deleteDialog.customerIds, {
        authorized: true,
      });
      const removedSet = new Set(deleteDialog.customerIds);
      setSelectedCustomerIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          if (!removedSet.has(id)) next.add(id);
        }
        return next;
      });
      if (selectedCustomer && removedSet.has(selectedCustomer.id)) {
        setSelectedCustomer(null);
      }
      setDeleteDialog(null);
      setDeleteConfirmInput('');
      setDeleteBackupStatus(null);
      await onReloadCustomers();
      const customerWord = result.deletedCustomers === 1 ? 'customer' : 'customers';
      const visitWord = result.deletedVisits === 1 ? 'visit' : 'visits';
      showToast?.(
        `Deleted ${result.deletedCustomers} ${customerWord} and ${result.deletedVisits} ${visitWord}.`,
        'success'
      );
    } catch (err: any) {
      const msg = err?.message || 'Failed to delete customer records.';
      setDeleteError(msg);
      showToast?.(msg, 'error');
    } finally {
      setIsDeleting(false);
    }
  };

  const hasActiveFilters =
    isSearching ||
    consentFilter !== 'all' ||
    statusFilter !== 'all' ||
    communityFilter !== 'all' ||
    showAllDates ||
    selectedBusinessDate !== todayBusinessDate;

  const clearFilters = () => {
    setSearchQuery('');
    setConsentFilter('all');
    setStatusFilter('all');
    setCommunityFilter('all');
    setSelectedBusinessDate(todayBusinessDate);
    setShowAllDates(false);
  };

  return (
    <div className="space-y-4 animate-fade-in">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.csv,application/json,text/csv"
        onChange={handleFileSelected}
        className="hidden"
      />

      {/* Top Bar */}
      <div
        className={`p-3.5 sm:p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="min-w-0">
          <h1 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
            <span>All Customers ({filteredVisits.length.toLocaleString('en-IN')})</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {isSearching
              ? `Showing all matching visits across all dates · ${visits.length.toLocaleString('en-IN')} total visits`
              : showAllDates
              ? `Showing visits for all dates · ${customers.length.toLocaleString('en-IN')} unique customers`
              : `Showing visits for business date ${selectedBusinessDate} (IST) · ${customers.length.toLocaleString('en-IN')} unique customers`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isParsing}
            onClick={() => fileInputRef.current?.click()}
            className={`min-h-[40px] px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 ${
              isDarkMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
            }`}
          >
            <Upload className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>{isParsing ? 'Reading...' : 'Import'}</span>
          </button>
          <button
            type="button"
            disabled={isExporting || (!showAllDates && !selectedBusinessDate)}
            onClick={() => void handleExport()}
            className="min-h-[40px] px-3 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>
              {isExporting
                ? 'Exporting...'
                : showAllDates
                ? 'Export (All dates)'
                : `Export (${selectedBusinessDate})`}
            </span>
          </button>
        </div>
      </div>

      {/* Export feedback banners */}
      {exportMessage && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
            exportMessage.isEmpty
              ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200'
              : 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            {exportMessage.isEmpty ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            )}
            <span className="break-words">{exportMessage.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setExportMessage(null)}
            className="text-[11px] font-semibold underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}
      {exportError && (
        <div className="px-3.5 py-2.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{exportError}</span>
          </span>
          <button
            type="button"
            onClick={() => setExportError(null)}
            className="text-[11px] font-semibold underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Inline Safe Import Preview, Conflict Review & Result Panel */}
      {(parseError || importPreview || importResult) && (
        <div
          className={`p-4 rounded-xl border space-y-4 ${
            isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Upload className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Import Customers</span>
            </h2>
            <button
              type="button"
              onClick={resetImportFlow}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Close</span>
            </button>
          </div>

          {parseError && (
            <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{parseError}</span>
            </div>
          )}

          {importPreview && !importResult && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-slate-200 dark:border-slate-800 pb-2">
                <span className="font-semibold text-slate-900 dark:text-white">
                  File: <span className="font-mono">{importPreview.fileName}</span> ({importPreview.fileType.toUpperCase()})
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  Review counts before confirming import
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-center">
                <div className={`p-2 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'}`}>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Total in File</span>
                  <strong className="text-base font-mono tabular-nums text-slate-900 dark:text-white">
                    {importPreview.totalRecordsInFile}
                  </strong>
                </div>
                <div className={`p-2 rounded-lg border ${isDarkMode ? 'border-emerald-900 bg-emerald-950/30' : 'border-emerald-200 bg-emerald-50'}`}>
                  <span className="text-[11px] text-emerald-700 dark:text-emerald-300 block">New to Add</span>
                  <strong className="text-base font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                    {importPreview.newCustomersCount}
                  </strong>
                </div>
                <div className={`p-2 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'}`}>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Existing</span>
                  <strong className="text-base font-mono tabular-nums text-slate-900 dark:text-white">
                    {importPreview.existingCustomersCount}
                  </strong>
                </div>
                <div className={`p-2 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'}`}>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 block">File Dupes</span>
                  <strong className="text-base font-mono tabular-nums text-slate-700 dark:text-slate-200">
                    {importPreview.duplicateRecordsInFileCount}
                  </strong>
                </div>
                <div className={`p-2 rounded-lg border ${isDarkMode ? 'border-amber-900 bg-amber-950/30' : 'border-amber-200 bg-amber-50'}`}>
                  <span className="text-[11px] text-amber-700 dark:text-amber-300 block">Conflicts</span>
                  <strong className="text-base font-mono tabular-nums text-amber-700 dark:text-amber-300">
                    {importPreview.conflictsCount}
                  </strong>
                </div>
                <div className={`p-2 rounded-lg border ${isDarkMode ? 'border-rose-900 bg-rose-950/30' : 'border-rose-200 bg-rose-50'}`}>
                  <span className="text-[11px] text-rose-700 dark:text-rose-300 block">Invalid</span>
                  <strong className="text-base font-mono tabular-nums text-rose-700 dark:text-rose-300">
                    {importPreview.invalidRecordsCount}
                  </strong>
                </div>
              </div>

              {conflictItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>Conflicts Requiring Review ({conflictItems.length})</span>
                    </h3>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          const next = { ...conflictResolutions };
                          conflictItems.forEach((c) => {
                            next[c.rowKey] = 'skip';
                          });
                          setConflictResolutions(next);
                        }}
                        className="text-slate-600 dark:text-slate-300 hover:underline font-medium cursor-pointer"
                      >
                        Keep All Existing
                      </button>
                      <span className="text-slate-400">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          const next = { ...conflictResolutions };
                          conflictItems.forEach((c) => {
                            next[c.rowKey] = 'update_existing';
                          });
                          setConflictResolutions(next);
                        }}
                        className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
                      >
                        Approve All Updates
                      </button>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-60 overflow-y-auto">
                    {conflictItems.map((item) => {
                      const choice = conflictResolutions[item.rowKey] || 'skip';
                      return (
                        <div key={item.rowKey} className="p-2.5 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <p className="font-semibold text-slate-900 dark:text-white">
                              Row {item.rowNumber} ·{' '}
                              <span className="font-mono">{item.candidate?.displayMobile}</span>
                            </p>
                            <p className="text-slate-600 dark:text-slate-300 mt-0.5">{item.reason}</p>
                          </div>
                          <select
                            value={choice}
                            onChange={(e) =>
                              setConflictResolutions((prev) => ({
                                ...prev,
                                [item.rowKey]: e.target.value as CustomerImportConflictResolution,
                              }))
                            }
                            className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold shrink-0 min-h-[36px] ${
                              isDarkMode
                                ? 'bg-slate-950 border-slate-700 text-white'
                                : 'bg-white border-slate-300 text-slate-900'
                            }`}
                          >
                            <option value="skip">Skip (Keep Existing)</option>
                            <option value="update_existing">
                              Update Details (Preserve ID &amp; Reg Date)
                            </option>
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {invalidItems.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                    Invalid Rows ({invalidItems.length} will be skipped with errors):
                  </p>
                  <div className="max-h-32 overflow-y-auto border border-rose-200 dark:border-rose-900 rounded-lg divide-y divide-rose-100 dark:divide-rose-900/50 text-xs">
                    {invalidItems.map((item) => (
                      <div key={item.rowKey} className="px-3 py-1.5 text-rose-700 dark:text-rose-300">
                        Row {item.rowNumber}: {item.reason}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={resetImportFlow}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={handleConfirmImport}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>{isImporting ? 'Importing...' : 'Confirm Safe Import'}</span>
                </button>
              </div>
            </div>
          )}

          {importResult && (
            <div className="space-y-3">
              <div className="p-3 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 flex items-center gap-2 text-xs">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-semibold text-slate-900 dark:text-white">
                  Import complete: {importResult.added} added, {importResult.updated} updated, {importResult.skipped} skipped, {importResult.errors} errors.
                </span>
              </div>

              {importResult.errorDetails.length > 0 && (
                <div className="max-h-32 overflow-y-auto border border-rose-200 dark:border-rose-900 rounded-lg divide-y divide-rose-100 dark:divide-rose-900/50 text-xs">
                  {importResult.errorDetails.map((err, idx) => (
                    <div key={idx} className="px-3 py-1.5 text-rose-700 dark:text-rose-300">
                      Row {err.rowNumber}: {err.reason}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    resetImportFlow();
                    fileInputRef.current?.click();
                  }}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Import Another File
                </button>
                <button
                  type="button"
                  onClick={resetImportFlow}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Compact Summary Strip (moved from removed Customer Dashboard) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        <div className={`p-2.5 sm:p-3 rounded-xl border ${isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'}`}>
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">Total Customers</p>
          <p className="text-lg font-bold font-mono tabular-nums text-indigo-600 dark:text-indigo-400">
            {stats.totalCustomers.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {stats.activeCustomers} active · {stats.inactiveCustomers} inactive
          </p>
        </div>
        <div className={`p-2.5 sm:p-3 rounded-xl border ${isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'}`}>
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">New Today</p>
          <p className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {stats.newTodayCount.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            Business day: {formatBusinessDateDDMMYYYY(todayBusinessDate)}
          </p>
        </div>
        <div className={`p-2.5 sm:p-3 rounded-xl border ${isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'}`}>
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">New This Month</p>
          <p className="text-lg font-bold font-mono tabular-nums text-violet-600 dark:text-violet-400">
            {stats.newThisMonthCount.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">Calendar month</p>
        </div>
        <div className={`p-2.5 sm:p-3 rounded-xl border ${isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'}`}>
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">WhatsApp Consent</p>
          <p className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {stats.whatsappConsentCount.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {stats.totalCustomers > 0
              ? `${Math.round((stats.whatsappConsentCount / stats.totalCustomers) * 100)}% opted in`
              : 'Opted in'}
          </p>
        </div>
        <div className={`col-span-2 sm:col-span-1 p-2.5 sm:p-3 rounded-xl border ${isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'}`}>
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">Channel Followers</p>
          <p className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {stats.channelFollowingCount.toLocaleString('en-IN')}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {stats.groupJoinedCount} group joined
          </p>
        </div>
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

        {/* Second row: Shared Business Date Selector (used for list + CSV export) & Community Filter */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1 text-xs">
          <label className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
            <Filter className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
            <span>Business date:</span>
            <input
              type="date"
              aria-label="Business date"
              value={selectedBusinessDate}
              onChange={(e) => {
                setSelectedBusinessDate(e.target.value);
                if (e.target.value) setShowAllDates(false);
              }}
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-mono min-h-[36px] ${
                showAllDates || isSearching ? 'opacity-60' : ''
              } ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white'
                  : 'bg-white border-slate-300 text-slate-900'
              }`}
            />
          </label>

          <label className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 cursor-pointer min-h-[36px]">
            <input
              type="checkbox"
              checked={showAllDates}
              onChange={(e) => setShowAllDates(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer"
            />
            <span>All dates</span>
          </label>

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
            <option value="unknown_only">Channel &amp; Group: Unknown</option>
          </select>

          {isSearching && (
            <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium">
              Search shows matching visits across all dates
            </span>
          )}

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
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Business day runs 12:00 AM to 11:59 PM (IST)
        </p>
      </div>

      {/* Empty State */}
      {filteredVisits.length === 0 ? (
        <div
          className={`p-8 rounded-xl border text-center space-y-3 ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <Users className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            {visits.length === 0
              ? 'Customer visit log is empty'
              : isSearching
              ? 'No visits match your search'
              : showAllDates
              ? 'No visits match your active filters'
              : `No visits recorded for business date ${selectedBusinessDate}`}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {visits.length === 0
              ? 'Add your first customer in Quick Entry, or use Import above for a JSON/CSV file.'
              : 'Pick another business date, tick All dates, or search by name or mobile.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            {visits.length > 0 && !showAllDates && !isSearching && (
              <button
                type="button"
                onClick={() => setShowAllDates(true)}
                className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Show All Dates
              </button>
            )}
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Clear Filters
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigateView('customer_quick_entry')}
                className="min-h-[40px] px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
              >
                Go to Quick Entry
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Selection & Bulk Delete Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
              {selectedVisibleIds.length > 0 ? (
                <>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {selectedVisibleIds.length}{' '}
                    {selectedVisibleIds.length === 1 ? 'customer' : 'customers'} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedCustomerIds(new Set())}
                    className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline cursor-pointer"
                  >
                    Clear
                  </button>
                </>
              ) : (
                <span>
                  {visibleCustomerIds.length.toLocaleString('en-IN')}{' '}
                  {visibleCustomerIds.length === 1 ? 'customer' : 'customers'} shown
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedVisibleIds.length > 0 && (
                <button
                  type="button"
                  onClick={openSelectedDeleteDialog}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Delete selected ({selectedVisibleIds.length})</span>
                </button>
              )}
              {visibleCustomerIds.length > 0 && (
                <button
                  type="button"
                  onClick={openDeleteAllDialog}
                  className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                    isDarkMode
                      ? 'border-rose-800 bg-rose-950/30 text-rose-300 hover:bg-rose-950/60'
                      : 'border-rose-300 bg-white text-rose-700 hover:bg-rose-50'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Delete all</span>
                </button>
              )}
            </div>
          </div>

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
                    <th className="w-10 py-2.5 pl-3.5 pr-1">
                      <input
                        ref={selectAllDesktopRef}
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        aria-label="Select all on this page"
                        title="Select all on this page"
                        className="w-4 h-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer align-middle"
                      />
                    </th>
                    <th className="py-2.5 px-3">Customer</th>
                    <th className="py-2.5 px-3">Mobile</th>
                    <th className="py-2.5 px-3">Time (IST)</th>
                    <th className="py-2.5 px-3">Visits</th>
                    <th className="py-2.5 px-3">WA Consent</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredVisits.map(({ visit, customer, displayMobile, totalVisits }) => {
                    const rowCustomerId = (customer?.id || visit.customer_id || '').trim();
                    const isSelected = Boolean(rowCustomerId && selectedCustomerIds.has(rowCustomerId));
                    return (
                      <tr
                        key={visit.visit_id}
                        onClick={() => {
                          if (!customer) return;
                          setOpenInEditMode(false);
                          setSelectedCustomer(customer);
                        }}
                        className={`hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors ${
                          customer ? 'cursor-pointer' : ''
                        } ${isSelected ? 'bg-violet-50/70 dark:bg-violet-950/30' : ''}`}
                      >
                        <td
                          className="w-10 py-2.5 pl-3.5 pr-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={!rowCustomerId}
                            onChange={() => toggleCustomerSelection(rowCustomerId)}
                            aria-label={`Select ${visit.name}`}
                            className="w-4 h-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer align-middle"
                          />
                        </td>
                        <td className="py-2.5 px-3">
                          <p className="font-semibold text-slate-900 dark:text-white text-sm">
                            {visit.name}
                          </p>
                          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {visit.customer_id}
                          </p>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {displayMobile}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          <div>{formatEntryTimeIST(visit.registrationDate || visit.createdAt)}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Business day: {formatBusinessDateDDMMYYYY(visit.businessDate)}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {totalVisits}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              customer?.whatsappConsent === 'yes'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : customer?.whatsappConsent === 'no'
                                ? 'text-slate-500 dark:text-slate-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {customer?.whatsappConsent === 'yes'
                              ? 'Yes'
                              : customer?.whatsappConsent === 'no'
                              ? 'No'
                              : 'Unknown'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              customer?.status === 'active'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {customer?.status === 'inactive' ? 'Inactive' : 'Active'}
                          </span>
                        </td>
                        <td
                          className="py-2.5 px-3.5 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {customer && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenInEditMode(false);
                                  setSelectedCustomer(customer);
                                }}
                                className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline cursor-pointer mr-3"
                              >
                                View
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenInEditMode(true);
                                  setSelectedCustomer(customer);
                                }}
                                className="text-slate-700 dark:text-slate-300 font-semibold hover:underline cursor-pointer mr-3"
                              >
                                Edit
                              </button>
                            </>
                          )}
                          {rowCustomerId && (
                            <button
                              type="button"
                              onClick={() => openSingleDeleteDialog(visit, customer, displayMobile)}
                              className="text-rose-600 dark:text-rose-400 font-semibold hover:underline cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Responsive Card List (320px-430px safe, zero overflow) */}
          <div className="md:hidden space-y-2">
            <label
              className={`px-3 py-2 rounded-lg border flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer ${
                isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-slate-50 border-slate-200'
              }`}
            >
              <input
                ref={selectAllMobileRef}
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
                className="w-4 h-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer"
              />
              <span>Select all on this page</span>
            </label>

            {filteredVisits.map(({ visit, customer, displayMobile, totalVisits }) => {
              const rowCustomerId = (customer?.id || visit.customer_id || '').trim();
              const isSelected = Boolean(rowCustomerId && selectedCustomerIds.has(rowCustomerId));
              return (
                <div
                  key={visit.visit_id}
                  onClick={() => {
                    if (!customer) return;
                    setOpenInEditMode(false);
                    setSelectedCustomer(customer);
                  }}
                  className={`p-3.5 rounded-xl border space-y-2 ${
                    customer ? 'cursor-pointer' : ''
                  } ${
                    isSelected
                      ? isDarkMode
                        ? 'bg-violet-950/30 border-violet-700'
                        : 'bg-violet-50/60 border-violet-300'
                      : isDarkMode
                      ? 'bg-slate-900 border-slate-800'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={!rowCustomerId}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleCustomerSelection(rowCustomerId)}
                        aria-label={`Select ${visit.name}`}
                        className="w-4 h-4 mt-0.5 rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer shrink-0"
                      />
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                          {visit.name}
                        </h3>
                        <p className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 flex items-center gap-1 mt-0.5">
                          <Phone className="w-3 h-3 shrink-0 text-slate-400" />
                          <span>{displayMobile}</span>
                        </p>
                      </div>
                    </div>
                    <span className="text-xs font-mono tabular-nums font-semibold text-violet-700 dark:text-violet-300 shrink-0">
                      {totalVisits} {totalVisits === 1 ? 'visit' : 'visits'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-mono tabular-nums flex items-center gap-1">
                        <Calendar className="w-3 h-3 shrink-0" />
                        {formatEntryTimeIST(visit.registrationDate || visit.createdAt)} IST
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        Business day: {formatBusinessDateDDMMYYYY(visit.businessDate)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Consent:{' '}
                        <strong
                          className={
                            customer?.whatsappConsent === 'yes'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : customer?.whatsappConsent === 'no'
                              ? 'text-slate-600 dark:text-slate-300'
                              : 'text-amber-600 dark:text-amber-400'
                          }
                        >
                          {customer?.whatsappConsent === 'yes'
                            ? 'Yes'
                            : customer?.whatsappConsent === 'no'
                            ? 'No'
                            : 'Unknown'}
                        </strong>
                      </span>
                    </div>
                    {rowCustomerId && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openSingleDeleteDialog(visit, customer, displayMobile);
                        }}
                        className="text-rose-600 dark:text-rose-400 font-semibold hover:underline cursor-pointer shrink-0"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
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

      {/* Delete Confirmation Modal */}
      {deleteDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="customer-delete-dialog-title"
          onClick={closeDeleteDialog}
          onKeyDown={(e) => {
            if (e.key === 'Escape') closeDeleteDialog();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[1px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-xl border p-5 shadow-xl space-y-4 ${
              isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h2
                  id="customer-delete-dialog-title"
                  className="text-base font-bold text-slate-900 dark:text-white"
                >
                  {deleteDialog.mode === 'single'
                    ? 'Delete customer?'
                    : deleteDialog.mode === 'selected'
                    ? `Delete ${deleteDialog.customerIds.length} selected ${
                        deleteDialog.customerIds.length === 1 ? 'customer' : 'customers'
                      }?`
                    : `Delete all ${deleteDialog.customerIds.length} matching ${
                        deleteDialog.customerIds.length === 1 ? 'customer' : 'customers'
                      }?`}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {deleteDialog.mode === 'single' ? (
                    <>
                      This will permanently remove{' '}
                      <strong className="text-slate-900 dark:text-white">
                        {deleteDialog.singleLabel}
                      </strong>{' '}
                      and{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                        {deleteDialog.totalVisits}
                      </strong>{' '}
                      {deleteDialog.totalVisits === 1 ? 'visit record' : 'visit records'}.
                    </>
                  ) : deleteDialog.mode === 'selected' ? (
                    <>
                      This will permanently remove{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                        {deleteDialog.customerIds.length}
                      </strong>{' '}
                      selected {deleteDialog.customerIds.length === 1 ? 'customer' : 'customers'}{' '}
                      and{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                        {deleteDialog.totalVisits}
                      </strong>{' '}
                      total {deleteDialog.totalVisits === 1 ? 'visit record' : 'visit records'}.
                    </>
                  ) : (
                    <>
                      This will permanently remove{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                        {deleteDialog.customerIds.length}
                      </strong>{' '}
                      {deleteDialog.customerIds.length === 1 ? 'customer' : 'customers'}{' '}
                      {deleteDialog.scopeLabel}, along with{' '}
                      <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                        {deleteDialog.totalVisits}
                      </strong>{' '}
                      total {deleteDialog.totalVisits === 1 ? 'visit record' : 'visit records'}.
                    </>
                  )}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  All visits for each deleted customer (including visits on other dates) are
                  removed in one transaction. Other app data is untouched.
                </p>
              </div>
            </div>

            {deleteDialog.mode !== 'single' && (
              <div
                className={`p-3 rounded-lg border space-y-2 ${
                  isDarkMode
                    ? 'bg-slate-900/70 border-slate-700'
                    : 'bg-slate-50 border-slate-200'
                }`}
              >
                <p className="text-xs text-slate-700 dark:text-slate-200 font-medium">
                  Want a copy before deleting?
                </p>
                <button
                  type="button"
                  disabled={isBackingUpBeforeDelete || isDeleting || !backupExportScope}
                  onClick={() => void handleBackupBeforeDelete()}
                  className={`w-full min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50 ${
                    isDarkMode
                      ? 'border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-100'
                      : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-800'
                  }`}
                >
                  <Download className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                  <span>
                    {isBackingUpBeforeDelete
                      ? 'Downloading backup...'
                      : backupExportScope === 'all'
                      ? 'Download backup CSV (All dates)'
                      : `Download backup CSV (${formatBusinessDateDDMMYYYY(backupExportScope)})`}
                  </span>
                </button>
                {deleteBackupStatus && (
                  <p
                    className={`text-[11px] ${
                      deleteBackupStatus.isError
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {deleteBackupStatus.text}
                  </p>
                )}
              </div>
            )}

            {deleteDialog.mode === 'all' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="delete-all-confirm-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  Type <span className="font-mono text-rose-600 dark:text-rose-400">DELETE</span> to
                  confirm
                </label>
                <input
                  id="delete-all-confirm-input"
                  type="text"
                  autoComplete="off"
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder="DELETE"
                  className={`w-full px-3 py-2 rounded-lg border text-sm font-mono min-h-[40px] ${
                    isDarkMode
                      ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                      : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400'
                  }`}
                />
              </div>
            )}

            {deleteError && (
              <div className="p-2.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{deleteError}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isDeleting}
                onClick={closeDeleteDialog}
                className={`min-h-[38px] px-3.5 py-2 rounded-lg border text-xs font-semibold cursor-pointer disabled:opacity-50 ${
                  isDarkMode
                    ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                    : 'border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!isDeleteConfirmEnabled}
                onClick={() => void handleConfirmDelete()}
                className="min-h-[38px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold cursor-pointer"
              >
                {isDeleting ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
