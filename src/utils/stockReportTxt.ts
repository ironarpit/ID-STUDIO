import { deliverReportBlobs, buildSafeReportFilename } from './stockReportDownload';
import {
  StockReportPayload,
  formatReportCellText,
  formatReportPeriodClean,
  formatReportTimestamp,
  getPayloadTotalRecords,
  normalizeStoreName,
} from './stockReportTypes';

export function buildStockReportTxt(payload: StockReportPayload): string {
  const storeName = normalizeStoreName(payload.storeName);
  const period = formatReportPeriodClean(payload.salesPeriod);
  const generatedAt = payload.generatedAt || formatReportTimestamp();
  const totalRecords = getPayloadTotalRecords(payload);
  const activeFilters = (payload.activeFilters || []).filter((f) => f && f.trim());

  const divider = '='.repeat(72);
  const subDivider = '-'.repeat(72);

  const lines: string[] = [
    divider,
    `ID STUDIO — STOCK IQ`,
    `${payload.title.toUpperCase()}`,
  ];

  if (payload.subtitle && payload.subtitle.trim()) {
    lines.push(payload.subtitle.trim());
  }

  lines.push(divider);
  lines.push(`Store         : ${storeName}`);
  lines.push(`Sales Period  : ${period}`);
  lines.push(`Generated     : ${generatedAt}`);

  if (payload.scope && payload.scope.trim()) {
    lines.push(`Scope         : ${payload.scope.trim()}`);
  }

  lines.push(
    `Filters       : ${activeFilters.length > 0 ? activeFilters.join(' | ') : 'None (Current View)'}`
  );

  if (payload.searchTerm && payload.searchTerm.trim()) {
    lines.push(`Search        : "${payload.searchTerm.trim()}"`);
  }

  lines.push(`Total Records : ${totalRecords}`);

  if (payload.summaryKPIs && payload.summaryKPIs.length > 0) {
    lines.push('');
    lines.push('SUMMARY METRICS');
    lines.push(subDivider);
    for (const kpi of payload.summaryKPIs) {
      lines.push(`- ${kpi.label}: ${kpi.value}`);
    }
  }

  lines.push('');

  for (let sIdx = 0; sIdx < payload.sections.length; sIdx++) {
    const section = payload.sections[sIdx];
    const sectionCount = typeof section.count === 'number' ? section.count : section.rows.length;

    lines.push(subDivider);
    lines.push(`${section.title.toUpperCase()} (${sectionCount})`);
    if (section.subtitle && section.subtitle.trim()) {
      lines.push(section.subtitle.trim());
    }
    lines.push(subDivider);

    if (section.rows.length === 0) {
      lines.push(section.emptyMessage || 'No records matching the active view filters.');
      lines.push('');
      continue;
    }

    // Identify primary name and code columns so header line of each numbered block is crisp
    const codeCol = section.columns.find((c) => c.type === 'code' || /code|barcode/i.test(c.key));
    const titleCol =
      section.columns.find(
        (c) => c.key === 'name' || c.key === 'productName' || (c.type !== 'code' && c !== codeCol)
      ) || section.columns[0];

    const detailCols = section.columns.filter((c) => c !== titleCol && c !== codeCol);

    section.rows.forEach((row, rIdx) => {
      const titleText = titleCol ? formatReportCellText(row[titleCol.key], titleCol) : `Item ${rIdx + 1}`;
      const codeText = codeCol ? formatReportCellText(row[codeCol.key], codeCol) : '';
      const hasValidCode = codeText && codeText !== '—';

      const headline = hasValidCode
        ? `${rIdx + 1}. ${titleText} (${codeText})`
        : `${rIdx + 1}. ${titleText}`;
      lines.push(headline);

      if (detailCols.length > 0) {
        const parts = detailCols.map((col) => {
          const valStr = formatReportCellText(row[col.key], col);
          return `${col.label}: ${valStr}`;
        });
        // Group into 2 or 3 metrics per line so TXT file stays clean & scannable on desktop/WhatsApp
        for (let i = 0; i < parts.length; i += 3) {
          lines.push(`   ${parts.slice(i, i + 3).join('  |  ')}`);
        }
      }

      if (rIdx < section.rows.length - 1) {
        lines.push('');
      }
    });

    lines.push('');
  }

  lines.push(divider);
  lines.push(`End of Report | Store: ${storeName} | Total Records: ${totalRecords}`);
  lines.push(divider);

  return lines.join('\n');
}

export async function exportStockReportTxt(payload: StockReportPayload): Promise<string> {
  const txtContent = buildStockReportTxt(payload);
  const blob = new Blob([txtContent], { type: 'text/plain;charset=utf-8' });
  const fileName = buildSafeReportFilename(payload.reportId, payload.storeName, 'txt');
  await deliverReportBlobs(
    [{ blob, fileName }],
    payload.title,
    `${payload.title} — ${normalizeStoreName(payload.storeName)}`
  );
  return fileName;
}
