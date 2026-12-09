# ID STUDIO — Safe APK & EXE Update System & Signing Guide

This document defines the permanent release signing, GitHub Secrets setup, certificate comparison procedure, and safe in-place upgrade verification for **ID STUDIO** across **Android (`com.ironarpit.idstudio`)** and **Windows Desktop (`ID STUDIO` / NSIS)**.

---

## 1. Permanent Identities (Never Change Across Releases)

| Platform | Preserved Identifier / Value |
| :--- | :--- |
| **Android Package ID** | `com.ironarpit.idstudio` |
| **Android Capacitor Origin** | `https://localhost` (`androidScheme: 'https'`) |
| **Windows Electron App ID** | `com.ironarpit.idstudio` (`electron-builder.yml` & `APP_USER_MODEL_ID`) |
| **Windows NSIS App GUID** | `d9bde53d-092c-5166-8d06-b20a719ab2ec` (`nsis.guid`, UUIDv5 of `com.ironarpit.idstudio`) |
| **Windows Product & Uninstall Display Name** | `ID STUDIO` (`uninstallDisplayName: "${productName}"`) |
| **Windows Electron Origin** | `app://idstudio` |
| **Windows Persistent Partition** | `persist:idstudio` |
| **Windows Uninstall Data Rule** | `deleteAppDataOnUninstall: false` (`%APPDATA%\ID STUDIO` preserved) |
| **Offline IndexedDB** | `BSMIQOfflineOnlyDB_v1` (`DB_VERSION = 18`) |

---

## 2. Creating One Permanent Android Release Keystore (One-Time Setup)

Run this once on your trusted local machine (never inside the repository folder and never commit `.jks` files):

```bash
keytool -genkeypair -v \
  -keystore id-studio-release.jks \
  -alias idstudio \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000
```

Back up `id-studio-release.jks`, its keystore password, alias, and key password in a secure password manager / offline encrypted backup. **Losing this keystore prevents future in-place APK updates.**

### Encode Keystore to Base64 for GitHub Secrets

- **Linux / macOS:**
  ```bash
  base64 -w 0 id-studio-release.jks
  ```
- **Windows PowerShell:**
  ```powershell
  [Convert]::ToBase64String([IO.File]::ReadAllBytes("id-studio-release.jks")) | Set-Clipboard
  ```

---

## 3. Required GitHub Repository Secrets

In your GitHub repository: **Settings -> Secrets and variables -> Actions -> New repository secret**, configure all four secrets:

| Secret Name | Value |
| :--- | :--- |
| `ID_STUDIO_ANDROID_KEYSTORE_BASE64` | Single-line Base64 output of your permanent `id-studio-release.jks` |
| `ID_STUDIO_ANDROID_KEYSTORE_PASSWORD` | Keystore password chosen when creating `id-studio-release.jks` |
| `ID_STUDIO_ANDROID_KEY_ALIAS` | Key alias (e.g. `idstudio`) |
| `ID_STUDIO_ANDROID_KEY_PASSWORD` | Key password for that alias |

> **Fail-Safe Behaviour:** `.github/workflows/android-apk.yml` validates all four secrets at the start of every build and `android/app/build.gradle` rejects any `assembleRelease` build if signing credentials are missing. Unsigned release APKs cannot be produced accidentally.

---

## 4. Mandatory Certificate Comparison Before Distributing APK Updates

Existing Android installs on phones may have been signed by an older **debug keystore** (each CI runner or developer machine generates a unique debug certificate) or a different release keystore. **Do not assume a new release APK can update existing installs in-place.**

### Method A: Compare Two `.apk` Files Directly

Run Android SDK `apksigner` (or Java `keytool`) on both the **previously distributed APK** and the **new `app-release.apk`**:

```bash
apksigner verify --print-certs old-installed.apk
apksigner verify --print-certs new-app-release.apk
```
*(Or with Java only: `keytool -printcert -jarfile old-installed.apk` vs `new-app-release.apk`.)*

Compare the **Signer #1 certificate SHA-256 digest** line from both outputs.

