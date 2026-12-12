import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import {
  DB_NAME,
  DB_VERSION,
  STORE_CUSTOMERS,
  STORE_CUSTOMER_ACTIVITY,
  STORE_CUSTOMER_CAMPAIGNS,
  closeCachedDBConnection,
  openDB,
} from '../src/utils/indexedDB';
import {
  registerCustomer,
  updateCustomerAuthorized,
} from '../src/utils/customerStorage';
import {
  buildWhatsAppClickToChatUrl,
  computeCampaignManagerDashboardStats,
  computeCampaignSummaryMetrics,
  createWhatsAppCampaign,
  duplicateWhatsAppCampaign,
  evaluateCustomerCampaignEligibility,
  getAllCampaigns,
  getCampaignById,
  launchWhatsAppClickToChatUrl,
  markRecipientSentManual,
  markRecipientSkipped,
  openWhatsAppForRecipient,
  partitionCampaignCustomers,
  pauseWhatsAppCampaign,
  personalizeCampaignMessage,
  resumeWhatsAppCampaign,
  startCampaignAndOpenFirstRecipient,
  stopWhatsAppCampaign,
} from '../src/utils/whatsappCampaigns';

function installFakeBrowserEnvironment(options?: {
  electronOpenExternal?: (url: string) => Promise<{ ok: boolean; error?: string }>;
}): { openedUrls: string[]; clickedAnchors: Array<{ href: string; target: string; rel: string }> } {
  closeCachedDBConnection();
  const factory = new IDBFactory();
  const openedUrls: string[] = [];
  const clickedAnchors: Array<{ href: string; target: string; rel: string }> = [];

  if (typeof (globalThis as any).CustomEvent === 'undefined') {
    (globalThis as any).CustomEvent = class CustomEvent<T = any> {
      type: string;
      detail: T;
      constructor(type: string, params?: { detail?: T }) {
        this.type = type;
        this.detail = params?.detail as T;
      }
    };
  }

  const fakeWindow: any = {
    indexedDB: factory,
    IDBKeyRange,
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };

  if (options?.electronOpenExternal) {
    fakeWindow.electronAPI = {
      isElectron: true,
      platform: 'win32',
      openExternalUrl: async (url: string) => {
        openedUrls.push(url);
        return options.electronOpenExternal!(url);
      },
    };
  }

  const fakeBody = {
    appendChild: () => undefined,
    removeChild: () => undefined,
  };

  const fakeDocument: any = {
    body: fakeBody,
    createElement: (tag: string) => {
      if (tag.toLowerCase() === 'a') {
        const el = {
          href: '',
          target: '',
          rel: '',
          style: { display: '' },
          click() {
            clickedAnchors.push({ href: el.href, target: el.target, rel: el.rel });
            openedUrls.push(el.href);
          },
        };
        return el;
      }
      return {};
    },
  };

  (globalThis as any).indexedDB = factory;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).window = fakeWindow;
  (globalThis as any).document = fakeDocument;

  return { openedUrls, clickedAnchors };
}

