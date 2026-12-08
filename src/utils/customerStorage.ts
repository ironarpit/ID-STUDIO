import {
  CustomerActivityAction,
  CustomerActivityEntry,
  CustomerDashboardStats,
  CustomerRecord,
  CustomerStatus,
  WhatsAppChannelStatus,
  WhatsAppConsentStatus,
  WhatsAppGroupStatus,
} from '../types';
import {
  STORE_CUSTOMERS,
  STORE_CUSTOMER_ACTIVITY,
  openDB,
} from './indexedDB';

export const CUSTOMERS_CHANGED_EVENT = 'bsm_customers_changed';

export interface MobileNormalizationResult {
  isValid: boolean;
  normalizedMobile: string;
  displayMobile: string;
  rawInput: string;
  error?: string;
}

export class DuplicateCustomerError extends Error {
  public readonly existingCustomer: CustomerRecord;
  public readonly normalizedMobile: string;

  constructor(existingCustomer: CustomerRecord, message?: string) {
    super(
      message ||
        `Mobile number ${existingCustomer.displayMobile} is already registered to ${existingCustomer.name} (ID: ${existingCustomer.id}).`
    );
    this.name = 'DuplicateCustomerError';
    this.existingCustomer = existingCustomer;
    this.normalizedMobile = existingCustomer.normalizedMobile;
  }
}

let writeLockChain: Promise<void> = Promise.resolve();

/**
 * Serializes all customer write transactions in this tab so rapid double-clicks
 * or simultaneous registration/import attempts cannot race.
 */
function runWithCustomerWriteLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = writeLockChain.then(operation, operation);
  writeLockChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function emitCustomersChanged(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(CUSTOMERS_CHANGED_EVENT));
  }
}

export function generateStableCustomerId(): string {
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
  return `CUST-${ts}-${rand}`;
}

export function generateActivityId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `cact_${ts}_${rand}`;
}

/**
 * Normalizes Indian mobile numbers cleanly from string or spreadsheet numeric cells.
 * Handles spaces, hyphens, parentheses, +91, 091, 91 prefix, and leading 0.
 * Canonical format: 10 digits starting with 6-9 (e.g. "9876543210").
 */
export function normalizeCustomerMobile(input: unknown): MobileNormalizationResult {
  let rawStr = '';
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      return {
        isValid: false,
        normalizedMobile: '',
        displayMobile: '',
        rawInput: '',
        error: 'Enter a valid 10-digit Indian mobile number.',
      };
    }
    rawStr = String(Math.trunc(input));
  } else if (input !== null && input !== undefined) {
    rawStr = String(input).trim();
  }

  // Handle Excel numeric strings ending in .0
  rawStr = rawStr.replace(/\.0+$/, '').trim();

  if (!rawStr) {
    return {
      isValid: false,
      normalizedMobile: '',
      displayMobile: '',
      rawInput: rawStr,
      error: 'Mobile number is required.',
    };
  }

  // Strip everything except digits and check digit patterns
  const digitsOnly = rawStr.replace(/\D/g, '');
  let candidate = digitsOnly;

  if (candidate.length === 13 && candidate.startsWith('091')) {
    candidate = candidate.slice(3);
  } else if (candidate.length === 13 && candidate.startsWith('910')) {
    candidate = candidate.slice(3);
  } else if (candidate.length === 14 && candidate.startsWith('0091')) {
    candidate = candidate.slice(4);
  } else if (candidate.length === 12 && candidate.startsWith('91')) {
    candidate = candidate.slice(2);
  } else if (candidate.length === 11 && candidate.startsWith('0')) {
    candidate = candidate.slice(1);
  }

  if (!/^[6-9]\d{9}$/.test(candidate)) {
    return {
      isValid: false,
      normalizedMobile: '',
      displayMobile: '',
      rawInput: rawStr,
      error: 'Enter a valid 10-digit Indian mobile number starting with 6–9.',
    };
  }

  return {
    isValid: true,
    normalizedMobile: candidate,
    displayMobile: `+91 ${candidate.slice(0, 5)} ${candidate.slice(5)}`,
    rawInput: rawStr,
  };
}

/**
 * Extracts normalized search digits from partial or full mobile search queries.
 */
export function normalizeMobileSearchQuery(query: string): string {
  const digits = query.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0091') && digits.length > 4) return digits.slice(4);
  if (digits.startsWith('091') && digits.length > 3) return digits.slice(3);
  if (digits.startsWith('91') && digits.length > 10) return digits.slice(2);
  if (digits.startsWith('0') && digits.length > 10) return digits.slice(1);
  if (digits.startsWith('0') && digits.length > 1 && /^[6-9]/.test(digits.slice(1))) {
    return digits.slice(1);
  }
  return digits;
}

