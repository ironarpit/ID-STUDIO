import {
  CampaignManagerDashboardStats,
  CampaignRecipient,
  CampaignRecipientStatus,
  CampaignStatus,
  CampaignSummaryMetrics,
  CustomerRecord,
  WhatsAppCampaignRecord,
} from '../types';
import {
  getCustomerById,
  findCustomerByMobile,
  normalizeCustomerMobile,
} from './customerStorage';
import { openDB, STORE_CUSTOMER_CAMPAIGNS } from './indexedDB';
import { isElectronDesktop } from './platform';

export const CAMPAIGNS_CHANGED_EVENT = 'bsm_customer_campaigns_changed';

let campaignWriteLockChain: Promise<void> = Promise.resolve();

function runWithCampaignWriteLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = campaignWriteLockChain.then(operation, operation);
  campaignWriteLockChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function emitCampaignsChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(CAMPAIGNS_CHANGED_EVENT));
  }
}

export function generateCampaignId(): string {
  const ts = Date.now().toString(36).toUpperCase();
  let rand = '';
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
      const bytes = new Uint8Array(4);
      globalThis.crypto.getRandomValues(bytes);
      rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
  } catch {
    rand = '';
  }
  if (!rand) {
    rand = Math.random().toString(36).slice(2, 10).toUpperCase();
  }
  return `CMP-${ts}-${rand}`;
}

/**
 * Replaces {CustomerName} (case-insensitive) preserving full Unicode,
 * Gujarati script, emojis, and line breaks.
 */
export function personalizeCampaignMessage(template: string, customerName: string): string {
  const safeTemplate = typeof template === 'string' ? template : '';
  const safeName = (customerName || '').trim() || 'Customer';
  return safeTemplate.replace(/\{customername\}/gi, () => safeName);
}

export interface WhatsAppUrlBuildResult {
  ok: boolean;
  normalizedMobile?: string;
  displayMobile?: string;
  url?: string;
  error?: string;
}

/**
 * Generates an official WhatsApp Click-to-Chat URL:
 * https://wa.me/91XXXXXXXXXX?text=ENCODED_MESSAGE
 */
export function buildWhatsAppClickToChatUrl(
  mobileInput: unknown,
  personalizedMessage: string
): WhatsAppUrlBuildResult {
  const norm = normalizeCustomerMobile(mobileInput);
  if (!norm.isValid) {
    return {
      ok: false,
      error: norm.error || 'Invalid 10-digit Indian mobile number.',
    };
  }

  const trimmedMessage = (personalizedMessage || '').trim();
  if (!trimmedMessage) {
    return {
      ok: false,
      error: 'Campaign message text cannot be empty.',
    };
  }

  const encodedText = encodeURIComponent(personalizedMessage);
  return {
    ok: true,
    normalizedMobile: norm.normalizedMobile,
    displayMobile: norm.displayMobile,
    url: `https://wa.me/91${norm.normalizedMobile}?text=${encodedText}`,
  };
}

export interface CustomerCampaignEligibilityResult {
  eligible: boolean;
  reason: string;
  normalizedMobile?: string;
  displayMobile?: string;
}

/**
 * Strict compliance rule:
 * Only active customers with explicit whatsappConsent === 'yes' and valid 10-digit Indian mobile
 * are eligible for WhatsApp campaigns.
 */
export function evaluateCustomerCampaignEligibility(
  customer: CustomerRecord
): CustomerCampaignEligibilityResult {
  if (!customer) {
    return { eligible: false, reason: 'Customer record is missing.' };
  }
  if (customer.status === 'inactive') {
    return { eligible: false, reason: 'Customer account is inactive.' };
  }
  if (customer.whatsappConsent !== 'yes') {
    return { eligible: false, reason: 'No WhatsApp marketing consent.' };
  }
  const norm = normalizeCustomerMobile(customer.normalizedMobile || customer.mobileRaw);
  if (!norm.isValid) {
    return {
      eligible: false,
      reason: norm.error || 'Invalid mobile number.',
    };
  }
  return {
    eligible: true,
    reason: 'Eligible (Consent: Yes)',
    normalizedMobile: norm.normalizedMobile,
    displayMobile: norm.displayMobile,
  };
}

