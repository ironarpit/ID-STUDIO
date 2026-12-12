import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureObjectStoresAndIndexes } from '../src/utils/indexedDB';

export type VerifyMode = 'all' | 'android' | 'windows';

export interface VerifyOptions {
  rootDir?: string;
  mode?: VerifyMode;
  env?: Record<string, string | undefined>;
}

export interface VerifyResult {
  ok: boolean;
  checks: string[];
  errors: string[];
}

const PRE_V19_IDB_STORES = [
  'products',
  'meta',
  'history',
  'audit_sessions',
  'audit_results',
  'focus_masters',
  'focus_checks',
  'barcode_master',
  'barcode_mappings',
  'near_expiry_batches',
  'near_expiry_items',
  'barcode_overrides',
  'stock_variations',
  'purchase_responsibility_master',
  'purchase_responsibility_records',
  'customers',
  'customer_activity',
  'customer_campaigns',
];

const REQUIRED_IDB_STORES = [
  ...PRE_V19_IDB_STORES,
  'visits',
];

const REQUIRED_ANDROID_SECRETS = [
  'ID_STUDIO_ANDROID_KEYSTORE_BASE64',
  'ID_STUDIO_ANDROID_KEYSTORE_PASSWORD',
  'ID_STUDIO_ANDROID_KEY_ALIAS',
  'ID_STUDIO_ANDROID_KEY_PASSWORD',
];

function readText(rootDir: string, relPath: string): string {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Required file missing: ${relPath}`);
  }
  return fs.readFileSync(fullPath, 'utf8');
}

export function verifyIndexedDbSafetyContent(source: string): void {
  if (!/export\s+const\s+DB_NAME\s*=\s*['"]BSMIQOfflineOnlyDB_v1['"]/.test(source)) {
    throw new Error("IndexedDB DB_NAME must remain 'BSMIQOfflineOnlyDB_v1'.");
  }
  if (!/export\s+const\s+DB_VERSION\s*=\s*19\s*;/.test(source)) {
    throw new Error('IndexedDB DB_VERSION must remain 19 unless an explicit tested non-destructive migration is approved.');
  }

  for (const storeName of REQUIRED_IDB_STORES) {
    if (!source.includes(`'${storeName}'`) && !source.includes(`"${storeName}"`)) {
      throw new Error(`Missing required IndexedDB object store definition (v19): ${storeName}`);
    }
  }

  const upgradeFnMatch = source.match(
    /export\s+function\s+ensureObjectStoresAndIndexes[\s\S]*?\n\}/
  );
  if (!upgradeFnMatch) {
    throw new Error('Missing ensureObjectStoresAndIndexes function in src/utils/indexedDB.ts.');
  }
  const upgradeBody = upgradeFnMatch[0];
  if (/\bdeleteObjectStore\s*\(/.test(upgradeBody) || /\bdeleteDatabase\s*\(/.test(upgradeBody)) {
    throw new Error('Destructive IndexedDB operation (deleteObjectStore/deleteDatabase) detected inside v19 upgrade handler.');
  }
  if (/\.\s*name\s*=(?!=)/.test(upgradeBody)) {
    throw new Error('Destructive IndexedDB operation (object store rename via .name assignment) detected inside v19 upgrade handler.');
  }

  for (const storeName of REQUIRED_IDB_STORES) {
    const constMatch = source.match(
      new RegExp(`(?:export\\s+)?const\\s+([A-Z0-9_]+)\\s*=\\s*['"]${storeName}['"]`)
    );
    const storeToken = constMatch ? constMatch[1] : null;
    const createsByLiteral = new RegExp(`\\.createObjectStore\\s*\\(\\s*['"]${storeName}['"]`).test(upgradeBody);
    const createsByConst = storeToken
      ? new RegExp(`\\.createObjectStore\\s*\\(\\s*${storeToken}\\b`).test(upgradeBody)
      : false;
    if (!createsByLiteral && !createsByConst) {
      throw new Error(
        `IndexedDB v19 upgrade handler must create or preserve required object store '${storeName}'.`
      );
    }
  }
}

