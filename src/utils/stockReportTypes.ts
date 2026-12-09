import { StockReportMeta } from '../types';

export type StockReportColumnType = 'text' | 'number' | 'currency' | 'percent' | 'code' | 'badge';

export interface StockReportColumn {
  key: string;
  label: string;
  type?: StockReportColumnType;
  align?: 'left' | 'center' | 'right';
  /** Optional relative weight for flexible text columns during PNG layout */
  weight?: number;
  /** Optional minimum logical pixel width in PNG export */
  minWidth?: number;
  /** Optional maximum logical pixel width in PNG export */
  maxWidth?: number;
}

export interface StockReportSection {
  title: string;
  subtitle?: string;
  count?: number;
  columns: StockReportColumn[];
  rows: Record<string, any>[];
  emptyMessage?: string;
}

export interface StockReportSummaryItem {
  label: string;
  value: string | number;
}

export interface StockReportPayload {
  reportId: string;
  title: string;
  subtitle?: string;
  storeName?: string;
  salesPeriod?: string | null;
  generatedAt?: string;
  activeFilters?: string[];
  searchTerm?: string;
  scope?: string;
  summaryKPIs?: StockReportSummaryItem[];
  totalCount?: number;
  sections: StockReportSection[];
}

export function cleanCodePreserveLeadingZeros(val: any): string {
  if (val === null || val === undefined) return '';
  let str = String(val).trim();
  if (!str) return '';

  if (/^[+-]?\d+(\.\d+)?[eE][+-]?\d+$/i.test(str)) {
    try {
      const num = Number(str);
      if (!isNaN(num) && isFinite(num)) {
        str = BigInt(Math.round(num)).toString();
      }
    } catch {
      // keep original string
    }
  }

  if (/^\d+\.0+$/.test(str)) {
    str = str.replace(/\.0+$/, '');
  }

  return str;
}

export function normalizeStoreName(storeName?: string | null, _reportMeta?: StockReportMeta | null): string {
  const raw = (storeName || '').trim();
  if (!raw || raw.toLowerCase() === 'store_1' || raw.toLowerCase() === 'store 1') {
    return 'PATAN';
  }
  return raw.toUpperCase();
}

export function formatReportPeriodClean(salesPeriod?: string | null, reportMeta?: StockReportMeta | null): string {
  const candidate = (salesPeriod ?? reportMeta?.reportPeriodText ?? '').trim();
  if (!candidate || candidate.toLowerCase() === 'period unavailable') {
    return 'Not Available';
  }
  return candidate;
}

export function formatReportTimestamp(date: Date = new Date()): string {
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatIndianCurrencyReport(val: number | string | null | undefined): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'string' && val.trim().startsWith('₹')) return val.trim();
  const num = typeof val === 'number' ? val : Number(String(val).replace(/,/g, ''));
  if (!Number.isFinite(num)) return String(val);
  return (
    '₹' +
    num.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export function formatReportCellText(val: any, col: StockReportColumn): string {
  if (val === null || val === undefined || val === '') return '—';

  if (col.type === 'code') {
    const cleaned = cleanCodePreserveLeadingZeros(val);
    return cleaned || '—';
  }

  if (col.type === 'currency') {
    return formatIndianCurrencyReport(val);
  }

  if (col.type === 'percent') {
    if (typeof val === 'string' && val.includes('%')) return val.trim();
    const num = typeof val === 'number' ? val : Number(val);
    if (Number.isFinite(num)) {
      return `${num.toFixed(1)}%`;
    }
    return String(val);
  }

  if (col.type === 'number') {
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return '—';
      if (Number.isInteger(val)) {
        return val.toLocaleString('en-IN');
      }
      return val.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    }
    return String(val);
  }

  return String(val).trim() || '—';
}

export function getPayloadTotalRecords(payload: StockReportPayload): number {
  if (typeof payload.totalCount === 'number' && Number.isFinite(payload.totalCount)) {
    return payload.totalCount;
  }
  return payload.sections.reduce((acc, s) => acc + s.rows.length, 0);
}