export interface PartitionedCampaignCustomers {
  eligible: CustomerRecord[];
  excluded: Array<{ customer: CustomerRecord; reason: string }>;
}

export function partitionCampaignCustomers(
  customers: CustomerRecord[]
): PartitionedCampaignCustomers {
  const eligible: CustomerRecord[] = [];
  const excluded: Array<{ customer: CustomerRecord; reason: string }> = [];

  for (const customer of customers) {
    const check = evaluateCustomerCampaignEligibility(customer);
    if (check.eligible) {
      eligible.push(customer);
    } else {
      excluded.push({ customer, reason: check.reason });
    }
  }

  return { eligible, excluded };
}

export function computeCampaignSummaryMetrics(
  campaign: Pick<WhatsAppCampaignRecord, 'recipients'>
): CampaignSummaryMetrics {
  const recipients = campaign.recipients || [];
  let pendingUnopenedCount = 0;
  let awaitingConfirmationCount = 0;
  let confirmedSentCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const r of recipients) {
    if (r.status === 'sent') {
      confirmedSentCount++;
    } else if (r.status === 'skipped') {
      skippedCount++;
    } else if (r.status === 'failed') {
      failedCount++;
    } else if (r.status === 'opened') {
      awaitingConfirmationCount++;
    } else {
      pendingUnopenedCount++;
    }
  }

  // Opened includes recipients currently awaiting confirmation PLUS confirmed sent that have openedAt set
  const openedCount = recipients.filter(
    (r) => r.status === 'opened' || Boolean(r.openedAt)
  ).length;

  const pendingTotalCount = pendingUnopenedCount + awaitingConfirmationCount + failedCount;

  return {
    totalRecipients: recipients.length,
    pendingUnopenedCount,
    awaitingConfirmationCount,
    openedCount,
    confirmedSentCount,
    skippedCount,
    failedCount,
    pendingTotalCount,
  };
}

export function computeCampaignManagerDashboardStats(
  campaigns: WhatsAppCampaignRecord[]
): CampaignManagerDashboardStats {
  let totalSelectedRecipients = 0;
  let totalConfirmedSent = 0;
  let totalPendingRecipients = 0;

  for (const campaign of campaigns) {
    const metrics = computeCampaignSummaryMetrics(campaign);
    totalSelectedRecipients += metrics.totalRecipients;
    totalConfirmedSent += metrics.confirmedSentCount;
    totalPendingRecipients += metrics.pendingTotalCount;
  }

  return {
    totalCampaigns: campaigns.length,
    totalSelectedRecipients,
    totalConfirmedSent,
    totalPendingRecipients,
  };
}

/**
 * Finds the next recipient index that still needs action ('pending', 'opened', or 'failed').
 * Never re-queues already manually confirmed 'sent' or explicitly 'skipped' recipients.
 */
export function findNextPendingRecipientIndex(
  recipients: CampaignRecipient[],
  startIndex: number = 0
): number {
  if (!recipients || recipients.length === 0) return -1;
  const clampedStart = Math.max(0, Math.min(startIndex, recipients.length - 1));

  for (let i = clampedStart; i < recipients.length; i++) {
    const s = recipients[i].status;
    if (s === 'pending' || s === 'opened' || s === 'failed') {
      return i;
    }
  }

  for (let i = 0; i < clampedStart; i++) {
    const s = recipients[i].status;
    if (s === 'pending' || s === 'opened' || s === 'failed') {
      return i;
    }
  }

  return -1;
}

export function resolveCampaignStatusAfterRecipientUpdate(
  campaign: WhatsAppCampaignRecord,
  explicitStatus?: CampaignStatus
): CampaignStatus {
  const nextPending = findNextPendingRecipientIndex(campaign.recipients, 0);
  if (nextPending === -1 && campaign.recipients.length > 0) {
    return 'completed';
  }
  if (explicitStatus) {
    return explicitStatus;
  }
  if (campaign.status === 'paused') {
    return 'paused';
  }
  const hasProgress = campaign.recipients.some(
    (r) => r.status !== 'pending' || Boolean(r.openedAt)
  );
  return hasProgress ? 'in_progress' : 'draft';
}

