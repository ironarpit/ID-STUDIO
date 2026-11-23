import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { DB_NAME, DB_VERSION, openDB } from './indexedDB';
import { getAppPlatform, isAndroidNative } from './platform';
import {
  BackupManifest,
  RawStoreDump,
  ValidatedBackupArchive,
  ValidatedBackupStore,
  assertValidIdbKey,
  buildBackupArchive,
  collectAppLocalStorage,
  isAllowedAppLocalStorageKey,
  parseAndValidateBackupArchive,
  uint8ToBase64,
  yieldToMain,
} from './backupSerializer';

export const LAST_BACKUP_META_STORAGE_KEY = 'idstudio_last_backup_meta';
export const RESTORE_RECOVERY_MARKER_KEY = 'idstudio_restore_recovery_marker_v1';
const RECOVERY_CACHE_NAME = 'idstudio_recovery_v1';
const RECOVERY_CACHE_SNAPSHOT_KEY = '/idstudio-pre-restore-snapshot.zip';
const NATIVE_RECOVERY_PATH = 'idstudio_recovery/pre_restore_snapshot.zip';

export type BackupSaveStatus = 'verified_saved' | 'unconfirmed_handoff' | 'cancelled';

export interface LastBackupSummary {
  filename: string;
  createdAt: string;
  totalRecords: number;
  storeCount: number;
  localStorageCount: number;
  sizeBytes: number;
  verified: boolean;
  deliveryMethod: string;
}

export interface BackupExportResult {
  saveStatus: BackupSaveStatus;
  saved: boolean;
  verifiedSaved: boolean;
  handoffInitiated: boolean;
  cancelled: boolean;
  filename: string;
  manifest: BackupManifest;
  sizeBytes: number;
  deliveryMethod: string;
  message: string;
}

export interface RestoreExecutionResult {
  verified: boolean;
  indexedDbVerified: boolean;
  localStorageVerified: boolean;
  restoredStoresCount: number;
  preservedMissingStoresCount: number;
  totalRestoredRecords: number;
  restoredLocalStorageCount: number;
  manifest: BackupManifest;
}

export interface RestoreRecoveryMarker {
  status: 'in_progress' | 'recovery_needed';
  phase: 'snapshot_saved' | 'writing_idb' | 'writing_local_storage' | 'rollback_failed';
  startedAt: string;
  targetBackupCreatedAt: string;
  preRestoreTotalRecords: number;
  preRestoreStoreCount: number;
  durableSnapshotSaved: boolean;
  lastError?: string;
}

export interface PendingRestoreRecoveryInfo {
  marker: RestoreRecoveryMarker;
  snapshotAvailable: boolean;
  snapshotValid: boolean;
  snapshotManifest?: BackupManifest;
  snapshotError?: string;
}

export interface RecoverySnapshotAdapter {
  saveSnapshot: (zipBytes: Uint8Array) => Promise<boolean>;
  loadSnapshot: () => Promise<Uint8Array | null>;
  clearSnapshot: () => Promise<void>;
}

