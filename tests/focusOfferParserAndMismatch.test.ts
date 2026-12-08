import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { parseFocusFile, extractFocusFromMatrix } from '../src/utils/focusParser';
import { evaluateFocusOfferProducts, parseFocusOffer } from '../src/utils/focusMatcher';
import type { Product } from '../src/types';

function makeStockProduct(overrides: Partial<Product> & { localCode: string; mrp: number; retailPrice: number }): Product {
  return {
    id: `prod_${overrides.localCode}`,
    barcode: overrides.barcode ?? overrides.localCode,
    name: overrides.name || `Item ${overrides.localCode}`,
    code: overrides.localCode,
    localCode: overrides.localCode,
    bansalCode: overrides.localCode,
    mrp: overrides.mrp,
    retailPrice: overrides.retailPrice,
    salePrice: overrides.retailPrice,
    costPrice: overrides.costPrice ?? Math.round(overrides.mrp * 0.7),
    stock: overrides.stock ?? 10,
    salesCount: overrides.salesCount ?? 2,
    category: overrides.category || 'GROCERY',
    brand: overrides.brand || 'BRAND',
    ...overrides
  };
}

async function workbookToFile(wb: ExcelJS.Workbook, fileName: string): Promise<File> {
  const buffer = await wb.xlsx.writeBuffer();
  return new File([buffer], fileName, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
}

test('parses identical PRINT-sheet structure identically for Core and Non-Core Focus files', async () => {
  const buildWorkbook = async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('PRINT');
    ws.addRow(['CODE', 'CATEGORY', 'ITEM', 'MRP', 'OFFER']);
    ws.addRow(['100001234', 'SNACKS', 'Crispy Chips 100g', 100, '20% OFF']);
    ws.addRow(['100001235', 'BEVERAGES', 'Orange Drink 1L', 120, '99 ONLY']);
    ws.addRow(['100001236', 'DAIRY', 'Butter 500g', 250, 'B1G1']);
    ws.addRow(['100001237', 'PERSONAL CARE', 'Body Wash 250ml', 200, '30 RS OFF']);
    return wb;
  };

  const coreFile = await workbookToFile(await buildWorkbook(), 'CORE FOCUS DEC 2026.xlsx');
  const nonCoreFile = await workbookToFile(await buildWorkbook(), 'NON CORE FOCUS DEC 2026.xlsx');

  const coreParsed = await parseFocusFile(coreFile);
  const nonCoreParsed = await parseFocusFile(nonCoreFile);

  assert.equal(coreParsed.detectedType, 'core');
  assert.equal(nonCoreParsed.detectedType, 'non_core');
  assert.equal(coreParsed.detectedSheetName, 'PRINT');
  assert.equal(nonCoreParsed.detectedSheetName, 'PRINT');
  assert.equal(nonCoreParsed.items.length, coreParsed.items.length);

  const stock: Product[] = [
    makeStockProduct({ localCode: '100001234', mrp: 100, retailPrice: 90 }),   // Expected 80 -> MISMATCH
    makeStockProduct({ localCode: '100001235', mrp: 120, retailPrice: 99 }),   // Expected 99 -> CORRECT
    makeStockProduct({ localCode: '100001236', mrp: 250, retailPrice: 250 }),  // Expected 125 -> MISMATCH
    makeStockProduct({ localCode: '100001237', mrp: 200, retailPrice: 170 }),  // Expected 170 -> CORRECT
  ];

  const coreEval = evaluateFocusOfferProducts(coreParsed.items, stock);
  const nonCoreEval = evaluateFocusOfferProducts(nonCoreParsed.items, stock);

  assert.deepEqual(
    nonCoreEval.map((x) => ({
      code: x.code,
      expectedRetail: x.expectedRetail,
      offerStatus: x.offerStatus,
      difference: x.difference
    })),
    coreEval.map((x) => ({
      code: x.code,
      expectedRetail: x.expectedRetail,
      offerStatus: x.offerStatus,
      difference: x.difference
    }))
  );

  assert.equal(nonCoreEval[0].expectedRetail, 80);
  assert.equal(nonCoreEval[0].offerStatus, 'MISMATCH');
  assert.equal(nonCoreEval[1].expectedRetail, 99);
  assert.equal(nonCoreEval[1].offerStatus, 'CORRECT');
  assert.equal(nonCoreEval[2].expectedRetail, 125);
  assert.equal(nonCoreEval[2].offerStatus, 'MISMATCH');
  assert.equal(nonCoreEval[3].expectedRetail, 170);
  assert.equal(nonCoreEval[3].offerStatus, 'CORRECT');
});

