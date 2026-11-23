import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  verifyAndroidIdentityContent,
  verifyElectronIdentityContent,
  verifyGitignoreSafety,
  verifyIndexedDbSafetyContent,
  verifyUpdateSafety,
  verifyWorkflowsContent,
} from '../scripts/verify-update-safety';

const ROOT = process.cwd();

test('live repository passes all Android, Windows Electron, IndexedDB, and workflow update-safety checks', () => {
  const result = verifyUpdateSafety({ rootDir: ROOT, mode: 'all' });
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.ok(result.checks.length >= 5);
});

test('CI mode validates strictly increasing Android versionCode > 1 and rejects versionCode <= 1', () => {
  const ok = verifyUpdateSafety({
    rootDir: ROOT,
    mode: 'android',
    env: { ANDROID_VERSION_CODE: '101', ANDROID_VERSION_NAME: '1.0.1' },
  });
  assert.equal(ok.ok, true, ok.errors.join('\n'));

  const bad = verifyUpdateSafety({
    rootDir: ROOT,
    mode: 'android',
    env: { ANDROID_VERSION_CODE: '1', ANDROID_VERSION_NAME: '1.0.0' },
  });
  assert.equal(bad.ok, false);
});

test('CI mode validates strictly increasing Windows installer version > 1.0.0', () => {
  const ok = verifyUpdateSafety({
    rootDir: ROOT,
    mode: 'windows',
    env: { WINDOWS_BUILD_VERSION: '1.0.12' },
  });
  assert.equal(ok.ok, true, ok.errors.join('\n'));

  const bad = verifyUpdateSafety({
    rootDir: ROOT,
    mode: 'windows',
    env: { WINDOWS_BUILD_VERSION: '1.0.0' },
  });
  assert.equal(bad.ok, false);
});

test('rejects destructive IndexedDB migrations or renamed DB identity', () => {
  const realIdb = fs.readFileSync(path.join(ROOT, 'src/utils/indexedDB.ts'), 'utf8');
  assert.doesNotThrow(() => verifyIndexedDbSafetyContent(realIdb));

  const renamedDb = realIdb.replace('BSMIQOfflineOnlyDB_v1', 'OtherDB_v2');
  assert.throws(() => verifyIndexedDbSafetyContent(renamedDb), /BSMIQOfflineOnlyDB_v1/);

  const destructiveUpgrade = realIdb.replace(
    'if (!db.objectStoreNames.contains(STORE_PRODUCTS)) {',
    'db.deleteObjectStore(STORE_PRODUCTS);\n  if (!db.objectStoreNames.contains(STORE_PRODUCTS)) {'
  );
  assert.throws(() => verifyIndexedDbSafetyContent(destructiveUpgrade), /Destructive IndexedDB/);
});

test('rejects changes to Electron origin (app://idstudio), partition (persist:idstudio), or deleteAppDataOnUninstall', () => {
  const mainTs = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  const builderYml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  assert.doesNotThrow(() => verifyElectronIdentityContent(mainTs, builderYml));

  assert.throws(
    () => verifyElectronIdentityContent(mainTs.replace('persist:idstudio', 'persist:other'), builderYml),
    /PERSISTENT_PARTITION/
  );
  assert.throws(
    () => verifyElectronIdentityContent(mainTs, builderYml.replace('deleteAppDataOnUninstall: false', 'deleteAppDataOnUninstall: true')),
    /deleteAppDataOnUninstall/
  );
});

test('rejects changed Android package ID or missing signing secrets in workflows', () => {
  const cap = fs.readFileSync(path.join(ROOT, 'capacitor.config.ts'), 'utf8');
  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
  const strings = fs.readFileSync(path.join(ROOT, 'android/app/src/main/res/values/strings.xml'), 'utf8');
  assert.doesNotThrow(() => verifyAndroidIdentityContent(cap, gradle, strings));

  assert.throws(
    () => verifyAndroidIdentityContent(cap, gradle.replace('com.ironarpit.idstudio', 'com.other.app'), strings),
    /com\.ironarpit\.idstudio/
  );

  const androidWf = fs.readFileSync(path.join(ROOT, '.github/workflows/android-apk.yml'), 'utf8');
  const windowsWf = fs.readFileSync(path.join(ROOT, '.github/workflows/windows-desktop.yml'), 'utf8');
  assert.doesNotThrow(() => verifyWorkflowsContent(androidWf, windowsWf));

  assert.throws(
    () => verifyWorkflowsContent(androidWf.replaceAll('ID_STUDIO_ANDROID_KEYSTORE_BASE64', 'REMOVED_SECRET'), windowsWf),
    /ID_STUDIO_ANDROID_KEYSTORE_BASE64/
  );

  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.doesNotThrow(() => verifyGitignoreSafety(gitignore));
});
