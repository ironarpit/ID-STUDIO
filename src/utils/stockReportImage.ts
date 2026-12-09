import { buildSafeReportFilename, deliverReportBlobs } from './stockReportDownload';
import {
  StockReportColumn,
  StockReportPayload,
  StockReportSummaryItem,
  formatReportCellText,
  formatReportPeriodClean,
  formatReportTimestamp,
  getPayloadTotalRecords,
  normalizeStoreName,
} from './stockReportTypes';

export interface PlannedImageColumn extends StockReportColumn {
  width: number;
  computedAlign: 'left' | 'center' | 'right';
}

export interface PlannedTableRow {
  rowIndexDisplay: string;
  cells: string[][]; // wrapped lines per column
  height: number;
  isEven: boolean;
}

export type PlannedPageBlock =
  | {
      kind: 'section_header';
      title: string;
      subtitle?: string;
      count: number;
      isContinuation: boolean;
      height: number;
    }
  | {
      kind: 'table_header';
      columns: PlannedImageColumn[];
      height: number;
    }
  | {
      kind: 'table_row';
      columns: PlannedImageColumn[];
      row: PlannedTableRow;
      height: number;
    }
  | {
      kind: 'empty_notice';
      message: string;
      height: number;
    };

export interface PlannedReportPage {
  pageNumber: number;
  totalPages: number;
  showFullHeader: boolean;
  showKpis: boolean;
  kpis: StockReportSummaryItem[];
  metaLines: string[];
  headerTitle: string;
  headerSubtitle?: string;
  storeName: string;
  salesPeriod: string;
  generatedAt: string;
  totalRecords: number;
  blocks: PlannedPageBlock[];
  contentBottomY: number;
  pageHeight: number;
}

export type TextMeasurer = (text: string, font: string) => number;

const PAGE_WIDTH = 1440;
const PAGE_MARGIN_X = 42;
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN_X * 2; // 1356px
const MAX_PAGE_HEIGHT = 2120;
const FULL_HEADER_HEIGHT = 104;
const CONT_HEADER_HEIGHT = 68;
const FOOTER_HEIGHT = 54;
const CELL_PAD_X = 10;
const CELL_PAD_Y = 8;
const LINE_HEIGHT = 19;

const FONT_HEADER_TITLE = '700 25px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_HEADER_META = '500 13.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_SECTION_TITLE = '700 14.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_TH = '700 13px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_TD = '500 13.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_TD_BOLD = '700 13.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_KPI_LABEL = '600 11.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_KPI_VAL = '700 18px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

export function fallbackMeasureText(text: string, font: string): number {
  const isBold = font.startsWith('700') || font.startsWith('600');
  const match = font.match(/(\d+(?:\.\d+)?)px/);
  const px = match ? parseFloat(match[1]) : 13.5;
  const charFactor = isBold ? 0.62 : 0.56;
  return String(text || '').length * px * charFactor;
}

export function wrapTextLines(
  text: string,
  maxWidth: number,
  font: string,
  measureText: TextMeasurer
): string[] {
  const safeText = String(text ?? '').trim();
  if (!safeText) return ['—'];

  const paragraphs = safeText.split(/\r?\n/);
  const result: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureText(candidate, font) <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          result.push(current);
        }
        // Handle ultra-long unbroken tokens (barcodes/SKUs/identifiers) cleanly
        if (measureText(word, font) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            const nextChunk = chunk + ch;
            if (measureText(nextChunk, font) > maxWidth && chunk) {
              result.push(chunk);
              chunk = ch;
            } else {
              chunk = nextChunk;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) {
      result.push(current);
    }
  }

  return result.length > 0 ? result : ['—'];
}

function getColumnAlignment(col: StockReportColumn): 'left' | 'center' | 'right' {
  if (col.align) return col.align;
  if (col.type === 'number' || col.type === 'currency' || col.type === 'percent') return 'right';
  if (col.type === 'code' || col.type === 'badge') return 'center';
  return 'left';
}