export function verifyV19UpgradeNonDestructive(): void {
  interface MockStore {
    readonly name: string;
    indexNames: { contains: (indexName: string) => boolean };
    createIndex: (indexName: string) => Record<string, unknown>;
    getAll: () => { result: unknown[]; onsuccess: null | (() => void) };
    put: (value: unknown, key?: unknown) => Record<string, unknown>;
  }

  const stores = new Map<string, MockStore>();
  const pendingRequests: Array<{ result: unknown[]; onsuccess: null | (() => void) }> = [];

  const makeStore = (initialName: string): MockStore => {
    const indexes = new Set<string>();
    const store: MockStore = {
      get name() {
        return initialName;
      },
      set name(nextName: string) {
        throw new Error(
          `Destructive IndexedDB operation: v19 upgrade handler attempted to rename store '${initialName}' to '${nextName}'.`
        );
      },
      indexNames: {
        contains: (indexName: string) => indexes.has(indexName),
      },
      createIndex: (indexName: string) => {
        indexes.add(indexName);
        return { name: indexName };
      },
      getAll: () => {
        const req: { result: unknown[]; onsuccess: null | (() => void) } = {
          result:
            initialName === 'customers'
              ? [
                  {
                    id: 'CUST-SAFETY-1',
                    normalizedMobile: '9876543210',
                    name: 'Safety Check',
                    registrationDate: '2026-12-10T07:00:00.000Z',
                    businessDate: '2026-12-10',
                    createdAt: '2026-12-10T07:00:00.000Z',
                  },
                ]
              : [],
          onsuccess: null,
        };
        pendingRequests.push(req);
        return req;
      },
      put: () => ({}),
    };
    return store;
  };

  for (const existingStoreName of PRE_V19_IDB_STORES) {
    stores.set(existingStoreName, makeStore(existingStoreName));
  }

  const mockDb = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string) => {
      if (stores.has(name)) {
        throw new Error(`IndexedDB v19 upgrade handler attempted to recreate existing store '${name}'.`);
      }
      const created = makeStore(name);
      stores.set(name, created);
      return created;
    },
    deleteObjectStore: (name: string) => {
      throw new Error(`Destructive IndexedDB operation: v19 upgrade handler attempted to delete store '${name}'.`);
    },
  };

  const mockTx = {
    objectStore: (name: string) => {
      const found = stores.get(name);
      if (!found) {
        throw new Error(`IndexedDB v19 upgrade handler accessed missing store '${name}'.`);
      }
      return found;
    },
  };

  ensureObjectStoresAndIndexes(
    mockDb as unknown as IDBDatabase,
    mockTx as unknown as IDBTransaction
  );
  for (const req of pendingRequests) {
    req.onsuccess?.();
  }

  for (const existingStoreName of PRE_V19_IDB_STORES) {
    const store = stores.get(existingStoreName);
    if (!store || store.name !== existingStoreName) {
      throw new Error(
        `IndexedDB v19 upgrade handler failed to preserve existing store '${existingStoreName}'.`
      );
    }
  }
  if (!stores.has('customers')) {
    throw new Error("IndexedDB v19 upgrade failed: 'customers' object store is missing after upgrade.");
  }
  if (!stores.has('visits')) {
    throw new Error("IndexedDB v19 upgrade failed: 'visits' object store is missing after upgrade.");
  }
}

