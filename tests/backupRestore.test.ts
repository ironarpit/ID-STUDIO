import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import JSZip from 'jszip';

import {
  DB_NAME,
  DB_VERSION,
  ensureObjectStoresAndIndexes,
} from '../src/utils/indexedDB';
import {
  BACKUP_APP_ID,
  BACKUP_FORMAT_ID,
  assertValidIdbKey,
  buildBackupArchive,
  collectAppLocalStorage,
  deserializeTypedValue,
  isAllowedAppLocalStorageKey,
  parseAndValidateBackupArchive,
  serializeTypedValue,
  serializeTypedValueAsync,
} from '../src/utils/backupSerializer';
import {
  RecoverySnapshotAdapter,
  RESTORE_RECOVERY_MARKER_KEY,
  exportAllDataBackup,
  getPendingRestoreRecovery,
  inspectBackupArchive,
  recoverFromPendingSnapshot,
  restoreValidatedBackup,
  saveZipAcrossPlatforms,
} from '../src/utils/backupRestore';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function createMemoryRecoveryStore(): RecoverySnapshotAdapter & {
  getBytes: () => Uint8Array | null;
} {
  let stored: Uint8Array | null = null;
  return {
    async saveSnapshot(zipBytes: Uint8Array) {
      stored = new Uint8Array(zipBytes);
      return true;
    },
    async loadSnapshot() {
      return stored ? new Uint8Array(stored) : null;
    },
    async clearSnapshot() {
      stored = null;
    },
    getBytes() {
      return stored;
    },
  };
}

