import * as XLSX from 'xlsx';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isAndroidNative } from './platform';
import {
  StockReportPayload,
  cleanCodePreserveLeadingZeros,
  formatReportPeriodClean,
  formatReportTimestamp,
  getPayloadTotalRecords,
  normalizeStoreName,
} from './stockReportTypes';

export interface DeliverableBlobItem {
  blob: Blob;
  fileName: string;
}

export interface ReportDeliveryResult {
  fileNames: string[];
  deliveredCount: number;
  deliveryMethod: 'browser-download' | 'android-documents-share' | 'android-documents';
}

function sanitizeFilenameSegment(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

export function buildSafeReportFilename(
  reportId: string,
  storeName: string | undefined,
  ext: string,
  suffix?: string,
  date: Date = new Date()
): string {
  const safeReport = sanitizeFilenameSegment(reportId, 'stock_report');
  const safeStore = sanitizeFilenameSegment(normalizeStoreName(storeName), 'patan');
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const datePart = `${yyyy}-${mm}-${dd}`;
  const cleanSuffix = suffix ? `_${sanitizeFilenameSegment(suffix, '')}` : '';
  const cleanExt = ext.replace(/^\.+/, '').toLowerCase();
  return `${safeReport}_${safeStore}_${datePart}${cleanSuffix}.${cleanExt}`;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}

export async function deliverReportBlobs(
  items: DeliverableBlobItem[],
  shareTitle: string,
  shareText: string
): Promise<ReportDeliveryResult> {
  if (items.length === 0) {
    return {
      fileNames: [],
      deliveredCount: 0,
      deliveryMethod: 'browser-download',
    };
  }

  if (isAndroidNative()) {
    const cacheUris: string[] = [];
    let savedToDocuments = true;

    try {
      await Filesystem.mkdir({
        path: 'ID_STUDIO_Reports',
        directory: Directory.Documents,
        recursive: true,
      }).catch(() => {});
    } catch {
      savedToDocuments = false;
    }

    for (const item of items) {
      const base64Data = await blobToBase64(item.blob);

      try {
        await Filesystem.writeFile({
          path: `ID_STUDIO_Reports/${item.fileName}`,
          data: base64Data,
          directory: Directory.Documents,
          recursive: true,
        });
      } catch {
        savedToDocuments = false;
      }

      const cacheResult = await Filesystem.writeFile({
        path: item.fileName,
        data: base64Data,
        directory: Directory.Cache,
      });
      cacheUris.push(cacheResult.uri);
    }

    try {
      await Share.share({
        title: shareTitle,
        text: shareText,
        ...(cacheUris.length === 1 ? { url: cacheUris[0] } : {}),
        files: cacheUris,
        dialogTitle: `Share ${shareTitle}`,
      });
      return {
        fileNames: items.map((i) => i.fileName),
        deliveredCount: items.length,
        deliveryMethod: 'android-documents-share',
      };
    } catch (shareErr) {
      if (savedToDocuments) {
        return {
          fileNames: items.map((i) => i.fileName),
          deliveredCount: items.length,
          deliveryMethod: 'android-documents',
        };
      }
      throw shareErr;
    }
  }

  for (let i = 0; i < items.length; i++) {
    triggerBrowserDownload(items[i].blob, items[i].fileName);
    if (i < items.length - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 140));
    }
  }

  return {
    fileNames: items.map((i) => i.fileName),
    deliveredCount: items.length,
    deliveryMethod: 'browser-download',
  };
}