const defaultRecoveryAdapter: RecoverySnapshotAdapter = {
  async saveSnapshot(zipBytes: Uint8Array): Promise<boolean> {
    if (isAndroidNative()) {
      await Filesystem.mkdir({
        path: 'idstudio_recovery',
        directory: Directory.Data,
        recursive: true,
      }).catch(() => {});
      await Filesystem.writeFile({
        path: NATIVE_RECOVERY_PATH,
        data: uint8ToBase64(zipBytes),
        directory: Directory.Data,
        recursive: true,
      });
      const statRes = await Filesystem.stat({
        path: NATIVE_RECOVERY_PATH,
        directory: Directory.Data,
      });
      if (statRes.size !== zipBytes.byteLength) {
        throw new Error('Failed to verify pre-restore recovery snapshot on device storage.');
      }
      return true;
    }

    if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
      const cache = await caches.open(RECOVERY_CACHE_NAME);
      const copy = new Uint8Array(zipBytes.byteLength);
      copy.set(zipBytes);
      await cache.put(
        RECOVERY_CACHE_SNAPSHOT_KEY,
        new Response(copy, {
          headers: {
            'Content-Type': 'application/zip',
            'Content-Length': String(zipBytes.byteLength),
          },
        })
      );
      const check = await cache.match(RECOVERY_CACHE_SNAPSHOT_KEY);
      if (!check) {
        throw new Error('Failed to verify pre-restore recovery snapshot in CacheStorage.');
      }
      const verifiedBuf = await check.arrayBuffer();
      if (verifiedBuf.byteLength !== zipBytes.byteLength) {
        throw new Error('Pre-restore recovery snapshot size mismatch after write.');
      }
      return true;
    }

    return false;
  },

  async loadSnapshot(): Promise<Uint8Array | null> {
    if (isAndroidNative()) {
      try {
        const res = await Filesystem.readFile({
          path: NATIVE_RECOVERY_PATH,
          directory: Directory.Data,
        });
        if (typeof res.data === 'string') {
          const bin = atob(res.data);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          return bytes;
        }
        if (res.data instanceof Blob) {
          return new Uint8Array(await res.data.arrayBuffer());
        }
      } catch {
        return null;
      }
    }

    if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
      try {
        const cache = await caches.open(RECOVERY_CACHE_NAME);
        const match = await cache.match(RECOVERY_CACHE_SNAPSHOT_KEY);
        if (!match) return null;
        return new Uint8Array(await match.arrayBuffer());
      } catch {
        return null;
      }
    }

    return null;
  },

  async clearSnapshot(): Promise<void> {
    if (isAndroidNative()) {
      await Filesystem.deleteFile({
        path: NATIVE_RECOVERY_PATH,
        directory: Directory.Data,
      }).catch(() => {});
    }
    if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
      try {
        const cache = await caches.open(RECOVERY_CACHE_NAME);
        await cache.delete(RECOVERY_CACHE_SNAPSHOT_KEY);
      } catch {
        // Ignore cleanup errors
      }
    }
  },
};

export function formatBackupFilename(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `ID_STUDIO_FULL_BACKUP_${yyyy}-${mm}-${dd}_${hh}-${min}.zip`;
}

export function getLastBackupSummary(): LastBackupSummary | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_BACKUP_META_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastBackupSummary;
    if (!parsed || typeof parsed.filename !== 'string' || !parsed.verified) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveLastBackupSummary(summary: LastBackupSummary): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_BACKUP_META_STORAGE_KEY, JSON.stringify(summary));
    }
  } catch {
    // Ignore non-critical metadata quota failures
  }
}

function readRecoveryMarker(
  storage?: Pick<Storage, 'getItem'> | null
): RestoreRecoveryMarker | null {
  const target =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!target) return null;
  try {
    const raw = target.getItem(RESTORE_RECOVERY_MARKER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RestoreRecoveryMarker;
    if (!parsed || (parsed.status !== 'in_progress' && parsed.status !== 'recovery_needed')) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeRecoveryMarker(
  marker: RestoreRecoveryMarker,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const target =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!target) return;
  target.setItem(RESTORE_RECOVERY_MARKER_KEY, JSON.stringify(marker));
}

function clearRecoveryMarker(storage?: Pick<Storage, 'removeItem'> | null): void {
  const target =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!target) return;
  target.removeItem(RESTORE_RECOVERY_MARKER_KEY);
}

async function readStoreEntriesChunked(
  db: IDBDatabase,
  storeName: string,
  onStoreProgress?: (count: number) => void
): Promise<RawStoreDump> {
  const tx = db.transaction(storeName, 'readonly');
  const store = tx.objectStore(storeName);
  const keyPath = store.keyPath as string | string[] | null;
  const autoIncrement = store.autoIncrement;

  const entries: Array<{ key: unknown; value: unknown }> = [];

  await new Promise<void>((resolve, reject) => {
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve();
        return;
      }
      entries.push({ key: cursor.key, value: cursor.value });
      if (entries.length % 1000 === 0 && onStoreProgress) {
        onStoreProgress(entries.length);
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error(`Failed reading store '${storeName}'`));
    tx.onerror = () => reject(tx.error || new Error(`Read transaction failed for '${storeName}'`));
  });

  await yieldToMain();
  return {
    name: storeName,
    keyPath,
    autoIncrement,
    entries,
  };
}

export async function readAllIndexedDbStores(
  db: IDBDatabase,
  onProgress?: (stage: string, percent: number) => void
): Promise<RawStoreDump[]> {
  const storeNames = Array.from(db.objectStoreNames).sort();
  const dumps: RawStoreDump[] = [];

  for (let i = 0; i < storeNames.length; i++) {
    const storeName = storeNames[i];
    onProgress?.(
      `Reading ${storeName}...`,
      Math.round(((i + 1) / Math.max(1, storeNames.length)) * 38)
    );
    const dump = await readStoreEntriesChunked(db, storeName);
    dumps.push(dump);
  }

  return dumps;
}

