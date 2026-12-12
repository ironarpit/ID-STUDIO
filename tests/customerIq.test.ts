import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import {
  DB_NAME,
  DB_VERSION,
  STORE_AUDIT_SESSIONS,
  STORE_CUSTOMERS,
  STORE_CUSTOMER_ACTIVITY,
  STORE_FOCUS_MASTERS,
  STORE_PURCHASE_RECORDS,
  STORE_VISITS,
  VISITS_V19_MIGRATED_META_KEY,
  closeCachedDBConnection,
  openDB,
} from '../src/utils/indexedDB';
import {
  BUSINESS_DATE_MIDNIGHT_V1_META_KEY,
  DuplicateCustomerError,
  backfillBusinessDatesToMidnightISTDB,
  backfillCustomerBusinessDatesDB,
  canConfirmCustomerDelete,
  computeCustomerDashboardStats,
  deleteCustomerAuthorized,
  deleteCustomersAuthorized,
  findCustomerByMobile,
  formatBusinessDateDDMMYYYY,
  getUniqueCustomerIdsFromVisits,
  matchesCustomerVisitFilter,
  getAllCustomers,
  getAllVisits,
  getCustomerActivityHistory,
  getVisitsByBusinessDate,
  getVisitsByMobile,
  migrateCustomersToVisitsDB,
  normalizeCustomerMobile,
  registerCustomer,
  registerCustomerVisit,
  updateCustomerAuthorized,
} from '../src/utils/customerStorage';
import { getBusinessDateIST } from '../src/utils/businessDay';
import {
  buildCustomerExportFileName,
  buildVisitExportCsv,
  executeCustomerImport,
  exportCustomersFile,
  parseCustomerImportContent,
  previewCustomerImport,
} from '../src/utils/customerImportExport';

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

async function seedVersion16Database(factory: IDBFactory): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = factory.open(DB_NAME, 16);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('products', { keyPath: 'id' });
      db.createObjectStore('meta');
      db.createObjectStore('history', { keyPath: 'id' });
      db.createObjectStore(STORE_AUDIT_SESSIONS, { keyPath: 'id' });
      db.createObjectStore('audit_results', { keyPath: 'id' });
      db.createObjectStore(STORE_FOCUS_MASTERS, { keyPath: 'id' });
      db.createObjectStore('focus_checks', { keyPath: 'id' });
      db.createObjectStore('barcode_master');
      db.createObjectStore('barcode_mappings', { keyPath: 'id' });
      db.createObjectStore('near_expiry_batches', { keyPath: 'id' });
      db.createObjectStore('near_expiry_items', { keyPath: 'id' });
      db.createObjectStore('barcode_overrides', { keyPath: 'scannedBarcode' });
      db.createObjectStore('stock_variations', { keyPath: 'id' });
      db.createObjectStore('purchase_responsibility_master');
      db.createObjectStore(STORE_PURCHASE_RECORDS, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(
        ['products', STORE_FOCUS_MASTERS, STORE_AUDIT_SESSIONS, STORE_PURCHASE_RECORDS],
        'readwrite'
      );
      tx.objectStore('products').put({ id: 'prod-existing-1', name: 'Existing Stock Item', barcode: '8901234567890' });
      tx.objectStore(STORE_FOCUS_MASTERS).put({ id: 'fm-1', type: 'core', storeId: 'store_1', items: [] });
      tx.objectStore(STORE_AUDIT_SESSIONS).put({ id: 'aud-1', title: 'Existing Floor Audit' });
      tx.objectStore(STORE_PURCHASE_RECORDS).put({ id: 'pr-1', bansalCode: 'B101', buyer: 'Patel' });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

test('IndexedDB upgrades non-destructively from v16 to v19 preserving all existing stores and records', async () => {
  const factory = installFreshFakeIndexedDb();
  await seedVersion16Database(factory);

  assert.equal(DB_NAME, 'BSMIQOfflineOnlyDB_v1');
  assert.equal(DB_VERSION, 19);

  const db = await openDB();
  assert.equal(db.version, 19);
  assert.ok(db.objectStoreNames.contains('products'));
  assert.ok(db.objectStoreNames.contains(STORE_FOCUS_MASTERS));
  assert.ok(db.objectStoreNames.contains(STORE_AUDIT_SESSIONS));
  assert.ok(db.objectStoreNames.contains(STORE_PURCHASE_RECORDS));
  assert.ok(db.objectStoreNames.contains(STORE_CUSTOMERS));
  assert.ok(db.objectStoreNames.contains(STORE_VISITS));
  assert.ok(db.objectStoreNames.contains(STORE_CUSTOMER_ACTIVITY));

  const tx = db.transaction(
    ['products', STORE_FOCUS_MASTERS, STORE_AUDIT_SESSIONS, STORE_PURCHASE_RECORDS, STORE_CUSTOMERS, STORE_VISITS],
    'readonly'
  );
  const existingProduct = await new Promise<any>((res) => {
    const r = tx.objectStore('products').get('prod-existing-1');
    r.onsuccess = () => res(r.result);
  });
  const existingFocus = await new Promise<any>((res) => {
    const r = tx.objectStore(STORE_FOCUS_MASTERS).get('fm-1');
    r.onsuccess = () => res(r.result);
  });
  const existingAudit = await new Promise<any>((res) => {
    const r = tx.objectStore(STORE_AUDIT_SESSIONS).get('aud-1');
    r.onsuccess = () => res(r.result);
  });
  const existingPurchase = await new Promise<any>((res) => {
    const r = tx.objectStore(STORE_PURCHASE_RECORDS).get('pr-1');
    r.onsuccess = () => res(r.result);
  });

  assert.equal(existingProduct?.name, 'Existing Stock Item');
  assert.equal(existingFocus?.id, 'fm-1');
  assert.equal(existingAudit?.title, 'Existing Floor Audit');
  assert.equal(existingPurchase?.buyer, 'Patel');

  const mobileIndex = tx.objectStore(STORE_CUSTOMERS).index('normalizedMobile');
  assert.equal(mobileIndex.unique, true);

  const visitsStore = tx.objectStore(STORE_VISITS);
  assert.equal(visitsStore.keyPath, 'visit_id');
  assert.ok(visitsStore.indexNames.contains('businessDate'));
  assert.ok(visitsStore.indexNames.contains('normalized_mobile'));

  closeCachedDBConnection();
});

test('Indian mobile number normalization handles prefixes, punctuation, numeric spreadsheet cells, and rejects invalid inputs', () => {
  const expected = '9876543210';
  const expectedDisplay = '+91 98765 43210';

  for (const input of [
    '9876543210',
    '+91 98765 43210',
    '+91-98765-43210',
    '09876543210',
    '919876543210',
    '091 9876543210',
    '9876543210.0',
    9876543210,
  ]) {
    const res = normalizeCustomerMobile(input);
    assert.equal(res.isValid, true, `Expected ${String(input)} to be valid`);
    assert.equal(res.normalizedMobile, expected);
    assert.equal(res.displayMobile, expectedDisplay);
  }

  for (const bad of ['', '12345', '5876543210', '987654321099', 'abcdefghij', '0000000000']) {
    const res = normalizeCustomerMobile(bad);
    assert.equal(res.isValid, false, `Expected ${String(bad)} to be invalid`);
  }
});

test('Registration, immediate normalized lookup, database-level duplicate prevention, and authorized edits work strictly', async () => {
  installFreshFakeIndexedDb();

  const created = await registerCustomer({
    name: 'Ramesh Patel',
    mobile: '+91 98220 11223',
    whatsappConsent: 'yes',
    registrationSource: 'billing_counter',
    whatsappChannelStatus: 'unknown',
    whatsappGroupStatus: 'unknown',
    notes: 'Regular shopper',
  });

  assert.ok(created.id.startsWith('CUST-'));
  assert.equal(created.normalizedMobile, '9822011223');
  assert.equal(created.displayMobile, '+91 98220 11223');
  assert.equal(created.whatsappConsent, 'yes');
  assert.ok(created.consentDate);

  // Lookup across alternative formatting
  const foundWithZero = await findCustomerByMobile('09822011223');
  assert.equal(foundWithZero.customer?.id, created.id);
  assert.equal(foundWithZero.customer?.name, 'Ramesh Patel');

  // Same business date repeat returns existing visit with "already registered today" and adds no second visit
  const repeatOutcome = await registerCustomerVisit({
    name: 'Ramesh Patel Repeat',
    mobile: '919822011223',
    whatsappConsent: 'yes',
  });
  assert.equal(repeatOutcome.status, 'already_registered_today');
  assert.equal(repeatOutcome.message, 'already registered today');
  assert.equal(repeatOutcome.customer.id, created.id);
  assert.equal(repeatOutcome.customer.registrationDate, created.registrationDate);
  assert.equal(repeatOutcome.customer.name, 'Ramesh Patel');
  assert.equal((await getVisitsByMobile('9822011223')).length, 1);

  // Concurrent race attempts on the same business date fulfill cleanly with no duplicate visit
  const raceResults = await Promise.allSettled([
    registerCustomer({ name: 'Race User 1', mobile: '98220 11223', whatsappConsent: 'no' }),
    registerCustomer({ name: 'Race User 2', mobile: '0919822011223', whatsappConsent: 'yes' }),
  ]);
  assert.equal(raceResults[0].status, 'fulfilled');
  assert.equal(raceResults[1].status, 'fulfilled');
  assert.equal((await getVisitsByMobile('9822011223')).length, 1);

  // Direct store.add() unique index enforcement
  const db = await openDB();
  await assert.rejects(
    () =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CUSTOMERS, 'readwrite');
        const req = tx.objectStore(STORE_CUSTOMERS).add({
          ...created,
          id: 'CUST-FORCE-DUP',
        });
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      }),
    (err: any) => err?.name === 'ConstraintError'
  );

  // Unauthorized edit must fail
  await assert.rejects(
    () => updateCustomerAuthorized(created.id, { name: 'Hacked' }, { authorized: false }),
    /Explicit authorization/
  );

  // Authorized edit preserves ID and original registrationDate
  const updated = await updateCustomerAuthorized(
    created.id,
    {
      name: 'Ramesh Bhai Patel',
      whatsappChannelStatus: 'following',
      whatsappGroupStatus: 'joined',
      notes: 'Confirmed WhatsApp channel',
    },
    { authorized: true }
  );

  assert.equal(updated.id, created.id);
  assert.equal(updated.registrationDate, created.registrationDate);
  assert.equal(updated.name, 'Ramesh Bhai Patel');
  assert.equal(updated.whatsappChannelStatus, 'following');
  assert.equal(updated.whatsappGroupStatus, 'joined');

  const history = await getCustomerActivityHistory(created.id);
  assert.equal(history.length, 2);

  // Second customer creation & cross-customer mobile collision check on edit
  const second = await registerCustomer({
    name: 'Meena Shah',
    mobile: '9911223344',
    whatsappConsent: 'no',
  });

  await assert.rejects(
    () =>
      updateCustomerAuthorized(
        second.id,
        { mobile: '+91 98220 11223' },
        { authorized: true }
      ),
    DuplicateCustomerError
  );

  // Stats check
  const all = await getAllCustomers();
  assert.equal(all.length, 2);
  const stats = computeCustomerDashboardStats(all);
  assert.equal(stats.totalCustomers, 2);
  assert.equal(stats.whatsappConsentCount, 1);
  assert.equal(stats.channelFollowingCount, 1);

  // Authorized delete check
  await assert.rejects(
    () => deleteCustomerAuthorized(second.id, { authorized: false }),
    /Explicit authorization/
  );
  await deleteCustomerAuthorized(second.id, { authorized: true });
  assert.equal((await getAllCustomers()).length, 1);

  closeCachedDBConnection();
});

