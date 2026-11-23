import JSZip from 'jszip';

export const BACKUP_FORMAT_ID = 'id-studio-offline-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_APP_ID = 'com.ironarpit.idstudio';
export const EXPECTED_IDB_NAME = 'BSMIQOfflineOnlyDB_v1';

const SENSITIVE_KEY_PATTERN = /(token|secret|password|auth|firebase|api_?key|credential|private_?key)/i;

const EXACT_APP_STORAGE_KEYS = new Set<string>([
  'stockscan_theme',
  'stockscan_selected_store',
  'stockscan_cleared_v1',
  'bsm_stock_variations_v1',
  'bsm_table_visible_columns_v3',
  'floor_audit_active_checker',
  'retail_report_presets',
  'retail_report_history',
]);

const APP_STORAGE_KEY_PREFIXES = [
  'stockscan_version_',
  'quick_count_mode_',
  'stockscan_',
  'bsm_',
  'floor_audit_',
  'retail_report_',
];

export interface BackupStoreManifestEntry {
  name: string;
  file: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  hasOutOfLineKeys: boolean;
  recordCount: number;
  sha256: string;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT_ID;
  formatVersion: typeof BACKUP_FORMAT_VERSION;
  appId: typeof BACKUP_APP_ID;
  sourcePlatform: string;
  createdAt: string;
  dbName: string;
  dbVersion: number;
  stores: BackupStoreManifestEntry[];
  totalRecords: number;
  localStorageFile: string;
  localStorageCount: number;
  localStorageSha256: string;
  payloadSha256: string;
}

export interface RawStoreDump {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  entries: Array<{ key: unknown; value: unknown }>;
}

export interface ValidatedBackupStore {
  meta: BackupStoreManifestEntry;
  entries: Array<{ key: unknown; value: unknown }>;
}

export interface ValidatedBackupArchive {
  manifest: BackupManifest;
  stores: ValidatedBackupStore[];
  localStorageEntries: Record<string, string>;
  archiveByteLength: number;
}