test('selects visible data worksheet over hidden or non-core summary tab and preserves Excel % format', async () => {
  const wb = new ExcelJS.Workbook();

  const hiddenWs = wb.addWorksheet('NON CORE OLD', { state: 'hidden' });
  hiddenWs.addRow(['CODE', 'ITEM', 'MRP', 'OFFER']);
  hiddenWs.addRow(['999999999', 'Hidden Old Item', 50, '10 ONLY']);

  const summaryWs = wb.addWorksheet('NON CORE SUMMARY');
  summaryWs.addRow(['Month', 'December 2026']);
  summaryWs.addRow(['Total Focus Items', 2]);

  const dataWs = wb.addWorksheet('NON CORE FOCUS');
  dataWs.addRow(['Generated Report - Dec 2026']);
  dataWs.addRow(['CODE', 'CATEGORY', 'ITEM DESCRIPTION', 'MRP', 'OFFER']);
  const r1 = dataWs.addRow(['100002001', 'FOOD', 'Tea Pack 500g', 200, 0.2]);
  r1.getCell(5).numFmt = '0%';
  dataWs.addRow(['100002002', 'HOME', 'Cleaner 1L', 150, 'BOGO']);

  const file = await workbookToFile(wb, 'NON CORE FOCUS DEC 2026.xlsx');
  const parsed = await parseFocusFile(file);

  assert.equal(parsed.detectedSheetName, 'NON CORE FOCUS');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].focusOffer, '20%');
  assert.equal(parsed.items[1].focusOffer, 'BOGO');

  const evaluated = evaluateFocusOfferProducts(parsed.items, [
    makeStockProduct({ localCode: '100002001', mrp: 200, retailPrice: 180 }),
    makeStockProduct({ localCode: '100002002', mrp: 150, retailPrice: 150 })
  ]);

  assert.equal(evaluated[0].expectedRetail, 160);
  assert.equal(evaluated[0].offerStatus, 'MISMATCH');
  assert.equal(evaluated[1].expectedRetail, 75);
  assert.equal(evaluated[1].offerStatus, 'MISMATCH');
});

test('avoids FOCUS header stealing OFFER column and separates OFFER PRICE / SP from OFFER text', () => {
  const extracted = extractFocusFromMatrix({
    fileName: 'NON CORE FOCUS DEC 2026.xlsx',
    sheetName: 'Sheet1',
    rawMatrix: [
      ['CODE', 'FOCUS', 'ITEM', 'MRP', 'OFFER PRICE', 'OFFER'],
      ['100003001', 'NON CORE', 'Biscuit Pack', 120, 99, 'PROMO'],
      ['100003002', 'NON CORE', 'Juice Box', 140, 119, 'SPECIAL DEAL'],
      ['100003003', 'NON CORE', 'Soap Bar', 80, '', '2 FOR 99']
    ]
  });

  assert.equal(extracted.detectedColumns.offerColHeader, 'OFFER');
  assert.equal(extracted.detectedColumns.specialPriceColHeader, 'OFFER PRICE');
  assert.equal(extracted.items[0].specialPrice, 99);
  assert.equal(extracted.items[0].focusOffer, 'PROMO');
  assert.equal(extracted.items[1].specialPrice, 119);
  assert.equal(extracted.items[2].focusOffer, '2 FOR 99');

  const evaluated = evaluateFocusOfferProducts(extracted.items, [
    makeStockProduct({ localCode: '100003001', mrp: 120, retailPrice: 120 }),
    makeStockProduct({ localCode: '100003002', mrp: 140, retailPrice: 119 }),
    makeStockProduct({ localCode: '100003003', mrp: 80, retailPrice: 60 })
  ]);

  assert.equal(evaluated[0].expectedRetail, 99);
  assert.equal(evaluated[0].offerStatus, 'MISMATCH');
  assert.equal(evaluated[1].expectedRetail, 119);
  assert.equal(evaluated[1].offerStatus, 'CORRECT');
  assert.equal(evaluated[2].expectedRetail, 49.5);
  assert.equal(evaluated[2].offerStatus, 'MISMATCH');
});

test('parseFocusOffer distinguishes parseable offers, placeholders, unrecognized text, and manual multi-buy', () => {
  const placeholder = parseFocusOffer('NA', 100);
  assert.equal(placeholder.offerStatus, 'UNRECOGNIZED');
  assert.equal(placeholder.expectedRetail, null);

  const unrecognized = parseFocusOffer('GIFT INSIDE', 100);
  assert.equal(unrecognized.offerStatus, 'UNRECOGNIZED');
  assert.equal(unrecognized.expectedRetail, null);

  const manualMultiBuy = parseFocusOffer('BUY 2 GET FREE MUG', 100);
  assert.equal(manualMultiBuy.offerStatus, 'MANUAL_CHECK');
  assert.equal(manualMultiBuy.expectedRetail, null);

  const bogo = parseFocusOffer('BOGO', 150);
  assert.equal(bogo.offerStatus, 'CORRECT');
  assert.equal(bogo.expectedRetail, 75);

  const bundle = parseFocusOffer('BUY 3 @ 198', 100);
  assert.equal(bundle.offerStatus, 'CORRECT');
  assert.equal(bundle.expectedRetail, 66);

  const fallbackSp = parseFocusOffer('FESTIVE DEAL', 200, 149);
  assert.equal(fallbackSp.offerStatus, 'CORRECT');
  assert.equal(fallbackSp.expectedRetail, 149);
});

test('FocusOfferMismatchView renders Manual only for MANUAL_CHECK and hides Stock IQ prices when NOT_MATCHED', () => {
  const viewSource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/focus/FocusOfferMismatchView.tsx'),
    'utf8'
  );

  // Must NOT unconditionally render 'Manual' for every expectedRetail === null
  assert.equal(
    viewSource.includes("{item.expectedRetail !== null ? `₹${item.expectedRetail}` : 'Manual'}"),
    false
  );
  assert.match(viewSource, /isManual\s*\?\s*'Manual'\s*:\s*'—'/);
  assert.match(viewSource, /isNotMatched\s*\?\s*'—'\s*:\s*`₹\$\{item\.currentMrp\}`/);
  assert.match(viewSource, /isNotMatched\s*\?\s*'—'\s*:\s*`₹\$\{item\.currentRetail\}`/);
});