test('JSON and CSV export/import roundtrip and double-import idempotency', async () => {
  // Device 1: create 2 customers and export both JSON and CSV
  installFreshFakeIndexedDb();
  const c1 = await registerCustomer({
    name: 'Kiran Desai',
    mobile: '9898012345',
    whatsappConsent: 'yes',
    registrationDate: '2025-11-15T10:30:00.000Z',
    registrationSource: 'billing_counter',
    whatsappChannelStatus: 'following',
    whatsappGroupStatus: 'unknown',
    notes: 'VIP shopper',
  });
  const c2 = await registerCustomer({
    name: 'Pooja Verma',
    mobile: '9765432109',
    whatsappConsent: 'no',
    registrationDate: '2025-12-01T14:00:00.000Z',
    registrationSource: 'walk_in_campaign',
    whatsappChannelStatus: 'not_following',
    whatsappGroupStatus: 'joined',
  });

  const jsonImportFixture = JSON.stringify({
    format: 'id-studio-customers-export',
    customers: [c1, c2],
  });
  const csvExport = buildVisitExportCsv(await getAllVisits(), [c1, c2]).content;

  // Device 2 (JSON import into clean DB)
  installFreshFakeIndexedDb();
  const parsedJson = parseCustomerImportContent(jsonImportFixture, 'export.json');
  const jsonPreview1 = previewCustomerImport(parsedJson, await getAllCustomers(), 'export.json');
  assert.equal(jsonPreview1.totalRecordsInFile, 2);
  assert.equal(jsonPreview1.newCustomersCount, 2);
  assert.equal(jsonPreview1.conflictsCount, 0);

  const jsonRes1 = await executeCustomerImport(jsonPreview1);
  assert.deepEqual({ added: jsonRes1.added, updated: jsonRes1.updated, skipped: jsonRes1.skipped, errors: jsonRes1.errors }, {
    added: 2,
    updated: 0,
    skipped: 0,
    errors: 0,
  });

  const importedAll = await getAllCustomers();
  assert.equal(importedAll.length, 2);
  const importedC1 = importedAll.find((c) => c.normalizedMobile === '9898012345')!;
  assert.equal(importedC1.id, c1.id);
  assert.equal(importedC1.registrationDate, c1.registrationDate);
  assert.equal(importedC1.whatsappChannelStatus, 'following');

  // Import the exact same JSON file twice -> 0 added, 0 updated, 2 skipped
  const jsonPreview2 = previewCustomerImport(parsedJson, await getAllCustomers(), 'export.json');
  assert.equal(jsonPreview2.newCustomersCount, 0);
  assert.equal(jsonPreview2.existingCustomersCount, 2);
  const jsonRes2 = await executeCustomerImport(jsonPreview2);
  assert.deepEqual({ added: jsonRes2.added, updated: jsonRes2.updated, skipped: jsonRes2.skipped, errors: jsonRes2.errors }, {
    added: 0,
    updated: 0,
    skipped: 2,
    errors: 0,
  });

  // Device 3 (CSV import into clean DB + second identical CSV import)
  installFreshFakeIndexedDb();
  const parsedCsv = parseCustomerImportContent(csvExport, 'export.csv');
  const csvPreview1 = previewCustomerImport(parsedCsv, await getAllCustomers(), 'export.csv');
  assert.equal(csvPreview1.totalRecordsInFile, 2);
  assert.equal(csvPreview1.newCustomersCount, 2);

  const csvRes1 = await executeCustomerImport(csvPreview1);
  assert.equal(csvRes1.added, 2);
  assert.equal(csvRes1.errors, 0);

  const csvPreview2 = previewCustomerImport(parsedCsv, await getAllCustomers(), 'export.csv');
  assert.equal(csvPreview2.existingCustomersCount, 2);
  assert.equal(csvPreview2.conflictsCount, 0);
  const csvRes2 = await executeCustomerImport(csvPreview2);
  assert.equal(csvRes2.added, 0);
  assert.equal(csvRes2.skipped, 2);

  closeCachedDBConnection();
});

