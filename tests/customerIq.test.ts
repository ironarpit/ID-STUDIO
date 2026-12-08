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
  closeCachedDBConnection,
  openDB,
} from '../src/utils/indexedDB';
import {
  DuplicateCustomerError,
  computeCustomerDashboardStats,
  deleteCustomerAuthorized,
  findCustomerByMobile,
  getAllCustomers,
  getCustomerActivityHistory,
  normalizeCustomerMobile,
  registerCustomer,
  updateCustomerAuthorized,
} from '../src/utils/customerStorage';
import {
  buildCustomerExportCsv,
  buildCustomerExportJson,
  executeCustomerImport,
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

test('IndexedDB upgrades non-destructively from v16 to v17 preserving all existing stores and records', async () => {
  const factory = installFreshFakeIndexedDb();
  await seedVersion16Database(factory);

  assert.equal(DB_NAME, 'BSMIQOfflineOnlyDB_v1');
  assert.equal(DB_VERSION, 18);

  const db = await openDB();
  assert.equal(db.version, 18);
  assert.ok(db.objectStoreNames.contains('products'));
  assert.ok(db.objectStoreNames.contains(STORE_FOCUS_MASTERS));
  assert.ok(db.objectStoreNames.contains(STORE_AUDIT_SESSIONS));
  assert.ok(db.objectStoreNames.contains(STORE_PURCHASE_RECORDS));
  assert.ok(db.objectStoreNames.contains(STORE_CUSTOMERS));
  assert.ok(db.objectStoreNames.contains(STORE_CUSTOMER_ACTIVITY));

  const tx = db.transaction(
    ['products', STORE_FOCUS_MASTERS, STORE_AUDIT_SESSIONS, STORE_PURCHASE_RECORDS, STORE_CUSTOMERS],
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

  // Duplicate attempt using different format must fail without overwriting
  await assert.rejects(
    () =>
      registerCustomer({
        name: 'Another Person',
        mobile: '919822011223',
        whatsappConsent: 'no',
      }),
    (err: unknown) => {
      assert.ok(err instanceof DuplicateCustomerError);
      assert.equal(err.existingCustomer.id, created.id);
      return true;
    }
  );

  // Concurrent race attempts with normalized duplicates
  const raceResults = await Promise.allSettled([
    registerCustomer({ name: 'Race User 1', mobile: '98220 11223', whatsappConsent: 'no' }),
    registerCustomer({ name: 'Race User 2', mobile: '0919822011223', whatsappConsent: 'yes' }),
  ]);
  assert.equal(raceResults[0].status, 'rejected');
  assert.equal(raceResults[1].status, 'rejected');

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

  const jsonExport = buildCustomerExportJson([c1, c2]);
  const csvExport = buildCustomerExportCsv([c1, c2]);

  // Device 2 (JSON import into clean DB)
  installFreshFakeIndexedDb();
  const parsedJson = parseCustomerImportContent(jsonExport, 'export.json');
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