export function isAllowedAppLocalStorageKey(key: string): boolean {
  if (!key || typeof key !== 'string') return false;
  if (key === 'idstudio_last_backup_meta') return false;
  if (key === 'idstudio_restore_recovery_marker_v1') return false;
  if (SENSITIVE_KEY_PATTERN.test(key)) return false;
  if (EXACT_APP_STORAGE_KEYS.has(key)) return true;
  return APP_STORAGE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function collectAppLocalStorage(
  storage?: Pick<Storage, 'length' | 'key' | 'getItem'> | null
): Record<string, string> {
  const target =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!target) return {};

  const result: Record<string, string> = {};
  const keys: string[] = [];
  for (let i = 0; i < target.length; i++) {
    const k = target.key(i);
    if (k !== null) keys.push(k);
  }
  keys.sort();

  for (const key of keys) {
    if (!isAllowedAppLocalStorageKey(key)) continue;
    const val = target.getItem(key);
    if (val !== null) {
      result[key] = val;
    }
  }
  return result;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const rawBytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const bytes = new Uint8Array(rawBytes.byteLength);
  bytes.set(rawBytes);

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SHA-256 is unavailable in this environment.');
  }
  const digestBuffer = await subtle.digest('SHA-256', bytes);
  const digestBytes = new Uint8Array(digestBuffer);
  let hex = '';
  for (let i = 0; i < digestBytes.length; i++) {
    hex += digestBytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function yieldToMain(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

const TYPED_ARRAY_CONSTRUCTORS: Record<string, any> = {
  Int8Array: typeof Int8Array !== 'undefined' ? Int8Array : undefined,
  Uint8Array: typeof Uint8Array !== 'undefined' ? Uint8Array : undefined,
  Uint8ClampedArray: typeof Uint8ClampedArray !== 'undefined' ? Uint8ClampedArray : undefined,
  Int16Array: typeof Int16Array !== 'undefined' ? Int16Array : undefined,
  Uint16Array: typeof Uint16Array !== 'undefined' ? Uint16Array : undefined,
  Int32Array: typeof Int32Array !== 'undefined' ? Int32Array : undefined,
  Uint32Array: typeof Uint32Array !== 'undefined' ? Uint32Array : undefined,
  Float32Array: typeof Float32Array !== 'undefined' ? Float32Array : undefined,
  Float64Array: typeof Float64Array !== 'undefined' ? Float64Array : undefined,
  BigInt64Array: typeof BigInt64Array !== 'undefined' ? BigInt64Array : undefined,
  BigUint64Array: typeof BigUint64Array !== 'undefined' ? BigUint64Array : undefined,
};

function getObjectTag(value: unknown): string {
  return Object.prototype.toString.call(value);
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Validates whether a decoded value is a valid IndexedDB key (number, string,
 * valid Date, ArrayBuffer/TypedArray view, or Array of valid keys).
 */
export function assertValidIdbKey(key: unknown, context: string = 'IndexedDB key'): void {
  if (typeof key === 'string') return;
  if (typeof key === 'number') {
    if (Number.isNaN(key)) {
      throw new Error(`Invalid ${context}: NaN is not a valid IndexedDB key.`);
    }
    return;
  }
  const tag = getObjectTag(key);
  if (key instanceof Date || tag === '[object Date]') {
    if (Number.isNaN((key as Date).getTime())) {
      throw new Error(`Invalid ${context}: Invalid Date cannot be used as an IndexedDB key.`);
    }
    return;
  }
  if (key instanceof ArrayBuffer || tag === '[object ArrayBuffer]' || ArrayBuffer.isView(key)) {
    return;
  }
  if (Array.isArray(key)) {
    for (let i = 0; i < key.length; i++) {
      if (!(i in key)) {
        throw new Error(`Invalid ${context}: sparse arrays are not valid IndexedDB keys.`);
      }
      assertValidIdbKey(key[i], `${context}[${i}]`);
    }
    return;
  }
  throw new Error(`Invalid ${context}: unsupported IndexedDB key type (${typeof key}).`);
}

function encodeTypedSyncOrRejectBlob(
  value: unknown,
  seen: WeakSet<object>,
  asyncBlobAllowed: false
): unknown;
function encodeTypedSyncOrRejectBlob(
  value: unknown,
  seen: WeakSet<object>,
  asyncBlobAllowed: true
): Promise<unknown>;
function encodeTypedSyncOrRejectBlob(
  value: unknown,
  seen: WeakSet<object>,
  asyncBlobAllowed: boolean
): unknown | Promise<unknown> {
  if (!asyncBlobAllowed) {
    return encodeValueSync(value, seen);
  }
  return encodeValueAsync(value, seen);
}

function encodeValueSync(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null) return null;

  const t = typeof value;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'undefined') return { __idStudioType: 'Undefined' };
  if (t === 'bigint') return { __idStudioType: 'BigInt', value: (value as bigint).toString() };
  if (t === 'number') {
    const num = value as number;
    if (Number.isFinite(num)) {
      return Object.is(num, -0) ? 0 : num;
    }
    if (Number.isNaN(num)) return { __idStudioType: 'NumberSpecial', value: 'NaN' };
    return { __idStudioType: 'NumberSpecial', value: num > 0 ? 'Infinity' : '-Infinity' };
  }
  if (t === 'function' || t === 'symbol') {
    throw new Error(`Unsupported non-serializable value type in backup: ${t}`);
  }
  if (t !== 'object') {
    throw new Error(`Unsupported value type in backup: ${t}`);
  }

  const obj = value as object;
  if (seen.has(obj)) {
    throw new Error('Circular reference detected in IndexedDB record.');
  }
  seen.add(obj);

  try {
    const tag = getObjectTag(value);

    if (tag === '[object Blob]' || tag === '[object File]') {
      throw new Error(
        `Asynchronous serialization required for ${tag.slice(8, -1)} value. Use buildBackupArchive() or serializeTypedValueAsync().`
      );
    }

    if (value instanceof Date || tag === '[object Date]') {
      const d = value as Date;
      return {
        __idStudioType: 'Date',
        value: Number.isNaN(d.getTime()) ? 'Invalid' : d.toISOString(),
      };
    }

    if (value instanceof RegExp || tag === '[object RegExp]') {
      const r = value as RegExp;
      return {
        __idStudioType: 'RegExp',
        source: r.source,
        flags: r.flags,
      };
    }

    if (value instanceof DataView || tag === '[object DataView]') {
      const dv = value as DataView;
      const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      return {
        __idStudioType: 'DataView',
        data: uint8ToBase64(bytes),
      };
    }

    if (ArrayBuffer.isView(value)) {
      const view = value as ArrayBufferView;
      const ctorName = tag.slice(8, -1); // e.g. 'Uint8Array', 'Int16Array', 'Float32Array'
      if (!(ctorName in TYPED_ARRAY_CONSTRUCTORS)) {
        throw new Error(`Unsupported ArrayBufferView type in backup: ${ctorName}`);
      }
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      return {
        __idStudioType: ctorName === 'Uint8Array' ? 'Uint8Array' : 'TypedArray',
        ctor: ctorName,
        data: uint8ToBase64(bytes),
      };
    }

    if (value instanceof ArrayBuffer || tag === '[object ArrayBuffer]') {
      return {
        __idStudioType: 'ArrayBuffer',
        data: uint8ToBase64(new Uint8Array(value as ArrayBuffer)),
      };
    }

    if (Array.isArray(value)) {
      const out: unknown[] = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        out[i] = i in value ? encodeValueSync(value[i], seen) : { __idStudioType: 'Undefined' };
      }
      return out;
    }

    if (value instanceof Set || tag === '[object Set]') {
      const items: unknown[] = [];
      for (const item of (value as Set<unknown>).values()) {
        items.push(encodeValueSync(item, seen));
      }
      return { __idStudioType: 'Set', items };
    }

    if (value instanceof Map || tag === '[object Map]') {
      const entries: Array<[unknown, unknown]> = [];
      for (const [k, v] of (value as Map<unknown, unknown>).entries()) {
        entries.push([encodeValueSync(k, seen), encodeValueSync(v, seen)]);
      }
      return { __idStudioType: 'Map', entries };
    }

    if (value instanceof Error || tag === '[object Error]') {
      const errObj = value as Error;
      return {
        __idStudioType: 'Error',
        name: errObj.name || 'Error',
        message: errObj.message || '',
        stack: typeof errObj.stack === 'string' ? errObj.stack : undefined,
      };
    }

    // Strict protection: NEVER downgrade custom class instances or host objects (WeakMap, Promise, DOM nodes, etc.) to {}
    if (!isPlainObject(obj)) {
      const ctorName = (obj as { constructor?: { name?: string } }).constructor?.name || tag;
      throw new Error(
        `Unsupported non-plain object in IndexedDB record (${ctorName}). Backup aborted to prevent silent data loss.`
      );
    }

    const record = value as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, '__idStudioType')) {
      const escapedEntries: Array<[string, unknown]> = [];
      for (const [k, v] of Object.entries(record)) {
        escapedEntries.push([k, encodeValueSync(v, seen)]);
      }
      return { __idStudioType: 'EscapedObject', entries: escapedEntries };
    }

    const plain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      plain[k] = encodeValueSync(v, seen);
    }
    return plain;
  } finally {
    seen.delete(obj);
  }
}