export interface LiveConsentCheckResult {
  allowed: boolean;
  reason?: string;
  customer?: CustomerRecord | null;
  normalizedMobile?: string;
  displayMobile?: string;
}

/**
 * Checks live IndexedDB customer store before opening WhatsApp so consent withdrawals,
 * inactive flags, or deletions made after campaign creation are immediately enforced.
 */
export async function verifyRecipientConsentLive(
  recipient: Pick<CampaignRecipient, 'customerId' | 'normalizedMobile'>
): Promise<LiveConsentCheckResult> {
  let liveCustomer: CustomerRecord | null = null;
  try {
    if (recipient.customerId) {
      liveCustomer = await getCustomerById(recipient.customerId);
    }
    if (!liveCustomer && recipient.normalizedMobile) {
      const found = await findCustomerByMobile(recipient.normalizedMobile);
      liveCustomer = found.customer;
    }
  } catch (err: any) {
    return {
      allowed: false,
      reason: err?.message || 'Unable to verify customer consent from local database.',
      customer: null,
    };
  }

  if (!liveCustomer) {
    return {
      allowed: false,
      reason: 'Customer record no longer exists in local database.',
      customer: null,
    };
  }

  const eligibility = evaluateCustomerCampaignEligibility(liveCustomer);
  if (!eligibility.eligible) {
    return {
      allowed: false,
      reason:
        liveCustomer.whatsappConsent !== 'yes'
          ? 'WhatsApp marketing consent was withdrawn for this customer.'
          : eligibility.reason,
      customer: liveCustomer,
    };
  }

  return {
    allowed: true,
    customer: liveCustomer,
    normalizedMobile: eligibility.normalizedMobile,
    displayMobile: eligibility.displayMobile,
  };
}

export type ExternalUrlLaunchResult = {
  ok: boolean;
  method: 'electron' | 'anchor' | 'custom' | 'blocked';
  error?: string;
};

export type CampaignExternalUrlLauncher = (
  url: string
) => Promise<ExternalUrlLaunchResult> | ExternalUrlLaunchResult;

/**
 * Opens official WhatsApp Click-to-Chat URL via:
 * 1) Electron shell.openExternal IPC (Windows Desktop EXE)
 * 2) Standard <a target="_blank" rel="noopener noreferrer"> click (Android Capacitor BridgeWebViewClient ACTION_VIEW Intent & Web browsers)
 */
export async function launchWhatsAppClickToChatUrl(
  url: string,
  customLauncher?: CampaignExternalUrlLauncher
): Promise<ExternalUrlLaunchResult> {
  if (!url || !url.startsWith('https://wa.me/')) {
    return {
      ok: false,
      method: 'blocked',
      error: 'Invalid WhatsApp Click-to-Chat URL.',
    };
  }

  if (customLauncher) {
    return await customLauncher(url);
  }

  if (isElectronDesktop() && window.electronAPI?.openExternalUrl) {
    try {
      const res = await window.electronAPI.openExternalUrl(url);
      if (res && res.ok) {
        return { ok: true, method: 'electron' };
      }
      return {
        ok: false,
        method: 'electron',
        error: res?.error || 'Windows could not launch the external browser or WhatsApp app.',
      };
    } catch (err: any) {
      return {
        ok: false,
        method: 'electron',
        error: err?.message || 'Failed to communicate with Electron external link launcher.',
      };
    }
  }

  if (typeof document !== 'undefined' && document.body) {
    try {
      const userActivation =
        typeof navigator !== 'undefined' ? (navigator as any).userActivation : undefined;
      if (userActivation && userActivation.isActive === false) {
        return {
          ok: false,
          method: 'blocked',
          error:
            'Browser popup blocker prevented opening WhatsApp automatically. Click "Open WhatsApp Directly" below or allow popups for this site.',
        };
      }

      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      return { ok: true, method: 'anchor' };
    } catch (err: any) {
      return {
        ok: false,
        method: 'anchor',
        error: err?.message || 'Unable to open WhatsApp on this device.',
      };
    }
  }

  return {
    ok: false,
    method: 'blocked',
    error: 'External WhatsApp launcher is unavailable in this environment.',
  };
}