function computeSectionColumns(
  columns: StockReportColumn[],
  rows: Record<string, any>[],
  measureText: TextMeasurer
): {
  columns: PlannedImageColumn[];
  needsAutoIndex: boolean;
} {
  const firstKey = columns[0]?.key?.toLowerCase() || '';
  const hasExplicitIndex =
    firstKey === '#' || firstKey === 'rank' || firstKey === 'sno' || firstKey === 'sr';

  const baseCols: StockReportColumn[] = hasExplicitIndex
    ? columns
    : [{ key: '__row_num__', label: '#', type: 'number', align: 'center', minWidth: 48, maxWidth: 58 }, ...columns];

  const sampleRows = rows.slice(0, 60);

  const specs = baseCols.map((col, idx) => {
    const computedAlign = getColumnAlignment(col);
    const headerW = measureText(col.label, FONT_TH) + CELL_PAD_X * 2 + 8;

    let maxContentW = headerW;
    if (col.key === '__row_num__') {
      maxContentW = Math.max(48, measureText(String(rows.length + 1), FONT_TD) + CELL_PAD_X * 2 + 6);
    } else {
      for (const r of sampleRows) {
        const text = formatReportCellText(r[col.key], col);
        const w = measureText(text, idx === 1 ? FONT_TD_BOLD : FONT_TD) + CELL_PAD_X * 2 + 6;
        if (w > maxContentW) maxContentW = w;
      }
    }

    const isCompactType =
      col.key === '__row_num__' ||
      col.type === 'number' ||
      col.type === 'currency' ||
      col.type === 'percent' ||
      col.type === 'code' ||
      col.type === 'badge';

    const minW = col.minWidth ?? (isCompactType ? Math.max(68, headerW) : Math.max(120, headerW));
    const desiredW = isCompactType
      ? Math.min(col.maxWidth ?? 190, Math.max(minW, maxContentW))
      : Math.min(col.maxWidth ?? 440, Math.max(minW, maxContentW));

    return {
      ...col,
      computedAlign,
      isCompactType,
      minW,
      desiredW,
      weight: col.weight ?? (isCompactType ? 0.6 : 1.8),
    };
  });

  let totalDesired = specs.reduce((acc, c) => acc + c.desiredW, 0);

  if (totalDesired <= CONTENT_WIDTH) {
    // Expand flexible text columns slightly to use remaining width cleanly
    const extra = CONTENT_WIDTH - totalDesired;
    const flexIndices = specs
      .map((s, idx) => (!s.isCompactType ? idx : -1))
      .filter((idx) => idx >= 0);

    const targets = flexIndices.length > 0 ? flexIndices : specs.map((_, idx) => idx);
    const totalWeight = targets.reduce((acc, idx) => acc + specs[idx].weight, 0) || 1;
    const widths = specs.map((s) => s.desiredW);

    targets.forEach((idx) => {
      widths[idx] += (extra * specs[idx].weight) / totalWeight;
    });

    // Fix float rounding to exact CONTENT_WIDTH
    const diff = CONTENT_WIDTH - widths.reduce((a, b) => a + b, 0);
    widths[widths.length - 1] += diff;

    return {
      columns: specs.map((s, idx) => ({ ...s, width: widths[idx] })),
      needsAutoIndex: !hasExplicitIndex,
    };
  }

  // Scale down gently respecting min widths so numbers/codes stay clean & text columns wrap nicely
  const totalMin = specs.reduce((acc, s) => acc + s.minW, 0);
  const widths = specs.map((s) => s.minW);

  if (totalMin < CONTENT_WIDTH) {
    const budget = CONTENT_WIDTH - totalMin;
    const excessPool = specs.map((s) => Math.max(0, s.desiredW - s.minW));
    const totalExcess = excessPool.reduce((a, b) => a + b, 0) || 1;
    specs.forEach((_, idx) => {
      widths[idx] += (budget * excessPool[idx]) / totalExcess;
    });
  } else {
    // Proportional shrink across many-column tables
    const ratio = CONTENT_WIDTH / totalMin;
    specs.forEach((_, idx) => {
      widths[idx] = Math.max(42, widths[idx] * ratio);
    });
  }

  const roundWidths = widths.map((w) => Math.floor(w));
  const rem = CONTENT_WIDTH - roundWidths.reduce((a, b) => a + b, 0);
  roundWidths[roundWidths.length - 1] += rem;

  return {
    columns: specs.map((s, idx) => ({ ...s, width: roundWidths[idx] })),
    needsAutoIndex: !hasExplicitIndex,
  };
}