test('IndexedDB upgrades non-destructively from v17 to v19 preserving v17 customers and adding customer_campaigns', async () => {
  closeCachedDBConnection();
  const factory = new IDBFactory();

  // Seed v17 DB
  await new Promise<void>((resolve, reject) => {
    const req = factory.open(DB_NAME, 17);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('products', { keyPath: 'id' });
      db.createObjectStore('meta');
      db.createObjectStore('history', { keyPath: 'id' });
      db.createObjectStore('audit_sessions', { keyPath: 'id' });
      db.createObjectStore('audit_results', { keyPath: 'id' });
      db.createObjectStore('focus_masters', { keyPath: 'id' });
      db.createObjectStore('focus_checks', { keyPath: 'id' });
      db.createObjectStore('barcode_master');
      db.createObjectStore('barcode_mappings', { keyPath: 'id' });
      db.createObjectStore('near_expiry_batches', { keyPath: 'id' });
      db.createObjectStore('near_expiry_items', { keyPath: 'id' });
      db.createObjectStore('barcode_overrides', { keyPath: 'scannedBarcode' });
      db.createObjectStore('stock_variations', { keyPath: 'id' });
      db.createObjectStore('purchase_responsibility_master');
      db.createObjectStore('purchase_responsibility_records', { keyPath: 'id' });
      const custStore = db.createObjectStore(STORE_CUSTOMERS, { keyPath: 'id' });
      custStore.createIndex('normalizedMobile', 'normalizedMobile', { unique: true });
      db.createObjectStore(STORE_CUSTOMER_ACTIVITY, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction([STORE_CUSTOMERS, 'products'], 'readwrite');
      tx.objectStore(STORE_CUSTOMERS).put({
        id: 'CUST-V17-1',
        name: 'Kiran Shah',
        mobileRaw: '9876543210',
        normalizedMobile: '9876543210',
        displayMobile: '+91 98765 43210',
        status: 'active',
        registrationDate: '2026-10-01T10:00:00.000Z',
        registrationSource: 'billing_counter',
        whatsappConsent: 'yes',
        consentDate: '2026-10-01T10:00:00.000Z',
        consentSource: 'billing_counter',
        whatsappChannelStatus: 'following',
        whatsappGroupStatus: 'joined',
        createdAt: '2026-10-01T10:00:00.000Z',
        updatedAt: '2026-10-01T10:00:00.000Z',
      });
      tx.objectStore('products').put({ id: 'prod-1', name: 'Basmati Rice', barcode: '8901' });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  (globalThis as any).indexedDB = factory;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).window = { indexedDB: factory, IDBKeyRange, dispatchEvent: () => true };

  assert.equal(DB_VERSION, 19);
  const db = await openDB();
  assert.equal(db.version, 19);
  assert.equal(db.objectStoreNames.contains(STORE_CUSTOMER_CAMPAIGNS), true);
  assert.equal(db.objectStoreNames.contains(STORE_CUSTOMERS), true);

  const preservedCustomer = await new Promise<any>((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOMERS, 'readonly');
    const req = tx.objectStore(STORE_CUSTOMERS).get('CUST-V17-1');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(preservedCustomer.name, 'Kiran Shah');
  assert.equal(preservedCustomer.normalizedMobile, '9876543210');
});

test('Personalizes Gujarati, Unicode emoji, and mixed-language messages and builds exact wa.me Click-to-Chat URLs', () => {
  const gujaratiTpl =
    'નમસ્તે {CustomerName} જી,\nબંસલ સુપર માર્કેટ તરફથી ખાસ ઓફર! 🛒🙏\n50% સુધી બચત.';
  const personalized = personalizeCampaignMessage(gujaratiTpl, 'રમેશ પટેલ (Ramesh)');
  assert.ok(personalized.includes('રમેશ પટેલ (Ramesh)'));
  assert.ok(!personalized.includes('{CustomerName}'));

  const urlRes = buildWhatsAppClickToChatUrl('+91 98765 43210', personalized);
  assert.equal(urlRes.ok, true);
  assert.ok(urlRes.url?.startsWith('https://wa.me/919876543210?text='));
  const decodedParam = decodeURIComponent(urlRes.url!.split('?text=')[1]);
  assert.equal(decodedParam, personalized);

  const invalidMobileUrl = buildWhatsAppClickToChatUrl('12345', personalized);
  assert.equal(invalidMobileUrl.ok, false);
});

test('Strictly excludes Consent=No and inactive customers with explicit reasons', async () => {
  installFakeBrowserEnvironment();

  const cYes = await registerCustomer({
    name: 'Consented Customer',
    mobile: '9876543210',
    whatsappConsent: 'yes',
  });
  const cNo = await registerCustomer({
    name: 'No Consent Customer',
    mobile: '9876543211',
    whatsappConsent: 'no',
  });
  const cInactive = await registerCustomer({
    name: 'Inactive Customer',
    mobile: '9876543212',
    whatsappConsent: 'yes',
    status: 'inactive',
  });

  const yesCheck = evaluateCustomerCampaignEligibility(cYes);
  assert.equal(yesCheck.eligible, true);

  const noCheck = evaluateCustomerCampaignEligibility(cNo);
  assert.equal(noCheck.eligible, false);
  assert.match(noCheck.reason, /consent/i);

  const inactiveCheck = evaluateCustomerCampaignEligibility(cInactive);
  assert.equal(inactiveCheck.eligible, false);
  assert.match(inactiveCheck.reason, /inactive/i);

  const partitioned = partitionCampaignCustomers([cYes, cNo, cInactive]);
  assert.equal(partitioned.eligible.length, 1);
  assert.equal(partitioned.excluded.length, 2);

  // Attempting to create campaign only with Consent=No rejects
  await assert.rejects(
    () =>
      createWhatsAppCampaign({
        name: 'Invalid Consent Campaign',
        messageTemplate: 'Hi {CustomerName}',
        selectedCustomers: [cNo],
      }),
    /consent/i
  );

  // Mixed selection excludes cNo & cInactive automatically while preserving excluded count
  const campaign = await createWhatsAppCampaign({
    name: 'Eligible Only Campaign',
    messageTemplate: 'Hello {CustomerName}!',
    selectedCustomers: [cYes, cNo, cInactive],
    startImmediately: true,
  });
  assert.equal(campaign.recipients.length, 1);
  assert.equal(campaign.recipients[0].customerId, cYes.id);
  assert.equal(campaign.excludedNoConsentCount, 2);
});

test('Enforces sequential workflow: OPEN WHATSAPP marks opened (never sent), MARK AS SENT confirms manually, SKIP works, Pause & Resume skip already sent recipients', async () => {
  const { clickedAnchors } = installFakeBrowserEnvironment();

  const c1 = await registerCustomer({ name: 'Anil', mobile: '9876500001', whatsappConsent: 'yes' });
  const c2 = await registerCustomer({ name: 'Bhavna', mobile: '9876500002', whatsappConsent: 'yes' });
  const c3 = await registerCustomer({ name: 'Chirag', mobile: '9876500003', whatsappConsent: 'yes' });

  const campaign = await createWhatsAppCampaign({
    name: 'Festive Grocery Drive',
    messageTemplate: 'નમસ્તે {CustomerName}! Special deals today.',
    selectedCustomers: [c1, c2, c3],
    startImmediately: true,
  });

  // 1. Open WhatsApp for c1 via Android/Web anchor path
  const openRes1 = await openWhatsAppForRecipient(campaign.id, c1.id);
  assert.equal(openRes1.ok, true);
  assert.equal(clickedAnchors.length, 1);
  assert.ok(clickedAnchors[0].href.startsWith('https://wa.me/919876500001?text='));
  assert.equal(clickedAnchors[0].target, '_blank');
  assert.equal(clickedAnchors[0].rel, 'noopener noreferrer');

  // Must be 'opened' — NEVER automatically 'sent'
  assert.equal(openRes1.campaign.recipients[0].status, 'opened');
  let metrics = computeCampaignSummaryMetrics(openRes1.campaign);
  assert.equal(metrics.openedCount, 1);
  assert.equal(metrics.confirmedSentCount, 0);
  assert.equal(metrics.pendingTotalCount, 3);

  // 2. Cashier manually confirms Sent for c1 -> moves currentIndex to c2
  const afterSent1 = await markRecipientSentManual(campaign.id, c1.id);
  assert.equal(afterSent1.recipients[0].status, 'sent');
  assert.ok(afterSent1.recipients[0].sentConfirmedAt);
  assert.equal(afterSent1.currentIndex, 1);

  // 3. Cashier skips c2 -> moves currentIndex to c3
  const afterSkip2 = await markRecipientSkipped(campaign.id, c2.id, 'Customer busy');
  assert.equal(afterSkip2.recipients[1].status, 'skipped');
  assert.equal(afterSkip2.currentIndex, 2);

  // 4. Pause campaign and reopen/resume -> must start at c3 and NEVER re-queue c1 or c2 or auto-open links
  const paused = await pauseWhatsAppCampaign(campaign.id);
  assert.equal(paused.status, 'paused');

  const anchorsBeforeResume = clickedAnchors.length;
  const resumed = await resumeWhatsAppCampaign(campaign.id);
  assert.equal(resumed.status, 'in_progress');
  assert.equal(resumed.currentIndex, 2);
  assert.equal(resumed.recipients[0].status, 'sent');
  assert.equal(resumed.recipients[1].status, 'skipped');
  assert.equal(clickedAnchors.length, anchorsBeforeResume); // No auto-open on resume

  // 5. Open and confirm c3 -> campaign completes
  const openRes3 = await openWhatsAppForRecipient(campaign.id, c3.id);
  assert.equal(openRes3.ok, true);
  assert.equal(openRes3.campaign.recipients[2].status, 'opened');

  const completed = await markRecipientSentManual(campaign.id, c3.id);
  assert.equal(completed.status, 'completed');
  assert.ok(completed.completedAt);

  metrics = computeCampaignSummaryMetrics(completed);
  assert.equal(metrics.totalRecipients, 3);
  assert.equal(metrics.confirmedSentCount, 2);
  assert.equal(metrics.skippedCount, 1);
  assert.equal(metrics.openedCount, 2);
  assert.equal(metrics.pendingTotalCount, 0);

  // Persists across fresh DB reopen
  closeCachedDBConnection();
  const reloaded = await getCampaignById(campaign.id);
  assert.ok(reloaded);
  assert.equal(reloaded!.status, 'completed');
  assert.equal(reloaded!.recipients.filter((r) => r.status === 'sent').length, 2);
});

test('Checks live IndexedDB customer consent before opening WhatsApp and blocks withdrawn consent', async () => {
  const { clickedAnchors } = installFakeBrowserEnvironment();

  const c1 = await registerCustomer({ name: 'Devika', mobile: '9876500010', whatsappConsent: 'yes' });
  const campaign = await createWhatsAppCampaign({
    name: 'Live Consent Check',
    messageTemplate: 'Hello {CustomerName}',
    selectedCustomers: [c1],
    startImmediately: true,
  });

  // Withdraw consent after campaign was already created
  await updateCustomerAuthorized(
    c1.id,
    { whatsappConsent: 'no' },
    { authorized: true, reason: 'Customer opted out at counter' }
  );

  const res = await openWhatsAppForRecipient(campaign.id, c1.id);
  assert.equal(res.ok, false);
  assert.equal(res.consentBlocked, true);
  assert.match(res.error || '', /withdrawn|consent/i);
  assert.equal(clickedAnchors.length, 0);
  assert.equal(res.campaign.recipients[0].status, 'failed');
});

test('Uses Electron IPC external launcher cleanly and recovers with explicit retry state on failure', async () => {
  let shouldFail = true;
  const { openedUrls } = installFakeBrowserEnvironment({
    electronOpenExternal: async () => {
      if (shouldFail) {
        return { ok: false, error: 'No default browser configured for wa.me' };
      }
      return { ok: true };
    },
  });

  const c1 = await registerCustomer({ name: 'Farhan', mobile: '9876500099', whatsappConsent: 'yes' });
  const campaign = await createWhatsAppCampaign({
    name: 'Electron IPC Launch Test',
    messageTemplate: 'Offer for {CustomerName}',
    selectedCustomers: [c1],
    startImmediately: true,
  });

  // First attempt fails -> status failed + clear error, not marked opened or sent
  const failedAttempt = await openWhatsAppForRecipient(campaign.id, c1.id);
  assert.equal(failedAttempt.ok, false);
  assert.equal(failedAttempt.campaign.recipients[0].status, 'failed');
  assert.match(failedAttempt.error || '', /default browser/i);

  // Retry succeeds -> transitions cleanly to 'opened' and clears error
  shouldFail = false;
  const retryAttempt = await openWhatsAppForRecipient(campaign.id, c1.id);
  assert.equal(retryAttempt.ok, true);
  assert.equal(retryAttempt.campaign.recipients[0].status, 'opened');
  assert.equal(retryAttempt.campaign.recipients[0].errorReason, undefined);
  assert.equal(openedUrls.length, 2);

  // Stop campaign preserves saved state
  const stopped = await stopWhatsAppCampaign(campaign.id);
  assert.equal(stopped.status, 'paused');

  const directBlock = await launchWhatsAppClickToChatUrl('javascript:alert(1)');
  assert.equal(directBlock.ok, false);
});

test('Duplicates prior campaign against current local customer DB and enforces live consent + independent PC history', async () => {
  installFakeBrowserEnvironment();

  const c1 = await registerCustomer({ name: 'Hetal', mobile: '9876511111', whatsappConsent: 'yes' });
  const c2 = await registerCustomer({ name: 'Jignesh', mobile: '9876511112', whatsappConsent: 'yes' });

  const orig = await createWhatsAppCampaign({
    name: 'Diwali Sale',
    messageTemplate: 'Happy Diwali {CustomerName}!',
    selectedCustomers: [c1, c2],
  });

  // Opt out c2 later
  const c2Updated = await updateCustomerAuthorized(c2.id, { whatsappConsent: 'no' }, { authorized: true });

  const dup = await duplicateWhatsAppCampaign(orig, [c1, c2Updated]);
  assert.equal(dup.excludedCount, 1);
  assert.equal(dup.campaign.recipients.length, 1);
  assert.equal(dup.campaign.recipients[0].customerId, c1.id);
  assert.equal(dup.campaign.status, 'draft');

  const all = await getAllCampaigns();
  assert.equal(all.length, 2);
  const stats = computeCampaignManagerDashboardStats(all);
  assert.equal(stats.totalCampaigns, 2);
  assert.equal(stats.totalSelectedRecipients, 3);
  assert.equal(stats.totalConfirmedSent, 0);
  assert.equal(stats.totalPendingRecipients, 3);

  // Verify no auto-sending, webview WhatsApp automation, or banned alert usage
  const uiFiles = [
    'src/components/customerIq/WhatsAppCampaignManagerView.tsx',
    'src/components/customerIq/CampaignBuilderView.tsx',
    'src/components/customerIq/CampaignRunnerView.tsx',
    'src/components/customerIq/CampaignDetailView.tsx',
    'src/utils/whatsappCampaigns.ts',
  ];
  for (const rel of uiFiles) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.ok(!src.includes('window.open('), `${rel} must not use window.open`);
    assert.ok(!src.includes('window.alert('), `${rel} must not use window.alert`);
    assert.ok(!src.includes('firebase'), `${rel} must not depend on Firebase`);
  }
});

test('startCampaignAndOpenFirstRecipient transitions draft to in_progress, opens first chat, and reports popup block when userActivation is inactive', async () => {
  const { clickedAnchors } = installFakeBrowserEnvironment();

  const c1 = await registerCustomer({ name: 'Kavita', mobile: '9876522221', whatsappConsent: 'yes' });
  const c2 = await registerCustomer({ name: 'Manish', mobile: '9876522222', whatsappConsent: 'yes' });

  const draft = await createWhatsAppCampaign({
    name: 'Draft Start Flow',
    messageTemplate: 'Hello {CustomerName}, special store offer!',
    selectedCustomers: [c1, c2],
    startImmediately: false,
  });
  assert.equal(draft.status, 'draft');

  // 1. Start draft -> transitions to in_progress and opens c1 (status: opened, never sent)
  const startRes = await startCampaignAndOpenFirstRecipient(draft.id);
  assert.equal(startRes.ok, true);
  assert.equal(startRes.campaign.status, 'in_progress');
  assert.equal(startRes.campaign.recipients[0].status, 'opened');
  assert.equal(startRes.campaign.recipients[1].status, 'pending');
  assert.equal(clickedAnchors.length, 1);
  assert.ok(clickedAnchors[0].href.startsWith('https://wa.me/919876522221?text='));

  // 2. When browser userActivation.isActive === false, launcher surfaces popup-blocker error cleanly
  const prevNav = (globalThis as any).navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { userActivation: { isActive: false } },
      configurable: true,
    });
    const blockedRes = await launchWhatsAppClickToChatUrl('https://wa.me/919876522222?text=Hi');
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.method, 'blocked');
    assert.match(blockedRes.error || '', /popup/i);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: prevNav,
      configurable: true,
    });
  }
});