test('Multi-device merge detects duplicates, invalid rows, and protects conflicts from silent overwrite', async () => {
  installFreshFakeIndexedDb();

  // Existing records on Device A
  const existing1 = await registerCustomer({
    name: 'Suresh Gupta',
    mobile: '9811122233',
    whatsappConsent: 'no',
    registrationDate: '2025-10-05T09:00:00.000Z',
  });
  const existing2 = await registerCustomer({
    name: 'Neha Joshi',
    mobile: '9822233344',
    whatsappConsent: 'yes',
    registrationDate: '2025-10-10T11:00:00.000Z',
  });

  // Device B file includes:
  // 1) conflict for 9811122233 (different name + consent)
  // 2) exact match for 9822233344 (skipped)
  // 3) new valid customer 9833344455
  // 4) in-file duplicate of +91 98333 44455
  // 5) invalid row with bad mobile
  const deviceBCsv = [
    'name,mobile_number,whatsapp_consent,whatsapp_channel_status',
    'Suresh K Gupta,09811122233,yes,following',
    'Neha Joshi,+91 98222 33344,yes,unknown',
    'Vikram Nair,9833344455,yes,following',
    'Vikram Dup,+91 98333 44455,no,unknown',
    'Broken Entry,1234,no,unknown',
  ].join('\n');

  const parsed = parseCustomerImportContent(deviceBCsv, 'device_b.csv');
  const preview = previewCustomerImport(parsed, await getAllCustomers(), 'device_b.csv');

  assert.equal(preview.totalRecordsInFile, 5);
  assert.equal(preview.newCustomersCount, 1);
  assert.equal(preview.existingCustomersCount, 2);
  assert.equal(preview.conflictsCount, 1);
  assert.equal(preview.duplicateRecordsInFileCount, 1);
  assert.equal(preview.invalidRecordsCount, 1);

  // Default run skips conflicts -> does NOT silently overwrite existing1
  const mergeSkipRes = await executeCustomerImport(preview);
  assert.equal(mergeSkipRes.added, 1);
  assert.equal(mergeSkipRes.updated, 0);
  assert.equal(mergeSkipRes.skipped, 3); // 1 conflict skipped + 1 existing_same + 1 in_file_duplicate
  assert.equal(mergeSkipRes.errors, 1);

  const afterSkip1 = await findCustomerByMobile('9811122233');
  assert.equal(afterSkip1.customer?.name, 'Suresh Gupta');
  assert.equal(afterSkip1.customer?.whatsappConsent, 'no');

  // Now run again with explicit conflict resolution = 'update_existing'
  const conflictItem = preview.items.find((i) => i.rowStatus === 'conflict')!;
  const preview2 = previewCustomerImport(parsed, await getAllCustomers(), 'device_b.csv');
  const mergeUpdateRes = await executeCustomerImport(preview2, {
    [conflictItem.rowKey]: 'update_existing',
  });
  assert.equal(mergeUpdateRes.added, 0);
  assert.equal(mergeUpdateRes.updated, 1);

  const afterUpdate1 = await findCustomerByMobile('9811122233');
  assert.equal(afterUpdate1.customer?.id, existing1.id);
  assert.equal(afterUpdate1.customer?.registrationDate, existing1.registrationDate);
  assert.equal(afterUpdate1.customer?.name, 'Suresh K Gupta');
  assert.equal(afterUpdate1.customer?.whatsappConsent, 'yes');
  assert.equal(afterUpdate1.customer?.whatsappChannelStatus, 'following');

  // Total unique customers must be 3 (Suresh, Neha, Vikram)
  assert.equal((await getAllCustomers()).length, 3);
  assert.equal(existing2.normalizedMobile, '9822233344');

  closeCachedDBConnection();
});

test('getBusinessDateIST returns the IST (Asia/Kolkata, midnight-to-midnight) calendar date', () => {
  // 10-12-2026 11:00 IST = 2026-12-10T05:30:00Z -> 2026-12-10
  assert.equal(getBusinessDateIST('2026-12-10T05:30:00.000Z'), '2026-12-10');
  // 11-12-2026 11:50 IST = 2026-12-11T06:20:00Z -> 2026-12-11
  assert.equal(getBusinessDateIST('2026-12-11T06:20:00.000Z'), '2026-12-11');
  // 11-12-2026 12:10 IST = 2026-12-11T06:40:00Z -> 2026-12-11
  assert.equal(getBusinessDateIST('2026-12-11T06:40:00.000Z'), '2026-12-11');
  // 11-12-2026 23:59 IST = 2026-12-11T18:29:00Z -> 2026-12-11
  assert.equal(getBusinessDateIST('2026-12-11T18:29:00.000Z'), '2026-12-11');
  // 12-12-2026 00:00 IST = 2026-12-11T18:30:00Z -> 2026-12-12
  assert.equal(getBusinessDateIST('2026-12-11T18:30:00.000Z'), '2026-12-12');
  // 12-12-2026 10:34 IST = 2026-12-12T05:04:00Z -> 2026-12-12
  assert.equal(getBusinessDateIST('2026-12-12T05:04:00.000Z'), '2026-12-12');
  // Year boundary in IST
  assert.equal(getBusinessDateIST('2025-12-31T18:29:00.000Z'), '2025-12-31');
  assert.equal(getBusinessDateIST('2025-12-31T18:30:00.000Z'), '2026-01-01');
  assert.equal(getBusinessDateIST('2026-01-01T00:00:00.000Z'), '2026-01-01');
});

test('registerCustomerVisit logs a new visit on a different business date, preserves old visit names, and updates customer.name/updatedAt only when name changes', async () => {
  installFreshFakeIndexedDb();

  const initialRegUtc = '2026-12-05T07:00:00.000Z'; // 12:30 PM IST -> 2026-12-05
  const first = await registerCustomerVisit({
    name: 'Asha Mehta',
    mobile: '9825011122',
    whatsappConsent: 'yes',
    registrationDate: initialRegUtc,
  });

  assert.equal(first.status, 'created_customer');
  assert.equal(first.customer.registrationDate, initialRegUtc);
  assert.equal(first.visit.businessDate, '2026-12-05');

  await new Promise((resolve) => setTimeout(resolve, 10));

  // Repeat on a different business date with the SAME name -> adds visit, keeps customer.updatedAt unchanged
  const repeatSameName = await registerCustomerVisit({
    name: 'Asha Mehta',
    mobile: '+91 98250 11122',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-08T07:00:00.000Z', // 12:30 PM IST -> 2026-12-08
  });
  assert.equal(repeatSameName.status, 'added_visit');
  assert.equal(repeatSameName.customer.id, first.customer.id);
  assert.equal(repeatSameName.customer.registrationDate, initialRegUtc);
  assert.equal(repeatSameName.customer.updatedAt, first.customer.updatedAt);

  await new Promise((resolve) => setTimeout(resolve, 10));

  // Repeat on another business date with a CHANGED name -> updates customer.name & updatedAt, preserves older visit names
  const repeatNewName = await registerCustomerVisit({
    name: 'Asha R Mehta',
    mobile: '09825011122',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-10T07:00:00.000Z', // 12:30 PM IST -> 2026-12-10
  });
  assert.equal(repeatNewName.status, 'added_visit');
  assert.equal(repeatNewName.customer.name, 'Asha R Mehta');
  assert.ok(new Date(repeatNewName.customer.updatedAt).getTime() > new Date(first.customer.updatedAt).getTime());

  assert.equal((await getAllCustomers()).length, 1);
  const visits = (await getVisitsByMobile('9825011122')).sort((a, b) =>
    a.registrationDate.localeCompare(b.registrationDate)
  );
  assert.equal(visits.length, 3);
  assert.deepEqual(
    visits.map((v) => ({ name: v.name, businessDate: v.businessDate })),
    [
      { name: 'Asha Mehta', businessDate: '2026-12-05' },
      { name: 'Asha Mehta', businessDate: '2026-12-08' },
      { name: 'Asha R Mehta', businessDate: '2026-12-10' },
    ]
  );

  closeCachedDBConnection();
});

