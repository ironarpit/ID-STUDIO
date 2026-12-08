import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { FocusType, FocusProductItem } from '../types';
import { normalizeFocusCode } from './focusMatcher';

export interface FocusValidationStats {
  totalRows: number;
  validProductsCount: number;
  duplicateCodesCount: number;
  duplicateCodes: string[];
  missingOrInvalidCodeCount: number;
  invalidRows: { rowNumber: number; rawCode: string; name: string; reason: string }[];
}

export interface FocusParsedFileResult {
  detectedType: FocusType;
  detectedMonthKey: string;
  detectedMonthDisplay: string;
  detectedSheetName: string;
  headers: string[];
  detectedColumns: {
    codeColHeader?: string;
    nameColHeader?: string;
    categoryColHeader?: string;
    mrpColHeader?: string;
    offerColHeader?: string;
    specialPriceColHeader?: string;
  };
  items: FocusProductItem[];
  validation: FocusValidationStats;
  totalRows: number;
}

export const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

/**
 * Extracts month and year from a filename or text string.
 * Examples:
 * "CORE FOCUS SEPTEMBER 2026.xlsx" -> { monthKey: "2026-09", monthDisplay: "September 2026" }
 */
export function detectMonthFromText(text: string): { monthKey: string; monthDisplay: string } {
  const clean = text.toLowerCase();
  const currentYear = new Date().getFullYear();
  const currentMonthIdx = new Date().getMonth(); // 0-11

  // Check full month names or 3-letter abbreviations
  for (let i = 0; i < MONTH_NAMES.length; i++) {
    const full = MONTH_NAMES[i].toLowerCase();
    const short = full.slice(0, 3);
    if (clean.includes(full) || (short.length >= 3 && clean.includes(short))) {
      // Look for 4-digit year nearby (e.g. 2025, 2026, 2027)
      const yearMatch = text.match(/\b(20\d{2})\b/);
      const year = yearMatch ? parseInt(yearMatch[1], 10) : currentYear;
      const monthNum = String(i + 1).padStart(2, '0');
      return {
        monthKey: `${year}-${monthNum}`,
        monthDisplay: `${MONTH_NAMES[i]} ${year}`
      };
    }
  }

  // Check numerical date patterns like 09-2026 or 09/2026 or 2026-09
  const numPattern1 = /\b(0[1-9]|1[0-2])[-/.](20\d{2})\b/.exec(text);
  if (numPattern1) {
    const monthIdx = parseInt(numPattern1[1], 10) - 1;
    const year = parseInt(numPattern1[2], 10);
    return {
      monthKey: `${year}-${numPattern1[1]}`,
      monthDisplay: `${MONTH_NAMES[monthIdx]} ${year}`
    };
  }

  const numPattern2 = /\b(20\d{2})[-/.](0[1-9]|1[0-2])\b/.exec(text);
  if (numPattern2) {
    const year = parseInt(numPattern2[1], 10);
    const monthIdx = parseInt(numPattern2[2], 10) - 1;
    return {
      monthKey: `${year}-${numPattern2[2]}`,
      monthDisplay: `${MONTH_NAMES[monthIdx]} ${year}`
    };
  }

  // Default to current month and year
  const defaultMonthNum = String(currentMonthIdx + 1).padStart(2, '0');
  return {
    monthKey: `${currentYear}-${defaultMonthNum}`,
    monthDisplay: `${MONTH_NAMES[currentMonthIdx]} ${currentYear}`
  };
}

/**
 * Detects whether the file / sheet is CORE or NON-CORE Focus.
 */
export function detectFocusType(fileName: string, sheetName: string = ''): FocusType {
  const combined = `${fileName} ${sheetName}`.toLowerCase();
  if (combined.includes('non core') || combined.includes('non-core') || combined.includes('noncore')) {
    return 'non_core';
  }
  if (combined.includes('core')) {
    return 'core';
  }
  return 'core'; // Default
}

/**
 * Normalizes header string for keyword matching
 */