// ==========================================
// INDEXEDDB CRUD (STORE_CUSTOMER_CAMPAIGNS)
// ==========================================

export async function getAllCampaigns(): Promise<WhatsAppCampaignRecord[]> {
  try {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMER_CAMPAIGNS)) return [];
    const tx = db.transaction(STORE_CUSTOMER_CAMPAIGNS, 'readonly');
    const store = tx.objectStore(STORE_CUSTOMER_CAMPAIGNS);
    const req = store.getAll();
    return await new Promise<WhatsAppCampaignRecord[]>((resolve, reject) => {
      req.onsuccess = () => {
        const list = ((req.result || []) as WhatsAppCampaignRecord[]).map((c) => ({
          ...c,
          recipients: Array.isArray(c.recipients) ? c.recipients : [],
          selectedCustomerIds: Array.isArray(c.selectedCustomerIds)
            ? c.selectedCustomerIds
            : [],
        }));
        list.sort(
          (a, b) =>
            new Date(b.updatedAt || b.createdAt).getTime() -
            new Date(a.updatedAt || a.createdAt).getTime()
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('getAllCampaigns error:', err);
    return [];
  }
}

export async function getCampaignById(id: string): Promise<WhatsAppCampaignRecord | null> {
  if (!id) return null;
  try {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMER_CAMPAIGNS)) return null;
    const tx = db.transaction(STORE_CUSTOMER_CAMPAIGNS, 'readonly');
    const req = tx.objectStore(STORE_CUSTOMER_CAMPAIGNS).get(id);
    return await new Promise<WhatsAppCampaignRecord | null>((resolve, reject) => {
      req.onsuccess = () => resolve((req.result as WhatsAppCampaignRecord) || null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('getCampaignById error:', err);
    return null;
  }
}

async function putCampaignRecord(record: WhatsAppCampaignRecord): Promise<WhatsAppCampaignRecord> {
  const db = await openDB();
  if (!db.objectStoreNames.contains(STORE_CUSTOMER_CAMPAIGNS)) {
    throw new Error('WhatsApp campaign store is not initialized.');
  }
  const tx = db.transaction(STORE_CUSTOMER_CAMPAIGNS, 'readwrite');
  tx.objectStore(STORE_CUSTOMER_CAMPAIGNS).put(record);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to persist WhatsApp campaign.'));
    tx.onabort = () => reject(tx.error || new Error('WhatsApp campaign save transaction aborted.'));
  });
  return record;
}

export interface CreateCampaignInput {
  name: string;
  messageTemplate: string;
  selectedCustomers: CustomerRecord[];
  startImmediately?: boolean;
  excludedNoConsentCount?: number;
}

export async function createWhatsAppCampaign(
  input: CreateCampaignInput
): Promise<WhatsAppCampaignRecord> {
  const name = (input.name || '').trim();
  if (!name) {
    throw new Error('Campaign name is required.');
  }

  const template = (input.messageTemplate || '').replace(/\r\n/g, '\n');
  if (!template.trim()) {
    throw new Error('Campaign message cannot be empty.');
  }

  const { eligible, excluded } = partitionCampaignCustomers(input.selectedCustomers || []);
  if (eligible.length === 0) {
    throw new Error(
      'Select at least one active customer with explicit WhatsApp marketing consent (Yes).'
    );
  }

  return runWithCampaignWriteLock(async () => {
    const nowIso = new Date().toISOString();
    const seenCustomerIds = new Set<string>();
    const recipients: CampaignRecipient[] = [];
    let excludedCount = (input.excludedNoConsentCount ?? 0) + excluded.length;

    for (const customer of eligible) {
      if (seenCustomerIds.has(customer.id)) continue;
      seenCustomerIds.add(customer.id);

      const personalized = personalizeCampaignMessage(template, customer.name);
      const urlRes = buildWhatsAppClickToChatUrl(
        customer.normalizedMobile || customer.mobileRaw,
        personalized
      );
      if (!urlRes.ok || !urlRes.url || !urlRes.normalizedMobile || !urlRes.displayMobile) {
        excludedCount++;
        continue;
      }

      recipients.push({
        customerId: customer.id,
        customerName: customer.name,
        normalizedMobile: urlRes.normalizedMobile,
        displayMobile: urlRes.displayMobile,
        whatsappUrl: urlRes.url,
        personalizedMessage: personalized,
        status: 'pending',
        consentVerifiedAt: nowIso,
        openedAt: null,
        sentConfirmedAt: null,
        skippedAt: null,
        failedAt: null,
      });
    }

    if (recipients.length === 0) {
      throw new Error(
        'None of the selected customers had both valid Indian mobile numbers and explicit WhatsApp marketing consent.'
      );
    }

    const record: WhatsAppCampaignRecord = {
      id: generateCampaignId(),
      name,
      messageTemplate: template,
      createdAt: nowIso,
      startedAt: input.startImmediately ? nowIso : null,
      updatedAt: nowIso,
      completedAt: null,
      status: input.startImmediately ? 'in_progress' : 'draft',
      selectedCustomerIds: recipients.map((r) => r.customerId),
      excludedNoConsentCount: excludedCount,
      recipients,
      currentIndex: 0,
    };

    const saved = await putCampaignRecord(record);
    emitCampaignsChanged();
    return saved;
  });
}

export async function deleteWhatsAppCampaign(campaignId: string): Promise<void> {
  if (!campaignId) return;
  return runWithCampaignWriteLock(async () => {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMER_CAMPAIGNS)) return;
    const tx = db.transaction(STORE_CUSTOMER_CAMPAIGNS, 'readwrite');
    tx.objectStore(STORE_CUSTOMER_CAMPAIGNS).delete(campaignId);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to delete campaign.'));
    });
    emitCampaignsChanged();
  });
}