test('backfillCustomerBusinessDatesDB recomputes existing businessDate once without altering other fields and stays safe on rerun', async () => {
  installFreshFakeIndexedDb();
  const db = await openDB();

  const seededRecords = [
    {
      id: 'CUST-OLD-MORNING',
      name: 'Morning Customer',
      mobileRaw: '9810000001',
      normalizedMobile: '9810000001',
      displayMobile: '+91 98100 00001',
      status: 'active',
      registrationDate: '2026-12-11T06:20:00.000Z', // 11:50 AM IST (old noon rule: 2026-12-10 -> new midnight rule: 2026-12-11)
      businessDate: '2026-12-10',
      registrationSource: 'billing_counter',
      whatsappConsent: 'yes',
      consentDate: '2026-12-11T06:20:00.000Z',
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'following',
      whatsappGroupStatus: 'unknown',
      notes: 'Keep notes intact',
      createdAt: '2026-12-11T06:20:00.000Z',
      updatedAt: '2026-12-11T07:00:00.000Z',
    },
    {
      id: 'CUST-OLD-AFTERNOON',
      name: 'Afternoon Customer',
      mobileRaw: '9810000002',
      normalizedMobile: '9810000002',
      displayMobile: '+91 98100 00002',
      status: 'active',
      registrationDate: '2026-12-11T06:40:00.000Z', // 12:10 PM IST (old wrong: 2026-12-12 -> new: 2026-12-11)
      businessDate: '2026-12-12',
      registrationSource: 'billing_counter',
      whatsappConsent: 'no',
      consentDate: null,
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      createdAt: '2026-12-11T06:40:00.000Z',
      updatedAt: '2026-12-11T08:00:00.000Z',
    },
    {
      id: 'CUST-MISSING-REGDATE',
      name: 'Fallback CreatedAt Customer',
      mobileRaw: '9810000003',
      normalizedMobile: '9810000003',
      displayMobile: '+91 98100 00003',
      status: 'active',
      registrationDate: '',
      createdAt: '2026-12-11T18:29:00.000Z', // 11:59 PM IST (missing -> new: 2026-12-11)
      registrationSource: 'import',
      whatsappConsent: 'unknown',
      consentDate: null,
      consentSource: 'import',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      updatedAt: '2026-12-11T19:00:00.000Z',
    },
  ];

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOMERS, 'readwrite');
    const store = tx.objectStore(STORE_CUSTOMERS);
    for (const rec of seededRecords) {
      store.put(rec);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const firstRun = await backfillCustomerBusinessDatesDB();
  assert.equal(firstRun.recomputedAll, true);
  assert.equal(firstRun.updatedCount, 3);

  const afterFirst = new Map((await getAllCustomers()).map((c) => [c.id, c]));
  assert.deepEqual(afterFirst.get('CUST-OLD-MORNING'), {
    ...seededRecords[0],
    businessDate: '2026-12-11',
  });
  assert.deepEqual(afterFirst.get('CUST-OLD-AFTERNOON'), {
    ...seededRecords[1],
    businessDate: '2026-12-11',
  });
  assert.deepEqual(afterFirst.get('CUST-MISSING-REGDATE'), {
    ...seededRecords[2],
    businessDate: '2026-12-11',
  });

  // Simulate a later repeat visit after the one-time correction finished
  await registerCustomer({
    name: 'Morning Customer',
    mobile: '9810000001',
    whatsappConsent: 'yes',
  });
  const afterRepeat = (await findCustomerByMobile('9810000001')).customer!;
  const repeatBusinessDate = afterRepeat.businessDate;

  // Running backfill again must be a no-op and must NOT overwrite the repeat visit's businessDate
  const secondRun = await backfillCustomerBusinessDatesDB();
  assert.equal(secondRun.recomputedAll, false);
  assert.equal(secondRun.updatedCount, 0);
  const afterSecond = (await findCustomerByMobile('9810000001')).customer!;
  assert.equal(afterSecond.businessDate, repeatBusinessDate);

  closeCachedDBConnection();
});