export async function saveZipAcrossPlatforms(
  zipBytes: Uint8Array,
  filename: string,
  deps?: {
    isAndroid?: boolean;
    saveFilePicker?: any;
    documentObj?: Document;
  }
): Promise<{
  saveStatus: BackupSaveStatus;
  verifiedSaved: boolean;
  handoffInitiated: boolean;
  cancelled: boolean;
  deliveryMethod: string;
  message: string;
}> {
  const runningAndroid = deps?.isAndroid !== undefined ? deps.isAndroid : isAndroidNative();

  // 1. Native Android (Capacitor)
  if (runningAndroid) {
    const base64Data = uint8ToBase64(zipBytes);
    let savedToDocuments = false;

    try {
      await Filesystem.mkdir({
        path: 'ID_STUDIO_Backups',
        directory: Directory.Documents,
        recursive: true,
      }).catch(() => {});
      const docPath = `ID_STUDIO_Backups/${filename}`;
      await Filesystem.writeFile({
        path: docPath,
        data: base64Data,
        directory: Directory.Documents,
        recursive: true,
      });
      const statDoc = await Filesystem.stat({
        path: docPath,
        directory: Directory.Documents,
      });
      if (statDoc.size === zipBytes.byteLength) {
        savedToDocuments = true;
      }
    } catch {
      savedToDocuments = false;
    }

    const cacheWrite = await Filesystem.writeFile({
      path: filename,
      data: base64Data,
      directory: Directory.Cache,
    });
    const cacheStat = await Filesystem.stat({
      path: filename,
      directory: Directory.Cache,
    });

    if (cacheStat.size !== zipBytes.byteLength) {
      throw new Error(
        `Android cache write verification failed (expected ${zipBytes.byteLength} bytes, wrote ${cacheStat.size} bytes).`
      );
    }

    try {
      await Share.share({
        title: filename,
        text: 'ID STUDIO Offline Backup Archive',
        url: cacheWrite.uri,
        dialogTitle: 'Save ID STUDIO Backup ZIP',
      });
      if (savedToDocuments) {
        return {
          saveStatus: 'verified_saved',
          verifiedSaved: true,
          handoffInitiated: true,
          cancelled: false,
          deliveryMethod: 'android-documents-verified',
          message: `Backup saved and byte-verified (${zipBytes.byteLength.toLocaleString()} bytes) at Documents/ID_STUDIO_Backups/${filename}.`,
        };
      }
      return {
        saveStatus: 'unconfirmed_handoff',
        verifiedSaved: false,
        handoffInitiated: true,
        cancelled: false,
        deliveryMethod: 'android-share-sheet',
        message: `Share sheet opened for ${filename}, but Android does not confirm whether the destination app saved the file. Verify the .zip file in your saved folder before deleting any app data.`,
      };
    } catch (shareErr: any) {
      const msg = String(shareErr?.message || shareErr || '');
      if (savedToDocuments) {
        return {
          saveStatus: 'verified_saved',
          verifiedSaved: true,
          handoffInitiated: false,
          cancelled: false,
          deliveryMethod: 'android-documents-verified',
          message: `Backup saved and byte-verified (${zipBytes.byteLength.toLocaleString()} bytes) at Documents/ID_STUDIO_Backups/${filename}.`,
        };
      }
      if (msg.toLowerCase().includes('cancel')) {
        return {
          saveStatus: 'cancelled',
          verifiedSaved: false,
          handoffInitiated: false,
          cancelled: true,
          deliveryMethod: 'android-share-cancelled',
          message: 'Backup share was cancelled — no saved file was confirmed.',
        };
      }
      throw shareErr;
    }
  }

  // 2. Desktop / Web File System Access API (byte-size verified on disk via handle.getFile())
  const pickerFn =
    deps?.saveFilePicker !== undefined
      ? deps.saveFilePicker
      : typeof window !== 'undefined'
      ? (window as unknown as { showSaveFilePicker?: any }).showSaveFilePicker
      : undefined;

  if (typeof pickerFn === 'function') {
    let handle: any = null;
    try {
      handle = await pickerFn({
        suggestedName: filename,
        types: [
          {
            description: 'ID STUDIO Backup Archive (.zip)',
            accept: { 'application/zip': ['.zip'] },
          },
        ],
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return {
          saveStatus: 'cancelled',
          verifiedSaved: false,
          handoffInitiated: false,
          cancelled: true,
          deliveryMethod: 'save-file-picker-cancelled',
          message: 'Save dialog cancelled — backup file was not saved.',
        };
      }
      // Fall back to browser download only if picker invocation itself is restricted (e.g. iframe SecurityError)
      handle = null;
    }

    if (handle) {
      const writable = await handle.createWritable();
      const copy = new Uint8Array(zipBytes.byteLength);
      copy.set(zipBytes);
      await writable.write(new Blob([copy], { type: 'application/zip' }));
      await writable.close();

      if (typeof handle.getFile === 'function') {
        const writtenFile: File = await handle.getFile();
        if (writtenFile.size !== zipBytes.byteLength) {
          throw new Error(
            `Disk save verification failed (expected ${zipBytes.byteLength} bytes, file on disk has ${writtenFile.size} bytes).`
          );
        }
      }

      return {
        saveStatus: 'verified_saved',
        verifiedSaved: true,
        handoffInitiated: false,
        cancelled: false,
        deliveryMethod: 'save-file-picker',
        message: `Backup saved and byte-verified on disk (${filename}, ${zipBytes.byteLength.toLocaleString()} bytes).`,
      };
    }
  }

  // 3. Browser <a download> fallback — CANNOT verify user completed download or file reached disk
  const docObj = deps?.documentObj ?? (typeof document !== 'undefined' ? document : undefined);
  if (!docObj) {
    throw new Error('File saving requires a browser or native container.');
  }

  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  const blob = new Blob([copy], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const link = docObj.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  docObj.body.appendChild(link);
  link.click();
  docObj.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);

  return {
    saveStatus: 'unconfirmed_handoff',
    verifiedSaved: false,
    handoffInitiated: true,
    cancelled: false,
    deliveryMethod: 'browser-download',
    message: `Download started for ${filename} (${zipBytes.byteLength.toLocaleString()} bytes), but this browser cannot confirm the save finished. Open your Downloads folder and confirm the file is complete before deleting or reinstalling.`,
  };
}

/**
 * Exports all IndexedDB stores (dynamic enumeration) + app localStorage into a verified ZIP archive.
 */
export async function exportAllDataBackup(options?: {
  db?: IDBDatabase;
  storage?: Storage;
  skipFileSave?: boolean;
  saveFilePicker?: any;
  onProgress?: (stage: string, percent: number) => void;
}): Promise<BackupExportResult & { zipBytes: Uint8Array }> {
  const { onProgress } = options || {};
  onProgress?.('Opening local database...', 5);

  const db = options?.db ?? (await openDB());
  const stores = await readAllIndexedDbStores(db, onProgress);
  const localStorageEntries = collectAppLocalStorage(options?.storage);

  onProgress?.('Building & verifying ZIP archive...', 40);
  const { zipBytes, manifest } = await buildBackupArchive({
    stores,
    localStorageEntries,
    dbName: db.name || DB_NAME,
    dbVersion: db.version || DB_VERSION,
    sourcePlatform: getAppPlatform(),
    onProgress,
  });

  const filename = formatBackupFilename(new Date(manifest.createdAt));

  if (options?.skipFileSave) {
    return {
      saveStatus: 'verified_saved',
      saved: true,
      verifiedSaved: true,
      handoffInitiated: false,
      cancelled: false,
      filename,
      manifest,
      sizeBytes: zipBytes.byteLength,
      deliveryMethod: 'in-memory',
      message: `Backup verified in memory (${zipBytes.byteLength.toLocaleString()} bytes).`,
      zipBytes,
    };
  }

  onProgress?.('Writing backup file...', 96);
  const saveRes = await saveZipAcrossPlatforms(zipBytes, filename, {
    saveFilePicker: options?.saveFilePicker,
  });

  if (saveRes.saveStatus === 'verified_saved') {
    saveLastBackupSummary({
      filename,
      createdAt: manifest.createdAt,
      totalRecords: manifest.totalRecords,
      storeCount: manifest.stores.length,
      localStorageCount: manifest.localStorageCount,
      sizeBytes: zipBytes.byteLength,
      verified: true,
      deliveryMethod: saveRes.deliveryMethod,
    });
  }

  onProgress?.(
    saveRes.saveStatus === 'verified_saved'
      ? 'Verified Saved'
      : saveRes.saveStatus === 'unconfirmed_handoff'
      ? 'Confirm Download'
      : 'Cancelled',
    100
  );

  return {
    saveStatus: saveRes.saveStatus,
    saved: saveRes.saveStatus === 'verified_saved',
    verifiedSaved: saveRes.verifiedSaved,
    handoffInitiated: saveRes.handoffInitiated,
    cancelled: saveRes.cancelled,
    filename,
    manifest,
    sizeBytes: zipBytes.byteLength,
    deliveryMethod: saveRes.deliveryMethod,
    message: saveRes.message,
    zipBytes,
  };
}

/**
 * Reads and fully validates a backup ZIP file WITHOUT modifying IndexedDB or localStorage.
 */
export async function inspectBackupArchive(
  input: ArrayBuffer | Uint8Array | Blob,
  maxSupportedDbVersion: number = DB_VERSION
): Promise<ValidatedBackupArchive> {
  return parseAndValidateBackupArchive(input, { maxSupportedDbVersion });
}

function keyPathEquals(a: string | string[] | null, b: string | string[] | null): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, idx) => v === b[idx]);
  }
  return false;
}

