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

  const renamedStore = realIdb.replace(
    'if (!db.objectStoreNames.contains(STORE_PRODUCTS)) {',
    "customersStore!.name = 'customers_renamed';\n  if (!db.objectStoreNames.contains(STORE_PRODUCTS)) {"
  );
  assert.throws(() => verifyIndexedDbSafetyContent(renamedStore), /rename/i);

  const missingVisits = realIdb.replace("= 'visits';", "= 'other_store';");
  assert.throws(() => verifyIndexedDbSafetyContent(missingVisits), /visits/);

  const wrongVersion = realIdb.replace('DB_VERSION = 19;', 'DB_VERSION = 18;');
  assert.throws(() => verifyIndexedDbSafetyContent(wrongVersion), /remain 19/);
});

test('rejects changes to Electron origin (app://idstudio), partition (persist:idstudio), NSIS identity, or deleteAppDataOnUninstall', () => {
  const mainTs = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  const builderYml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  const installerNsh = fs.readFileSync(path.join(ROOT, 'electron/installer.nsh'), 'utf8');
  assert.doesNotThrow(() => verifyElectronIdentityContent(mainTs, builderYml, installerNsh));

  assert.throws(
    () => verifyElectronIdentityContent(mainTs.replace('persist:idstudio', 'persist:other'), builderYml, installerNsh),
    /PERSISTENT_PARTITION/
  );
  assert.throws(
    () => verifyElectronIdentityContent(mainTs, builderYml.replace('deleteAppDataOnUninstall: false', 'deleteAppDataOnUninstall: true'), installerNsh),
    /deleteAppDataOnUninstall/
  );
  assert.throws(
    () => verifyElectronIdentityContent(mainTs, builderYml.replace('uninstallDisplayName: "${productName}"', 'uninstallDisplayName: "${productName} ${version}"'), installerNsh),
    /uninstallDisplayName/
  );
  assert.throws(
    () => verifyElectronIdentityContent(mainTs, builderYml.replace('oneClick: false', 'oneClick: true'), installerNsh),
    /oneClick/
  );
  assert.throws(
    () => verifyElectronIdentityContent(mainTs, builderYml, installerNsh.replace('!macro customInstallMode', '!macro other')),
    /customInstallMode/
  );
  assert.throws(
    () => verifyElectronIdentityContent(mainTs, builderYml, `${installerNsh}\nRMDir /r "$APPDATA\\ID STUDIO"\n`),
    /\$APPDATA/
  );
});

test('sequential Windows EXE builds (1.0.25 -> 1.0.26) produce identical NSIS app identity, GUID, install dir name, and AppData preservation', async () => {
  const { Packager } = await import('app-builder-lib');
  const { WinPackager } = await import('app-builder-lib/out/winPackager');
  const { NsisTarget } = await import('app-builder-lib/out/targets/nsis/NsisTarget');
  const { AppInfo } = await import('app-builder-lib/out/appInfo');
  const { getWindowsInstallationDirName } = await import('app-builder-lib/out/targets/targetUtil');
  const { UUID } = await import('builder-util-runtime');

  const snapshots: Array<Record<string, unknown>> = [];

  for (const version of ['1.0.25', '1.0.26']) {
    const packager = new Packager({
      win: ['nsis'],
      config: { extends: path.join(ROOT, 'electron-builder.yml'), extraMetadata: { version } },
    });
    await packager.validateConfig();
    (packager as any)._appInfo = new AppInfo(packager, null);
    const winPackager = new WinPackager(packager);
    const target = new NsisTarget(winPackager as any, path.join(ROOT, 'release'), 'nsis', { refCount: 0 } as any);
    const oneClick = target.options.oneClick !== false;
    const isPerMachine = target.options.perMachine === true;
    const expectedUuid = UUID.v5(
      winPackager.appInfo.id,
      UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')
    );
    const guid = target.options.guid || expectedUuid;

    const defines: Record<string, any> = {
      APP_ID: winPackager.appInfo.id,
      APP_GUID: guid,
      UNINSTALL_APP_KEY: guid.replace(/\\/g, ' - '),
      PRODUCT_NAME: winPackager.appInfo.productName,
      PRODUCT_FILENAME: winPackager.appInfo.productFilename,
      APP_FILENAME: getWindowsInstallationDirName(winPackager.appInfo, !oneClick || isPerMachine),
      VERSION: winPackager.appInfo.version,
    };
    (target as any).configureDefinesForAllTypeOfInstaller(defines);
    await (target as any).configureDefines(oneClick, defines);
    const sharedHeader: string = await (target as any).computeCommonInstallerScriptHeader();

    assert.equal(defines.APP_ID, 'com.ironarpit.idstudio');
    assert.equal(defines.APP_GUID, 'd9bde53d-092c-5166-8d06-b20a719ab2ec');
    assert.equal(defines.APP_GUID, expectedUuid);
    assert.equal(defines.UNINSTALL_APP_KEY, 'd9bde53d-092c-5166-8d06-b20a719ab2ec');
    assert.equal(defines.PRODUCT_NAME, 'ID STUDIO');
    assert.equal(defines.PRODUCT_FILENAME, 'ID STUDIO');
    assert.equal(defines.APP_FILENAME, 'ID STUDIO');
    assert.equal(defines.SHORTCUT_NAME, 'ID STUDIO');
    assert.equal(defines.UNINSTALL_DISPLAY_NAME, 'ID STUDIO');
    assert.equal('DELETE_APP_DATA_ON_UNINSTALL' in defines, false);
    assert.equal('allowToChangeInstallationDirectory' in defines, false);
    assert.equal('ONE_CLICK' in defines, false);
    assert.ok(sharedHeader.includes('installer.nsh'));

    snapshots.push({
      APP_ID: defines.APP_ID,
      APP_GUID: defines.APP_GUID,
      UNINSTALL_APP_KEY: defines.UNINSTALL_APP_KEY,
      PRODUCT_NAME: defines.PRODUCT_NAME,
      PRODUCT_FILENAME: defines.PRODUCT_FILENAME,
      APP_FILENAME: defines.APP_FILENAME,
      SHORTCUT_NAME: defines.SHORTCUT_NAME,
      UNINSTALL_DISPLAY_NAME: defines.UNINSTALL_DISPLAY_NAME,
      deleteAppDataOnUninstall: 'DELETE_APP_DATA_ON_UNINSTALL' in defines,
    });
  }

  assert.deepEqual(snapshots[0], snapshots[1]);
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