export async function setCampaignCurrentIndex(
  campaignId: string,
  index: number
): Promise<WhatsAppCampaignRecord | null> {
  return runWithCampaignWriteLock(async () => {
    const campaign = await getCampaignById(campaignId);
    if (!campaign || campaign.recipients.length === 0) return campaign;

    const clamped = Math.max(0, Math.min(index, campaign.recipients.length - 1));
    const updated: WhatsAppCampaignRecord = {
      ...campaign,
      currentIndex: clamped,
      updatedAt: new Date().toISOString(),
    };
    const saved = await putCampaignRecord(updated);
    emitCampaignsChanged();
    return saved;
  });
}

export interface OpenRecipientWhatsAppResult {
  ok: boolean;
  campaign: WhatsAppCampaignRecord;
  whatsappUrl?: string;
  error?: string;
  consentBlocked?: boolean;
}

/**
 * Checks live customer marketing consent in IndexedDB before opening WhatsApp.
 * Opens WhatsApp via Electron shell.openExternal or Android/Web Click-to-Chat link.
 * Marks recipient status as 'opened' (NEVER automatically marks as 'sent').
 */
export async function openWhatsAppForRecipient(
  campaignId: string,
  customerId: string,
  launcher?: CampaignExternalUrlLauncher
): Promise<OpenRecipientWhatsAppResult> {
  const existing = await getCampaignById(campaignId);
  if (!existing) {
    throw new Error('Campaign not found.');
  }

  const recipientIndex = existing.recipients.findIndex((r) => r.customerId === customerId);
  if (recipientIndex === -1) {
    throw new Error('Recipient not found in this campaign.');
  }

  const recipient = existing.recipients[recipientIndex];
  const consentCheck = await verifyRecipientConsentLive(recipient);

  if (!consentCheck.allowed || !consentCheck.customer) {
    return runWithCampaignWriteLock(async () => {
      const latest = (await getCampaignById(campaignId)) || existing;
      const nowIso = new Date().toISOString();
      const idx = latest.recipients.findIndex((r) => r.customerId === customerId);
      const nextRecipients = [...latest.recipients];
      if (idx !== -1 && nextRecipients[idx].status !== 'sent') {
        nextRecipients[idx] = {
          ...nextRecipients[idx],
          status: 'failed',
          failedAt: nowIso,
          errorReason: consentCheck.reason || 'WhatsApp marketing consent is not active.',
        };
      }
      const updatedCampaign: WhatsAppCampaignRecord = {
        ...latest,
        recipients: nextRecipients,
        status: latest.status === 'draft' ? 'in_progress' : latest.status,
        startedAt: latest.startedAt || nowIso,
        updatedAt: nowIso,
      };
      const saved = await putCampaignRecord(updatedCampaign);
      emitCampaignsChanged();
      return {
        ok: false,
        campaign: saved,
        error: consentCheck.reason || 'WhatsApp marketing consent is not active.',
        consentBlocked: true,
      };
    });
  }

  // Recompute URL using latest live mobile & name from customer DB while preserving template
  const livePersonalized = personalizeCampaignMessage(
    existing.messageTemplate,
    consentCheck.customer.name
  );
  const urlBuild = buildWhatsAppClickToChatUrl(
    consentCheck.customer.normalizedMobile || consentCheck.customer.mobileRaw,
    livePersonalized
  );

  if (!urlBuild.ok || !urlBuild.url) {
    return runWithCampaignWriteLock(async () => {
      const latest = (await getCampaignById(campaignId)) || existing;
      const nowIso = new Date().toISOString();
      const idx = latest.recipients.findIndex((r) => r.customerId === customerId);
      const nextRecipients = [...latest.recipients];
      if (idx !== -1 && nextRecipients[idx].status !== 'sent') {
        nextRecipients[idx] = {
          ...nextRecipients[idx],
          status: 'failed',
          failedAt: nowIso,
          errorReason: urlBuild.error || 'Could not generate WhatsApp URL.',
        };
      }
      const saved = await putCampaignRecord({
        ...latest,
        recipients: nextRecipients,
        updatedAt: nowIso,
      });
      emitCampaignsChanged();
      return {
        ok: false,
        campaign: saved,
        error: urlBuild.error || 'Could not generate WhatsApp URL.',
      };
    });
  }

  const launchRes = await launchWhatsAppClickToChatUrl(urlBuild.url, launcher);

  return runWithCampaignWriteLock(async () => {
    const latest = (await getCampaignById(campaignId)) || existing;
    const nowIso = new Date().toISOString();
    const idx = latest.recipients.findIndex((r) => r.customerId === customerId);
    const nextRecipients = [...latest.recipients];

    if (idx !== -1) {
      const currentRecipient = nextRecipients[idx];
      if (launchRes.ok) {
        // Opening WhatsApp NEVER marks a recipient as 'sent'.
        const nextStatus: CampaignRecipientStatus =
          currentRecipient.status === 'sent' ? 'sent' : 'opened';
        nextRecipients[idx] = {
          ...currentRecipient,
          customerName: consentCheck.customer!.name,
          normalizedMobile: urlBuild.normalizedMobile || currentRecipient.normalizedMobile,
          displayMobile: urlBuild.displayMobile || currentRecipient.displayMobile,
          personalizedMessage: livePersonalized,
          whatsappUrl: urlBuild.url!,
          status: nextStatus,
          consentVerifiedAt: nowIso,
          openedAt: currentRecipient.openedAt || nowIso,
          errorReason: undefined,
          failedAt: null,
        };
      } else if (currentRecipient.status !== 'sent') {
        nextRecipients[idx] = {
          ...currentRecipient,
          customerName: consentCheck.customer!.name,
          whatsappUrl: urlBuild.url!,
          personalizedMessage: livePersonalized,
          status: 'failed',
          failedAt: nowIso,
          errorReason: launchRes.error || 'Failed to launch WhatsApp.',
        };
      }
    }

    const updatedCampaign: WhatsAppCampaignRecord = {
      ...latest,
      recipients: nextRecipients,
      currentIndex: idx !== -1 ? idx : latest.currentIndex,
      startedAt: latest.startedAt || nowIso,
      status: latest.status === 'completed' ? 'completed' : 'in_progress',
      updatedAt: nowIso,
    };
    const saved = await putCampaignRecord(updatedCampaign);
    emitCampaignsChanged();

    return {
      ok: launchRes.ok,
      campaign: saved,
      whatsappUrl: urlBuild.url,
      error: launchRes.error,
    };
  });
}