export function buildStockReportWorkbook(payload: StockReportPayload): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const storeName = normalizeStoreName(payload.storeName);
  const period = formatReportPeriodClean(payload.salesPeriod);
  const generated = payload.generatedAt || formatReportTimestamp();
  const totalRecords = getPayloadTotalRecords(payload);

  const matrix: any[][] = [];
  const codeCellsToForceString: Array<{ rowIdx: number; colIdx: number; value: string }> = [];

  matrix.push([`ID STUDIO — STOCK IQ — ${payload.title.toUpperCase()}`]);
  matrix.push([`Store: ${storeName}`]);
  matrix.push([`Sales Period: ${period}`]);
  matrix.push([`Generated: ${generated}`]);
  if (payload.scope && payload.scope.trim()) {
    matrix.push([`Scope: ${payload.scope.trim()}`]);
  }
  const activeFilters = (payload.activeFilters || []).filter((f) => f && f.trim());
  matrix.push([`Filters: ${activeFilters.length > 0 ? activeFilters.join(' | ') : 'None (Current View)'}`]);
  if (payload.searchTerm && payload.searchTerm.trim()) {
    matrix.push([`Search: "${payload.searchTerm.trim()}"`]);
  }
  matrix.push([`Total Records: ${totalRecords}`]);
  matrix.push([]);

  if (payload.summaryKPIs && payload.summaryKPIs.length > 0) {
    matrix.push(['SUMMARY KPI OVERVIEW']);
    matrix.push(payload.summaryKPIs.map((k) => k.label));
    matrix.push(payload.summaryKPIs.map((k) => k.value));
    matrix.push([]);
  }

  let maxCols = 1;

  for (const section of payload.sections) {
    const sectionCount = typeof section.count === 'number' ? section.count : section.rows.length;
    matrix.push([`${section.title.toUpperCase()} (${sectionCount})`]);
    if (section.columns.length > maxCols) maxCols = section.columns.length;

    matrix.push(section.columns.map((c) => c.label));

    if (section.rows.length === 0) {
      matrix.push([section.emptyMessage || 'No matching records in this section.']);
      matrix.push([]);
      continue;
    }

    for (const row of section.rows) {
      const sheetRowIndex = matrix.length;
      const rowCells = section.columns.map((col, colIdx) => {
        const val = row[col.key];
        if (val === null || val === undefined || val === '') return '';
        if (col.type === 'code') {
          const str = cleanCodePreserveLeadingZeros(val);
          codeCellsToForceString.push({ rowIdx: sheetRowIndex, colIdx, value: str });
          return str;
        }
        return val;
      });
      matrix.push(rowCells);
    }

    // Add section totals row when numeric or currency columns exist
    const hasNumericCol = section.columns.some((c) => c.type === 'number' || c.type === 'currency');
    if (hasNumericCol && section.rows.length > 0) {
      const totalsRow = section.columns.map((col, idx) => {
        if (idx === 0) return `TOTAL (${section.rows.length})`;
        if (col.type === 'number' || col.type === 'currency') {
          let hasAnyNumeric = false;
          const sum = section.rows.reduce((acc, r) => {
            const raw = r[col.key];
            if (typeof raw === 'number' && Number.isFinite(raw)) {
              hasAnyNumeric = true;
              return acc + raw;
            }
            return acc;
          }, 0);
          return hasAnyNumeric ? Number(sum.toFixed(2)) : '';
        }
        return '';
      });
      matrix.push(totalsRow);
    }

    matrix.push([]);
  }

  const ws = XLSX.utils.aoa_to_sheet(matrix);

  for (const cellInfo of codeCellsToForceString) {
    const colLetter = XLSX.utils.encode_col(cellInfo.colIdx);
    const ref = `${colLetter}${cellInfo.rowIdx + 1}`;
    if (ws[ref]) {
      ws[ref].t = 's';
      ws[ref].v = cellInfo.value;
    }
  }

  const allColumns = payload.sections.flatMap((s) => s.columns);
  const colWidths: number[] = [];
  for (let i = 0; i < maxCols; i++) {
    const matching = allColumns.filter((_, idx) => idx === i);
    const headerMax = matching.reduce((m, c) => Math.max(m, c.label.length + 4), 12);
    colWidths.push(Math.min(42, Math.max(14, headerMax)));
  }
  ws['!cols'] = colWidths.map((wch) => ({ wch }));

  const sheetName = payload.title.replace(/[:\\/?*\[\]]/g, '').trim().slice(0, 31) || 'Stock IQ';
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return wb;
}

export async function exportStockReportExcel(
  payload: StockReportPayload,
  customFileName?: string
): Promise<string> {
  const wb = buildStockReportWorkbook(payload);
  const arrayBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([arrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const fileName = customFileName || buildSafeReportFilename(payload.reportId, payload.storeName, 'xlsx');
  await deliverReportBlobs([
    { blob, fileName },
  ], payload.title, `${payload.title} — ${normalizeStoreName(payload.storeName)}`);
  return fileName;
}
