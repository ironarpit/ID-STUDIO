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

test('Android and Windows workflows default ordinary builds to disabled and enable Owner Control only on opt-in workflow_dispatch', () => {
  const androidWf = fs.readFileSync(path.join(ROOT, '.github/workflows/android-apk.yml'), 'utf8');
  const windowsWf = fs.readFileSync(path.join(ROOT, '.github/workflows/windows-desktop.yml'), 'utf8');

  for (const [name, wf] of [
    ['android-apk.yml', androidWf],
    ['windows-desktop.yml', windowsWf],
  ] as const) {
    assert.match(wf, /workflow_dispatch:\s+inputs:\s+controlled_build:/, `${name} must expose controlled_build boolean input`);
    assert.match(wf, /default:\s*false/, `${name} controlled_build input must default to false`);
    assert.match(wf, /VITE_CENTRAL_CONTROL_ENABLED=false/, `${name} must disable enforcement for ordinary builds`);
    assert.match(wf, /VITE_CENTRAL_CONTROL_ENABLED=true/, `${name} must enable enforcement when controlled_build=true`);
    assert.match(
      wf,
      /VITE_OWNER_CONTROL_URL=https:\/\/id-studio-owner-control\.ironarpit\.workers\.dev/,
      `${name} must point controlled builds at production Worker URL`
    );
    assert.doesNotMatch(
      wf,
      /secrets\.GOOGLE_DESKTOP_CLIENT_SECRET|secrets\.LEASE_SIGNING_PRIVATE_JWK/,
      `${name} must never pass Cloudflare server secrets into client builds`
    );
  }

  assert.match(androidWf, /vars\.VITE_GOOGLE_ANDROID_WEB_CLIENT_ID/);
  assert.match(windowsWf, /vars\.VITE_GOOGLE_WINDOWS_DESKTOP_CLIENT_ID/);
});