export async function markRecipientSentManual(
  campaignId: string,
  customerId: string
): Promise<WhatsAppCampaignRecord> {
  return runWithCampaignWriteLock(async () => {
    const campaign = await getCampaignById(campaignId);
    if (!campaign) throw new Error('Campaign not found.');

    const idx = campaign.recipients.findIndex((r) => r.customerId === customerId);
    if (idx === -1) throw new Error('Recipient not found in campaign.');

    const nowIso = new Date().toISOString();
    const nextRecipients = [...campaign.recipients];
    nextRecipients[idx] = {
      ...nextRecipients[idx],
      status: 'sent',
      sentConfirmedAt: nextRecipients[idx].sentConfirmedAt || nowIso,
      skippedAt: null,
      failedAt: null,
      errorReason: undefined,
    };

    const nextIdx = findNextPendingRecipientIndex(nextRecipients, idx + 1);
    const allDone = nextIdx === -1;
    const nextCampaign: WhatsAppCampaignRecord = {
      ...campaign,
      recipients: nextRecipients,
      currentIndex: allDone ? idx : nextIdx,
      startedAt: campaign.startedAt || nowIso,
      completedAt: allDone ? nowIso : null,
      status: allDone ? 'completed' : 'in_progress',
      updatedAt: nowIso,
    };

    const saved = await putCampaignRecord(nextCampaign);
    emitCampaignsChanged();
    return saved;
  });
}

