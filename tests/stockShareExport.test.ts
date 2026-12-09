import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { buildStockReportTxt } from '../src/utils/stockReportTxt';
import { planStockReportPages } from '../src/utils/stockReportImage';
import { buildSafeReportFilename, buildStockReportWorkbook } from '../src/utils/stockReportDownload';
import { buildStockReportWhatsAppText } from '../src/utils/stockReportBuilders';
import {
  StockReportPayload,
  cleanCodePreserveLeadingZeros,
  formatReportCellText,
} from '../src/utils/stockReportTypes';

function createSamplePayload(rowCount = 3): StockReportPayload {
  const rows = Array.from({ length: rowCount }, (_, idx) => {
    if (idx === 0) {
      return {
        code: '002008265',
        barcode: '0089012345678',
        name: 'ULTRA LONG PRODUCT DESCRIPTION FOR WRAPPING VERIFICATION ACROSS MULTIPLE TABLE LINES WITHOUT ANY ELLIPSIS TRUNCATION IN PNG REPORT',
        category: 'GROCERY',
        stock: 0,
        salesCount: 14,
        inventoryValueCost: 0,
        marginPct: 24.5,
      };
    }
    if (idx === 1) {
      return {
        code: '0004512',
        barcode: '0004512009911',
        name: 'Negative Stock Test SKU',
        category: 'BEVERAGES',
        stock: -5,
        salesCount: 9,
        inventoryValueCost: -450.5,
        marginPct: 18.2,
      };
    }
    return {
      code: `0099${String(idx).padStart(4, '0')}`,
      barcode: `890${String(idx).padStart(10, '0')}`,
      name: `Standard Retail Product ${idx + 1}`,
      category: 'SNACKS',
      stock: 12 + idx,
      salesCount: 4 + idx,
      inventoryValueCost: (12 + idx) * 55,
      marginPct: 21.0,
    };
  });

  return {
    reportId: 'dead_stock',
    title: 'Dead Stock Analysis',
    subtitle: 'Active filtered inventory dead stock report',
    storeName: 'PATAN',
    salesPeriod: '01-Nov-2026 to 30-Nov-2026',
    generatedAt: '08 Dec 2026, 07:30 pm',
    scope: 'Dead Stock > 60 Days',
    activeFilters: ['Category: GROCERY', 'Min Stock: All'],
    searchTerm: 'Wrap',
    totalCount: rows.length,
    summaryKPIs: [
      { label: 'Filtered SKUs', value: rows.length },
      { label: 'Total Units', value: rows.reduce((a, r) => a + r.stock, 0) },
    ],
    sections: [
      {
        title: 'Filtered Dead Stock Items',
        count: rows.length,
        columns: [
          { key: 'code', label: 'Code', type: 'code' },
          { key: 'barcode', label: 'Barcode', type: 'code' },
          { key: 'name', label: 'Product Name', type: 'text', weight: 2.5 },
          { key: 'category', label: 'Category', type: 'text' },
          { key: 'stock', label: 'Stock', type: 'number' },
          { key: 'salesCount', label: 'Sold', type: 'number' },
          { key: 'inventoryValueCost', label: 'Cost Value', type: 'currency' },
          { key: 'marginPct', label: 'Margin %', type: 'percent' },
        ],
        rows,
      },
    ],
  };
}

test('cleanCodePreserveLeadingZeros and formatReportCellText preserve leading zeros, zero stock, and negative stock', () => {
  assert.equal(cleanCodePreserveLeadingZeros('002008265'), '002008265');
  assert.equal(cleanCodePreserveLeadingZeros('0004512.0'), '0004512');
  assert.equal(formatReportCellText(0, { key: 'stock', label: 'Stock', type: 'number' }), '0');
  assert.equal(formatReportCellText(-5, { key: 'stock', label: 'Stock', type: 'number' }), '-5');
  assert.equal(formatReportCellText('002008265', { key: 'code', label: 'Code', type: 'code' }), '002008265');
});

test('buildSafeReportFilename formats <report>_<store>_<YYYY-MM-DD>.<ext> cleanly', () => {
  const fixedDate = new Date(2026, 11, 8, 10, 30, 0);
  assert.equal(
    buildSafeReportFilename('Dead Stock Analysis', 'store_1', 'png', undefined, fixedDate),
    'dead_stock_analysis_patan_2026-12-08.png'
  );
  assert.equal(
    buildSafeReportFilename('replenishment', 'PATAN MAIN', 'png', 'page_2', fixedDate),
    'replenishment_patan_main_2026-12-08_page_2.png'
  );
  assert.equal(
    buildSafeReportFilename('low_stock', undefined, '.txt', undefined, fixedDate),
    'low_stock_patan_2026-12-08.txt'
  );
});

