import React from 'react';
import {
  Layers,
  ClipboardCheck,
  Sparkles,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  Users,
} from 'lucide-react';
import { RetailDashboardSummary } from '../utils/analytics';
import { StockReportMeta } from '../types';

interface BsmiqHomeProps {
  onOpenStockIq: () => void;
  onOpenFloorIq: () => void;
  onOpenFocusIq: () => void;
  onOpenCustomerIq?: () => void;
  summary: RetailDashboardSummary;
  reportMeta?: StockReportMeta | null;
  coreCheckStatus?: 'in_progress' | 'completed' | 'none';
  nonCoreCheckStatus?: 'in_progress' | 'completed' | 'none';
  hasActiveFloorAudit?: boolean;
  customerTotalCount?: number;
  customerNewThisMonthCount?: number;
  isDarkMode?: boolean;
  onOpenSettings?: () => void;
}

export const BsmiqHome: React.FC<BsmiqHomeProps> = ({
  onOpenStockIq,
  onOpenFloorIq,
  onOpenFocusIq,
  onOpenCustomerIq,
  summary,
  coreCheckStatus = 'none',
  nonCoreCheckStatus = 'none',
  hasActiveFloorAudit = false,
  customerTotalCount = 0,
  customerNewThisMonthCount = 0,
  isDarkMode = false,
  onOpenSettings,
}) => {
  const formatVal = (val: number) => {
    if (!val || val === 0) return '₹0';
    if (val >= 10000000) return `₹${(val / 10000000).toFixed(2)} Cr`;
    if (val >= 100000) return `₹${(val / 100000).toFixed(2)} L`;
    return `₹${Math.round(val).toLocaleString('en-IN')}`;
  };

  const cardSurfaceClass = isDarkMode
    ? 'bg-slate-900 border-slate-800'
    : 'bg-white border-slate-200 shadow-xs';

  const metricsSurfaceClass = isDarkMode
    ? 'bg-slate-950/70 border-slate-800/90'
    : 'bg-slate-50 border-slate-200/80';

  return (
    <div className="p-1.5 sm:p-4 pb-16 sm:pb-6 max-w-5xl mx-auto space-y-2.5 sm:space-y-4 animate-fade-in">
      {/* 2x2 MODULE GRID: STOCK IQ | FLOOR IQ / FOCUS IQ | CONNECT IQ */}
      <div className="grid grid-cols-2 gap-2 sm:gap-4 items-stretch">
        {/* ======================================================== */}
        {/* ROW 1, COL 1: STOCK IQ */}
        {/* ======================================================== */}
        <button
          type="button"
          onClick={onOpenStockIq}
          aria-label="Open Stock IQ — Inventory & Analytics"
          className={`w-full min-w-0 h-full p-2.5 sm:p-5 rounded-xl sm:rounded-2xl border flex flex-col justify-between text-left transition-all duration-150 cursor-pointer group hover:shadow-md active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${cardSurfaceClass} ${
            isDarkMode ? 'hover:border-indigo-500/60' : 'hover:border-indigo-300'
          }`}
        >
          <div className="space-y-2 sm:space-y-3 min-w-0">
            <div className="flex items-start justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-indigo-50 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400 border border-indigo-200/80 dark:border-indigo-800 flex items-center justify-center shrink-0">
                  <Layers className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-xs sm:text-lg font-black text-slate-900 dark:text-white tracking-tight leading-tight truncate">
                    STOCK IQ
                  </h2>
                  <p className="text-[10.5px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium leading-tight truncate">
                    Inventory &amp; Analytics
                  </p>
                </div>
              </div>
              <span className="hidden sm:inline-flex text-[10px] font-bold px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 shrink-0">
                INVENTORY
              </span>
            </div>

            <p className="hidden sm:block text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Inventory valuation, sales velocity, replenishment and barcode intelligence.
            </p>

            <div className={`p-2 sm:p-3 rounded-lg sm:rounded-xl border space-y-1 text-[10.5px] sm:text-xs leading-tight ${metricsSurfaceClass}`}>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Stock Value</span>
                <strong className="text-slate-900 dark:text-white font-mono tabular-nums font-bold shrink-0">
                  {formatVal(summary.totalInventoryValue)}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Reorder</span>
                <strong className="text-rose-600 dark:text-rose-400 font-mono tabular-nums font-bold shrink-0">
                  {(summary.lowStockCount + summary.outOfStockCount).toLocaleString('en-IN')}
                </strong>
              </div>
              <div className="hidden sm:flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Dead / Zero Sales</span>
                <strong className="text-slate-800 dark:text-slate-200 font-mono tabular-nums font-bold shrink-0">
                  {(summary.deadStockCount + summary.zeroSalesCount).toLocaleString('en-IN')}
                </strong>
              </div>
            </div>
          </div>

          <div className="pt-2.5 sm:pt-4">
            <span className="w-full min-h-[38px] sm:min-h-[42px] py-1.5 px-2.5 sm:px-4 rounded-lg sm:rounded-xl bg-indigo-600 group-hover:bg-indigo-700 text-white font-bold text-[11px] sm:text-xs shadow-xs transition-colors flex items-center justify-center gap-1 sm:gap-2">
              <span className="truncate">Open Stock IQ</span>
              <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 group-hover:translate-x-0.5 transition-transform" />
            </span>
          </div>
        </button>

        {/* ======================================================== */}
        {/* ROW 1, COL 2: FLOOR IQ */}
        {/* ======================================================== */}
        <button
          type="button"
          onClick={onOpenFloorIq}
          aria-label="Open Floor IQ — Audits & Execution"
          className={`w-full min-w-0 h-full p-2.5 sm:p-5 rounded-xl sm:rounded-2xl border flex flex-col justify-between text-left transition-all duration-150 cursor-pointer group hover:shadow-md active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${cardSurfaceClass} ${
            isDarkMode ? 'hover:border-amber-500/60' : 'hover:border-amber-300'
          }`}
        >
          <div className="space-y-2 sm:space-y-3 min-w-0">
            <div className="flex items-start justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-amber-50 dark:bg-amber-950/80 text-amber-600 dark:text-amber-400 border border-amber-200/80 dark:border-amber-800 flex items-center justify-center shrink-0">
                  <ClipboardCheck className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-xs sm:text-lg font-black text-slate-900 dark:text-white tracking-tight leading-tight truncate">
                    FLOOR IQ
                  </h2>
                  <p className="text-[10.5px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium leading-tight truncate">
                    Audits &amp; Execution
                  </p>
                </div>
              </div>
              <span className="hidden sm:inline-flex text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0">
                AUDITS
              </span>
            </div>

            <p className="hidden sm:block text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Physical shelf audits, expiry tracking and floor action follow-ups.
            </p>

            <div className={`p-2 sm:p-3 rounded-lg sm:rounded-xl border space-y-1 text-[10.5px] sm:text-xs leading-tight ${metricsSurfaceClass}`}>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Floor Audit</span>
                <strong
                  className={`shrink-0 ${
                    hasActiveFloorAudit
                      ? 'text-amber-600 dark:text-amber-400 font-bold'
                      : 'text-slate-700 dark:text-slate-300 font-semibold'
                  }`}
                >
                  {hasActiveFloorAudit ? 'Active' : 'Ready'}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Scanner</span>
                <strong className="text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1 shrink-0">
                  <CheckCircle2 className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0" />
                  <span>Ready</span>
                </strong>
              </div>
              <div className="hidden sm:flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Workflow</span>
                <strong className="text-slate-800 dark:text-slate-200 font-semibold truncate">
                  Shelf Checks
                </strong>
              </div>
            </div>
          </div>

          <div className="pt-2.5 sm:pt-4">
            <span className="w-full min-h-[38px] sm:min-h-[42px] py-1.5 px-2.5 sm:px-4 rounded-lg sm:rounded-xl bg-amber-600 group-hover:bg-amber-700 text-white font-bold text-[11px] sm:text-xs shadow-xs transition-colors flex items-center justify-center gap-1 sm:gap-2">
              <span className="truncate">Open Floor IQ</span>
              <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 group-hover:translate-x-0.5 transition-transform" />
            </span>
          </div>
        </button>

        {/* ======================================================== */}
        {/* ROW 2, COL 1: FOCUS IQ */}
        {/* ======================================================== */}
        <button
          type="button"
          onClick={onOpenFocusIq}
          aria-label="Open Focus IQ — Offers & Checks"
          className={`w-full min-w-0 h-full p-2.5 sm:p-5 rounded-xl sm:rounded-2xl border flex flex-col justify-between text-left transition-all duration-150 cursor-pointer group hover:shadow-md active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ${cardSurfaceClass} ${
            isDarkMode ? 'hover:border-teal-500/60' : 'hover:border-teal-300'
          }`}
        >
          <div className="space-y-2 sm:space-y-3 min-w-0">
            <div className="flex items-start justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-teal-50 dark:bg-teal-950/80 text-teal-600 dark:text-teal-400 border border-teal-200/80 dark:border-teal-800 flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-xs sm:text-lg font-black text-slate-900 dark:text-white tracking-tight leading-tight truncate">
                    FOCUS IQ
                  </h2>
                  <p className="text-[10.5px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium leading-tight truncate">
                    Offers &amp; Checks
                  </p>
                </div>
              </div>
              <span className="hidden sm:inline-flex text-[10px] font-bold px-2 py-0.5 rounded-md bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800 shrink-0">
                SCHEMES
              </span>
            </div>

            <p className="hidden sm:block text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Core and Non-Core focus offers, price validation and availability checks.
            </p>

            <div className={`p-2 sm:p-3 rounded-lg sm:rounded-xl border space-y-1 text-[10.5px] sm:text-xs leading-tight ${metricsSurfaceClass}`}>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Core Check</span>
                <strong
                  className={`shrink-0 ${
                    coreCheckStatus === 'in_progress'
                      ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                      : coreCheckStatus === 'completed'
                      ? 'text-slate-700 dark:text-slate-200 font-semibold'
                      : 'text-slate-500 dark:text-slate-400 font-normal'
                  }`}
                >
                  {coreCheckStatus === 'in_progress'
                    ? 'Active'
                    : coreCheckStatus === 'completed'
                    ? 'Done'
                    : 'Not Started'}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Non-Core</span>
                <strong
                  className={`shrink-0 ${
                    nonCoreCheckStatus === 'in_progress'
                      ? 'text-teal-600 dark:text-teal-400 font-bold'
                      : nonCoreCheckStatus === 'completed'
                      ? 'text-slate-700 dark:text-slate-200 font-semibold'
                      : 'text-slate-500 dark:text-slate-400 font-normal'
                  }`}
                >
                  {nonCoreCheckStatus === 'in_progress'
                    ? 'Active'
                    : nonCoreCheckStatus === 'completed'
                    ? 'Done'
                    : 'Not Started'}
                </strong>
              </div>
              <div className="hidden sm:flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Offer Validation</span>
                <strong className="text-indigo-600 dark:text-indigo-400 font-semibold truncate">
                  Core &amp; Non-Core
                </strong>
              </div>
            </div>
          </div>

          <div className="pt-2.5 sm:pt-4">
            <span className="w-full min-h-[38px] sm:min-h-[42px] py-1.5 px-2.5 sm:px-4 rounded-lg sm:rounded-xl bg-teal-600 group-hover:bg-teal-700 text-white font-bold text-[11px] sm:text-xs shadow-xs transition-colors flex items-center justify-center gap-1 sm:gap-2">
              <span className="truncate">Open Focus IQ</span>
              <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 group-hover:translate-x-0.5 transition-transform" />
            </span>
          </div>
        </button>

        {/* ======================================================== */}
        {/* ROW 2, COL 2: CONNECT IQ */}
        {/* ======================================================== */}
        <button
          type="button"
          onClick={() => onOpenCustomerIq?.()}
          aria-label="Open Connect IQ — Customer Connect & Engagement"
          className={`w-full min-w-0 h-full p-2.5 sm:p-5 rounded-xl sm:rounded-2xl border flex flex-col justify-between text-left transition-all duration-150 cursor-pointer group hover:shadow-md active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${cardSurfaceClass} ${
            isDarkMode ? 'hover:border-violet-500/60' : 'hover:border-violet-300'
          }`}
        >
          <div className="space-y-2 sm:space-y-3 min-w-0">
            <div className="flex items-start justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-violet-50 dark:bg-violet-950/80 text-violet-600 dark:text-violet-400 border border-violet-200/80 dark:border-violet-800 flex items-center justify-center shrink-0">
                  <Users className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-xs sm:text-lg font-black text-slate-900 dark:text-white tracking-tight leading-tight truncate">
                    CONNECT IQ
                  </h2>
                  <p className="text-[10.5px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium leading-tight truncate">
                    Customer Connect &amp; Engagement
                  </p>
                </div>
              </div>
              <span className="hidden sm:inline-flex text-[10px] font-bold px-2 py-0.5 rounded-md bg-violet-50 dark:bg-violet-950 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800 shrink-0">
                ENGAGE
              </span>
            </div>

            <p className="hidden sm:block text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Customer database, quick registration, customer engagement and WhatsApp communication.
            </p>

            <div className={`p-2 sm:p-3 rounded-lg sm:rounded-xl border space-y-1 text-[10.5px] sm:text-xs leading-tight ${metricsSurfaceClass}`}>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Customers</span>
                <strong className="text-slate-900 dark:text-white font-mono tabular-nums font-bold shrink-0">
                  {customerTotalCount.toLocaleString('en-IN')}
                </strong>
              </div>
              <div className="flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">This Month</span>
                <strong className="text-violet-600 dark:text-violet-400 font-mono tabular-nums font-bold shrink-0">
                  {customerNewThisMonthCount.toLocaleString('en-IN')}
                </strong>
              </div>
              <div className="hidden sm:flex items-center justify-between gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
                <span className="truncate">Counter Mode</span>
                <strong className="text-indigo-600 dark:text-indigo-400 font-semibold truncate">
                  Quick Entry Ready
                </strong>
              </div>
            </div>
          </div>

          <div className="pt-2.5 sm:pt-4">
            <span className="w-full min-h-[38px] sm:min-h-[42px] py-1.5 px-2.5 sm:px-4 rounded-lg sm:rounded-xl bg-violet-600 group-hover:bg-violet-700 text-white font-bold text-[11px] sm:text-xs shadow-xs transition-colors flex items-center justify-center gap-1 sm:gap-2">
              <span className="truncate">Open Connect IQ</span>
              <ArrowRight className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 group-hover:translate-x-0.5 transition-transform" />
            </span>
          </div>
        </button>
      </div>

      {/* System Quick Bar */}
      {onOpenSettings && (
        <div
          className={`p-2.5 sm:p-3.5 rounded-xl border flex flex-row items-center justify-between gap-2 text-[11px] sm:text-xs ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400 min-w-0">
            <ShieldCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="truncate">Manage datasets &amp; offline storage</span>
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-2.5 py-1 sm:px-3 sm:py-1.5 min-h-[36px] rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-bold hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors shrink-0 cursor-pointer text-[11px] sm:text-xs whitespace-nowrap"
          >
            Settings &amp; Offline Data
          </button>
        </div>
      )}
    </div>
  );
};