export async function markRecipientSkipped(
  campaignId: string,
  customerId: string,
  reason?: string
): Promise<WhatsAppCampaignRecord> {
  return runWithCampaignWriteLock(async () => {
    const campaign = await getCampaignById(campaignId);
    if (!campaign) throw new Error('Campaign not found.');

    const idx = campaign.recipients.findIndex((r) => r.customerId === customerId);
    if (idx === -1) throw new Error('Recipient not found in campaign.');

    const nowIso = new Date().toISOString();
    const nextRecipients = [...campaign.recipients];
    if (nextRecipients[idx].status === 'sent') {
      // Never downgrade a manually confirmed sent recipient
      return campaign;
    }

    nextRecipients[idx] = {
      ...nextRecipients[idx],
      status: 'skipped',
      skippedAt: nowIso,
      errorReason: reason?.trim() || nextRecipients[idx].errorReason,
    };

    const nextIdx = findNextPendingRecipientIndex(nextRecipients, idx + 1);
    const allDone = nextIdx === -1;
    const nextCampaign: WhatsAppCampaignRecord = {
      ...campaign,
      recipients: nextRecipients,
      currentIndex: allDone ? idx : nextIdx,
      startedAt: campaign.startedAt || nowIso,
      completedAt: allDone ? nowIso : null,
      status: allDone ? 'completed' : 'in_progress',
      updatedAt: nowIso,
    };

    const saved = await putCampaignRecord(nextCampaign);
    emitCampaignsChanged();
    return saved;
  });
}

export async function pauseWhatsAppCampaign(campaignId: string): Promise<WhatsAppCampaignRecord> {
  return runWithCampaignWriteLock(async () => {
    const campaign = await getCampaignById(campaignId);
    if (!campaign) throw new Error('Campaign not found.');

    if (campaign.status === 'completed') return campaign;

    const updated: WhatsAppCampaignRecord = {
      ...campaign,
      status: 'paused',
      updatedAt: new Date().toISOString(),
    };
    const saved = await putCampaignRecord(updated);
    emitCampaignsChanged();
    return saved;
  });
}

/**
 * Resumes an unfinished campaign without ever resetting manually confirmed 'sent' recipients
 * and without automatically opening or sending any WhatsApp messages.
 */