async function assertStoreSchemasCompatible(
  db: IDBDatabase,
  storesToRestore: ValidatedBackupStore[]
): Promise<void> {
  const names = storesToRestore.map((s) => s.meta.name);
  if (names.length === 0) return;

  const checkTx = db.transaction(names, 'readonly');
  for (const s of storesToRestore) {
    const objStore = checkTx.objectStore(s.meta.name);
    const localKeyPath = objStore.keyPath as string | string[] | null;
    if (!keyPathEquals(localKeyPath, s.meta.keyPath)) {
      throw new Error(
        `Store '${s.meta.name}' keyPath mismatch (local=${JSON.stringify(localKeyPath)}, backup=${JSON.stringify(s.meta.keyPath)}). Restore aborted cleanly.`
      );
    }
    if (Boolean(objStore.autoIncrement) !== Boolean(s.meta.autoIncrement)) {
      throw new Error(
        `Store '${s.meta.name}' autoIncrement mismatch (local=${objStore.autoIncrement}, backup=${s.meta.autoIncrement}). Restore aborted cleanly.`
      );
    }
    if (objStore.keyPath === null) {
      for (let i = 0; i < s.entries.length; i++) {
        assertValidIdbKey(s.entries[i].key, `${s.meta.name}.entries[${i}].key`);
      }
    }
  }
}