test('IndexedDB migration from v18 to v19 keeps all customers, copies 1 visit each without recomputing businessDate, and is idempotent on rerun', async () => {
  const factory = installFreshFakeIndexedDb();

  // Seed a genuine v18 database (customers store exists, visits store does not)
  const seededCustomers = [
    {
      id: 'CUST-V18-1',
      name: 'Legacy One',
      mobileRaw: '9825090001',
      normalizedMobile: '9825090001',
      displayMobile: '+91 98250 90001',
      status: 'active',
      registrationDate: '2026-12-10T06:40:00.000Z', // 12:10 PM IST (helper would give 2026-12-10)
      businessDate: '2026-12-07', // intentionally distinct to prove migration copies verbatim and does NOT recompute
      registrationSource: 'billing_counter',
      whatsappConsent: 'yes',
      consentDate: '2026-12-10T06:40:00.000Z',
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      createdAt: '2026-12-10T06:40:00.000Z',
      updatedAt: '2026-12-10T06:40:00.000Z',
    },
    {
      id: 'CUST-V18-2',
      name: 'Legacy Two',
      mobileRaw: '9825090002',
      normalizedMobile: '9825090002',
      displayMobile: '+91 98250 90002',
      status: 'active',
      registrationDate: '2026-12-11T06:20:00.000Z', // 11:50 AM IST
      businessDate: '2026-12-10',
      registrationSource: 'billing_counter',
      whatsappConsent: 'no',
      consentDate: null,
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      createdAt: '2026-12-11T06:20:00.000Z',
      updatedAt: '2026-12-11T06:20:00.000Z',
    },
  ];

  await new Promise<void>((resolve, reject) => {
    const req = factory.open(DB_NAME, 18);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('meta');
      const custStore = db.createObjectStore(STORE_CUSTOMERS, { keyPath: 'id' });
      custStore.createIndex('normalizedMobile', 'normalizedMobile', { unique: true });
      db.createObjectStore(STORE_CUSTOMER_ACTIVITY, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(STORE_CUSTOMERS, 'readwrite');
      for (const c of seededCustomers) tx.objectStore(STORE_CUSTOMERS).put(c);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  // Open at v19 -> triggers non-destructive upgrade and initial copy
  const db = await openDB();
  assert.equal(db.version, 19);
  assert.ok(db.objectStoreNames.contains(STORE_VISITS));

  const customersAfter = await getAllCustomers();
  assert.equal(customersAfter.length, 2);

  const visitsAfterUpgrade = await getAllVisits();
  assert.equal(visitsAfterUpgrade.length, 2);
  const v1 = visitsAfterUpgrade.find((v) => v.customer_id === 'CUST-V18-1')!;
  const v2 = visitsAfterUpgrade.find((v) => v.customer_id === 'CUST-V18-2')!;
  assert.equal(v1.name, 'Legacy One');
  assert.equal(v1.registrationDate, '2026-12-10T06:40:00.000Z');
  assert.equal(v1.businessDate, '2026-12-07'); // verbatim, not recomputed
  assert.equal(v1.normalized_mobile, '9825090001');
  assert.equal(v2.name, 'Legacy Two');
  assert.equal(v2.businessDate, '2026-12-10');

  const metaFlag = await new Promise<any>((resolve) => {
    const tx = db.transaction('meta', 'readonly');
    const r = tx.objectStore('meta').get(VISITS_V19_MIGRATED_META_KEY);
    r.onsuccess = () => resolve(r.result);
  });
  assert.equal(metaFlag, true);

  // Re-running migration helper creates 0 duplicates
  const rerun1 = await migrateCustomersToVisitsDB();
  assert.equal(rerun1.alreadyMigrated, true);
  assert.equal(rerun1.migratedCount, 0);
  assert.equal((await getAllVisits()).length, 2);

  // Even if the meta flag is manually removed, deterministic deduplication creates 0 duplicates
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').delete(VISITS_V19_MIGRATED_META_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  const rerun2 = await migrateCustomersToVisitsDB();
  assert.equal(rerun2.migratedCount, 0);
  assert.equal((await getAllVisits()).length, 2);

  closeCachedDBConnection();
});

test('Per-visit logging, 5-column IST CSV export, midnight IST rule, multi-visit counts, same-day deduplication, and empty-date header-only export', async () => {
  installFreshFakeIndexedDb();

  // Customer A: visits on 10 Dec 11:00 IST (businessDate 2026-12-10) and 11 Dec 12:30 IST (2026-12-11)
  await registerCustomerVisit({
    name: 'Asha Mehta',
    mobile: '9825011101',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-10T05:30:00.000Z', // 10-12-2026 11:00 IST -> 2026-12-10
  });
  await registerCustomerVisit({
    name: 'Asha Mehta',
    mobile: '+91 98250 11101',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-11T07:00:00.000Z', // 11-12-2026 12:30 IST -> 2026-12-11
  });

  // Duplicate on the same business date (2026-12-11) -> no 3rd visit row, message "already registered today"
  const dupSameDay = await registerCustomerVisit({
    name: 'Asha Duplicate',
    mobile: '09825011101',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-11T10:00:00.000Z', // 11-12-2026 15:30 IST -> 2026-12-11
  });
  assert.equal(dupSameDay.status, 'already_registered_today');
  assert.equal(dupSameDay.message, 'already registered today');
  assert.equal((await getVisitsByMobile('9825011101')).length, 2);

  // Customer B: 11 Dec at 11:50 IST -> businessDate 2026-12-11
  await registerCustomerVisit({
    name: 'Bhavesh Joshi',
    mobile: '9825011102',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-11T06:20:00.000Z', // 11-12-2026 11:50 IST -> 2026-12-11
  });

  // Customer C: 11 Dec at 12:10 IST -> businessDate 2026-12-11
  await registerCustomerVisit({
    name: 'Ramesh Patel',
    mobile: '9825011103',
    whatsappConsent: 'no',
    registrationDate: '2026-12-11T06:40:00.000Z', // 11-12-2026 12:10 IST -> 2026-12-11
  });

  // Customer D: 5 visits across 5 different business dates (2026-12-07 through 2026-12-11)
  for (const iso of [
    '2026-12-07T08:00:00.000Z', // 07-12-2026 13:30 IST -> 2026-12-07
    '2026-12-08T08:00:00.000Z', // 08-12-2026 13:30 IST -> 2026-12-08
    '2026-12-09T08:00:00.000Z', // 09-12-2026 13:30 IST -> 2026-12-09
    '2026-12-10T08:00:00.000Z', // 10-12-2026 13:30 IST -> 2026-12-10
    '2026-12-11T15:05:00.000Z', // 11-12-2026 20:35 IST -> 2026-12-11
  ]) {
    await registerCustomerVisit({
      name: 'Neha Shah',
      mobile: '9825011104',
      whatsappConsent: 'yes',
      registrationDate: iso,
    });
  }

  assert.equal((await getVisitsByMobile('9825011104')).length, 5);
  assert.equal((await getVisitsByBusinessDate('2026-12-11')).length, 4);

  const exportDateRef = new Date('2026-12-11T10:00:00.000Z');
  assert.equal(buildCustomerExportFileName('2026-12-11', exportDateRef), 'customers_2026-12-11_2026-12-11.csv');
  assert.equal(buildCustomerExportFileName('all', exportDateRef), 'customers_all_2026-12-11.csv');

  const allVisits = await getAllVisits();
  const allCustomers = await getAllCustomers();
  assert.equal(allCustomers.length, 4);
  assert.equal(allVisits.length, 9);

  // Business date 2026-12-09 -> Neha's visit only (visit_count = 5)
  const dec09Csv = buildVisitExportCsv(allVisits, allCustomers, '2026-12-09');
  assert.equal(dec09Csv.rowsWritten, 1);
  assert.deepEqual(dec09Csv.content.slice(1).split(/\r?\n/), [
    'name,mobile_number,entry_time_ist,business_date,visit_count',
    'Neha Shah,+91 98250 11104,09-12-2026 13:30,2026-12-09,5',
  ]);

  // Business date 2026-12-10 -> sorted ascending: Asha at 10-12 11:00 IST (2), Neha at 10-12 13:30 IST (5)
  const dec10Csv = buildVisitExportCsv(allVisits, allCustomers, '2026-12-10');
  assert.deepEqual(dec10Csv.content.slice(1).split(/\r?\n/), [
    'name,mobile_number,entry_time_ist,business_date,visit_count',
    'Asha Mehta,+91 98250 11101,10-12-2026 11:00,2026-12-10,2',
    'Neha Shah,+91 98250 11104,10-12-2026 13:30,2026-12-10,5',
  ]);

  // Business date 2026-12-11 -> sorted ascending: Bhavesh 11:50 (1), Ramesh 12:10 (1), Asha 12:30 (2), Neha 20:35 (5)
  const dec11Csv = buildVisitExportCsv(allVisits, allCustomers, '2026-12-11');
  assert.deepEqual(dec11Csv.content.slice(1).split(/\r?\n/), [
    'name,mobile_number,entry_time_ist,business_date,visit_count',
    'Bhavesh Joshi,+91 98250 11102,11-12-2026 11:50,2026-12-11,1',
    'Ramesh Patel,+91 98250 11103,11-12-2026 12:10,2026-12-11,1',
    'Asha Mehta,+91 98250 11101,11-12-2026 12:30,2026-12-11,2',
    'Neha Shah,+91 98250 11104,11-12-2026 20:35,2026-12-11,5',
  ]);

  // Uses stored businessDate verbatim without recomputing during export
  const overriddenVisit = { ...allVisits[0], businessDate: '2026-12-20' };
  const verbatimCsv = buildVisitExportCsv([overriddenVisit], allCustomers, '2026-12-20');
  assert.equal(verbatimCsv.rowsWritten, 1);
  assert.ok(verbatimCsv.content.includes(',2026-12-20,1'));

  // Browser download check for "all", single date, and empty date with delayed URL.revokeObjectURL
  const capturedBlobs: Blob[] = [];
  const revokedUrls: string[] = [];
  const scheduledCallbacks: Array<{ fn: () => void; ms: number | undefined }> = [];
  const clickedDownloads: string[] = [];

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  const origDocument = (globalThis as any).document;
  const origSetTimeout = globalThis.setTimeout;

  try {
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      capturedBlobs.push(obj as Blob);
      return `blob:mock-${capturedBlobs.length}`;
    };
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.push(url);
    };
    (globalThis as any).setTimeout = (fn: () => void, ms?: number) => {
      scheduledCallbacks.push({ fn, ms });
      return scheduledCallbacks.length;
    };
    const fakeBody: any = {
      appendChild(el: any) {
        el.parentNode = fakeBody;
      },
      removeChild(el: any) {
        el.parentNode = null;
      },
    };
    (globalThis as any).document = {
      body: fakeBody,
      createElement: () => ({
        href: '',
        download: '',
        style: {},
        parentNode: null,
        click() {
          clickedDownloads.push(this.download);
        },
      }),
    };

    const expectedTodayIst = buildCustomerExportFileName('all').slice('customers_all_'.length, -'.csv'.length);

    // All dates -> all 9 visit rows, every Neha row has visit_count = 5, UTF-8 BOM raw bytes
    const allRes = await exportCustomersFile('all');
    assert.equal(allRes.fileName, `customers_all_${expectedTodayIst}.csv`);
    assert.equal(allRes.totalExported, 9);
    assert.equal(allRes.message, `Downloaded customers_all_${expectedTodayIst}.csv (9 visits).`);
    assert.equal(revokedUrls.length, 0, 'URL.revokeObjectURL must not be called synchronously');
    assert.ok((scheduledCallbacks[0]?.ms ?? 0) >= 1000 && (scheduledCallbacks[0]?.ms ?? 0) <= 10000);

    const allBytes = new Uint8Array(await capturedBlobs[0].arrayBuffer());
    assert.deepEqual(Array.from(allBytes.slice(0, 3)), [0xef, 0xbb, 0xbf]);
    const allLines = (await capturedBlobs[0].text()).split(/\r?\n/);
    assert.equal(allLines.length, 10); // 1 header + 9 visit rows
    const nehaLines = allLines.filter((l) => l.startsWith('Neha Shah,'));
    assert.equal(nehaLines.length, 5);
    assert.ok(nehaLines.every((l) => l.endsWith(',5')));

    // Single date 2026-12-11 -> 4 rows
    const oneDateRes = await exportCustomersFile('2026-12-11');
    assert.equal(oneDateRes.totalExported, 4);
    assert.equal(oneDateRes.message, `Downloaded customers_2026-12-11_${expectedTodayIst}.csv (4 visits).`);

    // Empty date -> header-only CSV with UTF-8 BOM and clear message
    const emptyRes = await exportCustomersFile('2026-12-25');
    assert.equal(emptyRes.totalExported, 0);
    assert.equal(
      emptyRes.message,
      `No visits found for 2026-12-25. Downloaded header-only file customers_2026-12-25_${expectedTodayIst}.csv (0 rows).`
    );
    const emptyBytes = new Uint8Array(await capturedBlobs[2].arrayBuffer());
    assert.deepEqual(Array.from(emptyBytes.slice(0, 3)), [0xef, 0xbb, 0xbf]);
    const emptyText = await capturedBlobs[2].text();
    assert.equal(emptyText, 'name,mobile_number,entry_time_ist,business_date,visit_count');
    assert.equal(clickedDownloads.length, 3);

    for (const cb of scheduledCallbacks) cb.fn();
    assert.deepEqual(revokedUrls, ['blob:mock-1', 'blob:mock-2', 'blob:mock-3']);
  } finally {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    (globalThis as any).document = origDocument;
    globalThis.setTimeout = origSetTimeout;
    closeCachedDBConnection();
  }
});

test('computeCustomerDashboardStats counts newTodayCount using midnight IST business date and formatBusinessDateDDMMYYYY formats YYYY-MM-DD', () => {
  assert.equal(formatBusinessDateDDMMYYYY('2026-12-11'), '11-12-2026');
  assert.equal(formatBusinessDateDDMMYYYY('2026-01-05'), '05-01-2026');

  const base = {
    mobileRaw: '9825000000',
    normalizedMobile: '9825000000',
    displayMobile: '+91 98250 00000',
    status: 'active' as const,
    registrationSource: 'billing_counter' as const,
    whatsappConsent: 'yes' as const,
    consentDate: null,
    consentSource: 'billing_counter' as const,
    whatsappChannelStatus: 'unknown' as const,
    whatsappGroupStatus: 'unknown' as const,
    updatedAt: '2026-12-11T18:29:00.000Z',
  };
  const records = [
    {
      ...base,
      id: 'CUST-BD-1',
      name: 'Dec 11 Morning',
      registrationDate: '2026-12-11T06:20:00.000Z', // 11-12-2026 11:50 IST -> 2026-12-11
      businessDate: '2026-12-11',
      createdAt: '2026-12-11T06:20:00.000Z',
    },
    {
      ...base,
      id: 'CUST-BD-2',
      name: 'Dec 11 Late Night',
      registrationDate: '2026-12-11T18:29:00.000Z', // 11-12-2026 23:59 IST -> 2026-12-11
      businessDate: '2026-12-11',
      createdAt: '2026-12-11T18:29:00.000Z',
    },
    {
      ...base,
      id: 'CUST-BD-3',
      name: 'Dec 12 Morning',
      registrationDate: '2026-12-12T05:04:00.000Z', // 12-12-2026 10:34 IST -> 2026-12-12
      businessDate: '2026-12-12',
      createdAt: '2026-12-12T05:04:00.000Z',
    },
  ];

  // 2026-12-11T18:29:00.000Z is 11-12-2026 23:59 IST -> active business day is 2026-12-11
  assert.equal(
    computeCustomerDashboardStats(records, new Date('2026-12-11T18:29:00.000Z')).newTodayCount,
    2
  );
  // 2026-12-11T18:30:00.000Z is 12-12-2026 00:00 IST -> active business day rolls over to 2026-12-12
  assert.equal(
    computeCustomerDashboardStats(records, new Date('2026-12-11T18:30:00.000Z')).newTodayCount,
    1
  );
  // 2026-12-12T05:04:00.000Z is 12-12-2026 10:34 IST -> still 2026-12-12
  assert.equal(
    computeCustomerDashboardStats(records, new Date('2026-12-12T05:04:00.000Z')).newTodayCount,
    1
  );
});

test('Delete one customer removes customer and all their visits in one transaction without touching other stores', async () => {
  installFreshFakeIndexedDb();

  const c1 = await registerCustomerVisit({
    name: 'Rohan Shah',
    mobile: '9825100001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-09T07:00:00.000Z', // businessDate 2026-12-09
  });
  await registerCustomerVisit({
    name: 'Rohan Shah',
    mobile: '9825100001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-10T07:00:00.000Z', // businessDate 2026-12-10
  });
  const c2 = await registerCustomerVisit({
    name: 'Kavita Joshi',
    mobile: '9825100002',
    whatsappConsent: 'no',
    registrationDate: '2026-12-10T08:00:00.000Z',
  });

  const db = await openDB();
  // Seed unrelated stores to prove deletion never opens or modifies them
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [STORE_CUSTOMER_ACTIVITY, STORE_FOCUS_MASTERS, STORE_PURCHASE_RECORDS, STORE_AUDIT_SESSIONS, 'meta'],
      'readwrite'
    );
    tx.objectStore(STORE_CUSTOMER_ACTIVITY).put({
      id: 'ACT-KEEP-1',
      customerId: c1.customer.id,
      action: 'created',
      timestamp: '2026-12-09T07:00:00.000Z',
      summary: 'Seeded activity entry',
    });
    tx.objectStore(STORE_FOCUS_MASTERS).put({ id: 'FM-1', name: 'Master 1' });
    tx.objectStore(STORE_PURCHASE_RECORDS).put({ id: 'PR-1', vendor: 'Vendor 1' });
    tx.objectStore(STORE_AUDIT_SESSIONS).put({ id: 'AS-1', status: 'open' });
    tx.objectStore('meta').put('keep-me', 'sentinel_key');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const recordedReadwriteTxs: string[][] = [];
  const origTransaction = db.transaction.bind(db);
  (db as any).transaction = (storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: any) => {
    if (mode === 'readwrite') {
      const list = typeof storeNames === 'string' ? [storeNames] : Array.from(storeNames);
      recordedReadwriteTxs.push(list);
    }
    return origTransaction(storeNames as any, mode, options);
  };

  try {
    await deleteCustomerAuthorized(c1.customer.id, { authorized: true });
  } finally {
    (db as any).transaction = origTransaction;
  }

  assert.equal(recordedReadwriteTxs.length, 1);
  assert.deepEqual(recordedReadwriteTxs[0].slice().sort(), [STORE_CUSTOMERS, STORE_VISITS]);

  const remainingCustomers = await getAllCustomers();
  assert.deepEqual(remainingCustomers.map((c) => c.id), [c2.customer.id]);
  const remainingVisits = await getAllVisits();
  assert.equal(remainingVisits.length, 1);
  assert.equal(remainingVisits[0].customer_id, c2.customer.id);
  assert.equal((await getVisitsByMobile('9825100001')).length, 0);

  // Confirm unrelated stores are untouched
  const activityRows = await getCustomerActivityHistory(c1.customer.id);
  assert.ok(activityRows.some((a) => a.id === 'ACT-KEEP-1'));
  const sentinel = await new Promise<any>((resolve) => {
    const tx = db.transaction(
      [STORE_FOCUS_MASTERS, STORE_PURCHASE_RECORDS, STORE_AUDIT_SESSIONS, 'meta'],
      'readonly'
    );
    const results: Record<string, any> = {};
    tx.objectStore(STORE_FOCUS_MASTERS).get('FM-1').onsuccess = (e: any) => (results.fm = e.target.result);
    tx.objectStore(STORE_PURCHASE_RECORDS).get('PR-1').onsuccess = (e: any) => (results.pr = e.target.result);
    tx.objectStore(STORE_AUDIT_SESSIONS).get('AS-1').onsuccess = (e: any) => (results.as = e.target.result);
    tx.objectStore('meta').get('sentinel_key').onsuccess = (e: any) => (results.meta = e.target.result);
    tx.oncomplete = () => resolve(results);
  });
  assert.equal(sentinel.fm?.id, 'FM-1');
  assert.equal(sentinel.pr?.id, 'PR-1');
  assert.equal(sentinel.as?.id, 'AS-1');
  assert.equal(sentinel.meta, 'keep-me');

  closeCachedDBConnection();
});