function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Parses raw number or returns undefined
 */
function parseFocusNumber(val: any): number | undefined {
  if (val === null || val === undefined || val === '') return undefined;
  if (typeof val === 'number') return isNaN(val) ? undefined : val;
  const clean = String(val).replace(/[^0-9.-]/g, '');
  const num = parseFloat(clean);
  return isNaN(num) ? undefined : num;
}

function extractExcelSheetMatrix(sheet: ExcelJS.Worksheet): any[][] {
  const matrix: any[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const rowVals: any[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      let val = cell.value as any;
      if (val !== null && val !== undefined) {
        if (typeof val === 'object') {
          if ('result' in val) {
            const res = val.result;
            if (res && typeof res === 'object' && 'error' in res) {
              val = '';
            } else {
              val = res;
            }
          } else if ('richText' in val && Array.isArray(val.richText)) {
            val = val.richText.map((t: any) => t.text).join('');
          } else if ('text' in val) {
            val = val.text;
          } else if ('sharedFormula' in val || 'formula' in val) {
            val = cell.text || '';
          }
        }

        // Preserve Excel percentage cell formatting (e.g. 0.2 formatted as "20%" -> "20%")
        const numFmt = typeof cell.numFmt === 'string' ? cell.numFmt : '';
        if (typeof val === 'number' && !isNaN(val) && numFmt.includes('%')) {
          const pct = Math.round(val * 10000) / 100;
          rowVals[colNumber - 1] = `${pct}%`;
        } else if (val === null || val === undefined) {
          rowVals[colNumber - 1] = '';
        } else {
          rowVals[colNumber - 1] = typeof val === 'string' ? val.trim() : val;
        }
      } else {
        rowVals[colNumber - 1] = '';
      }
    });
    matrix.push(rowVals);
  });
  return matrix;
}

function findBestHeaderRowIndex(rawMatrix: any[][]): { bestHeaderIdx: number; maxScore: number } {
  let bestHeaderIdx = 0;
  let maxScore = -1;

  for (let r = 0; r < Math.min(rawMatrix.length, 25); r++) {
    const row = rawMatrix[r] || [];
    let score = 0;
    const rowNormStrings = row.map((cell) => normHeader(String(cell || '')));

    for (const str of rowNormStrings) {
      if (!str) continue;
      if (str === 'code' || str === 'itemcode' || str === 'bansalcode' || str === 'localcode') score += 10;
      else if (str === 'item' || str === 'itemname' || str === 'description' || str === 'productname') score += 10;
      else if (str === 'category' || str === 'group') score += 8;
      else if (str === 'mrp' || str === 'mrpamount' || str === 'focusmrp') score += 8;
      else if (str === 'offer' || str === 'scheme' || str === 'focusoffer') score += 9;
      else if (str === 'sp' || str === 'specialprice' || str === 'offerprice' || str === 'sellingprice') score += 7;
      else if (str.includes('code')) score += 5;
      else if (str.includes('item') || str.includes('product') || str.includes('particulars')) score += 5;
      else if (str.includes('offer') || str.includes('scheme') || str.includes('promo')) score += 5;
      else if (str.includes('mrp')) score += 4;
      else if (str.includes('category') || str.includes('brand')) score += 3;
    }

    if (score > maxScore) {
      maxScore = score;
      bestHeaderIdx = r;
    }
  }

  return { bestHeaderIdx, maxScore };
}

/**
 * Pure helper to extract normalized Focus products from a 2D sheet matrix.
 */