export function verifyElectronIdentityContent(
  mainTs: string,
  builderYml: string,
  installerNsh?: string
): void {
  if (!/const\s+APP_NAME\s*=\s*['"]ID STUDIO['"]/.test(mainTs)) {
    throw new Error("Electron APP_NAME must remain 'ID STUDIO'.");
  }
  if (!/const\s+APP_USER_MODEL_ID\s*=\s*['"]com\.ironarpit\.idstudio['"]/.test(mainTs)) {
    throw new Error("Electron APP_USER_MODEL_ID must remain 'com.ironarpit.idstudio'.");
  }
  if (!/const\s+PERSISTENT_PARTITION\s*=\s*['"]persist:idstudio['"]/.test(mainTs)) {
    throw new Error("Electron PERSISTENT_PARTITION must remain 'persist:idstudio'.");
  }
  if (!/const\s+APP_SCHEME\s*=\s*['"]app['"]/.test(mainTs) || !/const\s+APP_HOST\s*=\s*['"]idstudio['"]/.test(mainTs)) {
    throw new Error("Electron origin must remain 'app://idstudio'.");
  }

  if (!/^appId:\s*com\.ironarpit\.idstudio\s*$/m.test(builderYml)) {
    throw new Error("electron-builder.yml appId must remain 'com.ironarpit.idstudio'.");
  }
  if (!/^productName:\s*ID STUDIO\s*$/m.test(builderYml)) {
    throw new Error("electron-builder.yml productName must remain 'ID STUDIO'.");
  }
  if (!/^\s*-\s*target:\s*nsis\s*$/m.test(builderYml)) {
    throw new Error('electron-builder.yml must retain Windows NSIS target.');
  }
  if (!/^\s*guid:\s*d9bde53d-092c-5166-8d06-b20a719ab2ec\s*$/m.test(builderYml)) {
    throw new Error(
      'electron-builder.yml nsis.guid must stay pinned to d9bde53d-092c-5166-8d06-b20a719ab2ec (UUIDv5 of com.ironarpit.idstudio).'
    );
  }
  if (!/^\s*oneClick:\s*false\s*$/m.test(builderYml)) {
    throw new Error(
      'electron-builder.yml must retain oneClick: false so Windows install folder name stays ID STUDIO rather than package.json name.'
    );
  }
  if (!/^\s*perMachine:\s*false\s*$/m.test(builderYml)) {
    throw new Error('electron-builder.yml must retain perMachine: false.');
  }
  if (!/^\s*allowToChangeInstallationDirectory:\s*false\s*$/m.test(builderYml)) {
    throw new Error(
      'electron-builder.yml must set allowToChangeInstallationDirectory: false to prevent duplicate installations in alternate folders.'
    );
  }
  if (!/^\s*uninstallDisplayName:\s*["']\$\{productName\}["']\s*$/m.test(builderYml)) {
    throw new Error(
      'electron-builder.yml must set uninstallDisplayName: "${productName}" so Windows Settings keeps a single ID STUDIO app entry across versions.'
    );
  }
  if (!/^\s*deleteAppDataOnUninstall:\s*false\s*$/m.test(builderYml)) {
    throw new Error('electron-builder.yml must retain deleteAppDataOnUninstall: false.');
  }
  if (!/^\s*include:\s*electron\/installer\.nsh\s*$/m.test(builderYml)) {
    throw new Error('electron-builder.yml must include electron/installer.nsh for consistent upgrade scope handling.');
  }

  if (installerNsh !== undefined) {
    if (!installerNsh.includes('!macro customInstallMode') || !installerNsh.includes('!ifndef BUILD_UNINSTALLER')) {
      throw new Error('electron/installer.nsh must define customInstallMode guarded by !ifndef BUILD_UNINSTALLER.');
    }
    if (
      !installerNsh.includes('$hasPerMachineInstallation') ||
      !installerNsh.includes('$isForceMachineInstall') ||
      !installerNsh.includes('$isForceCurrentInstall')
    ) {
      throw new Error(
        'electron/installer.nsh must deterministically resolve existing HKLM/HKCU install scope via customInstallMode.'
      );
    }
    if (/\$APPDATA/i.test(installerNsh.replace(/^;.*$/gm, '')) && /RMDir|Delete/i.test(installerNsh.replace(/^;.*$/gm, ''))) {
      throw new Error('electron/installer.nsh must never delete or wipe $APPDATA.');
    }
  }
}

export function verifyAndroidIdentityContent(
  capacitorConfig: string,
  appBuildGradle: string,
  stringsXml: string
): void {
  if (!/appId:\s*['"]com\.ironarpit\.idstudio['"]/.test(capacitorConfig)) {
    throw new Error("capacitor.config.ts appId must remain 'com.ironarpit.idstudio'.");
  }
  if (!/appName:\s*['"]ID STUDIO['"]/.test(capacitorConfig)) {
    throw new Error("capacitor.config.ts appName must remain 'ID STUDIO'.");
  }
  if (!/androidScheme:\s*['"]https['"]/.test(capacitorConfig)) {
    throw new Error("capacitor.config.ts androidScheme must remain 'https' to preserve WebView IndexedDB origin.");
  }

  if (!/namespace\s*=\s*["']com\.ironarpit\.idstudio["']/.test(appBuildGradle)) {
    throw new Error('android/app/build.gradle namespace must remain com.ironarpit.idstudio.');
  }
  if (!/applicationId\s+["']com\.ironarpit\.idstudio["']/.test(appBuildGradle)) {
    throw new Error('android/app/build.gradle applicationId must remain com.ironarpit.idstudio.');
  }
  if (!/signingConfigs\s*\{[\s\S]*release\s*\{/.test(appBuildGradle)) {
    throw new Error('android/app/build.gradle must configure signingConfigs.release.');
  }
  if (!/ANDROID_VERSION_CODE/.test(appBuildGradle) || !/ANDROID_VERSION_NAME/.test(appBuildGradle)) {
    throw new Error('android/app/build.gradle must read ANDROID_VERSION_CODE and ANDROID_VERSION_NAME.');
  }
  if (!/ID_STUDIO_KEYSTORE_PATH/.test(appBuildGradle)) {
    throw new Error('android/app/build.gradle must enforce ID_STUDIO_KEYSTORE_PATH for release builds.');
  }

  if (!/<string name="app_name">ID STUDIO<\/string>/.test(stringsXml)) {
    throw new Error('android strings.xml app_name must remain ID STUDIO.');
  }
  if (!/<string name="package_name">com\.ironarpit\.idstudio<\/string>/.test(stringsXml)) {
    throw new Error('android strings.xml package_name must remain com.ironarpit.idstudio.');
  }
}

export function verifyWorkflowsContent(androidWorkflow: string, windowsWorkflow: string): void {
  for (const secretName of REQUIRED_ANDROID_SECRETS) {
    if (!androidWorkflow.includes(secretName)) {
      throw new Error(`Android workflow missing mandatory secret validation: ${secretName}`);
    }
  }
  if (!androidWorkflow.includes('assembleRelease')) {
    throw new Error('Android workflow must build a signed Release APK (assembleRelease).');
  }
  if (!androidWorkflow.includes('apksigner')) {
    throw new Error('Android workflow must verify the signed Release APK with apksigner.');
  }
  if (!androidWorkflow.includes('GITHUB_RUN_NUMBER')) {
    throw new Error('Android workflow must automatically increment versionCode/versionName from GITHUB_RUN_NUMBER.');
  }

  if (!windowsWorkflow.includes('electron-builder') || !windowsWorkflow.includes('--win nsis')) {
    throw new Error('Windows workflow must package the NSIS installer with electron-builder.');
  }
  if (!windowsWorkflow.includes('--publish never')) {
    throw new Error('Windows workflow must retain --publish never.');
  }
  if (!windowsWorkflow.includes('extraMetadata.version=')) {
    throw new Error('Windows workflow must pass an increasing version via extraMetadata.version.');
  }
  if (!windowsWorkflow.includes('github.run_number')) {
    throw new Error('Windows workflow must automatically increment installer version from github.run_number.');
  }
}

export function verifyGitignoreSafety(gitignore: string): void {
  for (const pattern of ['*.jks', '*.keystore', 'keystore.properties']) {
    if (!gitignore.includes(pattern)) {
      throw new Error(`.gitignore must ignore ${pattern} so signing credentials are never committed.`);
    }
  }
}

export function verifyUpdateSafety(options: VerifyOptions = {}): VerifyResult {
  const rootDir = options.rootDir ?? process.cwd();
  const mode = options.mode ?? 'all';
  const env = options.env ?? process.env;
  const checks: string[] = [];
  const errors: string[] = [];

  const runCheck = (label: string, fn: () => void) => {
    try {
      fn();
      checks.push(label);
    } catch (err: any) {
      errors.push(`${label}: ${err?.message || String(err)}`);
    }
  };

  runCheck('IndexedDB identity & non-destructive schema (BSMIQOfflineOnlyDB_v1, v19)', () => {
    const idb = readText(rootDir, 'src/utils/indexedDB.ts');
    verifyIndexedDbSafetyContent(idb);
  });

  if (path.resolve(rootDir) === path.resolve(process.cwd())) {
    runCheck('IndexedDB v19 upgrade preserves existing stores without delete/rename (customers & visits present)', () => {
      verifyV19UpgradeNonDestructive();
    });
  }

  runCheck('Gitignore keystore protection', () => {
    const gitignore = readText(rootDir, '.gitignore');
    verifyGitignoreSafety(gitignore);
  });

  if (mode === 'all' || mode === 'android') {
    runCheck('Android package ID, signing config & versioning', () => {
      const cap = readText(rootDir, 'capacitor.config.ts');
      const gradle = readText(rootDir, 'android/app/build.gradle');
      const strings = readText(rootDir, 'android/app/src/main/res/values/strings.xml');
      verifyAndroidIdentityContent(cap, gradle, strings);
    });
  }

  if (mode === 'all' || mode === 'windows') {
    runCheck('Electron Windows identity, NSIS upgrade hooks, origin (app://idstudio) & partition (persist:idstudio)', () => {
      const mainTs = readText(rootDir, 'electron/main.ts');
      const builderYml = readText(rootDir, 'electron-builder.yml');
      const installerNsh = readText(rootDir, 'electron/installer.nsh');
      verifyElectronIdentityContent(mainTs, builderYml, installerNsh);
    });
  }

  runCheck('GitHub Actions Android & Windows release workflows', () => {
    const androidWf = readText(rootDir, '.github/workflows/android-apk.yml');
    const windowsWf = readText(rootDir, '.github/workflows/windows-desktop.yml');
    verifyWorkflowsContent(androidWf, windowsWf);
  });

  if (mode === 'android') {
    runCheck('CI Android versionCode > 1 & versionName valid', () => {
      const vc = Number(env.ANDROID_VERSION_CODE || '0');
      const vn = (env.ANDROID_VERSION_NAME || '').trim();
      if (!Number.isInteger(vc) || vc <= 1) {
        throw new Error(`ANDROID_VERSION_CODE must be an integer > 1 in CI builds (received: ${env.ANDROID_VERSION_CODE})`);
      }
      if (!/^\d+\.\d+\.\d+$/.test(vn)) {
        throw new Error(`ANDROID_VERSION_NAME must match Major.Minor.Patch (received: ${vn})`);
      }
    });
  }

  if (mode === 'windows') {
    runCheck('CI Windows installer version > 1.0.0', () => {
      const wv = (env.WINDOWS_BUILD_VERSION || '').trim();
      const match = wv.match(/^(\d+)\.(\d+)\.(\d+)$/);
      if (!match) {
        throw new Error(`WINDOWS_BUILD_VERSION must match Major.Minor.Patch (received: ${wv})`);
      }
      const [, maj, min, patch] = match.map(Number);
      if (maj < 1 || (maj === 1 && min === 0 && patch < 1)) {
        throw new Error(`WINDOWS_BUILD_VERSION must be strictly greater than 1.0.0 (received: ${wv})`);
      }
    });
  }

  return {
    ok: errors.length === 0,
    checks,
    errors,
  };
}

function parseCliMode(argv: string[]): VerifyMode {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode=android' || (arg === '--mode' && argv[i + 1] === 'android')) return 'android';
    if (arg === '--mode=windows' || (arg === '--mode' && argv[i + 1] === 'windows')) return 'windows';
    if (arg === '--mode=all' || (arg === '--mode' && argv[i + 1] === 'all')) return 'all';
  }
  return 'all';
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const mode = parseCliMode(process.argv.slice(2));
  const result = verifyUpdateSafety({ mode });
  for (const okCheck of result.checks) {
    console.log(`[PASS] ${okCheck}`);
  }
  for (const err of result.errors) {
    console.error(`[FAIL] ${err}`);
  }
  if (!result.ok) {
    process.exit(1);
  }
  console.log(`Update-safety verification passed (${result.checks.length} checks, mode=${mode}).`);
}
