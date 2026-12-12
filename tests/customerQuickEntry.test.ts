import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import {
  DB_NAME,
  DB_VERSION,
  closeCachedDBConnection,
} from '../src/utils/indexedDB';
import {
  getAllCustomers,
  getAllVisits,
  getCustomerActivityHistory,
  getVisitsByMobile,
  registerCustomer,
} from '../src/utils/customerStorage';
import {
  buildVisitExportCsv,
  executeCustomerImport,
  parseCustomerImportContent,
  previewCustomerImport,
} from '../src/utils/customerImportExport';
import {
  confirmUnknownConsentForExistingCustomer,
  formatConsentDisplayLabel,
  isCustomerConsentUnknown,
  lookupQuickEntryMobile,
  resolveConsentControlKeyAction,
  submitQuickEntryCustomerVisit,
  submitQuickEntryNewCustomer,
  submitQuickEntryRepeatVisit,
  validateQuickEntryMobile,
  validateQuickEntryName,
} from '../src/utils/customerQuickEntry';

function installFreshFakeIndexedDb(): IDBFactory {
  closeCachedDBConnection();
  const factory = new IDBFactory();

  if (typeof (globalThis as any).CustomEvent === 'undefined') {
    (globalThis as any).CustomEvent = class CustomEvent<T = any> {
      type: string;
      detail: T;
      constructor(type: string, params?: { detail?: T }) {
        this.type = type;
        this.detail = params?.detail as T;
      }
    };
  }

  const fakeWindow = {
    indexedDB: factory,
    IDBKeyRange,
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };

  (globalThis as any).indexedDB = factory;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).window = fakeWindow;

  return factory;
}

test('Quick Entry Step 1 & 2: mobile validation and immediate duplicate lookup across Indian formats', async () => {
  installFreshFakeIndexedDb();

  assert.equal(DB_NAME, 'BSMIQOfflineOnlyDB_v1');
  assert.equal(DB_VERSION, 19);

  const invalid = await lookupQuickEntryMobile('12345');
  assert.equal(invalid.validMobile, false);
  assert.equal(invalid.existingCustomer, null);
  assert.ok(invalid.error);

  const firstLookup = await lookupQuickEntryMobile('9876543210');
  assert.equal(firstLookup.validMobile, true);
  assert.equal(firstLookup.normalization.normalizedMobile, '9876543210');
  assert.equal(firstLookup.normalization.displayMobile, '+91 98765 43210');
  assert.equal(firstLookup.existingCustomer, null);

  const created = await submitQuickEntryNewCustomer({
    mobileInput: '9876543210',
    customerName: 'Asha Mehta',
    whatsappConsent: 'yes',
  });

  // Lookup using +91 / 0 / spaces immediately finds existing customer
  for (const variant of ['+91 98765 43210', '09876543210', '91-9876543210']) {
    const res = await lookupQuickEntryMobile(variant);
    assert.equal(res.validMobile, true);
    assert.equal(res.existingCustomer?.id, created.id);
    assert.equal(res.existingCustomer?.name, 'Asha Mehta');
  }
});

test('Quick Entry Step 3: name validation preserves spaces inside valid names and rejects empty/non-letter inputs', () => {
  const empty = validateQuickEntryName('   ');
  assert.equal(empty.valid, false);
  assert.ok(empty.error);

  const numericOnly = validateQuickEntryName('123456');
  assert.equal(numericOnly.valid, false);
  assert.ok(numericOnly.error);

  const englishWithSpaces = validateQuickEntryName('  Ramesh   Kumar Patel ');
  assert.equal(englishWithSpaces.valid, true);
  assert.equal(englishWithSpaces.cleanedName, 'Ramesh Kumar Patel');

  const gujaratiWithSpaces = validateQuickEntryName('રમેશ પટેલ');
  assert.equal(gujaratiWithSpaces.valid, true);
  assert.equal(gujaratiWithSpaces.cleanedName, 'રમેશ પટેલ');

  const mobileCheck = validateQuickEntryMobile('9898011223');
  assert.equal(mobileCheck.isValid, true);
});