export function extractFocusFromMatrix(params: {
  rawMatrix: any[][];
  fileName: string;
  sheetName: string;
}): FocusParsedFileResult {
  const { rawMatrix, fileName, sheetName } = params;
  if (rawMatrix.length === 0) {
    throw new Error('The uploaded file is empty.');
  }

  const { bestHeaderIdx } = findBestHeaderRowIndex(rawMatrix);
  const rawHeaders = rawMatrix[bestHeaderIdx] || [];
  const headers: string[] = rawHeaders.map((h, i) => String(h || '').trim() || `Column_${i + 1}`);

  // Header column index finder:
  // 1) Exact normalized header match always wins
  // 2) Safe forward substring match (header contains keyword, NEVER keyword contains short header)
  const findColIdx = (
    keywords: string[],
    options?: { excludeCols?: Set<number>; allowSubstring?: boolean }
  ): number => {
    const excludeCols = options?.excludeCols;
    const allowSubstring = options?.allowSubstring !== false;

    for (let i = 0; i < headers.length; i++) {
      if (excludeCols?.has(i)) continue;
      const nh = normHeader(headers[i]);
      if (!nh) continue;
      if (keywords.includes(nh)) return i;
    }

    if (!allowSubstring) return -1;

    for (let i = 0; i < headers.length; i++) {
      if (excludeCols?.has(i)) continue;
      const nh = normHeader(headers[i]);
      if (!nh || nh.length < 3) continue;
      if (keywords.some((kw) => kw.length >= 3 && nh.includes(kw))) return i;
    }
    return -1;
  };

  const claimed = new Set<number>();

  const codeCol = findColIdx([
    'code', 'bansalcode', 'itemcode', 'localcode', 'productcode', 'artno', 'plu', 'shortcode'
  ]);
  if (codeCol !== -1) claimed.add(codeCol);

  const categoryCol = findColIdx(
    ['category', 'group', 'subgroup', 'dept', 'department', 'segment'],
    { excludeCols: claimed }
  );
  if (categoryCol !== -1) claimed.add(categoryCol);

  const nameCol = findColIdx(
    ['item', 'itemname', 'description', 'itemdescription', 'productdescription', 'productname', 'particulars', 'product', 'title', 'name'],
    { excludeCols: claimed }
  );
  if (nameCol !== -1) claimed.add(nameCol);

  // Resolve Special Price / SP before MRP & Offer so headers like "OFFER PRICE" or "SP" aren't misclassified
  const specialPriceCol = findColIdx(
    ['focusprice', 'specialprice', 'offerprice', 'saleprice', 'dealprice', 'sellingprice', 'sp', 'netrate', 'netprice', 'finalsp', 'ratesp'],
    { excludeCols: claimed }
  );
  if (specialPriceCol !== -1) claimed.add(specialPriceCol);

  // Resolve MRP strictly first, then safe fallback excluding cost/offer/sp columns
  let mrpCol = findColIdx(
    ['mrp', 'focusmrp', 'mrpamount', 'maxretailprice', 'listprice', 'markedprice', 'itemmrp'],
    { excludeCols: claimed }
  );
  if (mrpCol === -1) {
    for (let i = 0; i < headers.length; i++) {
      if (claimed.has(i)) continue;
      const nh = normHeader(headers[i]);
      if (
        nh.includes('price') &&
        !nh.includes('cost') &&
        !nh.includes('purchase') &&
        !nh.includes('offer') &&
        !nh.includes('special') &&
        !nh.includes('sale') &&
        !nh.includes('selling') &&
        !nh.includes('net')
      ) {
        mrpCol = i;
        break;
      }
    }
  }
  if (mrpCol !== -1) claimed.add(mrpCol);

  // Resolve Offer column cleanly (exact/offer keywords first, generic remarks/details only as last fallback)
  let offerCol = findColIdx(
    [
      'offer', 'focusoffer', 'scheme', 'consumeroffer', 'focusscheme',
      'promotion', 'deal', 'promo', 'offerdesc', 'offerdescription',
      'schemedetails', 'offerdetails', 'originaloffer', 'originalscheme',
      'promoofer', 'promotionaloffer', 'dealoffer', 'offers', 'schemes',
      'offertext', 'discountoffer', 'slab'
    ],
    { excludeCols: claimed }
  );
  if (offerCol === -1) {
    offerCol = findColIdx(['remarks', 'details', 'plan'], { excludeCols: claimed });
  }
  if (offerCol !== -1) claimed.add(offerCol);

  const brandCol = findColIdx(
    ['brand', 'company', 'mfg', 'manufacturer'],
    { excludeCols: claimed }
  );
  if (brandCol !== -1) claimed.add(brandCol);

  const discountCol = findColIdx(
    ['discount', 'disc', 'discpercent', 'discountpercent', 'discountpct'],
    { excludeCols: claimed }
  );

  const detectedColumns = {
    codeColHeader: codeCol !== -1 ? headers[codeCol] : undefined,
    nameColHeader: nameCol !== -1 ? headers[nameCol] : undefined,
    categoryColHeader: categoryCol !== -1 ? headers[categoryCol] : undefined,
    mrpColHeader: mrpCol !== -1 ? headers[mrpCol] : undefined,
    offerColHeader: offerCol !== -1 ? headers[offerCol] : undefined,
    specialPriceColHeader: specialPriceCol !== -1 ? headers[specialPriceCol] : undefined
  };

  const items: FocusProductItem[] = [];
  const seenCodes = new Map<string, number>();
  const duplicateCodesList: string[] = [];
  const invalidRows: { rowNumber: number; rawCode: string; name: string; reason: string }[] = [];
  let totalDataRowsScanned = 0;

  for (let r = bestHeaderIdx + 1; r < rawMatrix.length; r++) {
    const row = rawMatrix[r];
    if (!row) continue;

    const hasData = row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== '');
    if (!hasData) continue;

    totalDataRowsScanned++;
    const rowNumber = r + 1;

    const rawCodeVal = codeCol !== -1 ? row[codeCol] : row[0];
    const rawNameVal = nameCol !== -1 ? row[nameCol] : row[1];
    const rawCategoryVal = categoryCol !== -1 ? row[categoryCol] : undefined;
    const rawMrpVal = mrpCol !== -1 ? row[mrpCol] : undefined;
    const rawOfferVal = offerCol !== -1 ? row[offerCol] : undefined;
    const rawBrandVal = brandCol !== -1 ? row[brandCol] : undefined;
    const rawDiscountVal = discountCol !== -1 ? row[discountCol] : undefined;
    const rawSpecialPriceVal = specialPriceCol !== -1 ? row[specialPriceCol] : undefined;

    const codeStr = normalizeFocusCode(rawCodeVal);
    const nameStr = rawNameVal !== null && rawNameVal !== undefined ? String(rawNameVal).trim() : '';

    const lowerCode = codeStr.toLowerCase();
    const lowerName = nameStr.toLowerCase();
    if (
      lowerCode.includes('total') || lowerCode.includes('count') || lowerCode.includes('summary') ||
      lowerName.startsWith('total') || lowerName.startsWith('grand total')
    ) {
      continue;
    }

    if (!codeStr) {
      invalidRows.push({
        rowNumber,
        rawCode: String(rawCodeVal || ''),
        name: nameStr || 'Unnamed Item',
        reason: 'Missing or empty product code'
      });
      continue;
    }

    const prevCount = seenCodes.get(codeStr) || 0;
    seenCodes.set(codeStr, prevCount + 1);
    if (prevCount === 1) {
      duplicateCodesList.push(codeStr);
    }

    const rawRowData: Record<string, any> = {};
    headers.forEach((h, idx) => {
      const val = row[idx];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        rawRowData[h] = String(val).trim();
      }
    });

    const categoryStr = rawCategoryVal !== undefined && rawCategoryVal !== null ? String(rawCategoryVal).trim() : undefined;
    const brandStr = rawBrandVal !== undefined && rawBrandVal !== null ? String(rawBrandVal).trim() : undefined;
    const mrp = parseFocusNumber(rawMrpVal);
    const offerStr = rawOfferVal !== undefined && rawOfferVal !== null ? String(rawOfferVal).trim() : undefined;
    const specialPrice = parseFocusNumber(rawSpecialPriceVal);
    const discountVal = rawDiscountVal !== undefined && rawDiscountVal !== null ? String(rawDiscountVal).trim() : undefined;

    const item: FocusProductItem = {
      id: `focus_item_${r}_${codeStr}_${Date.now().toString(36)}`,
      code: codeStr,
      bansalCode: codeStr,
      name: nameStr || `Focus Item ${items.length + 1}`,
      itemName: nameStr || `Focus Item ${items.length + 1}`,
      category: categoryStr,
      brand: brandStr,
      mrp,
      focusMrp: mrp,
      focusOffer: offerStr,
      offerText: offerStr,
      specialPrice,
      discount: discountVal,
      rawRowData
    };

    items.push(item);
  }

  const validation: FocusValidationStats = {
    totalRows: totalDataRowsScanned,
    validProductsCount: items.length,
    duplicateCodesCount: duplicateCodesList.length,
    duplicateCodes: duplicateCodesList,
    missingOrInvalidCodeCount: invalidRows.length,
    invalidRows
  };

  const detectedType = detectFocusType(fileName, sheetName);
  const { monthKey, monthDisplay } = detectMonthFromText(`${fileName} ${sheetName}`);

  return {
    detectedType,
    detectedMonthKey: monthKey,
    detectedMonthDisplay: monthDisplay,
    detectedSheetName: sheetName,
    headers,
    detectedColumns,
    items,
    validation,
    totalRows: items.length
  };
}