async function writeStoresInSingleIdbTransaction(
  db: IDBDatabase,
  stores: Array<{ name: string; entries: Array<{ key: unknown; value: unknown }> }>,
  beforeCommitHook?: () => void
): Promise<void> {
  const storeNames = stores.map((s) => s.name);
  if (storeNames.length === 0) return;

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite');
    let settled = false;

    const abortWith = (err: unknown) => {
      if (settled) return;
      settled = true;
      try {
        tx.abort();
      } catch {
        // Ignore if already aborted
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    tx.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    tx.onerror = () => {
      if (!settled) {
        settled = true;
        reject(tx.error || new Error('IndexedDB transaction failed; IndexedDB changes aborted.'));
      }
    };
    tx.onabort = () => {
      if (!settled) {
        settled = true;
        reject(tx.error || new Error('IndexedDB transaction aborted; IndexedDB changes rolled back.'));
      }
    };

    try {
      for (const s of stores) {
        const objStore = tx.objectStore(s.name);
        objStore.clear();
        const hasInlineKeyPath = objStore.keyPath !== null;
        for (const entry of s.entries) {
          if (hasInlineKeyPath) {
            objStore.put(entry.value);
          } else {
            objStore.put(entry.value, entry.key as IDBValidKey);
          }
        }
      }

      if (beforeCommitHook) {
        beforeCommitHook();
      }
    } catch (err) {
      abortWith(err);
    }
  });
}

async function verifyIdbStoreCounts(
  db: IDBDatabase,
  expectedCounts: Array<{ name: string; count: number }>
): Promise<void> {
  if (expectedCounts.length === 0) return;
  const verifyTx = db.transaction(
    expectedCounts.map((c) => c.name),
    'readonly'
  );
  for (const item of expectedCounts) {
    const actualCount = await new Promise<number>((resolve, reject) => {
      const req = verifyTx.objectStore(item.name).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error(`Failed counting '${item.name}'`));
    });
    if (actualCount !== item.count) {
      throw new Error(
        `Post-restore count verification failed for '${item.name}': expected ${item.count}, got ${actualCount}.`
      );
    }
  }
}