export function planStockReportPages(
  payload: StockReportPayload,
  measureText: TextMeasurer = fallbackMeasureText
): PlannedReportPage[] {
  const storeName = normalizeStoreName(payload.storeName);
  const salesPeriod = formatReportPeriodClean(payload.salesPeriod);
  const generatedAt = payload.generatedAt || formatReportTimestamp();
  const totalRecords = getPayloadTotalRecords(payload);
  const activeFilters = (payload.activeFilters || []).filter((f) => f && f.trim());
  const kpis = payload.summaryKPIs || [];

  const metaLines: string[] = [];
  if (payload.scope && payload.scope.trim()) {
    metaLines.push(`Scope: ${payload.scope.trim()}`);
  }
  metaLines.push(
    `Filters: ${activeFilters.length > 0 ? activeFilters.join('  |  ') : 'None (Current Filtered View)'}`
  );
  if (payload.searchTerm && payload.searchTerm.trim()) {
    metaLines.push(`Search Query: "${payload.searchTerm.trim()}"`);
  }

  // Wrapped meta bar height on page 1
  const metaWrappedLines: string[] = [];
  for (const ml of metaLines) {
    metaWrappedLines.push(...wrapTextLines(ml, CONTENT_WIDTH - 24, FONT_HEADER_META, measureText));
  }
  const metaBoxHeight = metaWrappedLines.length * 20 + 20;
  const kpiHeight = kpis.length > 0 ? 78 : 0;

  const pages: PlannedReportPage[] = [];

  const startNewPage = (isFirstPage: boolean): { page: PlannedReportPage; cursorY: number } => {
    const headerH = isFirstPage ? FULL_HEADER_HEIGHT : CONT_HEADER_HEIGHT;
    const startY = headerH + 18 + (isFirstPage ? metaBoxHeight + 12 + kpiHeight : 0);

    const page: PlannedReportPage = {
      pageNumber: pages.length + 1,
      totalPages: 1,
      showFullHeader: isFirstPage,
      showKpis: isFirstPage && kpis.length > 0,
      kpis: isFirstPage ? kpis : [],
      metaLines: isFirstPage ? metaWrappedLines : [],
      headerTitle: payload.title.toUpperCase(),
      headerSubtitle: payload.subtitle,
      storeName,
      salesPeriod,
      generatedAt,
      totalRecords,
      blocks: [],
      contentBottomY: startY,
      pageHeight: MAX_PAGE_HEIGHT,
    };

    pages.push(page);
    return { page, cursorY: startY };
  };

  let { page: currentPage, cursorY } = startNewPage(true);
  const maxContentY = MAX_PAGE_HEIGHT - FOOTER_HEIGHT - 16;

  for (let sIdx = 0; sIdx < payload.sections.length; sIdx++) {
    const section = payload.sections[sIdx];
    const sectionCount = typeof section.count === 'number' ? section.count : section.rows.length;
    const { columns: plannedCols, needsAutoIndex } = computeSectionColumns(
      section.columns,
      section.rows,
      measureText
    );

    // Measure table header height (allow 2 lines if header label is long)
    const headerWrappedCols = plannedCols.map((col) =>
      wrapTextLines(col.label, Math.max(24, col.width - CELL_PAD_X * 2), FONT_TH, measureText)
    );
    const maxHeaderLines = headerWrappedCols.reduce((m, lines) => Math.max(m, lines.length), 1);
    const tableHeaderHeight = Math.max(36, maxHeaderLines * 17 + 16);
    const sectionHeaderHeight = section.subtitle ? 52 : 36;

    // Ensure section header + table header + at least 1 row (or empty notice) stay together cleanly
    const minBlockNeeded = sectionHeaderHeight + tableHeaderHeight + 48;
    if (cursorY + minBlockNeeded > maxContentY && currentPage.blocks.length > 0) {
      ({ page: currentPage, cursorY } = startNewPage(false));
    }

    const pushSectionAndTableHeader = (isContinuation: boolean) => {
      currentPage.blocks.push({
        kind: 'section_header',
        title: section.title.toUpperCase(),
        subtitle: section.subtitle,
        count: sectionCount,
        isContinuation,
        height: sectionHeaderHeight,
      });
      cursorY += sectionHeaderHeight;

      currentPage.blocks.push({
        kind: 'table_header',
        columns: plannedCols,
        height: tableHeaderHeight,
      });
      cursorY += tableHeaderHeight;
    };

    pushSectionAndTableHeader(false);

    if (section.rows.length === 0) {
      const emptyH = 54;
      currentPage.blocks.push({
        kind: 'empty_notice',
        message: section.emptyMessage || 'No records matching the active view filters.',
        height: emptyH,
      });
      cursorY += emptyH + 14;
      currentPage.contentBottomY = cursorY;
      continue;
    }

    for (let rIdx = 0; rIdx < section.rows.length; rIdx++) {
      const rawRow = section.rows[rIdx];
      const cells = plannedCols.map((col, colIdx) => {
        const text =
          needsAutoIndex && col.key === '__row_num__'
            ? String(rIdx + 1)
            : formatReportCellText(rawRow[col.key], col);
        const font = colIdx === (needsAutoIndex ? 1 : 0) ? FONT_TD_BOLD : FONT_TD;
        return wrapTextLines(text, Math.max(24, col.width - CELL_PAD_X * 2), font, measureText);
      });

      const maxLines = cells.reduce((m, lines) => Math.max(m, lines.length), 1);
      const rowHeight = Math.max(34, maxLines * LINE_HEIGHT + CELL_PAD_Y * 2);

      if (cursorY + rowHeight > maxContentY) {
        currentPage.contentBottomY = cursorY;
        ({ page: currentPage, cursorY } = startNewPage(false));
        pushSectionAndTableHeader(true);
      }

      currentPage.blocks.push({
        kind: 'table_row',
        columns: plannedCols,
        row: {
          rowIndexDisplay: String(rIdx + 1),
          cells,
          height: rowHeight,
          isEven: rIdx % 2 === 1,
        },
        height: rowHeight,
      });
      cursorY += rowHeight;
    }

    cursorY += 18;
    currentPage.contentBottomY = cursorY;
  }

  // Tighten pageHeight on short single-page reports (never overly tall whitespace on 5-product exports!)
  const totalPages = pages.length;
  for (let i = 0; i < pages.length; i++) {
    pages[i].totalPages = totalPages;
    const minHeight = i === 0 ? 520 : 420;
    const naturalHeight = pages[i].contentBottomY + FOOTER_HEIGHT + 16;
    pages[i].pageHeight =
      totalPages === 1
        ? Math.min(MAX_PAGE_HEIGHT, Math.max(minHeight, naturalHeight))
        : Math.max(minHeight, Math.min(MAX_PAGE_HEIGHT, naturalHeight));
  }

  return pages;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function renderPlannedPageToCanvas(page: PlannedReportPage, measureText: TextMeasurer): HTMLCanvasElement {
  const scale = 2; // 2880px high-DPI PNG width
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_WIDTH * scale;
  canvas.height = page.pageHeight * scale;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for PNG export.');
  }

  ctx.scale(scale, scale);

  // Crisp pure white background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, PAGE_WIDTH, page.pageHeight);

  // Dark Navy/Charcoal Header (#171D2A)
  const headerH = page.showFullHeader ? FULL_HEADER_HEIGHT : CONT_HEADER_HEIGHT;
  ctx.fillStyle = '#171D2A';
  ctx.fillRect(0, 0, PAGE_WIDTH, headerH);

  // Brand tag + Title
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#94A3B8';
  ctx.font = '700 11px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('ID STUDIO  •  STOCK IQ RETAIL MANAGEMENT REPORT', PAGE_MARGIN_X, page.showFullHeader ? 16 : 12);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = page.showFullHeader
    ? FONT_HEADER_TITLE
    : '700 19px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const titleText = page.showFullHeader
    ? page.headerTitle
    : `${page.headerTitle}  (CONT. — PAGE ${page.pageNumber} OF ${page.totalPages})`;
  ctx.fillText(titleText, PAGE_MARGIN_X, page.showFullHeader ? 35 : 30);

  if (page.showFullHeader && page.headerSubtitle) {
    ctx.fillStyle = '#CBD5E1';
    ctx.font = '500 13px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(page.headerSubtitle, PAGE_MARGIN_X, 71);
  }

  // Right side Store, Sales Period, Timestamp
  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 15px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`STORE: ${page.storeName}`, PAGE_WIDTH - PAGE_MARGIN_X, page.showFullHeader ? 18 : 13);

  ctx.fillStyle = '#E2E8F0';
  ctx.font = '500 12.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`Sales Period: ${page.salesPeriod}`, PAGE_WIDTH - PAGE_MARGIN_X, page.showFullHeader ? 44 : 36);

  if (page.showFullHeader) {
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 12px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(`Generated: ${page.generatedAt}`, PAGE_WIDTH - PAGE_MARGIN_X, 68);
  }

  ctx.textAlign = 'left';
  let cursorY = headerH + 18;

  // Scope / Filter bar on Page 1
  if (page.showFullHeader && page.metaLines.length > 0) {
    const metaBoxH = page.metaLines.length * 20 + 20;
    ctx.fillStyle = '#F1F3F5';
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, metaBoxH, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#171D2A';
    ctx.font = FONT_HEADER_META;
    page.metaLines.forEach((line, idx) => {
      ctx.fillText(line, PAGE_MARGIN_X + 12, cursorY + 10 + idx * 20);
    });

    // Record count pill on top-right of meta box
    ctx.textAlign = 'right';
    ctx.font = '700 13px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = '#171D2A';
    ctx.fillText(`Total Records: ${page.totalRecords}`, PAGE_WIDTH - PAGE_MARGIN_X - 12, cursorY + 10);
    ctx.textAlign = 'left';

    cursorY += metaBoxH + 12;
  }

  // KPI summary boxes on Page 1
  if (page.showKpis && page.kpis.length > 0) {
    const count = Math.min(page.kpis.length, 6);
    const gap = 12;
    const boxW = (CONTENT_WIDTH - gap * (count - 1)) / count;
    const boxH = 64;

    for (let i = 0; i < count; i++) {
      const kpi = page.kpis[i];
      const bx = PAGE_MARGIN_X + i * (boxW + gap);
      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      drawRoundedRect(ctx, bx, cursorY, boxW, boxH, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.font = FONT_KPI_LABEL;
      ctx.fillText(String(kpi.label).toUpperCase(), bx + 12, cursorY + 11);

      ctx.fillStyle = '#0F172A';
      ctx.font = FONT_KPI_VAL;
      ctx.fillText(String(kpi.value), bx + 12, cursorY + 32);
    }

    cursorY += 78;
  }

  // Render content blocks
  for (let bIdx = 0; bIdx < page.blocks.length; bIdx++) {
    const block = page.blocks[bIdx];

    if (block.kind === 'section_header') {
      if (bIdx > 0 && page.blocks[bIdx - 1].kind !== 'section_header') {
        cursorY += 18;
      }

      ctx.fillStyle = '#E2E8F0';
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1;
      ctx.fillRect(PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, block.height);
      ctx.strokeRect(PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, block.height);

      ctx.fillStyle = '#0F172A';
      ctx.font = FONT_SECTION_TITLE;
      const label = block.isContinuation ? `${block.title} (CONTINUED)` : block.title;
      ctx.fillText(label, PAGE_MARGIN_X + 12, cursorY + 10);

      if (block.subtitle) {
        ctx.fillStyle = '#334155';
        ctx.font = '500 12px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        ctx.fillText(block.subtitle, PAGE_MARGIN_X + 12, cursorY + 30);
      }

      ctx.textAlign = 'right';
      ctx.fillStyle = '#0F172A';
      ctx.font = '700 13px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillText(`${block.count} Records`, PAGE_WIDTH - PAGE_MARGIN_X - 12, cursorY + 10);
      ctx.textAlign = 'left';

      cursorY += block.height;
    } else if (block.kind === 'table_header') {
      ctx.fillStyle = '#F1F5F9';
      ctx.fillRect(PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, block.height);

      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1;
      ctx.strokeRect(PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, block.height);

      let colX = PAGE_MARGIN_X;
      block.columns.forEach((col, cIdx) => {
        if (cIdx > 0) {
          ctx.beginPath();
          ctx.moveTo(colX, cursorY);
          ctx.lineTo(colX, cursorY + block.height);
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        const headerLines = wrapTextLines(
          col.label,
          Math.max(24, col.width - CELL_PAD_X * 2),
          FONT_TH,
          measureText
        );
        ctx.fillStyle = '#0F172A';
        ctx.font = FONT_TH;
        const textBlockH = headerLines.length * 17;
        const startTextY = cursorY + Math.max(8, (block.height - textBlockH) / 2);

        headerLines.forEach((line, lIdx) => {
          if (col.computedAlign === 'right') {
            ctx.textAlign = 'right';
            ctx.fillText(line, colX + col.width - CELL_PAD_X, startTextY + lIdx * 17);
          } else if (col.computedAlign === 'center') {
            ctx.textAlign = 'center';
            ctx.fillText(line, colX + col.width / 2, startTextY + lIdx * 17);
          } else {
            ctx.textAlign = 'left';
            ctx.fillText(line, colX + CELL_PAD_X, startTextY + lIdx * 17);
          }
        });
        ctx.textAlign = 'left';
        colX += col.width;
      });

      cursorY += block.height;
    } else if (block.kind === 'table_row') {
      ctx.fillStyle = block.row.isEven ? '#F8FAFC' : '#FFFFFF';
      ctx.fillRect(PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, block.height);

      // Outer row box & vertical cell dividers
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAGE_MARGIN_X, cursorY);
      ctx.lineTo(PAGE_MARGIN_X, cursorY + block.height);
      ctx.moveTo(PAGE_MARGIN_X + CONTENT_WIDTH, cursorY);
      ctx.lineTo(PAGE_MARGIN_X + CONTENT_WIDTH, cursorY + block.height);
      ctx.moveTo(PAGE_MARGIN_X, cursorY + block.height);
      ctx.lineTo(PAGE_MARGIN_X + CONTENT_WIDTH, cursorY + block.height);
      ctx.stroke();

      let colX = PAGE_MARGIN_X;
      block.columns.forEach((col, cIdx) => {
        if (cIdx > 0) {
          ctx.beginPath();
          ctx.moveTo(colX, cursorY);
          ctx.lineTo(colX, cursorY + block.height);
          ctx.strokeStyle = '#CBD5E1';
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        const lines = block.row.cells[cIdx] || ['—'];
        const isPrimaryTextCol = cIdx === 1 || (cIdx === 0 && col.key !== '__row_num__');
        ctx.font = isPrimaryTextCol ? FONT_TD_BOLD : FONT_TD;
        ctx.fillStyle = '#0F172A';

        lines.forEach((line, lIdx) => {
          const lineY = cursorY + CELL_PAD_Y + lIdx * LINE_HEIGHT;
          if (col.computedAlign === 'right') {
            ctx.textAlign = 'right';
            ctx.fillText(line, colX + col.width - CELL_PAD_X, lineY);
          } else if (col.computedAlign === 'center') {
            ctx.textAlign = 'center';
            ctx.fillText(line, colX + col.width / 2, lineY);
          } else {
            ctx.textAlign = 'left';
            ctx.fillText(line, colX + CELL_PAD_X, lineY);
          }
        });

        ctx.textAlign = 'left';
        colX += col.width;
      });

      cursorY += block.height;
    } else if (block.kind === 'empty_notice') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, block.height);
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 1;
      ctx.strokeRect(PAGE_MARGIN_X, cursorY, CONTENT_WIDTH, block.height);

      ctx.fillStyle = '#475569';
      ctx.font = '500 14px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(block.message, PAGE_WIDTH / 2, cursorY + 18);
      ctx.textAlign = 'left';
      cursorY += block.height;
    }
  }

  // Crisp Page Footer
  const footerTopY = page.pageHeight - FOOTER_HEIGHT;
  ctx.fillStyle = '#F1F3F5';
  ctx.fillRect(0, footerTopY, PAGE_WIDTH, FOOTER_HEIGHT);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, footerTopY);
  ctx.lineTo(PAGE_WIDTH, footerTopY);
  ctx.stroke();

  ctx.fillStyle = '#334155';
  ctx.font = '600 12.5px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(
    `ID STUDIO — STOCK IQ  |  Store: ${page.storeName}  |  Total Records: ${page.totalRecords}`,
    PAGE_MARGIN_X,
    footerTopY + 19
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 13px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`Page ${page.pageNumber} of ${page.totalPages}`, PAGE_WIDTH - PAGE_MARGIN_X, footerTopY + 19);

  return canvas;
}

