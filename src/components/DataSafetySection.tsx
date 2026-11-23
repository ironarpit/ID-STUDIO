import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Upload,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  HardDriveDownload,
  ChevronDown,
  ChevronUp,
  FileArchive,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  exportAllDataBackup,
  inspectBackupArchive,
  restoreValidatedBackup,
  getLastBackupSummary,
  getPendingRestoreRecovery,
  recoverFromPendingSnapshot,
  discardPendingRestoreRecovery,
  LastBackupSummary,
  PendingRestoreRecoveryInfo,
  RestoreExecutionResult,
} from '../utils/backupRestore';
import { ValidatedBackupArchive } from '../utils/backupSerializer';

interface DataSafetySectionProps {
  compact?: boolean;
  onBackupRestored?: (result: RestoreExecutionResult) => Promise<void> | void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DataSafetySection: React.FC<DataSafetySectionProps> = ({
  compact = false,
  onBackupRestored,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [lastBackup, setLastBackup] = useState<LastBackupSummary | null>(() => getLastBackupSummary());
  const [pendingRecovery, setPendingRecovery] = useState<PendingRestoreRecoveryInfo | null>(null);
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [busyMode, setBusyMode] = useState<'backup' | 'inspect' | 'restore' | 'recover' | null>(null);
  const [progressStage, setProgressStage] = useState<string>('');
  const [progressPercent, setProgressPercent] = useState<number>(0);

  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const [pendingArchive, setPendingArchive] = useState<{
    filename: string;
    validated: ValidatedBackupArchive;
  } | null>(null);
  const [showStoreBreakdown, setShowStoreBreakdown] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    getPendingRestoreRecovery()
      .then((info) => {
        if (active) setPendingRecovery(info);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleRecoverPreRestore = async () => {
    if (isBusy) return;
    setIsBusy(true);
    setBusyMode('recover');
    setProgressStage('Recovering verified pre-restore snapshot...');
    setProgressPercent(15);
    setStatusBanner(null);

    try {
      const recovered = await recoverFromPendingSnapshot({
        onProgress: (stage, pct) => {
          setProgressStage(stage);
          setProgressPercent(pct);
        },
      });
      setPendingRecovery(null);
      if (onBackupRestored) {
        await onBackupRestored({
          verified: true,
          indexedDbVerified: true,
          localStorageVerified: true,
          restoredStoresCount: recovered.restoredStoresCount,
          preservedMissingStoresCount: 0,
          totalRestoredRecords: recovered.restoredRecords,
          restoredLocalStorageCount: 0,
          manifest: pendingRecovery?.snapshotManifest as any,
        });
      }
      setStatusBanner({
        type: 'success',
        message: `Recovered previous state (${recovered.restoredRecords.toLocaleString()} records across ${recovered.restoredStoresCount} stores verified).`,
      });
    } catch (err: any) {
      setStatusBanner({
        type: 'error',
        message: err?.message || 'Could not recover pre-restore snapshot.',
      });
    } finally {
      setIsBusy(false);
      setBusyMode(null);
    }
  };

  const handleBackupAllData = async () => {
    if (isBusy) return;
    setIsBusy(true);
    setBusyMode('backup');
    setProgressStage('Starting offline backup...');
    setProgressPercent(2);
    setStatusBanner(null);

    try {
      const result = await exportAllDataBackup({
        onProgress: (stage, percent) => {
          setProgressStage(stage);
          setProgressPercent(percent);
        },
      });

      if (result.saveStatus === 'verified_saved') {
        setLastBackup(getLastBackupSummary());
        setStatusBanner({
          type: 'success',
          message: result.message,
        });
      } else if (result.saveStatus === 'unconfirmed_handoff') {
        setStatusBanner({
          type: 'warning',
          message: result.message,
        });
      } else {
        setStatusBanner({
          type: 'warning',
          message: result.message || 'Backup export was cancelled before saving.',
        });
      }
    } catch (err: any) {
      setStatusBanner({
        type: 'error',
        message: err?.message || 'Backup failed. Existing offline data was not modified.',
      });
    } finally {
      setIsBusy(false);
      setBusyMode(null);
    }
  };

  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || isBusy) return;

    setIsBusy(true);
    setBusyMode('inspect');
    setProgressStage('Validating backup archive & checksums...');
    setProgressPercent(35);
    setStatusBanner(null);
    setPendingArchive(null);
    setShowStoreBreakdown(false);

    try {
      const validated = await inspectBackupArchive(file);
      setProgressPercent(100);
      setPendingArchive({
        filename: file.name,
        validated,
      });
    } catch (err: any) {
      setStatusBanner({
        type: 'error',
        message: err?.message || 'Invalid or corrupted backup file. No existing data was changed.',
      });
    } finally {
      setIsBusy(false);
      setBusyMode(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingArchive || isBusy) return;

    setIsBusy(true);
    setBusyMode('restore');
    setProgressStage('Capturing pre-restore recovery snapshot...');
    setProgressPercent(5);
    setStatusBanner(null);

    try {
      const result = await restoreValidatedBackup(pendingArchive.validated, {
        onProgress: (stage, percent) => {
          setProgressStage(stage);
          setProgressPercent(percent);
        },
      });

      if (onBackupRestored) {
        await onBackupRestored(result);
      }

      setPendingRecovery(await getPendingRestoreRecovery().catch(() => null));
      setLastBackup(getLastBackupSummary());
      setPendingArchive(null);
      setShowStoreBreakdown(false);
      setStatusBanner({
        type: 'success',
        message: `Restore verified: ${result.totalRestoredRecords.toLocaleString()} records across ${result.restoredStoresCount} IndexedDB stores and ${result.restoredLocalStorageCount} app preferences verified cleanly.`,
      });
    } catch (err: any) {
      setPendingRecovery(await getPendingRestoreRecovery().catch(() => null));
      setStatusBanner({
        type: 'error',
        message:
          err?.message ||
          'Restore did not complete cleanly. Check recovery banner above if a pre-restore snapshot is available.',
      });
    } finally {
      setIsBusy(false);
      setBusyMode(null);
    }
  };

  const nonEmptyStores = pendingArchive
    ? pendingArchive.validated.stores.filter((s) => s.meta.recordCount > 0)
    : [];

  const content = (
    <div className="space-y-2">
      {/* Hidden File Picker for Restore */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={handleSelectRestoreFile}
      />

      {/* Interrupted Restore Recovery Alert (Crash / Partial Failure Safety) */}
      {pendingRecovery && (
        <div className="bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 rounded-xl p-2.5 space-y-1.5 animate-fade-in">
          <div className="flex items-center gap-1.5 text-rose-900 dark:text-rose-200 font-bold text-xs">
            <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span>Previous Restore Was Interrupted ({pendingRecovery.marker.phase})</span>
          </div>
          <p className="text-[11px] text-rose-800 dark:text-rose-200 leading-snug">
            {pendingRecovery.snapshotValid
              ? `A verified pre-restore snapshot (${pendingRecovery.snapshotManifest?.totalRecords.toLocaleString()} records across ${pendingRecovery.snapshotManifest?.stores.length} stores) is available to restore previous data safely.`
              : pendingRecovery.snapshotError || 'A previous restore did not finish cleanly.'}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
            {pendingRecovery.snapshotValid && (
              <button
                type="button"
                onClick={handleRecoverPreRestore}
                disabled={isBusy}
                className="px-3 py-1.5 min-h-[34px] bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Restore Pre-Restore Snapshot</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                await discardPendingRestoreRecovery();
                setPendingRecovery(null);
              }}
              disabled={isBusy}
              className="px-2.5 py-1.5 min-h-[34px] bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200 rounded-lg text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Last Verified Backup Summary Row */}
      <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div
            className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 border ${
              lastBackup
                ? 'bg-white dark:bg-slate-800 text-emerald-600 dark:text-emerald-400 border-slate-200 dark:border-slate-700'
                : 'bg-slate-100 dark:bg-slate-800/80 text-slate-400 dark:text-slate-500 border-slate-200/60 dark:border-slate-700/60'
            }`}
          >
            <FileArchive className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <p
              className={`text-xs font-bold truncate ${
                lastBackup ? 'text-slate-900 dark:text-white' : 'text-slate-400 dark:text-slate-500 italic'
              }`}
              title={lastBackup?.filename || undefined}
            >
              {lastBackup ? lastBackup.filename : 'No byte-verified backup recorded on this device'}
            </p>
            {lastBackup && (
              <p className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">
                {new Date(lastBackup.createdAt).toLocaleString()} • {formatBytes(lastBackup.sizeBytes)}
              </p>
            )}
          </div>
        </div>

        {lastBackup && (
          <div className="shrink-0">
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-black font-mono bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60">
              {lastBackup.totalRecords.toLocaleString()} Recs
            </span>
          </div>
        )}
      </div>

      {/* Progress Bar (During Backup / Inspect / Restore / Recover) */}
      {isBusy && (
        <div className="bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 rounded-xl p-2.5 space-y-1.5 animate-fade-in">
          <div className="flex items-center justify-between gap-2 text-xs font-bold text-indigo-800 dark:text-indigo-200">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-indigo-600 dark:text-indigo-400" />
              <span className="truncate">{progressStage}</span>
            </span>
            <span className="font-mono text-[11px] shrink-0">{progressPercent}%</span>
          </div>
          <div className="w-full h-1.5 bg-indigo-100 dark:bg-indigo-900/60 rounded-full overflow-hidden">
            <div
              className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all duration-150"
              style={{ width: `${Math.max(4, Math.min(100, progressPercent))}%` }}
            />
          </div>
        </div>
      )}

      {/* Status / Result Banner */}
      {statusBanner && (
        <div
          className={`rounded-xl p-2.5 text-xs flex items-start justify-between gap-2 border ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/80 text-emerald-800 dark:text-emerald-200'
              : statusBanner.type === 'warning'
              ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/80 text-amber-800 dark:text-amber-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/80 text-rose-800 dark:text-rose-200'
          }`}
        >
          <div className="flex items-start gap-1.5 min-w-0">
            {statusBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            ) : statusBanner.type === 'warning' ? (
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            )}
            <span className="text-[11px] font-medium leading-snug">{statusBanner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
            aria-label="Dismiss status message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Inline Validated Backup Preview & Confirmation Box */}
      {pendingArchive && (
        <div className="bg-amber-50/90 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800/80 rounded-xl p-2.5 sm:p-3 space-y-2 animate-fade-in">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-amber-900 dark:text-amber-200 font-bold text-xs min-w-0">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="truncate">Verified Backup Ready to Restore</span>
            </div>
            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 shrink-0">
              Checksum OK
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10.5px] bg-white/75 dark:bg-slate-900/60 border border-amber-200/80 dark:border-amber-900/60 rounded-lg p-2">
            <div>
              <span className="block text-slate-500 dark:text-slate-400">Created</span>
              <span className="font-bold text-slate-900 dark:text-white">
                {new Date(pendingArchive.validated.manifest.createdAt).toLocaleDateString()}
              </span>
            </div>
            <div>
              <span className="block text-slate-500 dark:text-slate-400">Platform / DB</span>
              <span className="font-bold text-slate-900 dark:text-white uppercase">
                {pendingArchive.validated.manifest.sourcePlatform} • v{pendingArchive.validated.manifest.dbVersion}
              </span>
            </div>
            <div>
              <span className="block text-slate-500 dark:text-slate-400">IndexedDB Records</span>
              <span className="font-bold font-mono text-indigo-700 dark:text-indigo-300">
                {pendingArchive.validated.manifest.totalRecords.toLocaleString()} ({pendingArchive.validated.manifest.stores.length} stores)
              </span>
            </div>
            <div>
              <span className="block text-slate-500 dark:text-slate-400">App Settings</span>
              <span className="font-bold font-mono text-slate-900 dark:text-white">
                {pendingArchive.validated.manifest.localStorageCount} keys
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => setShowStoreBreakdown((prev) => !prev)}
              className="inline-flex items-center gap-1 font-semibold text-amber-900 dark:text-amber-300 hover:underline cursor-pointer"
            >
              <span>
                {showStoreBreakdown
                  ? 'Hide store counts'
                  : `Inspect ${nonEmptyStores.length} populated stores`}
              </span>
              {showStoreBreakdown ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
            <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
              {pendingArchive.filename} ({formatBytes(pendingArchive.validated.archiveByteLength)})
            </span>
          </div>

          {showStoreBreakdown && (
            <div className="max-h-32 overflow-y-auto bg-white/80 dark:bg-slate-900/70 border border-amber-200/70 dark:border-amber-900/60 rounded-lg p-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[10.5px]">
              {pendingArchive.validated.stores.map((s) => (
                <div key={s.meta.name} className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-slate-700 dark:text-slate-300">
                    {s.meta.name}
                  </span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white shrink-0">
                    {s.meta.recordCount.toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}

          <p className="text-[11px] text-amber-900 dark:text-amber-200 font-medium leading-snug">
            A pre-restore snapshot will be saved automatically before replacing your offline stock, barcode overrides, purchase contacts, audits, focus lists, and app preferences.
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={handleBackupAllData}
              disabled={isBusy}
              className="px-2.5 py-1.5 min-h-[34px] bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3 h-3" />
              <span>Back Up Current Data First</span>
            </button>

            <div className="flex items-center gap-1.5 ml-auto">
              <button
                type="button"
                onClick={() => {
                  setPendingArchive(null);
                  setShowStoreBreakdown(false);
                }}
                disabled={isBusy}
                className="px-3 py-1.5 min-h-[34px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRestore}
                disabled={isBusy}
                className="px-3.5 py-1.5 min-h-[34px] bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-2xs disabled:opacity-50"
              >
                {busyMode === 'restore' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>Yes, Replace &amp; Restore</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Short Reassurance */}
      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
        Export all offline databases &amp; app settings into a verified ZIP file before updating, reinstalling, or switching between Android and Windows.
      </p>

      {/* Main Action Buttons */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/80">
        <button
          type="button"
          onClick={handleBackupAllData}
          disabled={isBusy}
          className="min-h-[38px] sm:min-h-[34px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white shadow-2xs disabled:opacity-50 flex-1 sm:flex-initial"
        >
          {busyMode === 'backup' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          <span>BACKUP ALL DATA</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (fileInputRef.current) {
              fileInputRef.current.value = '';
              fileInputRef.current.click();
            }
          }}
          disabled={isBusy}
          className="min-h-[38px] sm:min-h-[34px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white shadow-2xs disabled:opacity-50 flex-1 sm:flex-initial"
        >
          {busyMode === 'inspect' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Upload className="w-3.5 h-3.5" />
          )}
          <span>RESTORE ALL DATA</span>
        </button>
      </div>
    </div>
  );

  if (compact) {
    return content;
  }

  return (
    <div
      id="admin-data-safety-card"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 sm:p-3 shadow-xs space-y-2 transition-colors"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-1.5 rounded-lg border shrink-0 flex items-center justify-center bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border-emerald-100 dark:border-emerald-800/60">
            <HardDriveDownload className="w-3.5 h-3.5" />
          </div>
          <h3 className="text-xs sm:text-[13px] font-black tracking-wide text-slate-900 dark:text-white uppercase whitespace-nowrap">
            Data Safety / Backup &amp; Restore
          </h3>
        </div>

        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/80 shrink-0">
          <ShieldCheck className="w-3 h-3" />
          <span>Verified ZIP</span>
        </span>
      </div>

      {content}
    </div>
  );
};