/**
 * Parses a Focus Excel or CSV file.
 * Prioritizes visible 'PRINT' / Focus-header worksheets for both CORE and NON-CORE Focus files.
 */
export async function parseFocusFile(file: File): Promise<FocusParsedFileResult> {
  const fileName = file.name;
  const isCsv = fileName.toLowerCase().endsWith('.csv');

  let rawMatrix: any[][] = [];
  let detectedSheetName = 'Default';

  if (isCsv) {
    const text = await file.text();
    const parsed = Papa.parse(text, { skipEmptyLines: false });
    rawMatrix = parsed.data as any[][];
    detectedSheetName = 'CSV Data';
  } else {
    const arrayBuffer = await file.arrayBuffer();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(arrayBuffer);

    const allSheets: ExcelJS.Worksheet[] = [];
    workbook.eachSheet((sheet) => {
      if (sheet.rowCount > 0) allSheets.push(sheet);
    });

    if (allSheets.length === 0) {
      throw new Error('No readable worksheet found in the uploaded Focus Excel file.');
    }

    const visibleSheets = allSheets.filter((s) => !s.state || s.state === 'visible');
    const candidateSheets = visibleSheets.length > 0 ? visibleSheets : allSheets;

    // Score every candidate sheet by actual Focus column headers + sheet-name preference
    let bestSheet: ExcelJS.Worksheet | undefined;
    let bestMatrix: any[][] = [];
    let bestTotalScore = -1;

    for (const sheet of candidateSheets) {
      const matrix = extractExcelSheetMatrix(sheet);
      if (matrix.length === 0) continue;

      const { maxScore } = findBestHeaderRowIndex(matrix);
      const cleanName = sheet.name.trim().toLowerCase();
      let nameBonus = 0;
      if (cleanName === 'print') nameBonus = 25;
      else if (
        cleanName.includes('non core') ||
        cleanName.includes('non-core') ||
        cleanName.includes('noncore') ||
        cleanName.includes('focus') ||
        cleanName.includes('offer')
      ) {
        nameBonus = 10;
      }

      const totalScore = maxScore + nameBonus;
      if (totalScore > bestTotalScore) {
        bestTotalScore = totalScore;
        bestSheet = sheet;
        bestMatrix = matrix;
      }
    }

    if (!bestSheet) {
      throw new Error('No readable worksheet found in the uploaded Focus Excel file.');
    }

    detectedSheetName = bestSheet.name;
    rawMatrix = bestMatrix;
  }

  return extractFocusFromMatrix({
    rawMatrix,
    fileName,
    sheetName: detectedSheetName
  });
}