async function encodeValueAsync(value: unknown, seen: WeakSet<object>): Promise<unknown> {
  if (value === null) return null;

  const t = typeof value;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'undefined') return { __idStudioType: 'Undefined' };
  if (t === 'bigint') return { __idStudioType: 'BigInt', value: (value as bigint).toString() };
  if (t === 'number') {
    const num = value as number;
    if (Number.isFinite(num)) {
      return Object.is(num, -0) ? 0 : num;
    }
    if (Number.isNaN(num)) return { __idStudioType: 'NumberSpecial', value: 'NaN' };
    return { __idStudioType: 'NumberSpecial', value: num > 0 ? 'Infinity' : '-Infinity' };
  }
  if (t === 'function' || t === 'symbol') {
    throw new Error(`Unsupported non-serializable value type in backup: ${t}`);
  }
  if (t !== 'object') {
    throw new Error(`Unsupported value type in backup: ${t}`);
  }

  const obj = value as object;
  if (seen.has(obj)) {
    throw new Error('Circular reference detected in IndexedDB record.');
  }
  seen.add(obj);

  try {
    const tag = getObjectTag(value);

    if (tag === '[object File]' || (typeof File !== 'undefined' && value instanceof File)) {
      const f = value as File;
      const buf = new Uint8Array(await f.arrayBuffer());
      return {
        __idStudioType: 'File',
        name: f.name,
        mimeType: f.type || '',
        lastModified: f.lastModified,
        data: uint8ToBase64(buf),
      };
    }

    if (tag === '[object Blob]' || (typeof Blob !== 'undefined' && value instanceof Blob)) {
      const b = value as Blob;
      const buf = new Uint8Array(await b.arrayBuffer());
      return {
        __idStudioType: 'Blob',
        mimeType: b.type || '',
        data: uint8ToBase64(buf),
      };
    }

    if (value instanceof Date || tag === '[object Date]') {
      const d = value as Date;
      return {
        __idStudioType: 'Date',
        value: Number.isNaN(d.getTime()) ? 'Invalid' : d.toISOString(),
      };
    }

    if (value instanceof RegExp || tag === '[object RegExp]') {
      const r = value as RegExp;
      return {
        __idStudioType: 'RegExp',
        source: r.source,
        flags: r.flags,
      };
    }

    if (value instanceof DataView || tag === '[object DataView]') {
      const dv = value as DataView;
      const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      return {
        __idStudioType: 'DataView',
        data: uint8ToBase64(bytes),
      };
    }

    if (ArrayBuffer.isView(value)) {
      const view = value as ArrayBufferView;
      const ctorName = tag.slice(8, -1);
      if (!(ctorName in TYPED_ARRAY_CONSTRUCTORS)) {
        throw new Error(`Unsupported ArrayBufferView type in backup: ${ctorName}`);
      }
      const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      return {
        __idStudioType: ctorName === 'Uint8Array' ? 'Uint8Array' : 'TypedArray',
        ctor: ctorName,
        data: uint8ToBase64(bytes),
      };
    }

    if (value instanceof ArrayBuffer || tag === '[object ArrayBuffer]') {
      return {
        __idStudioType: 'ArrayBuffer',
        data: uint8ToBase64(new Uint8Array(value as ArrayBuffer)),
      };
    }

    if (Array.isArray(value)) {
      const out: unknown[] = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        out[i] = i in value ? await encodeValueAsync(value[i], seen) : { __idStudioType: 'Undefined' };
      }
      return out;
    }

    if (value instanceof Set || tag === '[object Set]') {
      const items: unknown[] = [];
      for (const item of (value as Set<unknown>).values()) {
        items.push(await encodeValueAsync(item, seen));
      }
      return { __idStudioType: 'Set', items };
    }

    if (value instanceof Map || tag === '[object Map]') {
      const entries: Array<[unknown, unknown]> = [];
      for (const [k, v] of (value as Map<unknown, unknown>).entries()) {
        entries.push([await encodeValueAsync(k, seen), await encodeValueAsync(v, seen)]);
      }
      return { __idStudioType: 'Map', entries };
    }

    if (value instanceof Error || tag === '[object Error]') {
      const errObj = value as Error;
      return {
        __idStudioType: 'Error',
        name: errObj.name || 'Error',
        message: errObj.message || '',
        stack: typeof errObj.stack === 'string' ? errObj.stack : undefined,
      };
    }

    if (!isPlainObject(obj)) {
      const ctorName = (obj as { constructor?: { name?: string } }).constructor?.name || tag;
      throw new Error(
        `Unsupported non-plain object in IndexedDB record (${ctorName}). Backup aborted to prevent silent data loss.`
      );
    }

    const record = value as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, '__idStudioType')) {
      const escapedEntries: Array<[string, unknown]> = [];
      for (const [k, v] of Object.entries(record)) {
        escapedEntries.push([k, await encodeValueAsync(v, seen)]);
      }
      return { __idStudioType: 'EscapedObject', entries: escapedEntries };
    }

    const plain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      plain[k] = await encodeValueAsync(v, seen);
    }
    return plain;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Synchronous typed JSON encoder for non-Blob/File structured values.
 * Rejects unsupported types, functions, symbols, circular references, Blobs/Files,
 * and non-plain objects cleanly instead of silently downgrading to `{}`.
 */