test('Quick Entry Step 4: scoped keyboard consent controls require explicit YES or NO and never assume YES', () => {
  // Initial state starts unselected
  const initial = { highlighted: 'yes' as const, selected: null };

  // Pressing Enter without selection MUST NOT confirm or default to YES
  const enterEarly = resolveConsentControlKeyAction('Enter', initial);
  assert.equal(enterEarly.handled, true);
  assert.equal(enterEarly.shouldConfirm, false);
  assert.equal(enterEarly.nextState.selected, null);
  assert.ok(enterEarly.error);

  // Space selects currently highlighted option ('yes') without auto-submitting
  const spaceSelectYes = resolveConsentControlKeyAction(' ', initial);
  assert.equal(spaceSelectYes.handled, true);
  assert.equal(spaceSelectYes.nextState.selected, 'yes');
  assert.equal(spaceSelectYes.shouldConfirm, false);

  // ArrowRight from unselected jumps straight to 'no' and selects it
  const arrowRightInitial = resolveConsentControlKeyAction('ArrowRight', initial);
  assert.equal(arrowRightInitial.handled, true);
  assert.equal(arrowRightInitial.nextState.highlighted, 'no');
  assert.equal(arrowRightInitial.nextState.selected, 'no');
  assert.equal(arrowRightInitial.shouldConfirm, false);

  // ArrowLeft toggles 'no' -> 'yes'
  const arrowLeftBack = resolveConsentControlKeyAction('ArrowLeft', arrowRightInitial.nextState);
  assert.equal(arrowLeftBack.nextState.selected, 'yes');
  assert.equal(arrowLeftBack.shouldConfirm, false);

  // Enter after explicit selection confirms
  const confirmYes = resolveConsentControlKeyAction('Enter', arrowLeftBack.nextState);
  assert.equal(confirmYes.shouldConfirm, true);

  const confirmNo = resolveConsentControlKeyAction('Enter', arrowRightInitial.nextState);
  assert.equal(confirmNo.shouldConfirm, true);

  // Non-consent keys are ignored
  const otherKey = resolveConsentControlKeyAction('a', initial);
  assert.equal(otherKey.handled, false);
});

test('Quick Entry Step 5: registers new customers with explicit YES or NO consent, timestamps, and blocks duplicates', async () => {
  installFreshFakeIndexedDb();

  const custYes = await submitQuickEntryNewCustomer({
    mobileInput: '9825011111',
    customerName: 'Kiranbhai Shah',
    whatsappConsent: 'yes',
  });
  assert.equal(custYes.whatsappConsent, 'yes');
  assert.ok(custYes.consentDate);
  assert.ok(custYes.registrationDate);
  assert.equal(custYes.registrationSource, 'quick_entry_counter');

  const custNo = await submitQuickEntryNewCustomer({
    mobileInput: '9825022222',
    customerName: 'Neha Desai',
    whatsappConsent: 'no',
  });
  assert.equal(custNo.whatsappConsent, 'no');
  assert.equal(custNo.consentDate, null);

  // Null consent rejected even if called directly
  await assert.rejects(
    () =>
      submitQuickEntryNewCustomer({
        mobileInput: '9825033333',
        customerName: 'Blocked Customer',
        whatsappConsent: null,
      }),
    /Explicit WhatsApp marketing consent/
  );

  // Same-day rapid repeat submits fulfill cleanly as "already registered today" without adding duplicate customer or visit
  const concurrent = await Promise.all([
    submitQuickEntryCustomerVisit({
      mobileInput: '9825011111',
      customerName: 'Duplicate Kiran',
      whatsappConsent: 'no',
    }),
    submitQuickEntryCustomerVisit({
      mobileInput: '+91 98250 11111',
      customerName: 'Duplicate Kiran 2',
      whatsappConsent: 'yes',
    }),
  ]);
  assert.equal(concurrent[0].status, 'already_registered_today');
  assert.equal(concurrent[0].message, 'already registered today');
  assert.equal(concurrent[1].status, 'already_registered_today');
  assert.equal(concurrent[1].message, 'already registered today');

  const all = await getAllCustomers();
  assert.equal(all.length, 2);
  assert.equal((await getVisitsByMobile('9825011111')).length, 1);

  // Repeat submit on a different business date adds a new visit row without duplicating the customer profile
  const nextDayVisit = await submitQuickEntryRepeatVisit({
    existingCustomer: custYes,
    customerName: 'Kiranbhai Shah',
    registrationDate: '2026-12-20T07:00:00.000Z',
  });
  assert.equal(nextDayVisit.status, 'added_visit');
  assert.equal((await getAllCustomers()).length, 2);
  assert.equal((await getVisitsByMobile('9825011111')).length, 2);
});