test('buildStockReportTxt formats metadata, KPIs, numbered items, leading zeros, zero/negative stock, and empty sections', () => {
  const payload = createSamplePayload(3);
  const txt = buildStockReportTxt(payload);

  assert.match(txt, /ID STUDIO — STOCK IQ/);
  assert.match(txt, /DEAD STOCK ANALYSIS/);
  assert.match(txt, /Store\s+:\s+PATAN/);
  assert.match(txt, /Sales Period\s+:\s+01-Nov-2026 to 30-Nov-2026/);
  assert.match(txt, /Filters\s+:\s+Category: GROCERY \| Min Stock: All/);
  assert.match(txt, /Search\s+:\s+"Wrap"/);
  assert.match(txt, /Total Records : 3/);
  assert.match(txt, /1\. ULTRA LONG PRODUCT DESCRIPTION/);
  assert.match(txt, /\(002008265\)/);
  assert.match(txt, /Stock: 0/);
  assert.match(txt, /Stock: -5/);
  assert.match(txt, /End of Report \| Store: PATAN \| Total Records: 3/);

  const emptyPayload: StockReportPayload = {
    reportId: 'empty_test',
    title: 'Zero Sales Report',
    storeName: 'PATAN',
    sections: [
      {
        title: 'Filtered Products',
        columns: [{ key: 'name', label: 'Product', type: 'text' }],
        rows: [],
        emptyMessage: 'No zero-sales SKUs in selected filter.',
      },
    ],
  };
  const emptyTxt = buildStockReportTxt(emptyPayload);
  assert.match(emptyTxt, /No zero-sales SKUs in selected filter\./);
});

test('buildStockReportWhatsAppText outputs structured message preserving leading zeros and zero stock', () => {
  const payload = createSamplePayload(2);
  const wa = buildStockReportWhatsAppText(payload);

  assert.match(wa, /\*DEAD STOCK ANALYSIS — PATAN\*/);
  assert.match(wa, /Filters: Category: GROCERY \| Min Stock: All/);
  assert.match(wa, /1\. ULTRA LONG PRODUCT DESCRIPTION.*\(002008265\)/);
  assert.match(wa, /Stock: 0/);
  assert.match(wa, /Stock: -5/);
});

test('planStockReportPages fits short 3-row table tightly on 1 page without truncation and wraps long text cleanly', () => {
  const payload = createSamplePayload(3);
  const pages = planStockReportPages(payload);

  assert.equal(pages.length, 1);
  const page = pages[0];
  assert.equal(page.pageNumber, 1);
  assert.equal(page.totalPages, 1);
  assert.equal(page.storeName, 'PATAN');
  assert.equal(page.totalRecords, 3);
  assert.ok(page.pageHeight < 1050, `Expected compact single-page height < 1050, got ${page.pageHeight}`);

  const rowBlocks = page.blocks.filter((b) => b.kind === 'table_row');
  assert.equal(rowBlocks.length, 3);

  const firstRow = rowBlocks[0];
  assert.equal(firstRow.kind, 'table_row');
  const nameColIdx = firstRow.columns.findIndex((c) => c.key === 'name');
  assert.ok(nameColIdx >= 0);
  const wrappedNameLines = firstRow.row.cells[nameColIdx];
  assert.ok(wrappedNameLines.length > 1, 'Expected ultra long product name to wrap into multiple lines');
  const rejoined = wrappedNameLines.join(' ');
  assert.ok(!rejoined.includes('...'), 'Product name must not be truncated with ellipsis');
  assert.ok(rejoined.includes('REPORT'), 'Full product name must be preserved across wrapped lines');
});

test('planStockReportPages paginates 220 rows cleanly with repeated continuation headers and footers', () => {
  const payload = createSamplePayload(220);
  const pages = planStockReportPages(payload);

  assert.ok(pages.length >= 3, `Expected >= 3 pages for 220 rows, got ${pages.length}`);

  let totalRenderedRows = 0;
  pages.forEach((p, idx) => {
    assert.equal(p.pageNumber, idx + 1);
    assert.equal(p.totalPages, pages.length);
    assert.equal(p.storeName, 'PATAN');
    assert.equal(p.totalRecords, 220);

    const hasTableHeader = p.blocks.some((b) => b.kind === 'table_header');
    assert.equal(hasTableHeader, true, `Page ${idx + 1} missing table_header`);

    if (idx > 0) {
      const secHeader = p.blocks.find((b) => b.kind === 'section_header');
      assert.ok(secHeader && secHeader.kind === 'section_header');
      assert.equal(secHeader.isContinuation, true, `Page ${idx + 1} should mark continuation section header`);
    }

    totalRenderedRows += p.blocks.filter((b) => b.kind === 'table_row').length;
  });

  assert.equal(totalRenderedRows, 220);
});

