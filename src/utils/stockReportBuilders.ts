import { ComputedProductAnalytics, Product } from '../types';
import { getProductBrand } from './analytics';
import {
  StockReportPayload,
  formatReportCellText,
  formatReportPeriodClean,
  formatReportTimestamp,
  getPayloadTotalRecords,
  normalizeStoreName,
} from './stockReportTypes';

/**
 * Generates clean WhatsApp-ready formatted text for ANY StockReportPayload
 * (used by specialized Stock IQ views that do not have a custom legacy WhatsApp formatter).
 */
export function buildStockReportWhatsAppText(payload: StockReportPayload, maxItemsPerSection = 120): string {
  const store = normalizeStoreName(payload.storeName);
  const period = formatReportPeriodClean(payload.salesPeriod);
  const totalRecords = getPayloadTotalRecords(payload);
  const activeFilters = (payload.activeFilters || []).filter((f) => f && f.trim());

  const header: string[] = [`*${payload.title.trim().toUpperCase()} — ${store}*`];

  if (payload.scope && payload.scope.trim()) {
    header.push(payload.scope.trim());
  }
  if (activeFilters.length > 0) {
    header.push(`Filters: ${activeFilters.join(' | ')}`);
  }
  if (payload.searchTerm && payload.searchTerm.trim()) {
    header.push(`Search: "${payload.searchTerm.trim()}"`);
  }
  header.push(`Total Records: ${totalRecords}`);
  header.push(`Sales Period: ${period}`);

  if (payload.summaryKPIs && payload.summaryKPIs.length > 0) {
    header.push(
      payload.summaryKPIs.map((k) => `${k.label}: ${k.value}`).join(' | ')
    );
  }

  const sectionBlocks: string[] = [];

  for (const section of payload.sections) {
    const count = typeof section.count === 'number' ? section.count : section.rows.length;
    const lines: string[] = [`*${section.title.toUpperCase()} (${count})*`];

    if (section.rows.length === 0) {
      lines.push(section.emptyMessage || 'No matching records.');
      sectionBlocks.push(lines.join('\n'));
      continue;
    }

    const codeCol = section.columns.find((c) => c.type === 'code' || /code|barcode/i.test(c.key));
    const titleCol =
      section.columns.find(
        (c) => c.key === 'name' || c.key === 'productName' || (c.type !== 'code' && c !== codeCol)
      ) || section.columns[0];
    const detailCols = section.columns.filter((c) => c !== titleCol && c !== codeCol);

    const visibleRows = section.rows.slice(0, maxItemsPerSection);
    visibleRows.forEach((row, idx) => {
      const titleText = titleCol ? formatReportCellText(row[titleCol.key], titleCol) : `Item ${idx + 1}`;
      const codeText = codeCol ? formatReportCellText(row[codeCol.key], codeCol) : '';
      const hasCode = codeText && codeText !== '—';
      const titleLine = hasCode ? `${idx + 1}. ${titleText} (${codeText})` : `${idx + 1}. ${titleText}`;

      if (detailCols.length > 0) {
        const metrics = detailCols
          .map((c) => `${c.label}: ${formatReportCellText(row[c.key], c)}`)
          .join(' | ');
        lines.push(`${titleLine}\n   ${metrics}`);
      } else {
        lines.push(titleLine);
      }
    });

    if (section.rows.length > visibleRows.length) {
      lines.push(
        `... +${section.rows.length - visibleRows.length} more records (use Download Image, Excel, or TXT for full list).`
      );
    }

    sectionBlocks.push(lines.join('\n'));
  }

  return `${header.join('\n')}\n\n${sectionBlocks.join('\n\n')}`.trim();
}

export function productToReportRow(
  p: Product,
  analyticsMap: Map<string, ComputedProductAnalytics>
): Record<string, any> {
  const calc = analyticsMap.get(p.id);
  const code = p.localCode || p.bansalCode || p.code || p.barcode || '';
  const stock = p.stock ?? p.closingStock ?? 0;
  const sales = p.salesCount ?? p.salesQty ?? 0;
  const sp = p.retailPrice ?? p.mrp ?? 0;
  const cost = p.costPrice ?? p.cost ?? 0;
  const invCost = calc?.inventoryValueCost ?? stock * cost;
  const salesVal = calc?.salesValue ?? sales * sp;
  const retailVal = calc?.retailStockValue ?? stock * sp;

  return {
    id: p.id,
    code,
    barcode: p.barcode || '',
    name: p.name || p.itemName || 'Unknown Product',
    category: p.category || 'Uncategorized',
    mainCode: p.mainCode || '—',
    brand: getProductBrand(p) || '—',
    supplier: p.supplierName || p.supplier || '—',
    mrp: p.mrp ?? 0,
    retailPrice: sp,
    costPrice: cost,
    openingStock: p.openingStock ?? p.openingQty ?? 0,
    purchaseQty: p.purchaseQty ?? 0,
    salesCount: sales,
    stock,
    inventoryValueCost: invCost,
    retailStockValue: retailVal,
    salesValue: salesVal,
    daysCover: calc ? (calc.daysCover >= 999 ? '999+' : Number(calc.daysCover.toFixed(1))) : 0,
    marginPct: calc ? Number(calc.marginPct.toFixed(1)) : 0,
    marginAmount: calc ? Number(calc.marginAmount.toFixed(2)) : 0,
    abcCategory: calc?.abcCategory || 'C',
    lastPurchaseDate: p.lastPurchaseDate || '—',
    stockAgeDays: calc?.stockAgeDays ?? '—',
    stockAgeGroup: calc?.stockAgeGroup || 'Unknown',
    aiRecommendation: calc?.aiRecommendation || '—',
    generatedAt: formatReportTimestamp(),
  };
}