function writeAndVerifyLocalStorage(
  entries: Record<string, string>,
  storage?: Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'> | null,
  beforeLocalStorageCommitHook?: () => void
): number {
  const target =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!target) return 0;

  const existingAppKeys: string[] = [];
  for (let i = 0; i < target.length; i++) {
    const k = target.key(i);
    if (k !== null && isAllowedAppLocalStorageKey(k)) {
      existingAppKeys.push(k);
    }
  }

  for (const k of existingAppKeys) {
    target.removeItem(k);
  }

  let restoredCount = 0;
  for (const [k, v] of Object.entries(entries)) {
    if (isAllowedAppLocalStorageKey(k) && typeof v === 'string') {
      target.setItem(k, v);
      restoredCount++;
    }
  }

  if (beforeLocalStorageCommitHook) {
    beforeLocalStorageCommitHook();
  }

  // Verify every restored key matches exact expected string value
  for (const [k, v] of Object.entries(entries)) {
    if (isAllowedAppLocalStorageKey(k) && typeof v === 'string') {
      if (target.getItem(k) !== v) {
        throw new Error(`localStorage verification mismatch for key '${k}'.`);
      }
    }
  }

  return restoredCount;
}

/**
 * Safely restores a validated backup archive:
 * 1. Protects stores missing from the backup (rejects incomplete backups by default, and NEVER clears unmentioned stores).
 * 2. Captures & verifies a durable pre-restore snapshot + recovery marker before mutating state.
 * 3. Writes IndexedDB atomically inside a single readwrite transaction, verifies counts, then writes & verifies localStorage.
 * 4. If localStorage fails after IndexedDB commit, runs a verified compensating rollback of both IndexedDB and localStorage
 *    from the pre-restore snapshot (and retains the durable snapshot + recovery marker if rollback itself cannot complete).
 */