export async function resumeWhatsAppCampaign(campaignId: string): Promise<WhatsAppCampaignRecord> {
  return runWithCampaignWriteLock(async () => {
    const campaign = await getCampaignById(campaignId);
    if (!campaign) throw new Error('Campaign not found.');

    const nextIdx = findNextPendingRecipientIndex(campaign.recipients, campaign.currentIndex);
    const nowIso = new Date().toISOString();

    if (nextIdx === -1) {
      const completed: WhatsAppCampaignRecord = {
        ...campaign,
        status: 'completed',
        completedAt: campaign.completedAt || nowIso,
        updatedAt: nowIso,
      };
      const saved = await putCampaignRecord(completed);
      emitCampaignsChanged();
      return saved;
    }

    const updated: WhatsAppCampaignRecord = {
      ...campaign,
      status: 'in_progress',
      startedAt: campaign.startedAt || nowIso,
      currentIndex: nextIdx,
      updatedAt: nowIso,
    };
    const saved = await putCampaignRecord(updated);
    emitCampaignsChanged();
    return saved;
  });
}

/**
 * Starts a draft or queued campaign, transitions status to in_progress at the first
 * pending recipient, and opens that recipient's WhatsApp Click-to-Chat URL.
 */
export async function startCampaignAndOpenFirstRecipient(
  campaignId: string,
  launcher?: CampaignExternalUrlLauncher
): Promise<OpenRecipientWhatsAppResult> {
  const started = await resumeWhatsAppCampaign(campaignId);
  if (started.status === 'completed' || started.recipients.length === 0) {
    return {
      ok: true,
      campaign: started,
    };
  }
  const target =
    started.recipients[started.currentIndex] ||
    started.recipients.find((r) => r.status === 'pending' || r.status === 'failed' || r.status === 'opened');
  if (!target) {
    return {
      ok: true,
      campaign: started,
    };
  }
  return openWhatsAppForRecipient(started.id, target.customerId, launcher);
}

/**
 * Stops an active campaign safely and pauses/finalizes without auto-sending remaining items.
 */
export async function stopWhatsAppCampaign(campaignId: string): Promise<WhatsAppCampaignRecord> {
  return runWithCampaignWriteLock(async () => {
    const campaign = await getCampaignById(campaignId);
    if (!campaign) throw new Error('Campaign not found.');

    const nextPending = findNextPendingRecipientIndex(campaign.recipients, 0);
    const nowIso = new Date().toISOString();
    const updated: WhatsAppCampaignRecord = {
      ...campaign,
      status: nextPending === -1 ? 'completed' : 'paused',
      completedAt: nextPending === -1 ? campaign.completedAt || nowIso : null,
      updatedAt: nowIso,
    };
    const saved = await putCampaignRecord(updated);
    emitCampaignsChanged();
    return saved;
  });
}

/**
 * Duplicates an existing campaign onto this local PC/device by re-matching its selected customers
 * against the local customer database and active WhatsApp marketing consent.
 */
export async function duplicateWhatsAppCampaign(
  sourceCampaign: WhatsAppCampaignRecord,
  currentCustomers: CustomerRecord[],
  customName?: string
): Promise<{
  campaign: WhatsAppCampaignRecord;
  excludedCount: number;
}> {
  const byId = new Map<string, CustomerRecord>();
  const byMobile = new Map<string, CustomerRecord>();

  for (const c of currentCustomers) {
    byId.set(c.id, c);
    if (c.normalizedMobile) {
      byMobile.set(c.normalizedMobile, c);
    }
  }

  const matchedCustomers: CustomerRecord[] = [];
  const seenIds = new Set<string>();
  let missingCount = 0;

  for (const r of sourceCampaign.recipients) {
    const matched = byId.get(r.customerId) || byMobile.get(r.normalizedMobile);
    if (!matched) {
      missingCount++;
      continue;
    }
    if (!seenIds.has(matched.id)) {
      seenIds.add(matched.id);
      matchedCustomers.push(matched);
    }
  }

  const { eligible, excluded } = partitionCampaignCustomers(matchedCustomers);
  const totalExcluded = missingCount + excluded.length;

  if (eligible.length === 0) {
    throw new Error(
      'Cannot duplicate campaign: none of the original recipients remain active with WhatsApp marketing consent on this device.'
    );
  }

  const campaign = await createWhatsAppCampaign({
    name: (customName || `${sourceCampaign.name} (Copy)`).trim(),
    messageTemplate: sourceCampaign.messageTemplate,
    selectedCustomers: eligible,
    startImmediately: false,
    excludedNoConsentCount: totalExcluded,
  });

  return { campaign, excludedCount: totalExcluded };
}