async function openTestDB(
  idb: IDBFactory,
  version: number = DB_VERSION,
  extraUpgrade?: (db: IDBDatabase, tx: IDBTransaction | null) => void
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      ensureObjectStoresAndIndexes(db, req.transaction);
      if (extraUpgrade) {
        extraUpgrade(db, req.transaction);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putRecord(
  db: IDBDatabase,
  storeName: string,
  value: unknown,
  key?: IDBValidKey
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (store.keyPath === null) {
      store.put(value, key);
    } else {
      store.put(value);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

async function getAllEntries(
  db: IDBDatabase,
  storeName: string
): Promise<Array<{ key: unknown; value: unknown }>> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const list: Array<{ key: unknown; value: unknown }> = [];
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(list);
        return;
      }
      list.push({ key: cursor.key, value: cursor.value });
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

test('typed value codec preserves Dates, TypedArrays, DataView, ArrayBuffer, Blob, File, Error, Set, Map, BigInt, RegExp, undefined, and special numbers', async () => {
  const sampleBytes = new Uint8Array([1, 2, 3, 250, 255]);
  const sampleInt16 = new Int16Array([-32000, 0, 12345]);
  const sampleFloat32 = new Float32Array([1.5, -2.25]);
  const sampleView = new DataView(new Uint8Array([10, 20, 30, 40]).buffer);
  const sampleBuf = new Uint8Array([9, 8, 7]).buffer;
  const sampleBlob = new Blob(['receipt-binary-data'], { type: 'text/plain' });
  const sampleFile = new File(['invoice-csv-row'], 'invoice.csv', {
    type: 'text/csv',
    lastModified: 1700000000000,
  });

  const input = {
    createdAt: new Date('2026-04-12T10:20:30.400Z'),
    pattern: /ean-\d+/gi,
    big: BigInt('98765432109876543210'),
    bytes: sampleBytes,
    int16: sampleInt16,
    float32: sampleFloat32,
    view: sampleView,
    buf: sampleBuf,
    blob: sampleBlob,
    file: sampleFile,
    err: new TypeError('sample typed error'),
    tags: new Set(['core', 'high_margin']),
    counts: new Map<string, number>([
      ['store_1', 42],
      ['store_2', 7],
    ]),
    undefProp: undefined,
    nanVal: Number.NaN,
    infVal: Number.POSITIVE_INFINITY,
    negInfVal: Number.NEGATIVE_INFINITY,
    literalMarkerObj: { __idStudioType: 'UserLiteral', note: 'keep me literal' },
  };

  const encoded = await serializeTypedValueAsync(input);
  const jsonRoundTrip = JSON.parse(JSON.stringify(encoded));
  const decoded = deserializeTypedValue(jsonRoundTrip) as typeof input;

  assert.ok(decoded.createdAt instanceof Date);
  assert.equal(decoded.createdAt.toISOString(), '2026-04-12T10:20:30.400Z');
  assert.ok(decoded.pattern instanceof RegExp);
  assert.equal(decoded.pattern.source, 'ean-\\d+');
  assert.equal(decoded.pattern.flags, 'gi');
  assert.equal(decoded.big, BigInt('98765432109876543210'));
  assert.ok(decoded.bytes instanceof Uint8Array);
  assert.deepEqual(Array.from(decoded.bytes), [1, 2, 3, 250, 255]);
  assert.ok(decoded.int16 instanceof Int16Array);
  assert.deepEqual(Array.from(decoded.int16), [-32000, 0, 12345]);
  assert.ok(decoded.float32 instanceof Float32Array);
  assert.deepEqual(Array.from(decoded.float32), [1.5, -2.25]);
  assert.ok(decoded.view instanceof DataView);
  assert.equal(decoded.view.getUint8(0), 10);
  assert.equal(decoded.view.getUint8(3), 40);
  assert.ok(decoded.buf instanceof ArrayBuffer);
  assert.deepEqual(Array.from(new Uint8Array(decoded.buf)), [9, 8, 7]);
  assert.ok(decoded.blob instanceof Blob);
  assert.equal(await decoded.blob.text(), 'receipt-binary-data');
  assert.equal(decoded.blob.type, 'text/plain');
  assert.ok(decoded.file instanceof File);
  assert.equal(decoded.file.name, 'invoice.csv');
  assert.equal(decoded.file.type, 'text/csv');
  assert.equal(decoded.file.lastModified, 1700000000000);
  assert.equal(await decoded.file.text(), 'invoice-csv-row');
  assert.ok(decoded.err instanceof TypeError);
  assert.equal(decoded.err.message, 'sample typed error');
  assert.ok(decoded.tags instanceof Set);
  assert.deepEqual(Array.from(decoded.tags), ['core', 'high_margin']);
  assert.ok(decoded.counts instanceof Map);
  assert.equal(decoded.counts.get('store_1'), 42);
  assert.equal('undefProp' in decoded, true);
  assert.equal(decoded.undefProp, undefined);
  assert.ok(Number.isNaN(decoded.nanVal));
  assert.equal(decoded.infVal, Number.POSITIVE_INFINITY);
  assert.equal(decoded.negInfVal, Number.NEGATIVE_INFINITY);
  assert.deepEqual(decoded.literalMarkerObj, {
    __idStudioType: 'UserLiteral',
    note: 'keep me literal',
  });
});

test('serializer rejects unsupported custom class instances, host objects, functions, symbols, and invalid IDB keys instead of returning {}', async () => {
  class CustomWidget {
    value = 123;
  }

  assert.throws(() => serializeTypedValue(new CustomWidget()), /Unsupported non-plain object/i);
  assert.throws(() => serializeTypedValue(new WeakMap()), /Unsupported non-plain object/i);
  assert.throws(() => serializeTypedValue(Promise.resolve(1)), /Unsupported non-plain object/i);
  assert.throws(() => serializeTypedValue(() => 1), /Unsupported non-serializable value type/i);
  assert.throws(() => serializeTypedValue(Symbol('s')), /Unsupported non-serializable value type/i);
  assert.throws(() => serializeTypedValue(new Blob(['hi'])), /Asynchronous serialization required/i);

  await assert.rejects(
    () => serializeTypedValueAsync({ nested: new CustomWidget() }),
    /Unsupported non-plain object/i
  );

  // Invalid IDB keys must throw explicitly
  assert.throws(() => assertValidIdbKey(Number.NaN), /NaN/i);
  assert.throws(() => assertValidIdbKey(new Date('invalid')), /Invalid Date/i);
  assert.throws(() => assertValidIdbKey({ foo: 'bar' }), /unsupported IndexedDB key type/i);
  assert.doesNotThrow(() => assertValidIdbKey(['store_1', 42, new Date('2026-01-01T00:00:00Z')]));
});

test('localStorage allowlist captures app preferences and excludes tokens/passwords/secrets', () => {
  assert.equal(isAllowedAppLocalStorageKey('stockscan_theme'), true);
  assert.equal(isAllowedAppLocalStorageKey('bsm_table_visible_columns_v3'), true);
  assert.equal(isAllowedAppLocalStorageKey('floor_audit_active_checker'), true);
  assert.equal(isAllowedAppLocalStorageKey('retail_report_presets'), true);
  assert.equal(isAllowedAppLocalStorageKey('quick_count_mode_store_1'), true);
  assert.equal(isAllowedAppLocalStorageKey('stockscan_auth_token'), false);
  assert.equal(isAllowedAppLocalStorageKey('firebase_api_key'), false);
  assert.equal(isAllowedAppLocalStorageKey('admin_password'), false);
  assert.equal(isAllowedAppLocalStorageKey('idstudio_last_backup_meta'), false);
  assert.equal(isAllowedAppLocalStorageKey(RESTORE_RECOVERY_MARKER_KEY), false);

  const storage = createMemoryStorage({
    stockscan_theme: 'dark',
    stockscan_selected_store: 'store_1',
    bsm_stock_variations_v1: '{"SKU1":{"adjustment":-2}}',
    floor_audit_active_checker: 'Arpit',
    auth_token: 'secret-jwt-should-never-export',
    user_password: 'supersecretpassword',
    idstudio_last_backup_meta: '{"filename":"old.zip"}',
  });

  const collected = collectAppLocalStorage(storage);
  assert.deepEqual(Object.keys(collected).sort(), [
    'bsm_stock_variations_v1',
    'floor_audit_active_checker',
    'stockscan_selected_store',
    'stockscan_theme',
  ]);
  assert.equal(collected.auth_token, undefined);
  assert.equal(collected.user_password, undefined);
});

test('backs up and restores all 19 existing object stores (including out-of-line keys, Blobs, & empty stores) plus localStorage', async () => {
  const sourceIdb = new IDBFactory();
  const sourceDb = await openTestDB(sourceIdb, DB_VERSION);

  assert.equal(sourceDb.objectStoreNames.length, 19);

  await putRecord(sourceDb, 'products', { id: 'p1', barcode: '8901234567890', name: 'Basmati Rice 5KG', stock: 18 });
  await putRecord(sourceDb, 'meta', { fileName: 'REG-STAT.xlsx', uploadedAt: '2026-04-10T09:00:00Z' }, 'store_1');
  await putRecord(sourceDb, 'history', { id: 'h1', barcode: '8901234567890', found: true });
  await putRecord(sourceDb, 'audit_sessions', { id: 'aud1', title: 'Morning Floor Audit', createdAt: new Date('2026-04-11T08:00:00Z') });
  await putRecord(sourceDb, 'audit_results', { id: 'res1', sessionId: 'aud1', scannedQty: 5, photoBlob: new Blob(['img'], { type: 'image/png' }) });
  await putRecord(sourceDb, 'focus_masters', { id: 'fm1', type: 'core', items: [{ code: 'C1' }] });
  await putRecord(sourceDb, 'focus_checks', { id: 'fc1', masterId: 'fm1', status: 'matched' });
  await putRecord(sourceDb, 'barcode_master', { filename: 'BM.xlsx', totalMappings: 1 }, 'active_barcode_master_meta');
  await putRecord(sourceDb, 'barcode_mappings', { id: 'bm1', code: 'C100', ean: '8901112223334' });
  await putRecord(sourceDb, 'near_expiry_items', { id: 'nei1', batchId: 'b1', bansalCode: 'B1', barcode: '89099', status: 'pending' });
  await putRecord(sourceDb, 'barcode_overrides', { scannedBarcode: '8901112223334', bansalCode: 'C100' });
  await putRecord(sourceDb, 'stock_variations', { id: 'store_1_C100', adjustment: -3 });
  await putRecord(
    sourceDb,
    'purchase_responsibility_master',
    { fileName: 'Purchase_Master.xlsx', uniqueProductCodesCount: 1 },
    'active_purchase_master'
  );
  await putRecord(sourceDb, 'purchase_responsibility_records', { id: 'pr1', code: 'C100', purchaserName: 'Rahul', phone: '9876543210' });

  const sourceStorage = createMemoryStorage({
    stockscan_theme: 'dark',
    stockscan_selected_store: 'store_1',
    retail_report_presets: '[{"id":"p1"}]',
    secret_token: 'do-not-export',
  });

  const exportRes = await exportAllDataBackup({
    db: sourceDb,
    storage: sourceStorage,
    skipFileSave: true,
  });

  assert.equal(exportRes.saved, true);
  assert.equal(exportRes.manifest.stores.length, 19);
  assert.equal(exportRes.manifest.totalRecords, 15);
  assert.equal(exportRes.manifest.localStorageCount, 3);
  sourceDb.close();

  const targetIdb = new IDBFactory();
  const targetDb = await openTestDB(targetIdb, DB_VERSION);
  const targetStorage = createMemoryStorage({
    stockscan_theme: 'light',
    unrelated_external_key: 'keep-me-intact',
  });
  const recoveryStore = createMemoryRecoveryStore();

  const validated = await inspectBackupArchive(exportRes.zipBytes);
  const restoreRes = await restoreValidatedBackup(validated, {
    db: targetDb,
    storage: targetStorage,
    recoveryStore,
  });

  assert.equal(restoreRes.verified, true);
  assert.equal(restoreRes.indexedDbVerified, true);
  assert.equal(restoreRes.localStorageVerified, true);
  assert.equal(restoreRes.restoredStoresCount, 19);
  assert.equal(restoreRes.totalRestoredRecords, 15);
  assert.equal(restoreRes.restoredLocalStorageCount, 3);
  assert.equal(recoveryStore.getBytes(), null); // cleaned up after verified completion
  assert.equal(targetStorage.getItem(RESTORE_RECOVERY_MARKER_KEY), null);

  const restoredResults = await getAllEntries(targetDb, 'audit_results');
  assert.ok((restoredResults[0].value as any).photoBlob instanceof Blob);
  assert.equal(await ((restoredResults[0].value as any).photoBlob as Blob).text(), 'img');

  const restoredMeta = await getAllEntries(targetDb, 'meta');
  assert.deepEqual(restoredMeta, [
    { key: 'customer_visits_v19_migrated', value: true },
    { key: 'store_1', value: { fileName: 'REG-STAT.xlsx', uploadedAt: '2026-04-10T09:00:00Z' } },
  ]);

  assert.equal(targetStorage.getItem('stockscan_theme'), 'dark');
  assert.equal(targetStorage.getItem('unrelated_external_key'), 'keep-me-intact');

  targetDb.close();
});

test('store protection rejects backups missing local stores by default and NEVER silently erases missing stores', async () => {
  const backup = await buildBackupArchive({
    stores: [
      {
        name: 'products',
        keyPath: 'id',
        autoIncrement: false,
        entries: [{ key: 'new_p', value: { id: 'new_p', name: 'New SKU' } }],
      },
    ],
    localStorageEntries: { stockscan_theme: 'dark' },
    dbName: DB_NAME,
    dbVersion: DB_VERSION,
    sourcePlatform: 'electron',
  });

  const liveIdb = new IDBFactory();
  const liveDb = await openTestDB(liveIdb, DB_VERSION);
  await putRecord(liveDb, 'products', { id: 'old_p', name: 'Old SKU' });
  await putRecord(liveDb, 'near_expiry_batches', { id: 'batch_keep', title: 'Protected Batch' });
  const liveStorage = createMemoryStorage({ stockscan_theme: 'light' });
  const recoveryStore = createMemoryRecoveryStore();

  const validated = await inspectBackupArchive(backup.zipBytes);

  // Default strict mode rejects because 14 stores are missing from backup
  await assert.rejects(
    () =>
      restoreValidatedBackup(validated, {
        db: liveDb,
        storage: liveStorage,
        recoveryStore,
      }),
    /missing local database store\(s\)/i
  );

  // Protected stores untouched!
  const stillThereProducts = await getAllEntries(liveDb, 'products');
  const stillThereBatches = await getAllEntries(liveDb, 'near_expiry_batches');
  assert.equal(stillThereProducts.length, 1);
  assert.equal(stillThereBatches.length, 1);
  assert.equal((stillThereBatches[0].value as any).id, 'batch_keep');

  // With explicit 'preserve_missing', only 'products' is replaced; 'near_expiry_batches' is NEVER cleared!
  const res = await restoreValidatedBackup(validated, {
    db: liveDb,
    storage: liveStorage,
    recoveryStore,
    missingStoreStrategy: 'preserve_missing',
  });
  assert.equal(res.preservedMissingStoresCount, 18);
  const afterProducts = await getAllEntries(liveDb, 'products');
  const afterBatches = await getAllEntries(liveDb, 'near_expiry_batches');
  assert.equal((afterProducts[0].value as any).id, 'new_p');
  assert.equal(afterBatches.length, 1);
  assert.equal((afterBatches[0].value as any).id, 'batch_keep');

  liveDb.close();
});

test('partial failure recovery: if localStorage fails after IndexedDB commit, compensating rollback restores BOTH IndexedDB and localStorage', async () => {
  const sourceIdb = new IDBFactory();
  const sourceDb = await openTestDB(sourceIdb, DB_VERSION);
  await putRecord(sourceDb, 'products', { id: 'new_1', name: 'New Backup SKU', stock: 7 });
  const newBackup = await exportAllDataBackup({
    db: sourceDb,
    storage: createMemoryStorage({ stockscan_theme: 'dark', stockscan_selected_store: 'store_2' }),
    skipFileSave: true,
  });
  sourceDb.close();

  const liveIdb = new IDBFactory();
  const liveDb = await openTestDB(liveIdb, DB_VERSION);
  await putRecord(liveDb, 'products', { id: 'orig_1', name: 'Original Safe SKU 1', stock: 50 });
  await putRecord(liveDb, 'meta', { fileName: 'SAFE.xlsx' }, 'store_1');
  const liveStorage = createMemoryStorage({
    stockscan_theme: 'light',
    floor_audit_active_checker: 'OriginalUser',
  });
  const recoveryStore = createMemoryRecoveryStore();

  const validated = await inspectBackupArchive(newBackup.zipBytes);

  await assert.rejects(
    () =>
      restoreValidatedBackup(validated, {
        db: liveDb,
        storage: liveStorage,
        recoveryStore,
        beforeLocalStorageCommitHook: () => {
          const err = new Error('QuotaExceededError: localStorage full');
          err.name = 'QuotaExceededError';
          throw err;
        },
      }),
    /Compensating rollback restored both IndexedDB and app preferences/i
  );

  // Verify BOTH IndexedDB and localStorage match original pre-restore state cleanly!
  const afterProducts = await getAllEntries(liveDb, 'products');
  assert.equal(afterProducts.length, 1);
  assert.equal((afterProducts[0].value as any).name, 'Original Safe SKU 1');
  const afterMeta = await getAllEntries(liveDb, 'meta');
  assert.deepEqual(afterMeta, [
    { key: 'customer_visits_v19_migrated', value: true },
    { key: 'store_1', value: { fileName: 'SAFE.xlsx' } },
  ]);
  assert.equal(liveStorage.getItem('stockscan_theme'), 'light');
  assert.equal(liveStorage.getItem('floor_audit_active_checker'), 'OriginalUser');
  assert.equal(liveStorage.getItem('stockscan_selected_store'), null);

  liveDb.close();
});

test('crash/interruption recovery: detects durable recovery marker and restores pre-restore snapshot cleanly', async () => {
  const idb = new IDBFactory();
  const db = await openTestDB(idb, DB_VERSION);
  await putRecord(db, 'products', { id: 'good_1', name: 'Pre-Crash Product', stock: 12 });
  const preStorage = createMemoryStorage({ stockscan_theme: 'dark' });
  const recoveryStore = createMemoryRecoveryStore();

  // Save verified pre-restore snapshot into recoveryStore
  const preBackup = await exportAllDataBackup({
    db,
    storage: preStorage,
    skipFileSave: true,
  });
  await recoveryStore.saveSnapshot(preBackup.zipBytes);

  // Simulate an app crash that overwrote IDB with partial data and left recovery marker active
  await putRecord(db, 'products', { id: 'corrupt_1', name: 'Partial Mid-Crash Row', stock: 0 });
  preStorage.setItem('stockscan_theme', 'light');
  preStorage.setItem(
    RESTORE_RECOVERY_MARKER_KEY,
    JSON.stringify({
      status: 'in_progress',
      phase: 'writing_local_storage',
      startedAt: new Date().toISOString(),
      targetBackupCreatedAt: new Date().toISOString(),
      preRestoreTotalRecords: 2,
      preRestoreStoreCount: 19,
      durableSnapshotSaved: true,
    })
  );

  const pending = await getPendingRestoreRecovery({
    storage: preStorage,
    recoveryStore,
  });
  assert.ok(pending);
  assert.equal(pending.snapshotValid, true);
  assert.equal(pending.snapshotManifest?.totalRecords, 2);

  const recovered = await recoverFromPendingSnapshot({
    db,
    storage: preStorage,
    recoveryStore,
  });
  assert.equal(recovered.restoredRecords, 2);

  const restoredProds = await getAllEntries(db, 'products');
  assert.equal(restoredProds.length, 1);
  assert.equal((restoredProds[0].value as any).id, 'good_1');
  assert.equal(preStorage.getItem('stockscan_theme'), 'dark');
  assert.equal(preStorage.getItem(RESTORE_RECOVERY_MARKER_KEY), null);

  db.close();
});

test('backup delivery distinguishes verified disk writes from unconfirmed downloads and user cancellations', async () => {
  const sampleBytes = new TextEncoder().encode('sample-zip-payload-bytes');

  // 1. Browser <a download> fallback -> must report unconfirmed_handoff, NEVER verifiedSaved!
  let clicked = false;
  const mockDoc = {
    createElement: () => ({
      href: '',
      download: '',
      style: { display: '' },
      click: () => {
        clicked = true;
      },
    }),
    body: {
      appendChild: () => {},
      removeChild: () => {},
    },
  } as unknown as Document;

  const fallbackRes = await saveZipAcrossPlatforms(sampleBytes, 'ID_STUDIO_TEST.zip', {
    isAndroid: false,
    saveFilePicker: undefined,
    documentObj: mockDoc,
  });
  assert.equal(clicked, true);
  assert.equal(fallbackRes.saveStatus, 'unconfirmed_handoff');
  assert.equal(fallbackRes.verifiedSaved, false);
  assert.equal(fallbackRes.handoffInitiated, true);

  // 2. User cancels showSaveFilePicker -> cancelled, must NOT fall through
  const cancelledPicker = async () => {
    const err = new Error('The user aborted a request.');
    err.name = 'AbortError';
    throw err;
  };
  const cancelRes = await saveZipAcrossPlatforms(sampleBytes, 'ID_STUDIO_TEST.zip', {
    isAndroid: false,
    saveFilePicker: cancelledPicker,
    documentObj: mockDoc,
  });
  assert.equal(cancelRes.saveStatus, 'cancelled');
  assert.equal(cancelRes.verifiedSaved, false);
  assert.equal(cancelRes.cancelled, true);

  // 3. Verified showSaveFilePicker writing matching byte size -> verified_saved
  const verifiedPicker = async () => ({
    createWritable: async () => ({
      write: async () => {},
      close: async () => {},
    }),
    getFile: async () => ({ size: sampleBytes.byteLength }),
  });
  const okRes = await saveZipAcrossPlatforms(sampleBytes, 'ID_STUDIO_TEST.zip', {
    isAndroid: false,
    saveFilePicker: verifiedPicker,
    documentObj: mockDoc,
  });
  assert.equal(okRes.saveStatus, 'verified_saved');
  assert.equal(okRes.verifiedSaved, true);

  // 4. Incomplete file size on disk -> throws verification error
  const truncatedPicker = async () => ({
    createWritable: async () => ({
      write: async () => {},
      close: async () => {},
    }),
    getFile: async () => ({ size: 4 }),
  });
  await assert.rejects(
    () =>
      saveZipAcrossPlatforms(sampleBytes, 'ID_STUDIO_TEST.zip', {
        isAndroid: false,
        saveFilePicker: truncatedPicker,
        documentObj: mockDoc,
      }),
    /Disk save verification failed/i
  );
});

test('dynamically discovers and restores a 16th future object store without hardcoded store lists', async () => {
  const idb = new IDBFactory();
  const futureUpgrade = (db: IDBDatabase) => {
    if (!db.objectStoreNames.contains('future_ai_tags_v17')) {
      db.createObjectStore('future_ai_tags_v17');
    }
  };
  const db1 = await openTestDB(idb, DB_VERSION + 1, futureUpgrade);
  await putRecord(db1, 'future_ai_tags_v17', { tag: 'Seasonal Promo', confidence: 0.96 }, 'tag_key_1');

  const exportRes = await exportAllDataBackup({
    db: db1,
    storage: createMemoryStorage(),
    skipFileSave: true,
  });
  db1.close();

  assert.equal(exportRes.manifest.stores.length, 20);

  const idb2 = new IDBFactory();
  const db2 = await openTestDB(idb2, DB_VERSION + 1, futureUpgrade);
  const validated = await inspectBackupArchive(exportRes.zipBytes, DB_VERSION + 1);
  await restoreValidatedBackup(validated, {
    db: db2,
    storage: createMemoryStorage(),
    recoveryStore: createMemoryRecoveryStore(),
  });

  const entries = await getAllEntries(db2, 'future_ai_tags_v17');
  assert.deepEqual(entries, [{ key: 'tag_key_1', value: { tag: 'Seasonal Promo', confidence: 0.96 } }]);
  db2.close();
});

test('rejects corrupted, tampered, wrong-app, or future-version archives BEFORE touching existing DB', async () => {
  const sourceIdb = new IDBFactory();
  const sourceDb = await openTestDB(sourceIdb, DB_VERSION);
  await putRecord(sourceDb, 'products', { id: 'keep_1', name: 'Original Safe SKU', stock: 99 });

  const validExport = await exportAllDataBackup({
    db: sourceDb,
    storage: createMemoryStorage({ stockscan_theme: 'light' }),
    skipFileSave: true,
  });

  await assert.rejects(
    () => inspectBackupArchive(new TextEncoder().encode('not-a-zip-archive')),
    /corrupted backup ZIP/i
  );

  const noManifestZip = new JSZip();
  noManifestZip.file('hello.txt', 'abc');
  const noManifestBytes = await noManifestZip.generateAsync({ type: 'uint8array' });
  await assert.rejects(() => inspectBackupArchive(noManifestBytes), /missing manifest\.json/i);

  const wrongAppZip = await JSZip.loadAsync(validExport.zipBytes);
  const m1 = JSON.parse(await wrongAppZip.file('manifest.json')!.async('string'));
  m1.appId = 'com.example.otherapp';
  wrongAppZip.file('manifest.json', JSON.stringify(m1));
  const wrongAppBytes = await wrongAppZip.generateAsync({ type: 'uint8array' });
  await assert.rejects(() => inspectBackupArchive(wrongAppBytes), /different application/i);

  const futureVerZip = await JSZip.loadAsync(validExport.zipBytes);
  const m2 = JSON.parse(await futureVerZip.file('manifest.json')!.async('string'));
  m2.dbVersion = DB_VERSION + 5;
  futureVerZip.file('manifest.json', JSON.stringify(m2));
  const futureVerBytes = await futureVerZip.generateAsync({ type: 'uint8array' });
  await assert.rejects(
    () => inspectBackupArchive(futureVerBytes, DB_VERSION),
    /newer than this app supports/i
  );

  const tamperedStoreZip = await JSZip.loadAsync(validExport.zipBytes);
  tamperedStoreZip.file(
    'stores/products.json',
    JSON.stringify({ storeName: 'products', keyPath: 'id', autoIncrement: false, entries: [] })
  );
  const tamperedStoreBytes = await tamperedStoreZip.generateAsync({ type: 'uint8array' });
  await assert.rejects(() => inspectBackupArchive(tamperedStoreBytes), /checksum mismatch/i);

  const tamperedLsZip = await JSZip.loadAsync(validExport.zipBytes);
  tamperedLsZip.file('local_storage.json', JSON.stringify({ entries: { stockscan_theme: 'hacked' } }));
  const tamperedLsBytes = await tamperedLsZip.generateAsync({ type: 'uint8array' });
  await assert.rejects(
    () => inspectBackupArchive(tamperedLsBytes),
    /localStorage integrity check failed/i
  );

  const intactProducts = await getAllEntries(sourceDb, 'products');
  assert.equal(intactProducts.length, 1);
  assert.equal((intactProducts[0].value as any).name, 'Original Safe SKU');
  sourceDb.close();
});

test('handles large dataset (6,500 records across full 19-store schema) and cross-platform Android <-> Electron restore', async () => {
  const sourceIdb = new IDBFactory();
  const sourceDb = await openTestDB(sourceIdb, DB_VERSION);

  // Batch write 3,500 products and 3,000 barcode mappings efficiently inside single transactions
  await new Promise<void>((resolve, reject) => {
    const tx = sourceDb.transaction(['products', 'barcode_mappings'], 'readwrite');
    const prodStore = tx.objectStore('products');
    const bmStore = tx.objectStore('barcode_mappings');
    for (let i = 0; i < 3500; i++) {
      prodStore.put({
        id: `sku_${i}`,
        barcode: `8900000${String(i).padStart(6, '0')}`,
        name: `Test Retail Product ${i}`,
        stock: i % 50,
        mrp: 100 + (i % 400),
      });
    }
    for (let i = 0; i < 3000; i++) {
      bmStore.put({
        id: `map_${i}`,
        code: `BC${i}`,
        ean: `8909999${String(i).padStart(6, '0')}`,
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const exportRes = await exportAllDataBackup({
    db: sourceDb,
    storage: createMemoryStorage({ stockscan_theme: 'dark', stockscan_selected_store: 'store_1' }),
    skipFileSave: true,
  });
  sourceDb.close();

  assert.equal(exportRes.manifest.format, BACKUP_FORMAT_ID);
  assert.equal(exportRes.manifest.appId, BACKUP_APP_ID);
  assert.equal(exportRes.manifest.stores.length, 19);
  assert.equal(exportRes.manifest.totalRecords, 6501);

  const windowsIdb = new IDBFactory();
  const windowsDb = await openTestDB(windowsIdb, DB_VERSION);
  const windowsStorage = createMemoryStorage();

  const validated = await parseAndValidateBackupArchive(exportRes.zipBytes, {
    maxSupportedDbVersion: DB_VERSION,
  });
  const restoreRes = await restoreValidatedBackup(validated, {
    db: windowsDb,
    storage: windowsStorage,
    recoveryStore: createMemoryRecoveryStore(),
  });

  assert.equal(restoreRes.verified, true);
  assert.equal(restoreRes.totalRestoredRecords, 6501);
  assert.equal(windowsStorage.getItem('stockscan_theme'), 'dark');

  const restoredProducts = await getAllEntries(windowsDb, 'products');
  const restoredMappings = await getAllEntries(windowsDb, 'barcode_mappings');
  assert.equal(restoredProducts.length, 3500);
  assert.equal(restoredMappings.length, 3000);
  const productById = new Map(restoredProducts.map((e) => [e.key, e.value as any]));
  const mappingById = new Map(restoredMappings.map((e) => [e.key, e.value as any]));
  assert.equal(productById.get('sku_3499')?.name, 'Test Retail Product 3499');
  assert.equal(mappingById.get('map_2999')?.ean, '8909999002999');

  windowsDb.close();
});