export function serializeTypedValue(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  return encodeTypedSyncOrRejectBlob(value, seen, false);
}

/**
 * Asynchronous typed JSON encoder supporting everything in `serializeTypedValue`
 * PLUS `Blob` and `File` binary preservation.
 */
export async function serializeTypedValueAsync(
  value: unknown,
  seen: WeakSet<object> = new WeakSet()
): Promise<unknown> {
  return encodeTypedSyncOrRejectBlob(value, seen, true);
}

export function deserializeTypedValue(encoded: unknown): unknown {
  if (encoded === null || typeof encoded !== 'object') {
    return encoded;
  }

  if (Array.isArray(encoded)) {
    return encoded.map((item) => deserializeTypedValue(item));
  }

  const obj = encoded as Record<string, unknown>;
  const marker = obj.__idStudioType;

  if (typeof marker === 'string') {
    switch (marker) {
      case 'Undefined':
        return undefined;
      case 'BigInt':
        return BigInt(String(obj.value));
      case 'NumberSpecial':
        if (obj.value === 'NaN') return Number.NaN;
        if (obj.value === 'Infinity') return Number.POSITIVE_INFINITY;
        if (obj.value === '-Infinity') return Number.NEGATIVE_INFINITY;
        throw new Error(`Invalid NumberSpecial tag: ${String(obj.value)}`);
      case 'Date':
        return obj.value === 'Invalid' ? new Date(Number.NaN) : new Date(String(obj.value));
      case 'RegExp':
        return new RegExp(String(obj.source ?? ''), String(obj.flags ?? ''));
      case 'Uint8Array':
        return base64ToUint8(String(obj.data ?? ''));
      case 'TypedArray': {
        const ctorName = String(obj.ctor || '');
        const Ctor = TYPED_ARRAY_CONSTRUCTORS[ctorName];
        if (!Ctor) {
          throw new Error(`Unsupported TypedArray constructor in backup: ${ctorName}`);
        }
        const bytes = base64ToUint8(String(obj.data ?? ''));
        const alignedBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        return new Ctor(alignedBuffer);
      }
      case 'DataView': {
        const bytes = base64ToUint8(String(obj.data ?? ''));
        const alignedBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        return new DataView(alignedBuffer);
      }
      case 'ArrayBuffer': {
        const bytes = base64ToUint8(String(obj.data ?? ''));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
      case 'Blob': {
        if (typeof Blob === 'undefined') {
          throw new Error('Blob constructor is unavailable in this environment.');
        }
        const bytes = base64ToUint8(String(obj.data ?? ''));
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        return new Blob([ab], { type: String(obj.mimeType ?? '') });
      }
      case 'File': {
        const bytes = base64ToUint8(String(obj.data ?? ''));
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const name = String(obj.name ?? 'file');
        const mimeType = String(obj.mimeType ?? '');
        const lastModified =
          typeof obj.lastModified === 'number' ? obj.lastModified : Date.now();
        if (typeof File !== 'undefined') {
          return new File([ab], name, { type: mimeType, lastModified });
        }
        if (typeof Blob !== 'undefined') {
          return new Blob([ab], { type: mimeType });
        }
        throw new Error('File/Blob constructors are unavailable in this environment.');
      }
      case 'Error': {
        const name = String(obj.name || 'Error');
        const message = String(obj.message || '');
        const err =
          name === 'TypeError'
            ? new TypeError(message)
            : name === 'RangeError'
            ? new RangeError(message)
            : new Error(message);
        err.name = name;
        if (typeof obj.stack === 'string') {
          err.stack = obj.stack;
        }
        return err;
      }
      case 'Set':
        return new Set(
          Array.isArray(obj.items) ? obj.items.map((item) => deserializeTypedValue(item)) : []
        );
      case 'Map':
        return new Map(
          Array.isArray(obj.entries)
            ? obj.entries.map((pair: any) => [
                deserializeTypedValue(pair[0]),
                deserializeTypedValue(pair[1]),
              ])
            : []
        );
      case 'EscapedObject': {
        const restored: Record<string, unknown> = {};
        if (Array.isArray(obj.entries)) {
          for (const [k, v] of obj.entries as Array<[string, unknown]>) {
            restored[k] = deserializeTypedValue(v);
          }
        }
        return restored;
      }
      default:
        throw new Error(`Unknown typed backup marker: ${marker}`);
    }
  }

  const plain: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    plain[k] = deserializeTypedValue(v);
  }
  return plain;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode.apply(null, Array.from(slice)));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function sanitizeStoreFileName(storeName: string): string {
  const safe = storeName.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `stores/${safe}.json`;
}