export async function restoreValidatedBackup(
  validated: ValidatedBackupArchive,
  options?: {
    db?: IDBDatabase;
    storage?: Storage;
    missingStoreStrategy?: 'reject' | 'preserve_missing';
    recoveryStore?: RecoverySnapshotAdapter;
    onProgress?: (stage: string, percent: number) => void;
    beforeCommitHook?: () => void;
    beforeLocalStorageCommitHook?: () => void;
  }
): Promise<RestoreExecutionResult> {
  const {
    onProgress,
    beforeCommitHook,
    beforeLocalStorageCommitHook,
    missingStoreStrategy = 'reject',
    recoveryStore = defaultRecoveryAdapter,
  } = options || {};

  onProgress?.('Checking database compatibility...', 8);

  const db = options?.db ?? (await openDB());
  const availableStores = Array.from(db.objectStoreNames).sort();
  const availableStoreSet = new Set(availableStores);
  const backupStoreSet = new Set(validated.stores.map((s) => s.meta.name));

  // Verify version and store existence before mutating anything
  if (validated.manifest.dbVersion > db.version) {
    throw new Error(
      `Backup schema version (v${validated.manifest.dbVersion}) exceeds local schema (v${db.version}).`
    );
  }

  for (const storeBackup of validated.stores) {
    if (!availableStoreSet.has(storeBackup.meta.name)) {
      throw new Error(
        `Backup store '${storeBackup.meta.name}' does not exist in local database schema (v${db.version}).`
      );
    }
  }

  const missingFromBackup = availableStores.filter((name) => !backupStoreSet.has(name));
  if (missingFromBackup.length > 0 && missingStoreStrategy === 'reject') {
    throw new Error(
      `Restore aborted to protect existing data: backup archive is missing local database store(s): ${missingFromBackup.join(', ')}.`
    );
  }

  await assertStoreSchemasCompatible(db, validated.stores);

  // Step 2: Capture verified pre-restore snapshot (IndexedDB + localStorage) BEFORE clearing anything
  onProgress?.('Capturing pre-restore recovery snapshot...', 20);
  const preStores = await readAllIndexedDbStores(db);
  const preLocalStorageEntries = collectAppLocalStorage(options?.storage);
  const preArchive = await buildBackupArchive({
    stores: preStores,
    localStorageEntries: preLocalStorageEntries,
    dbName: db.name || DB_NAME,
    dbVersion: db.version || DB_VERSION,
    sourcePlatform: getAppPlatform(),
  });

  let durableSnapshotSaved = false;
  try {
    durableSnapshotSaved = await recoveryStore.saveSnapshot(preArchive.zipBytes);
  } catch (snapErr: any) {
    throw new Error(
      `Could not save pre-restore recovery snapshot (${snapErr?.message || 'storage error'}). Restore aborted; existing data is untouched.`
    );
  }

  const baseMarker: RestoreRecoveryMarker = {
    status: 'in_progress',
    phase: 'snapshot_saved',
    startedAt: new Date().toISOString(),
    targetBackupCreatedAt: validated.manifest.createdAt,
    preRestoreTotalRecords: preArchive.manifest.totalRecords,
    preRestoreStoreCount: preArchive.manifest.stores.length,
    durableSnapshotSaved,
  };

  try {
    writeRecoveryMarker(baseMarker, options?.storage);
  } catch (markerErr: any) {
    await recoveryStore.clearSnapshot().catch(() => {});
    throw new Error(
      `Could not write durable recovery marker (${markerErr?.message || 'storage error'}). Existing data is untouched.`
    );
  }

  // Step 3: Commit IndexedDB ONLY across stores explicitly included in the backup
  onProgress?.('Writing IndexedDB stores...', 48);
  writeRecoveryMarker({ ...baseMarker, phase: 'writing_idb' }, options?.storage);

  try {
    await writeStoresInSingleIdbTransaction(
      db,
      validated.stores.map((s) => ({ name: s.meta.name, entries: s.entries })),
      beforeCommitHook
    );
  } catch (idbErr: any) {
    // IndexedDB aborted atomically before commit & localStorage has not changed yet
    clearRecoveryMarker(options?.storage);
    await recoveryStore.clearSnapshot().catch(() => {});
    throw idbErr;
  }

  // Step 4: Verify IndexedDB post-commit record counts
  onProgress?.('Verifying IndexedDB record counts...', 72);
  try {
    await verifyIdbStoreCounts(
      db,
      validated.stores.map((s) => ({ name: s.meta.name, count: s.meta.recordCount }))
    );
  } catch (verifyIdbErr: any) {
    // Compensating rollback of IndexedDB from preStores
    try {
      await writeStoresInSingleIdbTransaction(
        db,
        preStores.map((s) => ({ name: s.name, entries: s.entries }))
      );
      await verifyIdbStoreCounts(
        db,
        preStores.map((s) => ({ name: s.name, count: s.entries.length }))
      );
      clearRecoveryMarker(options?.storage);
      await recoveryStore.clearSnapshot().catch(() => {});
      throw new Error(
        `${verifyIdbErr?.message || 'IndexedDB post-restore verification failed.'} Compensating rollback restored previous IndexedDB data cleanly.`
      );
    } catch (rbErr: any) {
      writeRecoveryMarker(
        {
          ...baseMarker,
          status: 'recovery_needed',
          phase: 'rollback_failed',
          lastError: rbErr?.message || 'IndexedDB rollback failed',
        },
        options?.storage
      );
      throw new Error(
        `CRITICAL: Restore verification failed and compensating rollback did not complete (${rbErr?.message || 'unknown error'}). Use the saved Pre-Restore Recovery Snapshot in Data Safety to recover.`
      );
    }
  }

  // Step 5: Write & verify localStorage (separate storage engine from IndexedDB!)
  onProgress?.('Writing & verifying app preferences...', 88);
  writeRecoveryMarker({ ...baseMarker, phase: 'writing_local_storage' }, options?.storage);

  let restoredLsCount = 0;
  try {
    restoredLsCount = writeAndVerifyLocalStorage(
      validated.localStorageEntries,
      options?.storage,
      beforeLocalStorageCommitHook
    );
  } catch (lsErr: any) {
    // localStorage failed after IndexedDB commit -> execute full compensating rollback using pre-restore snapshot!
    let rollbackIdbVerified = false;
    let rollbackLsVerified = false;
    try {
      writeAndVerifyLocalStorage(preLocalStorageEntries, options?.storage);
      rollbackLsVerified = true;

      await writeStoresInSingleIdbTransaction(
        db,
        preStores.map((s) => ({ name: s.name, entries: s.entries }))
      );
      await verifyIdbStoreCounts(
        db,
        preStores.map((s) => ({ name: s.name, count: s.entries.length }))
      );
      rollbackIdbVerified = true;
    } catch (rbErr: any) {
      writeRecoveryMarker(
        {
          ...baseMarker,
          status: 'recovery_needed',
          phase: 'rollback_failed',
          lastError: `localStorage write failed (${lsErr?.message || 'error'}) and recovery rollback failed (${rbErr?.message || 'error'})`,
        },
        options?.storage
      );
      throw new Error(
        `PARTIAL RESTORE FAILURE: Saving app preferences failed after database commit (${lsErr?.message || 'Quota/storage error'}), and compensating rollback could not verify completion. Do NOT uninstall the app—use Pre-Restore Recovery in Data Safety.`
      );
    }

    if (rollbackIdbVerified && rollbackLsVerified) {
      clearRecoveryMarker(options?.storage);
      await recoveryStore.clearSnapshot().catch(() => {});
      throw new Error(
        `Saving app preferences failed after IndexedDB update (${lsErr?.message || 'Quota/storage error'}). Compensating rollback restored both IndexedDB and app preferences from the verified pre-restore snapshot.`
      );
    }
  }

  // Both IndexedDB and localStorage verified cleanly -> clear recovery checkpoint
  clearRecoveryMarker(options?.storage);
  await recoveryStore.clearSnapshot().catch(() => {});

  onProgress?.('Restore verified', 100);
  return {
    verified: true,
    indexedDbVerified: true,
    localStorageVerified: true,
    restoredStoresCount: validated.stores.length,
    preservedMissingStoresCount: missingFromBackup.length,
    totalRestoredRecords: validated.manifest.totalRecords,
    restoredLocalStorageCount: restoredLsCount,
    manifest: validated.manifest,
  };
}