test('Delete selected removes chosen customers and all their visits in one single transaction', async () => {
  installFreshFakeIndexedDb();

  const c1 = await registerCustomerVisit({
    name: 'Sel One',
    mobile: '9825200001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-09T07:00:00.000Z',
  });
  await registerCustomerVisit({
    name: 'Sel One',
    mobile: '9825200001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-10T07:00:00.000Z',
  });
  const c2 = await registerCustomerVisit({
    name: 'Sel Two',
    mobile: '9825200002',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-10T08:00:00.000Z',
  });
  const c3 = await registerCustomerVisit({
    name: 'Keep Three',
    mobile: '9825200003',
    whatsappConsent: 'no',
    registrationDate: '2026-12-10T09:00:00.000Z',
  });

  const db = await openDB();
  const recordedReadwriteTxs: string[][] = [];
  const origTransaction = db.transaction.bind(db);
  (db as any).transaction = (storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: any) => {
    if (mode === 'readwrite') {
      const list = typeof storeNames === 'string' ? [storeNames] : Array.from(storeNames);
      recordedReadwriteTxs.push(list);
    }
    return origTransaction(storeNames as any, mode, options);
  };

  let res;
  try {
    res = await deleteCustomersAuthorized([c1.customer.id, c2.customer.id, c1.customer.id], {
      authorized: true,
    });
  } finally {
    (db as any).transaction = origTransaction;
  }

  assert.equal(recordedReadwriteTxs.length, 1);
  assert.deepEqual(recordedReadwriteTxs[0].slice().sort(), [STORE_CUSTOMERS, STORE_VISITS]);
  assert.equal(res.deletedCustomers, 2);
  assert.equal(res.deletedVisits, 3);
  assert.deepEqual((await getAllCustomers()).map((c) => c.id), [c3.customer.id]);
  assert.deepEqual((await getAllVisits()).map((v) => v.customer_id), [c3.customer.id]);

  closeCachedDBConnection();
});

