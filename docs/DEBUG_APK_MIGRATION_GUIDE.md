# Old Debug APK Data Migration Guide (Windows PC + USB Debugging)

This guide explains how to extract a read-only backup ZIP from an **already-installed Debug APK (`com.ironarpit.idstudio`)** using USB Debugging (`adb` + WebView DevTools).

> **CRITICAL SAFETY RULE:** **NEVER** uninstall or clear app data on your primary phone's old Debug APK based solely on ZIP creation or checksum verification. Checksums only prove the `.zip` file wasn't corrupted on disk—they do **NOT** prove end-to-end device migration until the backup is restored on a test device and its records are independently verified.

---

## Prerequisites

1. **Windows PC** with **Node.js 22+** and **Android Platform Tools (`adb.exe`)** in `PATH`.
2. **Android phone** connected via USB with **Developer Options -> USB Debugging** enabled and unlocked ("Allow USB debugging" accepted).
3. Only the target phone connected to the PC, running an installed **Debuggable (`DEBUGGABLE = true`)** build of `com.ironarpit.idstudio`.
4. Leave ID STUDIO **open and idle** during extraction so records are not modified mid-read.

---

## Step-by-Step Procedure

### Step 1 — Run the Read-Only Chunked Extractor on Windows PC

```bash
npm run migrate:debug-apk -- --out ./backups
```

What the script checks and executes automatically:
1. Locks strictly to the exact running PID of `com.ironarpit.idstudio` (`webview_devtools_remote_<pid>`) and verifies the exact `https://localhost` page target (refusing mismatched or ambiguous WebViews).
2. Saves a cold `app_webview` filesystem `.tar` snapshot if permitted by the device ROM.
3. Reads IndexedDB metadata and initial record counts per store, then extracts large stores in 350-record key-range batches (`IDBKeyRange.lowerBound`).
4. Re-reads store record counts after extraction and aborts if any store count changed or returned incomplete entries.
5. Writes `ID_STUDIO_FULL_BACKUP_YYYY-MM-DD_HH-mm.zip` and re-verifies every SHA-256 checksum on disk.

### Step 2 — Verify Migration on a Test Device FIRST (Before Touching the Primary Phone)

1. Copy `ID_STUDIO_FULL_BACKUP_*.zip` onto a **secondary test Android device** (or Windows desktop test instance) running the new Release build.
2. Open **Admin Settings -> Data Safety -> RESTORE ALL DATA** and select the `.zip` archive.
3. Independently verify inside the test device UI (and after a full app restart):
   - Total SKU count and Stock Report file/date.
   - Stock Variations and Search/Barcode resolution.
   - Barcode Master mapping count & saved Barcode Overrides.
   - Purchase Responsibility Master count & product contact lookups.
   - Focus IQ (Core & Non-Core) and Floor IQ audit sessions / Near Expiry batches.

### Step 3 — Upgrade the Primary Phone Only After Test Verification

1. Keep the verified `.zip` stored safely in at least two locations (Windows PC + phone Downloads/Drive).
2. First attempt an in-place upgrade if signing keys match; only remove an incompatible-signature Debug APK **after** you have confirmed a clean restore on a test device/build.

---

## Honest Technical Limitations & Blockers

1. **Non-debuggable APKs:** Android blocks `adb run-as` and WebView DevTools on non-debuggable builds. If an installed APK has `DEBUGGABLE = false` and lacks the in-app backup button, this script stops safely without touching data.
2. **OEM `run-as` blocks:** Vendor ROMs sometimes block `adb run-as`; the cold `.tar` snapshot is skipped gracefully while DevTools extraction continues.
3. **Not proven until physically restored:** No emulator or checksum check guarantees a real device's Android scoped storage or WebView quota behavior until verified on physical hardware.