/**
 * Checks if a previous restore was interrupted by an app crash/tab close or failed rollback.
 */
export async function getPendingRestoreRecovery(options?: {
  storage?: Storage;
  recoveryStore?: RecoverySnapshotAdapter;
}): Promise<PendingRestoreRecoveryInfo | null> {
  const marker = readRecoveryMarker(options?.storage);
  if (!marker) return null;

  const adapter = options?.recoveryStore || defaultRecoveryAdapter;
  const bytes = await adapter.loadSnapshot();
  if (!bytes || bytes.byteLength === 0) {
    return {
      marker,
      snapshotAvailable: false,
      snapshotValid: false,
      snapshotError: 'Recovery marker found, but binary pre-restore snapshot is unavailable.',
    };
  }

  try {
    const validated = await parseAndValidateBackupArchive(bytes, {
      maxSupportedDbVersion: DB_VERSION,
    });
    return {
      marker,
      snapshotAvailable: true,
      snapshotValid: true,
      snapshotManifest: validated.manifest,
    };
  } catch (err: any) {
    return {
      marker,
      snapshotAvailable: true,
      snapshotValid: false,
      snapshotError: err?.message || 'Pre-restore recovery snapshot failed integrity check.',
    };
  }
}

/**
 * Recovers local IndexedDB and app localStorage directly from the saved pre-restore snapshot.
 */
export async function recoverFromPendingSnapshot(options?: {
  db?: IDBDatabase;
  storage?: Storage;
  recoveryStore?: RecoverySnapshotAdapter;
  onProgress?: (stage: string, percent: number) => void;
}): Promise<{ restoredRecords: number; restoredStoresCount: number }> {
  const adapter = options?.recoveryStore || defaultRecoveryAdapter;
  const bytes = await adapter.loadSnapshot();
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('No pre-restore snapshot is available on this device.');
  }

  const validated = await parseAndValidateBackupArchive(bytes, {
    maxSupportedDbVersion: DB_VERSION,
  });
  const db = options?.db ?? (await openDB());
  await assertStoreSchemasCompatible(db, validated.stores);

  options?.onProgress?.('Restoring from pre-restore snapshot...', 40);
  await writeStoresInSingleIdbTransaction(
    db,
    validated.stores.map((s) => ({ name: s.meta.name, entries: s.entries }))
  );
  await verifyIdbStoreCounts(
    db,
    validated.stores.map((s) => ({ name: s.meta.name, count: s.meta.recordCount }))
  );
  writeAndVerifyLocalStorage(validated.localStorageEntries, options?.storage);

  clearRecoveryMarker(options?.storage);
  await adapter.clearSnapshot().catch(() => {});
  options?.onProgress?.('Pre-restore snapshot recovered', 100);

  return {
    restoredRecords: validated.manifest.totalRecords,
    restoredStoresCount: validated.stores.length,
  };
}

export async function discardPendingRestoreRecovery(options?: {
  storage?: Storage;
  recoveryStore?: RecoverySnapshotAdapter;
}): Promise<void> {
  clearRecoveryMarker(options?.storage);
  const adapter = options?.recoveryStore || defaultRecoveryAdapter;
  await adapter.clearSnapshot().catch(() => {});
}
