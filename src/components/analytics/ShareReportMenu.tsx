import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Share2,
} from 'lucide-react';
import { copyToClipboard } from '../../utils/copyUtils';
import { buildStockReportWhatsAppText } from '../../utils/stockReportBuilders';
import { exportStockReportExcel } from '../../utils/stockReportDownload';
import { exportStockReportImages } from '../../utils/stockReportImage';
import { exportStockReportTxt } from '../../utils/stockReportTxt';
import { StockReportPayload } from '../../utils/stockReportTypes';

export type ShareMenuActionType = 'whatsapp' | 'excel' | 'image' | 'txt';

export interface ShareReportMenuProps {
  getPayload: () => StockReportPayload | Promise<StockReportPayload>;
  /** Optional custom WhatsApp formatter / handler to preserve exact existing formatting */
  onCopyWhatsApp?: () => Promise<string | boolean | void> | string | boolean | void;
  /** Optional custom Excel export handler to preserve exact existing spreadsheet output */
  onDownloadExcel?: () => Promise<void> | void;
  disabled?: boolean;
  isDarkMode?: boolean;
  compact?: boolean;
  align?: 'left' | 'right';
  buttonLabel?: string;
  className?: string;
}

export const ShareReportMenu: React.FC<ShareReportMenuProps> = ({
  getPayload,
  onCopyWhatsApp,
  onDownloadExcel,
  disabled = false,
  isDarkMode = false,
  compact = false,
  align = 'right',
  buttonLabel = 'SHARE',
  className = '',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<ShareMenuActionType | null>(null);
  const [feedback, setFeedback] = useState<{ action: ShareMenuActionType; label: string } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const showTempFeedback = (action: ShareMenuActionType, label: string) => {
    setFeedback({ action, label });
    window.setTimeout(() => {
      setFeedback((prev) => (prev?.action === action ? null : prev));
    }, 2200);
  };

  const handleAction = async (action: ShareMenuActionType) => {
    if (busyAction || disabled) return;
    setBusyAction(action);

    try {
      if (action === 'whatsapp') {
        if (onCopyWhatsApp) {
          const result = await onCopyWhatsApp();
          if (typeof result === 'string') {
            await copyToClipboard(result);
          }
        } else {
          const payload = await getPayload();
          const text = buildStockReportWhatsAppText(payload);
          await copyToClipboard(text);
        }
        setIsOpen(false);
        showTempFeedback('whatsapp', 'Copied');
      } else if (action === 'excel') {
        if (onDownloadExcel) {
          await onDownloadExcel();
        } else {
          const payload = await getPayload();
          await exportStockReportExcel(payload);
        }
        setIsOpen(false);
        showTempFeedback('excel', 'Excel Ready');
      } else if (action === 'image') {
        const payload = await getPayload();
        const files = await exportStockReportImages(payload);
        setIsOpen(false);
        showTempFeedback('image', files.length > 1 ? `${files.length} Images` : 'Image Saved');
      } else if (action === 'txt') {
        const payload = await getPayload();
        await exportStockReportTxt(payload);
        setIsOpen(false);
        showTempFeedback('txt', 'TXT Saved');
      }
    } catch (err) {
      console.error(`Share action (${action}) failed:`, err);
      setIsOpen(false);
    } finally {
      setBusyAction(null);
    }
  };

  const triggerBaseClasses = compact
    ? 'px-2.5 py-1.5 text-[11px] font-bold rounded-lg gap-1.5'
    : 'px-3.5 py-2 text-xs font-bold rounded-xl gap-1.5';

  const triggerThemeClasses = feedback
    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-600 shadow-sm'
    : isDarkMode
    ? 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 shadow-sm'
    : 'bg-[#171D2A] hover:bg-[#252E42] text-white border border-[#171D2A] shadow-sm';

  const menuAlignClasses = align === 'left' ? 'left-0 origin-top-left' : 'right-0 origin-top-right';

  return (
    <div ref={containerRef} className={`relative inline-block text-left ${className}`}>
      <button
        type="button"
        disabled={disabled || busyAction !== null}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
        className={`inline-flex items-center justify-center whitespace-nowrap transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${triggerBaseClasses} ${triggerThemeClasses}`}
        title="Share or export current analytics view"
      >
        {busyAction ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>EXPORTING...</span>
          </>
        ) : feedback ? (
          <>
            <Check className="w-3.5 h-3.5 shrink-0" />
            <span>{feedback.label.toUpperCase()}</span>
          </>
        ) : (
          <>
            <Share2 className="w-3.5 h-3.5 shrink-0" />
            <span>{buttonLabel}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                isOpen ? 'rotate-180' : ''
              }`}
            />
          </>
        )}
      </button>

      {isOpen && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          className={`absolute ${menuAlignClasses} mt-2 w-56 rounded-xl border shadow-xl z-50 overflow-hidden modal-panel-in ${
            isDarkMode
              ? 'bg-[#171D2A] border-slate-700 text-slate-100 shadow-black/50'
              : 'bg-white border-slate-200 text-[#171D2A] shadow-slate-900/15'
          }`}
        >
          <div
            className={`px-3 py-2 text-[10px] font-bold uppercase tracking-wider border-b ${
              isDarkMode
                ? 'bg-slate-900/60 border-slate-700/80 text-slate-400'
                : 'bg-slate-50 border-slate-200 text-slate-500'
            }`}
          >
            Share &amp; Export Current View
          </div>

          <div className="p-1.5 flex flex-col gap-0.5">
            <button
              type="button"
              role="menuitem"
              disabled={busyAction !== null}
              onClick={() => handleAction('whatsapp')}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                isDarkMode
                  ? 'text-slate-100 hover:bg-slate-800'
                  : 'text-[#171D2A] hover:bg-slate-100'
              }`}
            >
              <span
                className={`p-1.5 rounded-lg shrink-0 ${
                  isDarkMode ? 'bg-emerald-950/60 text-emerald-400' : 'bg-emerald-50 text-emerald-600'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
              </span>
              <span className="flex-1">Copy to WhatsApp</span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={busyAction !== null}
              onClick={() => handleAction('excel')}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                isDarkMode
                  ? 'text-slate-100 hover:bg-slate-800'
                  : 'text-[#171D2A] hover:bg-slate-100'
              }`}
            >
              <span
                className={`p-1.5 rounded-lg shrink-0 ${
                  isDarkMode ? 'bg-indigo-950/60 text-indigo-400' : 'bg-indigo-50 text-indigo-600'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
              </span>
              <span className="flex-1">Download Excel</span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={busyAction !== null}
              onClick={() => handleAction('image')}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                isDarkMode
                  ? 'text-slate-100 hover:bg-slate-800'
                  : 'text-[#171D2A] hover:bg-slate-100'
              }`}
            >
              <span
                className={`p-1.5 rounded-lg shrink-0 ${
                  isDarkMode ? 'bg-amber-950/60 text-amber-400' : 'bg-amber-50 text-amber-600'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
              </span>
              <span className="flex-1">Download Image</span>
            </button>

            <button
              type="button"
              role="menuitem"
              disabled={busyAction !== null}
              onClick={() => handleAction('txt')}
              className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                isDarkMode
                  ? 'text-slate-100 hover:bg-slate-800'
                  : 'text-[#171D2A] hover:bg-slate-100'
              }`}
            >
              <span
                className={`p-1.5 rounded-lg shrink-0 ${
                  isDarkMode ? 'bg-slate-800 text-slate-300' : 'bg-slate-100 text-slate-700'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
              </span>
              <span className="flex-1">Download TXT</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
