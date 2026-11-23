#!/usr/bin/env node
/**
 * ID STUDIO — Windows/Desktop Debug APK Migration Helper (Read-Only Extractor)
 *
 * Safely extracts all offline IndexedDB (`BSMIQOfflineOnlyDB_v1`) stores and
 * app localStorage settings from an already-installed Debug APK on Android over
 * USB Debugging (ADB + WebView DevTools), using chunked pagination for large
 * catalogs and before/after record-count consistency checks.
 *
 * IMPORTANT:
 *   - Archive checksum verification only confirms the ZIP file was written intact.
 *   - NEVER uninstall or clear data on the primary device's old APK based only
 *     on script output or ZIP checksums!
 *   - First restore this ZIP onto a separate test device or verified release
 *     test environment and independently confirm SKU counts, Barcode Master,
 *     Purchase contacts, Focus lists, and audits before retiring the old APK.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

const APP_ID = 'com.ironarpit.idstudio';
const EXPECTED_DB_NAME = 'BSMIQOfflineOnlyDB_v1';
const EXPECTED_ORIGIN = 'https://localhost';
const BACKUP_FORMAT_ID = 'id-studio-offline-backup';
const BACKUP_FORMAT_VERSION = 1;
const BATCH_SIZE = 350;

function parseArgs(argv) {
  const opts = {
    outDir: process.cwd(),
    port: 9222,
    skipSnapshot: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]) || 9222;
    } else if (arg === '--skip-snapshot') {
      opts.skipSnapshot = true;
    }
  }
  return opts;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function formatTimestampForFile(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

function runAdb(args, options = {}) {
  return execFileSync('adb', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function runAdbBuffer(args) {
  return execFileSync('adb', args, {
    encoding: 'buffer',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertPreconditions() {
  if (typeof WebSocket === 'undefined' || typeof fetch === 'undefined') {
    throw new Error('Node.js 22+ is required (built-in fetch and WebSocket APIs missing).');
  }

  try {
    runAdb(['version']);
  } catch {
    throw new Error(
      'Android ADB (`adb`) was not found in PATH. Install Android Platform Tools and ensure `adb.exe` is in your PATH.'
    );
  }

  const devicesRaw = runAdb(['devices']);
  const lines = devicesRaw
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean);

  const authorized = lines.filter((l) => /\tdevice$/.test(l));
  const unauthorized = lines.filter((l) => /\tunauthorized$/.test(l));

  if (unauthorized.length > 0 && authorized.length === 0) {
    throw new Error(
      'Android device is unauthorized. Unlock your phone and tap "Allow USB debugging" on the prompt.'
    );
  }
  if (authorized.length === 0) {
    throw new Error(
      'No authorized Android device found over ADB. Connect USB cable, enable Developer Options -> USB Debugging, and re-run.'
    );
  }
  if (authorized.length > 1) {
    throw new Error(
      `Multiple Android devices connected (${authorized.length}). Keep only the target device plugged in and re-run.`
    );
  }

  const serial = authorized[0].split(/\s+/)[0];
  console.log(`Connected device: ${serial}`);

  let dumpsys = '';
  try {
    dumpsys = runAdb(['shell', 'dumpsys', 'package', APP_ID]);
  } catch {
    throw new Error(`Package ${APP_ID} could not be inspected via ADB.`);
  }

  if (!dumpsys || dumpsys.includes('Unable to find package') || !dumpsys.includes(`Package [${APP_ID}]`)) {
    throw new Error(`ID STUDIO (${APP_ID}) is not installed on this Android device.`);
  }

  const vcMatch = dumpsys.match(/versionCode=(\d+)/);
  const vnMatch = dumpsys.match(/versionName=([^\s]+)/);
  const isDebuggable = /pkgFlags=\[[^\]]*DEBUGGABLE/i.test(dumpsys) || /flags=\[[^\]]*DEBUGGABLE/i.test(dumpsys);

  console.log(
    `Installed app: ${APP_ID} | versionCode=${vcMatch?.[1] || 'unknown'} | versionName=${vnMatch?.[1] || 'unknown'} | debuggable=${isDebuggable}`
  );

  if (!isDebuggable) {
    throw new Error(
      [
        `Installed APK (${APP_ID}) is NOT debuggable (non-debug build).`,
        'Android blocks `adb run-as` and WebView DevTools inspection on non-debuggable builds.',
        'If this app version includes "Backup All Data" in Settings, use the in-app backup instead.',
        'DO NOT uninstall or clear app data.',
      ].join('\n')
    );
  }
}

function tryColdSnapshot(outDir, stamp) {
  const snapshotPath = path.join(outDir, `ID_STUDIO_RAW_WEBVIEW_SNAPSHOT_${stamp}.tar`);
  console.log('Attempting cold WebView filesystem snapshot (`adb run-as`)...');
  try {
    const tarBuf = runAdbBuffer(['exec-out', 'run-as', APP_ID, 'tar', '-cf', '-', 'app_webview']);
    if (!tarBuf || tarBuf.length < 512) {
      throw new Error('Snapshot archive returned too few bytes or error text.');
    }
    const headText = tarBuf.subarray(0, 128).toString('utf8');
    if (headText.includes('run-as:') || headText.includes('Permission denied')) {
      throw new Error(headText.trim());
    }
    fs.writeFileSync(snapshotPath, tarBuf);
    console.log(`Cold snapshot saved: ${snapshotPath} (${tarBuf.length.toLocaleString()} bytes)`);
    return snapshotPath;
  } catch (err) {
    console.warn(
      `Notice: Cold run-as snapshot unavailable on this device/ROM (${err.message}). Proceeding with strict PID-locked WebView DevTools extraction.`
    );
    return null;
  }
}

function findWebViewSockets() {
  const unixText = runAdb(['shell', 'cat', '/proc/net/unix']);
  const matches = new Set();
  for (const line of unixText.split(/\r?\n/)) {
    const m = line.match(/@(webview_devtools_remote_\d+)/);
    if (m) matches.add(m[1]);
  }
  return Array.from(matches);
}

function getExactAppPid() {
  try {
    const pidOut = runAdb(['shell', 'pidof', APP_ID]).trim();
    if (!pidOut) return '';
    const pids = pidOut.split(/\s+/).filter((p) => /^\d+$/.test(p));
    if (pids.length > 1) {
      throw new Error(
        `Multiple running processes found for ${APP_ID} (${pids.join(', ')}). Force-stop duplicate instances, reopen ID STUDIO cleanly, and retry.`
      );
    }
    return pids[0] || '';
  } catch (err) {
    if (err?.message?.includes('Multiple running processes')) throw err;
    return '';
  }
}

async function ensureExactAppWebViewSocket() {
  let appPid = getExactAppPid();
  let sockets = findWebViewSockets();

  if (appPid && sockets.includes(`webview_devtools_remote_${appPid}`)) {
    return { socketName: `webview_devtools_remote_${appPid}`, pid: appPid };
  }

  if (!appPid) {
    console.log('ID STUDIO is not running on the phone. Launching app to initialize its WebView...');
    runAdb(['shell', 'monkey', '-p', APP_ID, '-c', 'android.intent.category.LAUNCHER', '1']);
    for (let attempt = 0; attempt < 20; attempt++) {
      await sleep(1000);
      appPid = getExactAppPid();
      sockets = findWebViewSockets();
      if (appPid && sockets.includes(`webview_devtools_remote_${appPid}`)) {
        return { socketName: `webview_devtools_remote_${appPid}`, pid: appPid };
      }
    }
  }

  throw new Error(
    `Could not match an exact WebView DevTools socket for ${APP_ID} (pid=${appPid || 'none'}, active sockets=${sockets.join(', ') || 'none'}). Unlock your phone, keep ID STUDIO open in the foreground, and retry.`
  );
}

async function cdpEvaluate(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timeout = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(
        new Error('Timed out waiting for WebView DevTools response. Keep phone unlocked with ID STUDIO open.')
      );
    }, 60000);

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression,
            awaitPromise: true,
            returnByValue: true,
          },
        })
      );
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.id !== 1) return;
        clearTimeout(timeout);
        ws.close();
        if (msg.error) {
          reject(new Error(msg.error.message || 'CDP evaluation error'));
          return;
        }
        if (msg.result?.exceptionDetails) {
          const text =
            msg.result.exceptionDetails.exception?.description ||
            msg.result.exceptionDetails.text ||
            'WebView script exception';
          reject(new Error(text));
          return;
        }
        resolve(msg.result?.result?.value);
      } catch (err) {
        clearTimeout(timeout);
        try { ws.close(); } catch {}
        reject(err);
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timeout);
      reject(new Error(`WebSocket connection to WebView failed: ${err?.message || 'unknown error'}`));
    });
  });
}

// Shared browser-side codec & read-only DB opener helper injected into each CDP call
const SHARED_BROWSER_CODEC_JS = `
  const EXPECTED_ORIGIN = '${EXPECTED_ORIGIN}';
  const DB_NAME = '${EXPECTED_DB_NAME}';

  function assertExpectedOrigin() {
    if (location.origin !== EXPECTED_ORIGIN) {
      throw new Error('Unexpected WebView origin: ' + location.origin + ' (expected ' + EXPECTED_ORIGIN + ')');
    }
  }

  function uint8ToBase64(bytes) {
    const parts = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
      parts.push(String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000))));
    }
    return btoa(parts.join(''));
  }

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const TYPED_ARRAYS = new Set([
    'Int8Array','Uint8Array','Uint8ClampedArray','Int16Array','Uint16Array',
    'Int32Array','Uint32Array','Float32Array','Float64Array','BigInt64Array','BigUint64Array'
  ]);

  function getTag(v) {
    return Object.prototype.toString.call(v);
  }

  function isPlain(v) {
    const p = Object.getPrototypeOf(v);
    return p === Object.prototype || p === null;
  }

  async function encodeTypedAsync(val, seen = new WeakSet()) {
    if (val === null) return null;
    const t = typeof val;
    if (t === 'string' || t === 'boolean') return val;
    if (t === 'undefined') return { __idStudioType: 'Undefined' };
    if (t === 'bigint') return { __idStudioType: 'BigInt', value: val.toString() };
    if (t === 'number') {
      if (Number.isFinite(val)) return Object.is(val, -0) ? 0 : val;
      if (Number.isNaN(val)) return { __idStudioType: 'NumberSpecial', value: 'NaN' };
      return { __idStudioType: 'NumberSpecial', value: val > 0 ? 'Infinity' : '-Infinity' };
    }
    if (t === 'function' || t === 'symbol') {
      throw new Error('Non-serializable value type: ' + t);
    }
    if (seen.has(val)) throw new Error('Circular reference in IndexedDB record');
    seen.add(val);
    try {
      const tag = getTag(val);
      if (tag === '[object File]' || (typeof File !== 'undefined' && val instanceof File)) {
        const bytes = new Uint8Array(await val.arrayBuffer());
        return { __idStudioType: 'File', name: val.name, mimeType: val.type || '', lastModified: val.lastModified, data: uint8ToBase64(bytes) };
      }
      if (tag === '[object Blob]' || (typeof Blob !== 'undefined' && val instanceof Blob)) {
        const bytes = new Uint8Array(await val.arrayBuffer());
        return { __idStudioType: 'Blob', mimeType: val.type || '', data: uint8ToBase64(bytes) };
      }
      if (val instanceof Date || tag === '[object Date]') {
        return { __idStudioType: 'Date', value: isNaN(val.getTime()) ? 'Invalid' : val.toISOString() };
      }
      if (val instanceof RegExp || tag === '[object RegExp]') {
        return { __idStudioType: 'RegExp', source: val.source, flags: val.flags };
      }
      if (val instanceof DataView || tag === '[object DataView]') {
        return { __idStudioType: 'DataView', data: uint8ToBase64(new Uint8Array(val.buffer, val.byteOffset, val.byteLength)) };
      }
      if (ArrayBuffer.isView(val)) {
        const ctor = tag.slice(8, -1);
        if (!TYPED_ARRAYS.has(ctor)) throw new Error('Unsupported ArrayBufferView: ' + ctor);
        const bytes = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
        return { __idStudioType: ctor === 'Uint8Array' ? 'Uint8Array' : 'TypedArray', ctor, data: uint8ToBase64(bytes) };
      }
      if (val instanceof ArrayBuffer || tag === '[object ArrayBuffer]') {
        return { __idStudioType: 'ArrayBuffer', data: uint8ToBase64(new Uint8Array(val)) };
      }
      if (Array.isArray(val)) {
        const out = new Array(val.length);
        for (let i = 0; i < val.length; i++) {
          out[i] = i in val ? await encodeTypedAsync(val[i], seen) : { __idStudioType: 'Undefined' };
        }
        return out;
      }
      if (val instanceof Set || tag === '[object Set]') {
        const items = [];
        for (const item of val.values()) items.push(await encodeTypedAsync(item, seen));
        return { __idStudioType: 'Set', items };
      }
      if (val instanceof Map || tag === '[object Map]') {
        const entries = [];
        for (const [k, v] of val.entries()) entries.push([await encodeTypedAsync(k, seen), await encodeTypedAsync(v, seen)]);
        return { __idStudioType: 'Map', entries };
      }
      if (val instanceof Error || tag === '[object Error]') {
        return { __idStudioType: 'Error', name: val.name || 'Error', message: val.message || '', stack: val.stack };
      }
      if (!isPlain(val)) {
        throw new Error('Unsupported non-plain object in IndexedDB record: ' + (val.constructor?.name || tag));
      }
      if (Object.prototype.hasOwnProperty.call(val, '__idStudioType')) {
        const esc = [];
        for (const [k, v] of Object.entries(val)) esc.push([k, await encodeTypedAsync(v, seen)]);
        return { __idStudioType: 'EscapedObject', entries: esc };
      }
      const out = {};
      for (const [k, v] of Object.entries(val)) out[k] = await encodeTypedAsync(v, seen);
      return out;
    } finally {
      seen.delete(val);
    }
  }

  function decodeKey(encoded) {
    if (encoded === null || typeof encoded !== 'object') return encoded;
    if (Array.isArray(encoded)) return encoded.map(decodeKey);
    const m = encoded.__idStudioType;
    if (m === 'Date') return new Date(encoded.value);
    if (m === 'ArrayBuffer') return base64ToUint8(encoded.data).buffer;
    if (m === 'Uint8Array') return base64ToUint8(encoded.data);
    throw new Error('Unsupported encoded key marker for cursor pagination: ' + String(m));
  }

  async function openDbReadOnly() {
    assertExpectedOrigin();
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME);
      let abortedUpgrade = false;
      req.onupgradeneeded = () => {
        abortedUpgrade = true;
        try { req.transaction.abort(); } catch {}
      };
      req.onsuccess = () => {
        if (abortedUpgrade) {
          try { req.result.close(); } catch {}
          reject(new Error('Database ' + DB_NAME + ' does not exist on this device yet.'));
          return;
        }
        resolve(req.result);
      };
      req.onerror = () => reject(req.error || new Error('Failed opening ' + DB_NAME));
    });
  }
`;

function buildMetadataAndCountsExpr() {
  return `(async function () {
    ${SHARED_BROWSER_CODEC_JS}
    const EXACT_LS_KEYS = new Set([
      'stockscan_theme',
      'stockscan_selected_store',
      'stockscan_cleared_v1',
      'bsm_stock_variations_v1',
      'bsm_table_visible_columns_v3',
      'floor_audit_active_checker',
      'retail_report_presets',
      'retail_report_history',
    ]);
    const LS_PREFIXES = [
      'stockscan_version_',
      'quick_count_mode_',
      'stockscan_',
      'bsm_',
      'floor_audit_',
      'retail_report_',
    ];
    const SENSITIVE_RE = /(token|secret|password|auth|firebase|api_?key|credential|private_?key)/i;
    function isAllowedKey(k) {
      if (!k || k === 'idstudio_last_backup_meta' || k === 'idstudio_restore_recovery_marker_v1') return false;
      if (SENSITIVE_RE.test(k)) return false;
      if (EXACT_LS_KEYS.has(k)) return true;
      return LS_PREFIXES.some((p) => k.startsWith(p));
    }

    const db = await openDbReadOnly();
    try {
      const storeNames = Array.from(db.objectStoreNames).sort();
      const tx = db.transaction(storeNames, 'readonly');
      const stores = [];
      for (const name of storeNames) {
        const s = tx.objectStore(name);
        const count = await new Promise((resolve, reject) => {
          const r = s.count();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        stores.push({
          name,
          keyPath: s.keyPath,
          autoIncrement: s.autoIncrement,
          expectedCount: count,
        });
      }

      const lsEntries = {};
      const lsKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k !== null) lsKeys.push(k);
      }
      lsKeys.sort();
      for (const k of lsKeys) {
        if (isAllowedKey(k)) {
          const v = localStorage.getItem(k);
          if (v !== null) lsEntries[k] = v;
        }
      }

      return {
        origin: location.origin,
        dbName: db.name,
        dbVersion: db.version,
        stores,
        localStorageEntries: lsEntries,
      };
    } finally {
      db.close();
    }
  })()`;
}

function buildStoreBatchExpr(storeName, encodedLastKey, batchSize) {
  const argsJson = JSON.stringify({ storeName, encodedLastKey, batchSize });
  return `(async function () {
    ${SHARED_BROWSER_CODEC_JS}
    const { storeName, encodedLastKey, batchSize } = ${argsJson};
    const db = await openDbReadOnly();
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const range = encodedLastKey !== null && encodedLastKey !== undefined
        ? IDBKeyRange.lowerBound(decodeKey(encodedLastKey), true)
        : undefined;

      const rawItems = await new Promise((resolve, reject) => {
        const list = [];
        const curReq = store.openCursor(range);
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (!cursor) {
            resolve({ list, hasMore: false });
            return;
          }
          list.push({ key: cursor.key, value: cursor.value });
          if (list.length >= batchSize) {
            resolve({ list, hasMore: true });
            return;
          }
          cursor.continue();
        };
        curReq.onerror = () => reject(curReq.error || new Error('Cursor failed on ' + storeName));
      });

      const entries = [];
      let nextEncodedLastKey = null;
      for (const item of rawItems.list) {
        const ek = await encodeTypedAsync(item.key);
        const ev = await encodeTypedAsync(item.value);
        entries.push({ key: ek, value: ev });
        nextEncodedLastKey = ek;
      }

      return {
        entries,
        hasMore: rawItems.hasMore,
        nextEncodedLastKey,
      };
    } finally {
      db.close();
    }
  })()`;
}

function buildFinalCountsCheckExpr() {
  return `(async function () {
    ${SHARED_BROWSER_CODEC_JS}
    const db = await openDbReadOnly();
    try {
      const storeNames = Array.from(db.objectStoreNames).sort();
      const tx = db.transaction(storeNames, 'readonly');
      const counts = {};
      for (const name of storeNames) {
        counts[name] = await new Promise((resolve, reject) => {
          const r = tx.objectStore(name).count();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
      }
      return counts;
    } finally {
      db.close();
    }
  })()`;
}

async function selectExactPageTarget(port) {
  const targetsRes = await fetch(`http://127.0.0.1:${port}/json`);
  if (!targetsRes.ok) {
    throw new Error(`DevTools endpoint returned HTTP ${targetsRes.status}`);
  }
  const targets = await targetsRes.json();
  const localhostPages = targets.filter((t) => {
    if (t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
    try {
      return new URL(t.url).origin === EXPECTED_ORIGIN;
    } catch {
      return false;
    }
  });

  if (localhostPages.length === 0) {
    const foundUrls = targets
      .filter((t) => t.type === 'page')
      .map((t) => t.url)
      .join(', ');
    throw new Error(
      `No open ID STUDIO WebView page target with origin ${EXPECTED_ORIGIN} found (found pages: ${foundUrls || 'none'}). Open ID STUDIO on screen cleanly and retry.`
    );
  }
  if (localhostPages.length > 1) {
    throw new Error(
      `Multiple WebView page targets (${localhostPages.length}) matched ${EXPECTED_ORIGIN}. Close duplicate windows/screens inside the app so extraction is unambiguous and retry.`
    );
  }

  return localhostPages[0];
}

async function buildAndVerifyZipFromExtracted(extracted, outPath) {
  const zip = new JSZip();
  const manifestStores = [];
  let totalRecords = 0;

  const sortedStores = [...extracted.stores].sort((a, b) => a.name.localeCompare(b.name));
  for (const s of sortedStores) {
    const safeFile = `stores/${s.name.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`;
    const storeJson = JSON.stringify({
      storeName: s.name,
      keyPath: s.keyPath,
      autoIncrement: s.autoIncrement,
      entries: s.entries,
    });
    const storeSha = sha256Hex(storeJson);
    zip.file(safeFile, storeJson);

    manifestStores.push({
      name: s.name,
      file: safeFile,
      keyPath: s.keyPath,
      autoIncrement: s.autoIncrement,
      hasOutOfLineKeys: s.keyPath === null,
      recordCount: s.entries.length,
      sha256: storeSha,
    });
    totalRecords += s.entries.length;
  }

  const lsJson = JSON.stringify({ entries: extracted.localStorageEntries });
  const lsSha = sha256Hex(lsJson);
  zip.file('local_storage.json', lsJson);

  const canonicalPayload = JSON.stringify({
    formatVersion: BACKUP_FORMAT_VERSION,
    dbName: extracted.dbName,
    dbVersion: extracted.dbVersion,
    stores: manifestStores.map((s) => ({
      name: s.name,
      file: s.file,
      keyPath: s.keyPath,
      autoIncrement: s.autoIncrement,
      hasOutOfLineKeys: s.hasOutOfLineKeys,
      recordCount: s.recordCount,
      sha256: s.sha256,
    })),
    localStorageSha256: lsSha,
  });
  const payloadSha256 = sha256Hex(canonicalPayload);

  const manifest = {
    format: BACKUP_FORMAT_ID,
    formatVersion: BACKUP_FORMAT_VERSION,
    appId: APP_ID,
    sourcePlatform: 'android',
    createdAt: new Date().toISOString(),
    dbName: extracted.dbName,
    dbVersion: extracted.dbVersion,
    stores: manifestStores,
    totalRecords,
    localStorageFile: 'local_storage.json',
    localStorageCount: Object.keys(extracted.localStorageEntries).length,
    localStorageSha256: lsSha,
    payloadSha256,
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  fs.writeFileSync(outPath, zipBuffer);

  // Re-open written file from disk and verify checksums & counts match
  const diskZip = await JSZip.loadAsync(fs.readFileSync(outPath));
  const diskManifest = JSON.parse(await diskZip.file('manifest.json').async('string'));
  const diskLsSha = sha256Hex(await diskZip.file('local_storage.json').async('string'));
  if (diskLsSha !== diskManifest.localStorageSha256) {
    throw new Error('Disk verification failed: localStorage SHA-256 mismatch.');
  }
  for (const st of diskManifest.stores) {
    const raw = await diskZip.file(st.file).async('string');
    if (sha256Hex(raw) !== st.sha256) {
      throw new Error(`Disk verification failed: checksum mismatch on ${st.name}`);
    }
  }

  return { manifest, sizeBytes: zipBuffer.length };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.outDir, { recursive: true });
  const stamp = formatTimestampForFile();

  console.log('=== ID STUDIO — Legacy Debug APK Migration Helper (Read-Only, Chunked) ===');
  assertPreconditions();

  if (!opts.skipSnapshot) {
    tryColdSnapshot(opts.outDir, stamp);
  }

  const { socketName, pid } = await ensureExactAppWebViewSocket();
  console.log(`Locked to exact ID STUDIO WebView socket: ${socketName} (PID ${pid})`);

  let forwarded = false;
  try {
    runAdb(['forward', `tcp:${opts.port}`, `localabstract:${socketName}`]);
    forwarded = true;

    const pageTarget = await selectExactPageTarget(opts.port);
    const wsUrl = pageTarget.webSocketDebuggerUrl;
    console.log(`Target verified: ${pageTarget.url}`);

    // Step 1: Read schema, expected counts before extraction, and localStorage
    const meta = await cdpEvaluate(wsUrl, buildMetadataAndCountsExpr());
    if (!meta || !Array.isArray(meta.stores)) {
      throw new Error('Failed reading IndexedDB metadata from WebView.');
    }

    console.log(
      `Inspecting ${meta.dbName} (v${meta.dbVersion}) across ${meta.stores.length} stores (keep app open & idle while extracting)...`
    );

    // Step 2: Chunked read-only extraction store-by-store
    const extractedStores = [];
    for (const storeMeta of meta.stores) {
      const allEntries = [];
      let lastKey = null;
      let hasMore = storeMeta.expectedCount > 0;

      while (hasMore) {
        const batch = await cdpEvaluate(
          wsUrl,
          buildStoreBatchExpr(storeMeta.name, lastKey, BATCH_SIZE)
        );
        if (!batch || !Array.isArray(batch.entries)) {
          throw new Error(`Incomplete batch returned for store '${storeMeta.name}'.`);
        }
        allEntries.push(...batch.entries);
        hasMore = Boolean(batch.hasMore);
        lastKey = batch.nextEncodedLastKey;
        if (allEntries.length > storeMeta.expectedCount) {
          throw new Error(
            `Database changed mid-extraction in '${storeMeta.name}' (extracted ${allEntries.length} > initial ${storeMeta.expectedCount}). Keep app idle and re-run.`
          );
        }
      }

      if (allEntries.length !== storeMeta.expectedCount) {
        throw new Error(
          `Incomplete extraction in '${storeMeta.name}': expected ${storeMeta.expectedCount}, extracted ${allEntries.length}.`
        );
      }

      if (storeMeta.expectedCount > 0) {
        console.log(`  Extracted ${storeMeta.name}: ${allEntries.length.toLocaleString()} records`);
      }

      extractedStores.push({
        name: storeMeta.name,
        keyPath: storeMeta.keyPath,
        autoIncrement: storeMeta.autoIncrement,
        entries: allEntries,
      });
    }

    // Step 3: Post-extraction consistency check
    const finalCounts = await cdpEvaluate(wsUrl, buildFinalCountsCheckExpr());
    for (const storeMeta of meta.stores) {
      if (finalCounts?.[storeMeta.name] !== storeMeta.expectedCount) {
        throw new Error(
          `Inconsistent snapshot detected for store '${storeMeta.name}': count changed from ${storeMeta.expectedCount} to ${finalCounts?.[storeMeta.name]} during extraction. Keep ID STUDIO idle and retry.`
        );
      }
    }

    const outZipPath = path.join(opts.outDir, `ID_STUDIO_FULL_BACKUP_${stamp}.zip`);
    const { manifest, sizeBytes } = await buildAndVerifyZipFromExtracted(
      {
        dbName: meta.dbName,
        dbVersion: meta.dbVersion,
        stores: extractedStores,
        localStorageEntries: meta.localStorageEntries,
      },
      outZipPath
    );

    console.log('\n=== ARCHIVE WRITTEN & CHECKSUM-VERIFIED ON DISK ===');
    console.log(`Backup ZIP:     ${outZipPath}`);
    console.log(`File Size:      ${sizeBytes.toLocaleString()} bytes`);
    console.log(`DB Version:     ${manifest.dbName} (v${manifest.dbVersion})`);
    console.log(`Total Records:  ${manifest.totalRecords.toLocaleString()} across ${manifest.stores.length} stores`);
    console.log(`localStorage:   ${manifest.localStorageCount} keys`);
    console.log('\nIMPORTANT SAFETY WARNING:');
    console.log('  - Archive checksums ONLY verify the ZIP file was written without corruption.');
    console.log('  - They do NOT prove old-device migration succeeded on a real release build yet.');
    console.log('  - DO NOT UNINSTALL OR CLEAR DATA ON THE OLD DEBUG APK YET.');
    console.log('  - First test restoring this ZIP on a secondary/test device (or test install)');
    console.log('    and independently verify SKUs, Barcode Master, Purchase contacts, Focus');
    console.log('    lists, Floor audits, and Near Expiry batches match before touching the old APK.');
  } finally {
    if (forwarded) {
      try {
        runAdb(['forward', '--remove', `tcp:${opts.port}`]);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

main().catch((err) => {
  console.error('\nMIGRATION HELPER STOPPED:');
  console.error(err?.message || err);
  console.error(
    '\nCRITICAL: Existing app data on the phone was NOT modified or deleted. Do NOT uninstall ID STUDIO.'
  );
  process.exit(1);
});