test('Existing customer workflow preserves YES/NO consent and allows recording explicit consent ONLY when UNKNOWN', async () => {
  installFreshFakeIndexedDb();

  const existingYes = await registerCustomer({
    name: 'Existing Yes',
    mobile: '9811100001',
    whatsappConsent: 'yes',
  });
  const existingNo = await registerCustomer({
    name: 'Existing No',
    mobile: '9811100002',
    whatsappConsent: 'no',
  });
  const existingUnknown = await registerCustomer({
    name: 'Existing Unknown',
    mobile: '9811100003',
    whatsappConsent: 'unknown',
    whatsappChannelStatus: 'unknown',
    whatsappGroupStatus: 'unknown',
  });

  assert.equal(isCustomerConsentUnknown(existingYes.whatsappConsent), false);
  assert.equal(isCustomerConsentUnknown(existingNo.whatsappConsent), false);
  assert.equal(isCustomerConsentUnknown(existingUnknown.whatsappConsent), true);
  assert.equal(formatConsentDisplayLabel(existingUnknown.whatsappConsent), 'UNKNOWN');

  // Cannot overwrite existing YES or NO in Quick Entry
  await assert.rejects(
    () => confirmUnknownConsentForExistingCustomer(existingNo, 'yes'),
    /already recorded as NO/
  );
  await assert.rejects(
    () => confirmUnknownConsentForExistingCustomer(existingYes, 'no'),
    /already recorded as YES/
  );

  // Can record explicit YES or NO for UNKNOWN customer
  const updated = await confirmUnknownConsentForExistingCustomer(existingUnknown, 'yes');
  assert.equal(updated.whatsappConsent, 'yes');
  assert.ok(updated.consentDate);
  assert.equal(updated.registrationDate, existingUnknown.registrationDate);

  const history = await getCustomerActivityHistory(existingUnknown.id);
  assert.ok(history.some((h) => h.action === 'consent_updated'));

  // Reload from DB preserves recorded consent
  const lookupReloaded = await lookupQuickEntryMobile('9811100003');
  assert.equal(lookupReloaded.existingCustomer?.whatsappConsent, 'yes');
  assert.equal(isCustomerConsentUnknown(lookupReloaded.existingCustomer?.whatsappConsent), false);
});

test('Quick Entry remains compatible with CSV/JSON import-export and preserves existing customer records', async () => {
  installFreshFakeIndexedDb();

  const saved = await submitQuickEntryNewCustomer({
    mobileInput: '9879012345',
    customerName: 'Bhavna Joshi',
    whatsappConsent: 'yes',
  });
  const importedUnknown = await registerCustomer({
    name: 'Imported Unknown',
    mobile: '9879012346',
    whatsappConsent: 'unknown',
  });

  const jsonFixture = JSON.stringify({
    format: 'id-studio-customers-export',
    customers: [saved, importedUnknown],
  });
  const csv = buildVisitExportCsv(await getAllVisits(), [saved, importedUnknown]).content;

  // Import into a fresh DB verifies JSON import still preserves yes + unknown
  installFreshFakeIndexedDb();
  const parsedJson = parseCustomerImportContent(jsonFixture, 'customers.json');
  const preview = previewCustomerImport(parsedJson, [], 'customers.json');
  assert.equal(preview.newCustomersCount, 2);
  await executeCustomerImport(preview);

  const allFromJson = await getAllCustomers();
  const josh = allFromJson.find((c) => c.normalizedMobile === '9879012345');
  const unk = allFromJson.find((c) => c.normalizedMobile === '9879012346');
  assert.equal(josh?.whatsappConsent, 'yes');
  assert.equal(unk?.whatsappConsent, 'unknown');

  // Verify 5-column visit CSV export has UTF-8 BOM and parses cleanly on import
  assert.equal(csv.startsWith('\uFEFFname,mobile_number,entry_time_ist,business_date,visit_count'), true);
  const parsedCsv = parseCustomerImportContent(csv, 'customers.csv');
  assert.equal(parsedCsv.records.length, 2);
});

test('Recent registrations sorting shows latest registered customers first', async () => {
  installFreshFakeIndexedDb();

  await registerCustomer({
    name: 'Earlier Customer',
    mobile: '9800000001',
    registrationDate: '2026-01-01T10:00:00.000Z',
    whatsappConsent: 'yes',
  });
  const latest = await submitQuickEntryNewCustomer({
    mobileInput: '9800000002',
    customerName: 'Latest Counter Customer',
    whatsappConsent: 'no',
  });

  const all = await getAllCustomers();
  assert.equal(all[0].id, latest.id);
  assert.equal(all[0].name, 'Latest Counter Customer');
});