test('Delete all with active business-date filter deletes only matching customers and all their visits', async () => {
  installFreshFakeIndexedDb();

  // Only visited on 2026-12-10 -> deleted
  const dec10Only = await registerCustomerVisit({
    name: 'Day Ten Only',
    mobile: '9825300001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-10T07:00:00.000Z',
  });
  // Visited on both 2026-12-10 and 2026-12-11 -> matches 2026-12-10 filter, so customer and BOTH visits are removed
  await registerCustomerVisit({
    name: 'Both Days',
    mobile: '9825300002',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-10T08:00:00.000Z',
  });
  await registerCustomerVisit({
    name: 'Both Days',
    mobile: '9825300002',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-11T08:00:00.000Z',
  });
  // Only visited on 2026-12-11 -> must remain intact
  const dec11Only = await registerCustomerVisit({
    name: 'Day Eleven Only',
    mobile: '9825300003',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-11T09:00:00.000Z',
  });

  const customersById = new Map((await getAllCustomers()).map((c) => [c.id, c]));
  const allVisits = await getAllVisits();
  const filteredDec10 = allVisits.filter((v) => {
    const c = customersById.get(v.customer_id) || null;
    return matchesCustomerVisitFilter(v, c, c?.displayMobile || v.normalized_mobile, {
      showAllDates: false,
      selectedBusinessDate: '2026-12-10',
    });
  });
  const targetIds = getUniqueCustomerIdsFromVisits(filteredDec10);
  assert.equal(targetIds.length, 2);
  assert.ok(targetIds.includes(dec10Only.customer.id));

  assert.equal(
    canConfirmCustomerDelete({ mode: 'all', targetCount: targetIds.length, typedText: 'DELETE' }),
    true
  );
  const res = await deleteCustomersAuthorized(targetIds, { authorized: true });
  assert.equal(res.deletedCustomers, 2);
  assert.equal(res.deletedVisits, 3);

  assert.deepEqual((await getAllCustomers()).map((c) => c.id), [dec11Only.customer.id]);
  assert.equal((await getVisitsByBusinessDate('2026-12-10')).length, 0);
  assert.deepEqual((await getAllVisits()).map((v) => v.customer_id), [dec11Only.customer.id]);

  closeCachedDBConnection();
});

test('Cancelling delete or missing DELETE confirmation leaves customers and visits unchanged', async () => {
  installFreshFakeIndexedDb();

  const c1 = await registerCustomerVisit({
    name: 'Safe Customer',
    mobile: '9825400001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-11T07:00:00.000Z',
  });

  // Delete all requires exact uppercase DELETE
  assert.equal(canConfirmCustomerDelete({ mode: 'all', targetCount: 1, typedText: '' }), false);
  assert.equal(canConfirmCustomerDelete({ mode: 'all', targetCount: 1, typedText: 'delete' }), false);
  assert.equal(canConfirmCustomerDelete({ mode: 'all', targetCount: 1, typedText: 'DELET' }), false);
  assert.equal(canConfirmCustomerDelete({ mode: 'all', targetCount: 0, typedText: 'DELETE' }), false);
  assert.equal(canConfirmCustomerDelete({ mode: 'single', targetCount: 1, typedText: '' }), true);
  assert.equal(canConfirmCustomerDelete({ mode: 'selected', targetCount: 2, typedText: '' }), true);

  // Unauthorized / cancelled call rejects without mutating IndexedDB
  await assert.rejects(
    () => deleteCustomersAuthorized([c1.customer.id], { authorized: false }),
    /Explicit authorization/
  );
  assert.equal((await getAllCustomers()).length, 1);
  assert.equal((await getAllVisits()).length, 1);

  closeCachedDBConnection();
});