test('planStockReportPages supports multi-section Replenishment reports cleanly', () => {
  const replenishmentPayload: StockReportPayload = {
    reportId: 'replenishment',
    title: 'Replenishment Purchase Plan',
    storeName: 'PATAN',
    salesPeriod: '01-Nov-2026 to 30-Nov-2026',
    activeFilters: ['Urgency: CRITICAL + HIGH'],
    sections: [
      {
        title: 'CRITICAL — Stockout Immediate Reorder',
        count: 2,
        columns: [
          { key: 'code', label: 'Code', type: 'code' },
          { key: 'name', label: 'Product', type: 'text', weight: 2.2 },
          { key: 'stock', label: 'Stock', type: 'number' },
          { key: 'recommendedQty', label: 'Order Qty', type: 'number' },
        ],
        rows: [
          { code: '001122', name: 'Critical Tea Pack 500g', stock: 0, recommendedQty: 24 },
          { code: '003344', name: 'Critical Sugar 1kg', stock: 1, recommendedQty: 30 },
        ],
      },
      {
        title: 'HIGH — Low Coverage Reorder',
        count: 1,
        columns: [
          { key: 'code', label: 'Code', type: 'code' },
          { key: 'name', label: 'Product', type: 'text', weight: 2.2 },
          { key: 'stock', label: 'Stock', type: 'number' },
          { key: 'recommendedQty', label: 'Order Qty', type: 'number' },
        ],
        rows: [{ code: '005566', name: 'High Priority Cooking Oil 1L', stock: 3, recommendedQty: 18 }],
      },
    ],
  };

  const pages = planStockReportPages(replenishmentPayload);
  assert.equal(pages.length, 1);
  const sectionHeaders = pages[0].blocks.filter((b) => b.kind === 'section_header');
  assert.equal(sectionHeaders.length, 2);
});

test('buildStockReportWorkbook preserves leading-zero code strings as string cells and limits sheet names to 31 chars', () => {
  const payload = createSamplePayload(2);
  payload.title = 'Very Long Stock IQ Report Title Exceeding Thirty One Characters';
  const wb = buildStockReportWorkbook(payload);

  assert.equal(wb.SheetNames.length, 1);
  const sheetName = wb.SheetNames[0];
  assert.ok(sheetName.length <= 31, `Sheet name exceeds 31 chars: ${sheetName}`);

  const ws = wb.Sheets[sheetName];
  const cells = Object.values(ws) as Array<{ t?: string; v?: unknown }>;
  const codeCell = cells.find((c) => c && c.v === '002008265');
  assert.ok(codeCell, 'Expected 002008265 code cell in workbook');
  assert.equal(codeCell?.t, 's', 'Leading-zero code cell must have string cell type "s"');

  // Verify AOA includes store & totals row
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
  assert.ok(matrix.some((r) => String(r[0] || '').includes('Store: PATAN')));
  assert.ok(matrix.some((r) => String(r[0] || '') === 'TOTAL (2)'));
});

test('Unified ShareReportMenu replaces split WhatsApp/Excel buttons across Stock IQ analytics components', () => {
  const analyticsTableSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/analytics/AnalyticsTable.tsx'),
    'utf8'
  );
  assert.match(analyticsTableSrc, /ShareReportMenu/);
  assert.doesNotMatch(analyticsTableSrc, /<span>Copy to WhatsApp<\/span>/);
  assert.doesNotMatch(analyticsTableSrc, /<span>Download Excel<\/span>/);

  const reportsCenterSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/reports/ReportsExportCenterView.tsx'),
    'utf8'
  );
  assert.match(reportsCenterSrc, /ShareReportMenu/);
  assert.doesNotMatch(reportsCenterSrc, /<span>\s*Export Excel/);

  const cbsSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/analytics/CategoryBrandSupplierIntelligenceView.tsx'),
    'utf8'
  );
  assert.match(cbsSrc, /ShareReportMenu/);
  assert.doesNotMatch(cbsSrc, /COPY FILTERED PRODUCTS/);

  for (const relPath of [
    'src/components/ProductTableModal.tsx',
    'src/components/analytics/ReplenishmentView.tsx',
    'src/components/analytics/TopSalesSection.tsx',
    'src/components/analytics/StockVariationsView.tsx',
    'src/components/analytics/DashboardView.tsx',
    'src/components/analytics/RetailCharts.tsx',
    'src/components/analytics/DetailedDiagramsModal.tsx',
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
    assert.match(src, /ShareReportMenu/, `Expected ShareReportMenu in ${relPath}`);
  }
});