export async function renderStockReportImageBlobs(payload: StockReportPayload): Promise<
  Array<{ blob: Blob; fileName: string }>
> {
  const probeCanvas = document.createElement('canvas');
  const probeCtx = probeCanvas.getContext('2d');
  const measureText: TextMeasurer = probeCtx
    ? (text: string, font: string) => {
        probeCtx.font = font;
        return probeCtx.measureText(text).width;
      }
    : fallbackMeasureText;

  const pages = planStockReportPages(payload, measureText);
  const results: Array<{ blob: Blob; fileName: string }> = [];

  for (const page of pages) {
    const canvas = renderPlannedPageToCanvas(page, measureText);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error('Failed to encode report PNG image.'));
        },
        'image/png',
        1.0
      );
    });

    const suffix = pages.length > 1 ? `page_${page.pageNumber}` : undefined;
    const fileName = buildSafeReportFilename(payload.reportId, payload.storeName, 'png', suffix);
    results.push({ blob, fileName });
  }

  return results;
}

export async function exportStockReportImages(payload: StockReportPayload): Promise<string[]> {
  const items = await renderStockReportImageBlobs(payload);
  await deliverReportBlobs(
    items,
    payload.title,
    `${payload.title} (${items.length} ${items.length === 1 ? 'page' : 'pages'})`
  );
  return items.map((i) => i.fileName);
}
