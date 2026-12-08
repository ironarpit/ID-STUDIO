import React, { useRef, useState } from 'react';
import {
  Download,
  Upload,
  FileJson,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  RotateCcw,
} from 'lucide-react';
import {
  AnalyticsViewType,
  CustomerImportConflictResolution,
  CustomerImportPreview,
  CustomerImportResult,
  CustomerRecord,
} from '../../types';
import {
  executeCustomerImport,
  exportCustomersFile,
  parseCustomerImportFile,
  previewCustomerImport,
} from '../../utils/customerImportExport';

interface CustomerImportExportViewProps {
  customers: CustomerRecord[];
  onNavigateView: (view: AnalyticsViewType) => void;
  onReloadCustomers: () => Promise<void>;
  isDarkMode?: boolean;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

export const CustomerImportExportView: React.FC<CustomerImportExportViewProps> = ({
  customers,
  onNavigateView,
  onReloadCustomers,
  isDarkMode = false,
  showToast,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isExporting, setIsExporting] = useState<'json' | 'csv' | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const [isParsing, setIsParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [preview, setPreview] = useState<CustomerImportPreview | null>(null);
  const [conflictResolutions, setConflictResolutions] = useState<
    Record<string, CustomerImportConflictResolution>
  >({});
  const [isImporting, setIsImporting] = useState(false);
  const [importResult, setImportResult] = useState<CustomerImportResult | null>(null);

  const handleExport = async (format: 'json' | 'csv') => {
    setExportError(null);
    setExportMessage(null);
    setIsExporting(format);
    try {
      const res = await exportCustomersFile(format, customers);
      setExportMessage(res.message);
      showToast?.(res.message, 'success');
    } catch (err: any) {
      const msg = err?.message || `Failed to export customers as ${format.toUpperCase()}.`;
      setExportError(msg);
      showToast?.(msg, 'error');
    } finally {
      setIsExporting(null);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    setPreview(null);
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
      setPreview(nextPreview);
    } catch (err: any) {
      setParseError(err?.message || 'Unable to parse selected customer file.');
    } finally {
      setIsParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    setIsImporting(true);
    setParseError(null);
    try {
      const result = await executeCustomerImport(preview, conflictResolutions);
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
    setPreview(null);
    setImportResult(null);
    setParseError(null);
    setConflictResolutions({});
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const conflictItems = preview?.items.filter((i) => i.rowStatus === 'conflict') || [];
  const invalidItems = preview?.items.filter((i) => i.rowStatus === 'invalid') || [];

  return (
    <div className="max-w-4xl mx-auto space-y-5 animate-fade-in">
      {/* Header */}
      <div
        className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white">
            Customer-Only Import & Export
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Transfer Connect IQ customer records safely between ID STUDIO devices without affecting stock, audits, or full-device backups.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigateView('customer_list')}
          className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
        >
          Back to All Customers
        </button>
      </div>

      {/* SECTION A: EXPORT CUSTOMERS */}
      <div
        className={`p-4 sm:p-5 rounded-xl border space-y-4 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Download className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              <span>Export Customers</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Exports all {customers.length.toLocaleString('en-IN')} customer records including IDs, normalized mobile numbers, registration dates, consent timestamps, and WhatsApp channel/group statuses.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            disabled={isExporting !== null || customers.length === 0}
            onClick={() => handleExport('json')}
            className="min-h-[54px] p-3.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-left cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <p className="text-sm font-bold flex items-center gap-1.5">
                <FileJson className="w-4 h-4 shrink-0" />
                <span>{isExporting === 'json' ? 'Exporting JSON...' : 'Export JSON (Recommended)'}</span>
              </p>
              <p className="text-[11px] text-violet-100 mt-0.5">
                Complete customer backup for device-to-device transfer
              </p>
            </div>
          </button>

          <button
            type="button"
            disabled={isExporting !== null || customers.length === 0}
            onClick={() => handleExport('csv')}
            className={`min-h-[54px] p-3.5 rounded-xl border text-left cursor-pointer disabled:opacity-50 flex items-center justify-between gap-3 ${
              isDarkMode
                ? 'bg-slate-800 border-slate-700 hover:bg-slate-750 text-white'
                : 'bg-slate-50 border-slate-300 hover:bg-slate-100 text-slate-900'
            }`}
          >
            <div className="min-w-0">
              <p className="text-sm font-bold flex items-center gap-1.5">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>{isExporting === 'csv' ? 'Exporting CSV...' : 'Export CSV Spreadsheet'}</span>
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Easy viewing and editing in Excel or Google Sheets
              </p>
            </div>
          </button>
        </div>

        {exportMessage && (
          <div className="p-3 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 text-xs flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{exportMessage}</span>
          </div>
        )}
        {exportError && (
          <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{exportError}</span>
          </div>
        )}
      </div>

      {/* SECTION B: IMPORT CUSTOMERS */}
      <div
        className={`p-4 sm:p-5 rounded-xl border space-y-4 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Upload className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Import Customers</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Select a Connect IQ JSON or CSV file. Duplicates are detected by normalized mobile and conflicts are held for your review.
            </p>
          </div>
          {(preview || importResult) && (
            <button
              type="button"
              onClick={resetImportFlow}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Start Over</span>
            </button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.csv,application/json,text/csv"
          onChange={handleFileSelected}
          className="hidden"
        />

        {!preview && !importResult && (
          <button
            type="button"
            disabled={isParsing}
            onClick={() => fileInputRef.current?.click()}
            className={`w-full py-8 px-4 rounded-xl border-2 border-dashed transition-colors cursor-pointer text-center space-y-2 ${
              isDarkMode
                ? 'border-slate-700 hover:border-indigo-500 bg-slate-950/40'
                : 'border-slate-300 hover:border-indigo-500 bg-slate-50'
            }`}
          >
            <Upload className="w-7 h-7 text-indigo-600 dark:text-indigo-400 mx-auto" />
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              {isParsing ? 'Validating customer file...' : 'Select Customer .JSON or .CSV File'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Independent of full-device backup ZIP restore · Never overwrites existing records silently
            </p>
          </button>
        )}

        {parseError && (
          <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{parseError}</span>
          </div>
        )}

        {/* PREVIEW SUMMARY */}
        {preview && !importResult && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b border-slate-200 dark:border-slate-800 pb-2.5">
              <span className="font-semibold text-slate-900 dark:text-white">
                File: <span className="font-mono">{preview.fileName}</span> ({preview.fileType.toUpperCase()})
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                Review counts before confirming import
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-center">
              <div className={`p-2.5 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'}`}>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Total in File</span>
                <strong className="text-base font-mono tabular-nums text-slate-900 dark:text-white">
                  {preview.totalRecordsInFile}
                </strong>
              </div>
              <div className={`p-2.5 rounded-lg border ${isDarkMode ? 'border-emerald-900 bg-emerald-950/30' : 'border-emerald-200 bg-emerald-50'}`}>
                <span className="text-[11px] text-emerald-700 dark:text-emerald-300 block">New to Add</span>
                <strong className="text-base font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                  {preview.newCustomersCount}
                </strong>
              </div>
              <div className={`p-2.5 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'}`}>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Existing</span>
                <strong className="text-base font-mono tabular-nums text-slate-900 dark:text-white">
                  {preview.existingCustomersCount}
                </strong>
              </div>
              <div className={`p-2.5 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'}`}>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">File Dupes</span>
                <strong className="text-base font-mono tabular-nums text-slate-700 dark:text-slate-200">
                  {preview.duplicateRecordsInFileCount}
                </strong>
              </div>
              <div className={`p-2.5 rounded-lg border ${isDarkMode ? 'border-amber-900 bg-amber-950/30' : 'border-amber-200 bg-amber-50'}`}>
                <span className="text-[11px] text-amber-700 dark:text-amber-300 block">Conflicts</span>
                <strong className="text-base font-mono tabular-nums text-amber-700 dark:text-amber-300">
                  {preview.conflictsCount}
                </strong>
              </div>
              <div className={`p-2.5 rounded-lg border ${isDarkMode ? 'border-rose-900 bg-rose-950/30' : 'border-rose-200 bg-rose-50'}`}>
                <span className="text-[11px] text-rose-700 dark:text-rose-300 block">Invalid</span>
                <strong className="text-base font-mono tabular-nums text-rose-700 dark:text-rose-300">
                  {preview.invalidRecordsCount}
                </strong>
              </div>
            </div>

            {/* Conflicts Review Section */}
            {conflictItems.length > 0 && (
              <div className="space-y-2.5">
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

                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-72 overflow-y-auto">
                  {conflictItems.map((item) => {
                    const choice = conflictResolutions[item.rowKey] || 'skip';
                    return (
                      <div key={item.rowKey} className="p-3 text-xs space-y-2">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <p className="font-semibold text-slate-900 dark:text-white">
                              Row {item.rowNumber} ·{' '}
                              <span className="font-mono">{item.candidate?.displayMobile}</span>
                            </p>
                            <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                              {item.reason}
                            </p>
                          </div>
                          <select
                            value={choice}
                            onChange={(e) =>
                              setConflictResolutions((prev) => ({
                                ...prev,
                                [item.rowKey]: e.target.value as CustomerImportConflictResolution,
                              }))
                            }
                            className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold shrink-0 min-h-[38px] ${
                              isDarkMode
                                ? 'bg-slate-950 border-slate-700 text-white'
                                : 'bg-white border-slate-300 text-slate-900'
                            }`}
                          >
                            <option value="skip">Skip (Keep Existing)</option>
                            <option value="update_existing">
                              Update Details (Preserve ID & Reg Date)
                            </option>
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Invalid Records Preview */}
            {invalidItems.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                  Invalid Rows ({invalidItems.length} will be skipped with errors):
                </p>
                <div className="max-h-36 overflow-y-auto border border-rose-200 dark:border-rose-900 rounded-lg divide-y divide-rose-100 dark:divide-rose-900/50 text-xs">
                  {invalidItems.map((item) => (
                    <div key={item.rowKey} className="px-3 py-1.5 text-rose-700 dark:text-rose-300">
                      Row {item.rowNumber}: {item.reason}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetImportFlow}
                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isImporting}
                onClick={handleConfirmImport}
                className="min-h-[44px] px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold cursor-pointer flex items-center justify-center gap-2"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{isImporting ? 'Importing...' : 'Confirm Safe Import'}</span>
              </button>
            </div>
          </div>
        )}

        {/* IMPORT EXECUTION RESULT */}
        {importResult && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 flex items-start gap-2.5 text-xs">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-slate-900 dark:text-white text-sm">
                  Customer Import Completed
                </p>
                <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                  Original registration dates and existing customer identities were preserved.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
              <div className={`p-3 rounded-lg border ${isDarkMode ? 'border-emerald-900 bg-emerald-950/30' : 'border-emerald-200 bg-emerald-50'}`}>
                <span className="text-xs text-emerald-700 dark:text-emerald-300 block">Added</span>
                <strong className="text-xl font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                  {importResult.added}
                </strong>
              </div>
              <div className={`p-3 rounded-lg border ${isDarkMode ? 'border-indigo-900 bg-indigo-950/30' : 'border-indigo-200 bg-indigo-50'}`}>
                <span className="text-xs text-indigo-700 dark:text-indigo-300 block">Updated</span>
                <strong className="text-xl font-mono tabular-nums text-indigo-700 dark:text-indigo-300">
                  {importResult.updated}
                </strong>
              </div>
              <div className={`p-3 rounded-lg border ${isDarkMode ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50'}`}>
                <span className="text-xs text-slate-500 dark:text-slate-400 block">Skipped</span>
                <strong className="text-xl font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  {importResult.skipped}
                </strong>
              </div>
              <div className={`p-3 rounded-lg border ${isDarkMode ? 'border-rose-900 bg-rose-950/30' : 'border-rose-200 bg-rose-50'}`}>
                <span className="text-xs text-rose-700 dark:text-rose-300 block">Errors</span>
                <strong className="text-xl font-mono tabular-nums text-rose-700 dark:text-rose-300">
                  {importResult.errors}
                </strong>
              </div>
            </div>

            {importResult.errorDetails.length > 0 && (
              <div className="max-h-36 overflow-y-auto border border-rose-200 dark:border-rose-900 rounded-lg divide-y divide-rose-100 dark:divide-rose-900/50 text-xs">
                {importResult.errorDetails.map((err, idx) => (
                  <div key={idx} className="px-3 py-1.5 text-rose-700 dark:text-rose-300">
                    Row {err.rowNumber}: {err.reason}
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-col sm:flex-row justify-end gap-2">
              <button
                type="button"
                onClick={resetImportFlow}
                className="min-h-[42px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Import Another File
              </button>
              <button
                type="button"
                onClick={() => onNavigateView('customer_list')}
                className="min-h-[42px] px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold cursor-pointer"
              >
                View All Customers
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