### Method B: Inspect Certificate Currently Installed on an Android Device (Without Deleting Data)

Connect the phone with USB Debugging enabled:

```bash
# Find installed APK path on device (read-only)
adb shell pm path com.ironarpit.idstudio

# Pull the installed APK safely to a temporary file
adb pull /data/app/.../base.apk currently-installed.apk

# Print its SHA-256 signing digest
apksigner verify --print-certs currently-installed.apk
```
*(Alternatively: `adb shell dumpsys package com.ironarpit.idstudio | grep -A 5 "SigningDetails"` or `"Signatures"`.)*

### Interpreting Comparison Results

1. **SHA-256 digests MATCH** and **new `versionCode` > installed `versionCode`**:
   - Safe for **in-place update**. Installing the new `app-release.apk` updates the app while preserving `https://localhost` WebView IndexedDB (`BSMIQOfflineOnlyDB_v1`), `localStorage`, audits, and mappings.
2. **SHA-256 digests DO NOT MATCH**:
   - Android OS will reject an in-place update (`App not installed as package conflicts with an existing package` / `INSTALL_FAILED_UPDATE_INCOMPATIBLE`).
   - **NEVER instruct users to uninstall or clear app data**, because uninstalling permanently erases local IndexedDB (`BSMIQOfflineOnlyDB_v1`).
   - Devices with mismatched signatures require a **tested backup/export and migration workflow** first (exporting/backing up stored data from the old installation, verifying the backup independently, and restoring into the newly signed release).

---

## 5. Windows EXE In-Place Updates

- `.github/workflows/windows-desktop.yml` increments the installer version automatically (`1.0.<github.run_number>`) via `-c.extraMetadata.version=...` while preserving:
  - `appId: com.ironarpit.idstudio`
  - `nsis.guid: d9bde53d-092c-5166-8d06-b20a719ab2ec`
  - `productName: ID STUDIO` & `uninstallDisplayName: "${productName}"` (single `"ID STUDIO"` entry in Windows Installed Apps)
  - `allowToChangeInstallationDirectory: false` & `electron/installer.nsh` (locks install scope consistently via `customInstallMode`, upgrades `HKLM` or `HKCU` in place, and consolidates duplicate `HKLM` + `HKCU` installs without creating a second application)
  - `deleteAppDataOnUninstall: false`
  - `app://idstudio` & `persist:idstudio` (`%APPDATA%\ID STUDIO`)
- Running `ID STUDIO-Setup-<version>-x64.exe` over an older installation upgrades the existing program files (`%LOCALAPPDATA%\Programs\ID STUDIO` for per-user installs, or existing `HKLM` path if previously installed for all users) while leaving `%APPDATA%\ID STUDIO` (IndexedDB `BSMIQOfflineOnlyDB_v1`, `localStorage`, settings, DPAPI vault) untouched.

---

## 6. Safe Real-Device Upgrade Test Plan (Before Broad Rollout)

1. **Baseline Test Data:** On a spare Android phone and Windows PC, open the current installed version of ID STUDIO and verify real `BSMIQOfflineOnlyDB_v1` data exists (Stock IQ SKUs, Barcode Master, Focus list, Floor Audit record, and custom theme/settings).
2. **Android Certificate Check:** Run Method B above on the test phone to confirm whether the installed APK matches your permanent release keystore SHA-256.
3. **Android In-Place Upgrade Test:** Install the new signed `app-release.apk` over the matching-signed installation (`adb install -r app-release.apk` or device package installer). Open ID STUDIO and confirm all SKUs, Barcode Master, Focus items, Floor Audits, and preferences remain 100% intact.
4. **Windows In-Place Upgrade Test:** Run the new `ID STUDIO-Setup-1.0.<N>-x64.exe` over the older installed Windows app (do not uninstall user data). Launch ID STUDIO and confirm `%APPDATA%\ID STUDIO` preserves all Stock IQ, Floor IQ, Focus IQ, and `localStorage` data.
5. **Sequential Update Test:** Build one more version (`N + 1`) and verify both APK and EXE update cleanly from `N` -> `N + 1`.