test('Static UI and routing verification: Quick Entry is default Customer IQ view with clean scoped keyboard controls and theme classes', () => {
  const appSource = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
  const quickEntrySource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/customerIq/CustomerQuickEntryView.tsx'),
    'utf8'
  );
  const sidebarSource = fs.readFileSync(path.join(process.cwd(), 'src/components/Sidebar.tsx'), 'utf8');

  // Default Customer IQ navigation lands on customer_quick_entry
  assert.ok(appSource.includes("onOpenCustomerIq={() => handleNavigateView('customer_quick_entry')}"));
  assert.ok(appSource.includes("currentView === 'customer_quick_entry'"));
  assert.ok(sidebarSource.includes("id: 'customer_quick_entry'"));

  // Scoped keyboard handlers only (no global window.addEventListener('keydown') or alert/open)
  assert.equal(/window\.addEventListener\(\s*['"]key/.test(quickEntrySource), false);
  assert.equal(/document\.addEventListener\(\s*['"]key/.test(quickEntrySource), false);
  assert.equal(/window\.(alert|open|confirm)/.test(quickEntrySource), false);

  // Exact WhatsApp consent question present
  assert.ok(
    quickEntrySource.includes(
      'Would the customer like to receive offers and updates on WhatsApp?'
    )
  );

  // Recent registrations table headings present
  for (const col of ['Customer', 'Mobile', 'Consent', 'Status']) {
    assert.ok(quickEntrySource.includes(`>${col}<`));
  }

  // Light and dark mode styling paired cleanly
  assert.ok(quickEntrySource.includes('isDarkMode'));
  assert.ok(quickEntrySource.includes('dark:bg-'));
  assert.ok(quickEntrySource.includes('dark:text-'));
  assert.ok(quickEntrySource.includes('submitLockRef'));
});

test('Home Dashboard 2x2 grid and CONNECT IQ branding preserve internal module routes without duplication', () => {
  const homeSource = fs.readFileSync(path.join(process.cwd(), 'src/components/BsmiqHome.tsx'), 'utf8');
  const headerSource = fs.readFileSync(path.join(process.cwd(), 'src/components/Header.tsx'), 'utf8');
  const breadcrumbsSource = fs.readFileSync(path.join(process.cwd(), 'src/components/Breadcrumbs.tsx'), 'utf8');
  const sidebarSource = fs.readFileSync(path.join(process.cwd(), 'src/components/Sidebar.tsx'), 'utf8');
  const databaseSource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/customerIq/CustomerDatabaseView.tsx'),
    'utf8'
  );
  const quickEntrySource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/customerIq/CustomerQuickEntryView.tsx'),
    'utf8'
  );

  // 2x2 responsive grid container
  assert.ok(homeSource.includes('grid grid-cols-2'));

  // Exact module order: STOCK IQ | FLOOR IQ / FOCUS IQ | CONNECT IQ
  const idxStock = homeSource.indexOf('STOCK IQ');
  const idxFloor = homeSource.indexOf('FLOOR IQ');
  const idxFocus = homeSource.indexOf('FOCUS IQ');
  const idxConnect = homeSource.indexOf('CONNECT IQ');
  assert.ok(idxStock > 0 && idxFloor > idxStock && idxFocus > idxFloor && idxConnect > idxFocus);

  // Full clickable module cards
  assert.ok(homeSource.includes('onClick={onOpenStockIq}'));
  assert.ok(homeSource.includes('onClick={onOpenFloorIq}'));
  assert.ok(homeSource.includes('onClick={onOpenFocusIq}'));
  assert.ok(homeSource.includes('onClick={() => onOpenCustomerIq?.()}'));

  // Module subtitles & branding
  assert.ok(homeSource.includes('Inventory &amp; Analytics'));
  assert.ok(homeSource.includes('Audits &amp; Execution'));
  assert.ok(homeSource.includes('Offers &amp; Checks'));
  assert.ok(homeSource.includes('Customer Connect &amp; Engagement'));
  assert.ok(homeSource.includes('Open Connect IQ'));
  assert.equal(homeSource.includes('CUSTOMER IQ'), false);
  assert.equal(homeSource.includes('Open Customer IQ'), false);

  // Visible branding and simplified 3-area Connect IQ navigation
  assert.ok(headerSource.includes("'Connect IQ'"));
  assert.ok(breadcrumbsSource.includes("'Connect IQ'"));
  assert.ok(breadcrumbsSource.includes("customer_quick_entry: 'Quick Entry'"));
  assert.ok(breadcrumbsSource.includes("customer_list: 'All Customers'"));
  assert.ok(breadcrumbsSource.includes("customer_campaigns: 'Campaigns'"));
  assert.equal(breadcrumbsSource.includes('customer_dashboard'), false);
  assert.equal(breadcrumbsSource.includes('customer_register'), false);
  assert.equal(breadcrumbsSource.includes('customer_import_export'), false);
  assert.ok(sidebarSource.includes("groupName: 'CONNECT IQ'"));
  assert.equal(sidebarSource.includes('customer_dashboard'), false);
  assert.equal(sidebarSource.includes('customer_register'), false);
  assert.equal(sidebarSource.includes('customer_import_export'), false);
  assert.ok(databaseSource.includes('exportCustomersFile'));
  assert.ok(databaseSource.includes('executeCustomerImport'));
  assert.ok(quickEntrySource.includes('Connect IQ Quick Entry'));
});