async function computeCanonicalPayloadHash(params: {
  formatVersion: number;
  dbName: string;
  dbVersion: number;
  stores: BackupStoreManifestEntry[];
  localStorageSha256: string;
}): Promise<string> {
  const canonical = JSON.stringify({
    formatVersion: params.formatVersion,
    dbName: params.dbName,
    dbVersion: params.dbVersion,
    stores: params.stores.map((s) => ({
      name: s.name,
      file: s.file,
      keyPath: s.keyPath,
      autoIncrement: s.autoIncrement,
      hasOutOfLineKeys: s.hasOutOfLineKeys,
      recordCount: s.recordCount,
      sha256: s.sha256,
    })),
    localStorageSha256: params.localStorageSha256,
  });
  return sha256Hex(canonical);
}

export async function buildBackupArchive(params: {
  stores: RawStoreDump[];
  localStorageEntries: Record<string, string>;
  dbName: string;
  dbVersion: number;
  sourcePlatform: string;
  createdAt?: string;
  onProgress?: (stage: string, percent: number) => void;
}): Promise<{ zipBytes: Uint8Array; manifest: BackupManifest }> {
  const {
    stores,
    localStorageEntries,
    dbName,
    dbVersion,
    sourcePlatform,
    createdAt = new Date().toISOString(),
    onProgress,
  } = params;

  const zip = new JSZip();
  const manifestStores: BackupStoreManifestEntry[] = [];
  let totalRecords = 0;

  const sortedStores = [...stores].sort((a, b) => a.name.localeCompare(b.name));

  for (let sIdx = 0; sIdx < sortedStores.length; sIdx++) {
    const storeDump = sortedStores[sIdx];
    const encodedEntries: Array<{ key: unknown; value: unknown }> = [];

    for (let i = 0; i < storeDump.entries.length; i++) {
      const entry = storeDump.entries[i];
      assertValidIdbKey(entry.key, `${storeDump.name}.entries[${i}].key`);
      encodedEntries.push({
        key: await serializeTypedValueAsync(entry.key),
        value: await serializeTypedValueAsync(entry.value),
      });
      if ((i + 1) % 500 === 0) {
        await yieldToMain();
      }
    }

    const filePath = sanitizeStoreFileName(storeDump.name);
    const storeJson = JSON.stringify({
      storeName: storeDump.name,
      keyPath: storeDump.keyPath,
      autoIncrement: storeDump.autoIncrement,
      entries: encodedEntries,
    });
    const storeSha = await sha256Hex(storeJson);

    zip.file(filePath, storeJson);

    manifestStores.push({
      name: storeDump.name,
      file: filePath,
      keyPath: storeDump.keyPath,
      autoIncrement: storeDump.autoIncrement,
      hasOutOfLineKeys: storeDump.keyPath === null,
      recordCount: encodedEntries.length,
      sha256: storeSha,
    });
    totalRecords += encodedEntries.length;

    if (onProgress) {
      const pct = 40 + Math.round(((sIdx + 1) / Math.max(1, sortedStores.length)) * 35);
      onProgress(`Packaging ${storeDump.name}...`, pct);
    }
    await yieldToMain();
  }

  // Filter localStorage through allowlist as defense-in-depth
  const filteredLs: Record<string, string> = {};
  for (const [k, v] of Object.entries(localStorageEntries)) {
    if (isAllowedAppLocalStorageKey(k) && typeof v === 'string') {
      filteredLs[k] = v;
    }
  }
  const lsFile = 'local_storage.json';
  const lsJson = JSON.stringify({ entries: filteredLs });
  const lsSha = await sha256Hex(lsJson);
  zip.file(lsFile, lsJson);

  const payloadSha256 = await computeCanonicalPayloadHash({
    formatVersion: BACKUP_FORMAT_VERSION,
    dbName,
    dbVersion,
    stores: manifestStores,
    localStorageSha256: lsSha,
  });

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT_ID,
    formatVersion: BACKUP_FORMAT_VERSION,
    appId: BACKUP_APP_ID,
    sourcePlatform,
    createdAt,
    dbName,
    dbVersion,
    stores: manifestStores,
    totalRecords,
    localStorageFile: lsFile,
    localStorageCount: Object.keys(filteredLs).length,
    localStorageSha256: lsSha,
    payloadSha256,
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  onProgress?.('Compressing & verifying archive...', 85);
  const zipBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  // Self-verify generated archive by parsing and validating checksums
  const verified = await parseAndValidateBackupArchive(zipBytes, { maxSupportedDbVersion: dbVersion });
  if (verified.manifest.payloadSha256 !== payloadSha256 || verified.manifest.totalRecords !== totalRecords) {
    throw new Error('Generated backup failed post-generation integrity verification.');
  }

  onProgress?.('Backup verified successfully', 95);
  return { zipBytes, manifest };
}