test('backfillBusinessDatesToMidnightISTDB moves noon-rule visits and customers to midnight IST dates without deleting or altering other fields and runs once', async () => {
  installFreshFakeIndexedDb();
  const db = await openDB();

  const seededCustomers = [
    {
      id: 'CUST-MN-1',
      name: 'Meera Desai',
      mobileRaw: '9826000001',
      normalizedMobile: '9826000001',
      displayMobile: '+91 98260 00001',
      status: 'active',
      registrationDate: '2026-12-12T05:04:00.000Z', // 12-12-2026 10:34 IST (old noon rule: 2026-12-11 -> 2026-12-12)
      businessDate: '2026-12-11',
      registrationSource: 'billing_counter',
      whatsappConsent: 'yes',
      consentDate: '2026-12-12T05:04:00.000Z',
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'following',
      whatsappGroupStatus: 'unknown',
      notes: 'Preserve me',
      createdAt: '2026-12-12T05:04:00.000Z',
      updatedAt: '2026-12-12T05:10:00.000Z',
    },
    {
      id: 'CUST-MN-2',
      name: 'Harish Patel',
      mobileRaw: '9826000002',
      normalizedMobile: '9826000002',
      displayMobile: '+91 98260 00002',
      status: 'active',
      registrationDate: '2026-12-11T06:20:00.000Z', // 11-12-2026 11:50 IST (old noon rule: 2026-12-10 -> 2026-12-11)
      businessDate: '2026-12-10',
      registrationSource: 'billing_counter',
      whatsappConsent: 'no',
      consentDate: null,
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      createdAt: '2026-12-11T06:20:00.000Z',
      updatedAt: '2026-12-11T06:20:00.000Z',
    },
    {
      id: 'CUST-MN-3',
      name: 'Already Correct',
      mobileRaw: '9826000003',
      normalizedMobile: '9826000003',
      displayMobile: '+91 98260 00003',
      status: 'active',
      registrationDate: '2026-12-11T06:40:00.000Z', // 11-12-2026 12:10 IST -> stays 2026-12-11
      businessDate: '2026-12-11',
      registrationSource: 'billing_counter',
      whatsappConsent: 'yes',
      consentDate: null,
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      createdAt: '2026-12-11T06:40:00.000Z',
      updatedAt: '2026-12-11T06:40:00.000Z',
    },
    {
      id: 'CUST-MN-NO-FIELD',
      name: 'No BusinessDate Field',
      mobileRaw: '9826000004',
      normalizedMobile: '9826000004',
      displayMobile: '+91 98260 00004',
      status: 'active',
      registrationDate: '2026-12-12T05:04:00.000Z',
      registrationSource: 'import',
      whatsappConsent: 'unknown',
      consentDate: null,
      consentSource: 'import',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      createdAt: '2026-12-12T05:04:00.000Z',
      updatedAt: '2026-12-12T05:04:00.000Z',
    },
  ];

  const seededVisits = [
    {
      visit_id: 'VISIT-MN-1',
      customer_id: 'CUST-MN-1',
      normalized_mobile: '9826000001',
      name: 'Meera Desai',
      registrationDate: '2026-12-12T05:04:00.000Z', // 12-12-2026 10:34 IST -> 2026-12-12
      businessDate: '2026-12-11',
      createdAt: '2026-12-12T05:04:01.000Z',
    },
    {
      visit_id: 'VISIT-MN-2A',
      customer_id: 'CUST-MN-2',
      normalized_mobile: '9826000002',
      name: 'Harish Patel',
      registrationDate: '2026-12-11T06:20:00.000Z', // 11-12-2026 11:50 IST -> 2026-12-11
      businessDate: '2026-12-10',
      createdAt: '2026-12-11T06:20:01.000Z',
    },
    {
      visit_id: 'VISIT-MN-2B',
      customer_id: 'CUST-MN-2',
      normalized_mobile: '9826000002',
      name: 'Harish P',
      registrationDate: '2026-12-11T08:30:00.000Z', // 11-12-2026 14:00 IST -> stays 2026-12-11 (must NOT be deleted)
      businessDate: '2026-12-11',
      createdAt: '2026-12-11T08:30:01.000Z',
    },
    {
      visit_id: 'VISIT-MN-3',
      customer_id: 'CUST-MN-3',
      normalized_mobile: '9826000003',
      name: 'Already Correct',
      registrationDate: '2026-12-11T18:30:00.000Z', // 12-12-2026 00:00 IST (old noon rule: 2026-12-11 -> 2026-12-12)
      businessDate: '2026-12-11',
      createdAt: '2026-12-11T18:30:01.000Z',
    },
    {
      visit_id: 'VISIT-MN-4',
      customer_id: 'CUST-MN-3',
      normalized_mobile: '9826000003',
      name: 'Already Correct',
      registrationDate: '2026-12-10T05:30:00.000Z', // 10-12-2026 11:00 IST (old noon rule: 2026-12-09 -> 2026-12-10)
      businessDate: '2026-12-09',
      createdAt: '2026-12-10T05:30:01.000Z',
    },
  ];

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_CUSTOMERS, STORE_VISITS, 'meta'], 'readwrite');
    // Simulate an existing v19 install that already finished the earlier v2 correction & v19 migration
    tx.objectStore('meta').put(true, 'customer_business_date_v2_corrected');
    tx.objectStore('meta').put(true, VISITS_V19_MIGRATED_META_KEY);
    for (const c of seededCustomers) tx.objectStore(STORE_CUSTOMERS).put(c);
    for (const v of seededVisits) tx.objectStore(STORE_VISITS).put(v);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const firstRun = await backfillBusinessDatesToMidnightISTDB();
  assert.equal(firstRun.alreadyCompleted, false);
  assert.equal(firstRun.visitsUpdated, 4);
  assert.equal(firstRun.customersUpdated, 2);
  assert.equal(firstRun.totalUpdated, 6);

  // Meta key committed atomically
  const metaVal = await new Promise<any>((resolve) => {
    const tx = db.transaction('meta', 'readonly');
    const req = tx.objectStore('meta').get(BUSINESS_DATE_MIDNIGHT_V1_META_KEY);
    req.onsuccess = () => resolve(req.result);
  });
  assert.equal(metaVal, true);

  // All 5 visits kept verbatim except businessDate
  const visitsMap = new Map((await getAllVisits()).map((v) => [v.visit_id, v]));
  assert.equal(visitsMap.size, 5);
  assert.deepEqual(visitsMap.get('VISIT-MN-1'), { ...seededVisits[0], businessDate: '2026-12-12' });
  assert.deepEqual(visitsMap.get('VISIT-MN-2A'), { ...seededVisits[1], businessDate: '2026-12-11' });
  assert.deepEqual(visitsMap.get('VISIT-MN-2B'), { ...seededVisits[2], businessDate: '2026-12-11' });
  assert.deepEqual(visitsMap.get('VISIT-MN-3'), { ...seededVisits[3], businessDate: '2026-12-12' });
  assert.deepEqual(visitsMap.get('VISIT-MN-4'), { ...seededVisits[4], businessDate: '2026-12-10' });

  // All 4 customers kept verbatim except businessDate (row lacking businessDate stays untouched)
  const customersMap = new Map((await getAllCustomers()).map((c) => [c.id, c]));
  assert.equal(customersMap.size, 4);
  assert.deepEqual(customersMap.get('CUST-MN-1'), { ...seededCustomers[0], businessDate: '2026-12-12' });
  assert.deepEqual(customersMap.get('CUST-MN-2'), { ...seededCustomers[1], businessDate: '2026-12-11' });
  assert.deepEqual(customersMap.get('CUST-MN-3'), { ...seededCustomers[2], businessDate: '2026-12-11' });
  assert.deepEqual(customersMap.get('CUST-MN-NO-FIELD'), seededCustomers[3]);

  // Second run is a complete no-op even if a row has a custom businessDate afterwards
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_VISITS, 'readwrite');
    tx.objectStore(STORE_VISITS).put({ ...seededVisits[0], businessDate: '2026-12-25' });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const secondRun = await backfillBusinessDatesToMidnightISTDB();
  assert.equal(secondRun.alreadyCompleted, true);
  assert.equal(secondRun.visitsUpdated, 0);
  assert.equal(secondRun.customersUpdated, 0);
  assert.equal(secondRun.totalUpdated, 0);
  const afterSecond = (await getAllVisits()).find((v) => v.visit_id === 'VISIT-MN-1')!;
  assert.equal(afterSecond.businessDate, '2026-12-25');

  closeCachedDBConnection();
});

test('Same-day deduplication works smoothly across the transition from the old noon rule to midnight IST', async () => {
  installFreshFakeIndexedDb();

  // Customer visited on 11-12-2026 14:00 IST (under the old noon rule, returning on 12-12-2026 morning was blocked).
  const day1 = await registerCustomerVisit({
    name: 'Priya Nair',
    mobile: '9826100001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-11T08:30:00.000Z', // 11-12-2026 14:00 IST -> 2026-12-11
  });
  assert.equal(day1.visit.businessDate, '2026-12-11');

  // Returning on 12-12-2026 10:34 IST is now a new business day (2026-12-12) and succeeds
  const day2Morning = await registerCustomerVisit({
    name: 'Priya Nair',
    mobile: '9826100001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-12T05:04:00.000Z', // 12-12-2026 10:34 IST -> 2026-12-12
  });
  assert.equal(day2Morning.status, 'added_visit');
  assert.equal(day2Morning.visit.businessDate, '2026-12-12');

  // Returning again on 12-12-2026 15:00 IST is deduplicated as "already registered today"
  const day2Afternoon = await registerCustomerVisit({
    name: 'Priya Nair',
    mobile: '9826100001',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-12T09:30:00.000Z', // 12-12-2026 15:00 IST -> 2026-12-12
  });
  assert.equal(day2Afternoon.status, 'already_registered_today');
  assert.equal((await getVisitsByMobile('9826100001')).length, 2);

  // Even before backfill completes, a stale morning visit tagged with yesterday's businessDate is still deduplicated today
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_CUSTOMERS, STORE_VISITS], 'readwrite');
    tx.objectStore(STORE_CUSTOMERS).put({
      id: 'CUST-STALE-1',
      name: 'Nitin Verma',
      mobileRaw: '9826100002',
      normalizedMobile: '9826100002',
      displayMobile: '+91 98261 00002',
      status: 'active',
      registrationDate: '2026-12-12T04:30:00.000Z', // 12-12-2026 10:00 IST
      businessDate: '2026-12-11', // stale legacy noon-rule value
      registrationSource: 'billing_counter',
      whatsappConsent: 'yes',
      consentDate: null,
      consentSource: 'billing_counter',
      whatsappChannelStatus: 'unknown',
      whatsappGroupStatus: 'unknown',
      createdAt: '2026-12-12T04:30:00.000Z',
      updatedAt: '2026-12-12T04:30:00.000Z',
    });
    tx.objectStore(STORE_VISITS).put({
      visit_id: 'VISIT-STALE-1',
      customer_id: 'CUST-STALE-1',
      normalized_mobile: '9826100002',
      name: 'Nitin Verma',
      registrationDate: '2026-12-12T04:30:00.000Z', // 12-12-2026 10:00 IST
      businessDate: '2026-12-11', // stale legacy noon-rule value
      createdAt: '2026-12-12T04:30:00.000Z',
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const staleRepeat = await registerCustomerVisit({
    name: 'Nitin Verma',
    mobile: '9826100002',
    whatsappConsent: 'yes',
    registrationDate: '2026-12-12T05:04:00.000Z', // 12-12-2026 10:34 IST
  });
  assert.equal(staleRepeat.status, 'already_registered_today');
  assert.equal((await getVisitsByMobile('9826100002')).length, 1);

  closeCachedDBConnection();
});