function getLocalDateKey(isoOrDate: string | Date): string {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getLocalMonthKey(isoOrDate: string | Date): string {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${yyyy}-${mm}`;
}

export function computeCustomerDashboardStats(
  customers: CustomerRecord[],
  now: Date = new Date()
): CustomerDashboardStats {
  const todayKey = getLocalDateKey(now);
  const monthKey = getLocalMonthKey(now);

  let activeCustomers = 0;
  let inactiveCustomers = 0;
  let newTodayCount = 0;
  let newThisMonthCount = 0;
  let whatsappConsentCount = 0;
  let channelFollowingCount = 0;
  let groupJoinedCount = 0;

  for (const c of customers) {
    if (c.status === 'inactive') inactiveCustomers++;
    else activeCustomers++;

    if (c.whatsappConsent === 'yes') whatsappConsentCount++;
    if (c.whatsappChannelStatus === 'following') channelFollowingCount++;
    if (c.whatsappGroupStatus === 'joined') groupJoinedCount++;

    const regDate = c.registrationDate || c.createdAt;
    if (regDate) {
      if (getLocalDateKey(regDate) === todayKey) newTodayCount++;
      if (getLocalMonthKey(regDate) === monthKey) newThisMonthCount++;
    }
  }

  return {
    totalCustomers: customers.length,
    activeCustomers,
    inactiveCustomers,
    newTodayCount,
    newThisMonthCount,
    whatsappConsentCount,
    channelFollowingCount,
    groupJoinedCount,
  };
}

export async function getAllCustomers(): Promise<CustomerRecord[]> {
  try {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) return [];
    const tx = db.transaction(STORE_CUSTOMERS, 'readonly');
    const store = tx.objectStore(STORE_CUSTOMERS);
    const req = store.getAll();
    return await new Promise<CustomerRecord[]>((resolve, reject) => {
      req.onsuccess = () => {
        const list = (req.result || []) as CustomerRecord[];
        list.sort(
          (a, b) =>
            new Date(b.registrationDate || b.createdAt).getTime() -
            new Date(a.registrationDate || a.createdAt).getTime()
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('getAllCustomers error:', err);
    return [];
  }
}

export async function getCustomerById(id: string): Promise<CustomerRecord | null> {
  if (!id) return null;
  const db = await openDB();
  if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) return null;
  const tx = db.transaction(STORE_CUSTOMERS, 'readonly');
  const req = tx.objectStore(STORE_CUSTOMERS).get(id);
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve((req.result as CustomerRecord) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function findCustomerByMobile(mobileInput: unknown): Promise<{
  normalization: MobileNormalizationResult;
  customer: CustomerRecord | null;
}> {
  const normalization = normalizeCustomerMobile(mobileInput);
  if (!normalization.isValid) {
    return { normalization, customer: null };
  }

  const db = await openDB();
  if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) {
    return { normalization, customer: null };
  }

  const tx = db.transaction(STORE_CUSTOMERS, 'readonly');
  const store = tx.objectStore(STORE_CUSTOMERS);
  const index = store.index('normalizedMobile');
  const req = index.get(normalization.normalizedMobile);

  const customer = await new Promise<CustomerRecord | null>((resolve, reject) => {
    req.onsuccess = () => resolve((req.result as CustomerRecord) || null);
    req.onerror = () => reject(req.error);
  });

  return { normalization, customer };
}

export interface RegisterCustomerInput {
  id?: string;
  name: string;
  mobile: string;
  status?: CustomerStatus;
  registrationDate?: string;
  registrationSource?: string;
  whatsappConsent: WhatsAppConsentStatus;
  consentDate?: string | null;
  consentSource?: string;
  whatsappChannelStatus?: WhatsAppChannelStatus;
  whatsappGroupStatus?: WhatsAppGroupStatus;
  notes?: string;
}

export async function registerCustomer(
  input: RegisterCustomerInput,
  options?: { emitEvent?: boolean; activityAction?: CustomerActivityAction; activitySummary?: string }
): Promise<CustomerRecord> {
  const trimmedName = (input.name || '').trim();
  if (!trimmedName) {
    throw new Error('Customer name is required.');
  }

  const norm = normalizeCustomerMobile(input.mobile);
  if (!norm.isValid) {
    throw new Error(norm.error || 'Invalid mobile number.');
  }

  return runWithCustomerWriteLock(async () => {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) {
      throw new Error('Customer database store is not initialized.');
    }

    const nowIso = new Date().toISOString();
    const regDateParsed = input.registrationDate ? new Date(input.registrationDate) : null;
    const registrationDate =
      regDateParsed && !Number.isNaN(regDateParsed.getTime())
        ? regDateParsed.toISOString()
        : nowIso;

    const consentGiven = input.whatsappConsent === 'yes';
    let consentDate: string | null = null;
    if (consentGiven) {
      const parsedConsent = input.consentDate ? new Date(input.consentDate) : null;
      consentDate =
        parsedConsent && !Number.isNaN(parsedConsent.getTime())
          ? parsedConsent.toISOString()
          : nowIso;
    }

    const tx = db.transaction([STORE_CUSTOMERS, STORE_CUSTOMER_ACTIVITY], 'readwrite');
    const customersStore = tx.objectStore(STORE_CUSTOMERS);
    const activityStore = tx.objectStore(STORE_CUSTOMER_ACTIVITY);
    const mobileIndex = customersStore.index('normalizedMobile');

    const existingByMobile = await new Promise<CustomerRecord | undefined>((resolve, reject) => {
      const checkReq = mobileIndex.get(norm.normalizedMobile);
      checkReq.onsuccess = () => resolve(checkReq.result as CustomerRecord | undefined);
      checkReq.onerror = () => reject(checkReq.error);
    });

    if (existingByMobile) {
      throw new DuplicateCustomerError(existingByMobile);
    }

    let candidateId = (input.id || '').trim() || generateStableCustomerId();
    const existingById = await new Promise<CustomerRecord | undefined>((resolve, reject) => {
      const idReq = customersStore.get(candidateId);
      idReq.onsuccess = () => resolve(idReq.result as CustomerRecord | undefined);
      idReq.onerror = () => reject(idReq.error);
    });
    if (existingById) {
      candidateId = generateStableCustomerId();
    }

    const record: CustomerRecord = {
      id: candidateId,
      name: trimmedName,
      mobileRaw: norm.rawInput || norm.normalizedMobile,
      normalizedMobile: norm.normalizedMobile,
      displayMobile: norm.displayMobile,
      status: input.status === 'inactive' ? 'inactive' : 'active',
      registrationDate,
      registrationSource: (input.registrationSource || 'billing_counter').trim() || 'billing_counter',
      whatsappConsent:
        input.whatsappConsent === 'yes'
          ? 'yes'
          : input.whatsappConsent === 'unknown'
          ? 'unknown'
          : 'no',
      consentDate,
      consentSource:
        (input.consentSource || input.registrationSource || 'billing_counter').trim() || 'billing_counter',
      whatsappChannelStatus: input.whatsappChannelStatus || 'unknown',
      whatsappGroupStatus: input.whatsappGroupStatus || 'unknown',
      notes: input.notes?.trim() || undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    try {
      await new Promise<void>((resolve, reject) => {
        // Strict store.add() ensures IndexedDB unique index prevents silent overwrite
        const addReq = customersStore.add(record);
        addReq.onsuccess = () => resolve();
        addReq.onerror = () => reject(addReq.error);
      });
    } catch (err: any) {
      if (err && err.name === 'ConstraintError') {
        const collision = await new Promise<CustomerRecord | undefined>((resolve) => {
          const req = mobileIndex.get(norm.normalizedMobile);
          req.onsuccess = () => resolve(req.result as CustomerRecord | undefined);
          req.onerror = () => resolve(undefined);
        });
        if (collision) {
          throw new DuplicateCustomerError(collision);
        }
      }
      throw err;
    }

    const activity: CustomerActivityEntry = {
      id: generateActivityId(),
      customerId: record.id,
      normalizedMobile: record.normalizedMobile,
      action: options?.activityAction || 'registered',
      summary:
        options?.activitySummary ||
        `Registered ${record.name} (${record.displayMobile}) via ${record.registrationSource}. WhatsApp Consent: ${record.whatsappConsent.toUpperCase()}.`,
      timestamp: nowIso,
      details: {
        registrationSource: record.registrationSource,
        whatsappConsent: record.whatsappConsent,
        whatsappChannelStatus: record.whatsappChannelStatus,
        whatsappGroupStatus: record.whatsappGroupStatus,
      },
    };
    activityStore.put(activity);

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to save customer transaction.'));
      tx.onabort = () => reject(tx.error || new Error('Customer registration transaction aborted.'));
    });

    if (options?.emitEvent !== false) {
      emitCustomersChanged();
    }
    return record;
  });
}

export interface UpdateCustomerAuthorizedPatch {
  name?: string;
  mobile?: string;
  status?: CustomerStatus;
  whatsappConsent?: WhatsAppConsentStatus;
  consentSource?: string;
  whatsappChannelStatus?: WhatsAppChannelStatus;
  whatsappGroupStatus?: WhatsAppGroupStatus;
  notes?: string;
}

export async function updateCustomerAuthorized(
  customerId: string,
  patch: UpdateCustomerAuthorizedPatch,
  options?: {
    authorized: boolean;
    reason?: string;
    activityAction?: CustomerActivityAction;
    emitEvent?: boolean;
  }
): Promise<CustomerRecord> {
  if (!options?.authorized) {
    throw new Error('Explicit authorization is required to modify an existing customer record.');
  }
  if (!customerId) {
    throw new Error('Customer ID is required for update.');
  }

  return runWithCustomerWriteLock(async () => {
    const db = await openDB();
    const tx = db.transaction([STORE_CUSTOMERS, STORE_CUSTOMER_ACTIVITY], 'readwrite');
    const customersStore = tx.objectStore(STORE_CUSTOMERS);
    const activityStore = tx.objectStore(STORE_CUSTOMER_ACTIVITY);
    const mobileIndex = customersStore.index('normalizedMobile');

    const existing = await new Promise<CustomerRecord | undefined>((resolve, reject) => {
      const req = customersStore.get(customerId);
      req.onsuccess = () => resolve(req.result as CustomerRecord | undefined);
      req.onerror = () => reject(req.error);
    });

    if (!existing) {
      throw new Error('Customer record was not found.');
    }

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) {
      throw new Error('Customer name cannot be empty.');
    }

    let nextNormalizedMobile = existing.normalizedMobile;
    let nextDisplayMobile = existing.displayMobile;
    let nextMobileRaw = existing.mobileRaw;

    if (patch.mobile !== undefined) {
      const norm = normalizeCustomerMobile(patch.mobile);
      if (!norm.isValid) {
        throw new Error(norm.error || 'Invalid mobile number.');
      }
      if (norm.normalizedMobile !== existing.normalizedMobile) {
        const conflicting = await new Promise<CustomerRecord | undefined>((resolve, reject) => {
          const checkReq = mobileIndex.get(norm.normalizedMobile);
          checkReq.onsuccess = () => resolve(checkReq.result as CustomerRecord | undefined);
          checkReq.onerror = () => reject(checkReq.error);
        });
        if (conflicting && conflicting.id !== existing.id) {
          throw new DuplicateCustomerError(
            conflicting,
            `Cannot update mobile number: ${norm.displayMobile} is already assigned to ${conflicting.name} (${conflicting.id}).`
          );
        }
      }
      nextNormalizedMobile = norm.normalizedMobile;
      nextDisplayMobile = norm.displayMobile;
      nextMobileRaw = norm.rawInput || norm.normalizedMobile;
    }

    const nowIso = new Date().toISOString();
    const nextConsent: WhatsAppConsentStatus = patch.whatsappConsent ?? existing.whatsappConsent;
    let nextConsentDate = existing.consentDate;
    let nextConsentSource = existing.consentSource;

    if (patch.whatsappConsent !== undefined && patch.whatsappConsent !== existing.whatsappConsent) {
      if (nextConsent === 'yes') {
        nextConsentDate = nowIso;
        nextConsentSource = (patch.consentSource || existing.consentSource || 'manual_update').trim();
      } else if (nextConsent === 'unknown') {
        nextConsentDate = null;
        nextConsentSource = (patch.consentSource || existing.consentSource || 'manual_update').trim();
      } else {
        nextConsentDate = nowIso;
        nextConsentSource = (patch.consentSource || 'withdrawn_manual').trim();
      }
    } else if (nextConsent === 'yes' && !nextConsentDate) {
      nextConsentDate = nowIso;
    }

    const nextStatus: CustomerStatus = patch.status ?? existing.status;
    const nextChannelStatus: WhatsAppChannelStatus =
      patch.whatsappChannelStatus ?? existing.whatsappChannelStatus;
    const nextGroupStatus: WhatsAppGroupStatus =
      patch.whatsappGroupStatus ?? existing.whatsappGroupStatus;
    const nextNotes =
      patch.notes !== undefined ? patch.notes.trim() || undefined : existing.notes;

    const updated: CustomerRecord = {
      ...existing,
      id: existing.id, // Always preserve original Customer ID
      registrationDate: existing.registrationDate, // Always preserve original registration date
      registrationSource: existing.registrationSource,
      createdAt: existing.createdAt,
      name: nextName,
      mobileRaw: nextMobileRaw,
      normalizedMobile: nextNormalizedMobile,
      displayMobile: nextDisplayMobile,
      status: nextStatus,
      whatsappConsent: nextConsent,
      consentDate: nextConsentDate,
      consentSource: nextConsentSource,
      whatsappChannelStatus: nextChannelStatus,
      whatsappGroupStatus: nextGroupStatus,
      notes: nextNotes,
      updatedAt: nowIso,
    };

    const changes: string[] = [];
    if (updated.name !== existing.name) changes.push(`Name: "${existing.name}" → "${updated.name}"`);
    if (updated.normalizedMobile !== existing.normalizedMobile) {
      changes.push(`Mobile: ${existing.displayMobile} → ${updated.displayMobile}`);
    }
    if (updated.status !== existing.status) changes.push(`Status: ${existing.status} → ${updated.status}`);
    if (updated.whatsappConsent !== existing.whatsappConsent) {
      changes.push(`Consent: ${existing.whatsappConsent} → ${updated.whatsappConsent}`);
    }
    if (updated.whatsappChannelStatus !== existing.whatsappChannelStatus) {
      changes.push(`Channel: ${existing.whatsappChannelStatus} → ${updated.whatsappChannelStatus}`);
    }
    if (updated.whatsappGroupStatus !== existing.whatsappGroupStatus) {
      changes.push(`Group: ${existing.whatsappGroupStatus} → ${updated.whatsappGroupStatus}`);
    }
    if ((updated.notes || '') !== (existing.notes || '')) {
      changes.push('Notes updated');
    }

    customersStore.put(updated);

    let action: CustomerActivityAction = options.activityAction || 'edited';
    if (!options.activityAction) {
      if (
        changes.length === 1 &&
        updated.whatsappConsent !== existing.whatsappConsent
      ) {
        action = 'consent_updated';
      } else if (
        updated.whatsappChannelStatus !== existing.whatsappChannelStatus ||
        updated.whatsappGroupStatus !== existing.whatsappGroupStatus
      ) {
        action = 'whatsapp_status_updated';
      } else if (changes.length === 1 && updated.status !== existing.status) {
        action = 'status_changed';
      }
    }

    const activity: CustomerActivityEntry = {
      id: generateActivityId(),
      customerId: updated.id,
      normalizedMobile: updated.normalizedMobile,
      action,
      summary:
        changes.length > 0
          ? `${options.reason ? `${options.reason}: ` : ''}${changes.join(' · ')}`
          : 'Record saved with no field changes',
      timestamp: nowIso,
      details: { changes },
    };
    activityStore.put(activity);

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to update customer transaction.'));
      tx.onabort = () => reject(tx.error || new Error('Customer update transaction aborted.'));
    });

    if (options?.emitEvent !== false) {
      emitCustomersChanged();
    }
    return updated;
  });
}

export async function deleteCustomerAuthorized(
  customerId: string,
  options: { authorized: boolean }
): Promise<void> {
  if (!options?.authorized) {
    throw new Error('Explicit authorization is required to delete a customer record.');
  }
  if (!customerId) return;

  return runWithCustomerWriteLock(async () => {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) return;

    const tx = db.transaction([STORE_CUSTOMERS, STORE_CUSTOMER_ACTIVITY], 'readwrite');
    const customersStore = tx.objectStore(STORE_CUSTOMERS);
    const activityStore = tx.objectStore(STORE_CUSTOMER_ACTIVITY);

    customersStore.delete(customerId);

    if (activityStore.indexNames.contains('customerId')) {
      const idx = activityStore.index('customerId');
      const keysReq = idx.getAllKeys(customerId);
      keysReq.onsuccess = () => {
        const keys = keysReq.result || [];
        for (const k of keys) {
          activityStore.delete(k);
        }
      };
    }

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to delete customer record.'));
    });

    emitCustomersChanged();
  });
}

export async function getCustomerActivityHistory(customerId: string): Promise<CustomerActivityEntry[]> {
  if (!customerId) return [];
  try {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMER_ACTIVITY)) return [];
    const tx = db.transaction(STORE_CUSTOMER_ACTIVITY, 'readonly');
    const store = tx.objectStore(STORE_CUSTOMER_ACTIVITY);
    const idx = store.index('customerId');
    const req = idx.getAll(customerId);
    return await new Promise<CustomerActivityEntry[]>((resolve) => {
      req.onsuccess = () => {
        const list = (req.result || []) as CustomerActivityEntry[];
        list.sort(
          (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        );
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function getCustomerDashboardStats(): Promise<CustomerDashboardStats> {
  const customers = await getAllCustomers();
  return computeCustomerDashboardStats(customers);
}