export async function parseAndValidateBackupArchive(
  input: ArrayBuffer | Uint8Array | Blob,
  options?: { maxSupportedDbVersion?: number }
): Promise<ValidatedBackupArchive> {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(await input.arrayBuffer());

  if (bytes.byteLength === 0) {
    throw new Error('Backup file is empty.');
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error('Invalid or corrupted backup ZIP file.');
  }

  const manifestEntry = zip.file('manifest.json');
  if (!manifestEntry) {
    throw new Error('Backup archive is missing manifest.json.');
  }

  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(await manifestEntry.async('string')) as BackupManifest;
  } catch {
    throw new Error('Backup manifest.json is corrupted or unreadable.');
  }

  if (manifest.format !== BACKUP_FORMAT_ID) {
    throw new Error(`Unsupported backup format: ${String(manifest.format || 'unknown')}.`);
  }
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported backup format version: ${String(manifest.formatVersion)}.`);
  }
  if (manifest.appId !== BACKUP_APP_ID) {
    throw new Error(`Backup belongs to a different application (${String(manifest.appId)}).`);
  }
  if (manifest.dbName !== EXPECTED_IDB_NAME) {
    throw new Error(
      `Incompatible IndexedDB database (${String(manifest.dbName)}). Expected ${EXPECTED_IDB_NAME}.`
    );
  }
  if (
    typeof manifest.dbVersion !== 'number' ||
    !Number.isInteger(manifest.dbVersion) ||
    manifest.dbVersion < 1
  ) {
    throw new Error('Invalid database version in backup manifest.');
  }
  if (
    options?.maxSupportedDbVersion !== undefined &&
    manifest.dbVersion > options.maxSupportedDbVersion
  ) {
    throw new Error(
      `Backup database version (v${manifest.dbVersion}) is newer than this app supports (v${options.maxSupportedDbVersion}). Please update ID STUDIO before restoring.`
    );
  }
  if (!Array.isArray(manifest.stores)) {
    throw new Error('Backup manifest stores list is invalid.');
  }

  // Validate localStorage checksum & entries
  const lsEntry = zip.file(manifest.localStorageFile || 'local_storage.json');
  if (!lsEntry) {
    throw new Error('Backup archive is missing local_storage.json.');
  }
  const lsRaw = await lsEntry.async('string');
  const computedLsSha = await sha256Hex(lsRaw);
  if (computedLsSha !== manifest.localStorageSha256) {
    throw new Error('localStorage integrity check failed (checksum mismatch).');
  }

  let parsedLs: { entries?: Record<string, unknown> };
  try {
    parsedLs = JSON.parse(lsRaw);
  } catch {
    throw new Error('local_storage.json is corrupted.');
  }
  const rawLsEntries =
    parsedLs?.entries && typeof parsedLs.entries === 'object' ? parsedLs.entries : {};
  const localStorageEntries: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawLsEntries)) {
    if (isAllowedAppLocalStorageKey(k) && typeof v === 'string') {
      localStorageEntries[k] = v;
    }
  }

  // Validate every store file checksum, count, key validity & typed decoding
  const validatedStores: ValidatedBackupStore[] = [];
  let countedTotal = 0;

  for (const storeMeta of manifest.stores) {
    const storeZipEntry = zip.file(storeMeta.file);
    if (!storeZipEntry) {
      throw new Error(`Backup archive is incomplete: missing ${storeMeta.file}`);
    }
    const storeRaw = await storeZipEntry.async('string');
    const storeSha = await sha256Hex(storeRaw);
    if (storeSha !== storeMeta.sha256) {
      throw new Error(`Integrity check failed for store '${storeMeta.name}' (checksum mismatch).`);
    }

    let parsedStore: { storeName?: string; entries?: Array<{ key: unknown; value: unknown }> };
    try {
      parsedStore = JSON.parse(storeRaw);
    } catch {
      throw new Error(`Store data for '${storeMeta.name}' is corrupted JSON.`);
    }

    if (!Array.isArray(parsedStore.entries)) {
      throw new Error(`Store '${storeMeta.name}' entries list is invalid.`);
    }
    if (parsedStore.entries.length !== storeMeta.recordCount) {
      throw new Error(
        `Record count mismatch for '${storeMeta.name}': expected ${storeMeta.recordCount}, found ${parsedStore.entries.length}.`
      );
    }

    const decodedEntries: Array<{ key: unknown; value: unknown }> = [];
    for (let i = 0; i < parsedStore.entries.length; i++) {
      const item = parsedStore.entries[i];
      const decodedKey = deserializeTypedValue(item.key);
      assertValidIdbKey(decodedKey, `${storeMeta.name}.entries[${i}].key`);
      decodedEntries.push({
        key: decodedKey,
        value: deserializeTypedValue(item.value),
      });
      if ((i + 1) % 500 === 0) {
        await yieldToMain();
      }
    }

    countedTotal += decodedEntries.length;
    validatedStores.push({
      meta: storeMeta,
      entries: decodedEntries,
    });
  }

  if (countedTotal !== manifest.totalRecords) {
    throw new Error(
      `Total record count mismatch: expected ${manifest.totalRecords}, found ${countedTotal}.`
    );
  }

  const expectedPayloadSha = await computeCanonicalPayloadHash({
    formatVersion: manifest.formatVersion,
    dbName: manifest.dbName,
    dbVersion: manifest.dbVersion,
    stores: manifest.stores,
    localStorageSha256: manifest.localStorageSha256,
  });

  if (expectedPayloadSha !== manifest.payloadSha256) {
    throw new Error('Master backup payload integrity verification failed.');
  }

  return {
    manifest,
    stores: validatedStores,
    localStorageEntries,
    archiveByteLength: bytes.byteLength,
  };
}
