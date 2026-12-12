import {
  CustomerActivityAction,
  CustomerActivityEntry,
  CustomerDashboardStats,
  CustomerRecord,
  CustomerStatus,
  CustomerVisitRecord,
  RegisterCustomerWithVisitResult,
  WhatsAppChannelStatus,
  WhatsAppConsentStatus,
  WhatsAppGroupStatus,
} from '../types';
import { getBusinessDateIST } from './businessDay';
import {
  STORE_CUSTOMERS,
  STORE_CUSTOMER_ACTIVITY,
  STORE_VISITS,
  VISITS_V19_MIGRATED_META_KEY,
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

export function generateVisitId(): string {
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
  return `VISIT-${ts}-${rand}`;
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

export function formatBusinessDateDDMMYYYY(businessDate: string): string {
  const trimmed = (businessDate || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return trimmed || '—';
  return `${match[3]}-${match[2]}-${match[1]}`;
}

/**
 * Resolves a visit row's IST business date for same-day deduplication, deriving it
 * from the original entry timestamp when available so visits saved under the legacy
 * noon cutoff cannot cause false duplicates or misses before the backfill finishes.
 */
export function resolveVisitBusinessDateForSameDayCheck(
  visit: Pick<CustomerVisitRecord, 'registrationDate' | 'createdAt' | 'businessDate'>
): string {
  const sourceDate = visit.registrationDate || visit.createdAt || '';
  if (sourceDate) {
    const derived = getBusinessDateIST(sourceDate);
    if (derived) return derived;
  }
  return (visit.businessDate || '').trim();
}

export interface CustomerVisitFilterOptions {
  searchQuery?: string;
  showAllDates: boolean;
  selectedBusinessDate: string;
  consentFilter?: 'all' | WhatsAppConsentStatus;
  statusFilter?: 'all' | CustomerStatus;
  communityFilter?: 'all' | 'channel_following' | 'group_joined' | 'unknown_only';
}

export function matchesCustomerVisitFilter(
  visit: CustomerVisitRecord,
  customer: CustomerRecord | null,
  displayMobile: string,
  options: CustomerVisitFilterOptions
): boolean {
  const q = (options.searchQuery || '').trim().toLowerCase();
  const mobileDigits = q ? normalizeMobileSearchQuery(q) : '';

  if (q) {
    // Searching ignores the single business date filter so all visits for matching customers appear
    const matchesVisitName = (visit.name || '').toLowerCase().includes(q);
    const matchesProfileName = (customer?.name || '').toLowerCase().includes(q);
    const matchesId = (visit.customer_id || '').toLowerCase().includes(q);
    const matchesMob =
      (Boolean(mobileDigits) && (visit.normalized_mobile || '').includes(mobileDigits)) ||
      displayMobile.toLowerCase().includes(q);
    if (!matchesVisitName && !matchesProfileName && !matchesId && !matchesMob) {
      return false;
    }
  } else if (!options.showAllDates && options.selectedBusinessDate) {
    if ((visit.businessDate || '').trim() !== options.selectedBusinessDate.trim()) {
      return false;
    }
  }

  const consentFilter = options.consentFilter || 'all';
  const statusFilter = options.statusFilter || 'all';
  const communityFilter = options.communityFilter || 'all';

  if (consentFilter !== 'all' && customer?.whatsappConsent !== consentFilter) return false;
  if (statusFilter !== 'all' && customer?.status !== statusFilter) return false;

  if (
    communityFilter === 'channel_following' &&
    customer?.whatsappChannelStatus !== 'following'
  ) {
    return false;
  }
  if (communityFilter === 'group_joined' && customer?.whatsappGroupStatus !== 'joined') {
    return false;
  }
  if (
    communityFilter === 'unknown_only' &&
    (!customer ||
      customer.whatsappChannelStatus !== 'unknown' ||
      customer.whatsappGroupStatus !== 'unknown')
  ) {
    return false;
  }

  return true;
}

export function getUniqueCustomerIdsFromVisits(
  visits: Array<Pick<CustomerVisitRecord, 'customer_id'>>
): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const visit of visits) {
    const id = (visit.customer_id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function canConfirmCustomerDelete(params: {
  mode: 'single' | 'selected' | 'all';
  targetCount: number;
  typedText: string;
}): boolean {
  if (params.targetCount <= 0) return false;
  if (params.mode === 'all') {
    return params.typedText.trim() === 'DELETE';
  }
  return true;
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
  const todayBusinessDate = getBusinessDateIST(now);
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
    const customerBusinessDate =
      (c.businessDate || '').trim() || (regDate ? getBusinessDateIST(regDate) : '');
    if (customerBusinessDate && customerBusinessDate === todayBusinessDate) {
      newTodayCount++;
    }
    if (regDate && getLocalMonthKey(regDate) === monthKey) {
      newThisMonthCount++;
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

export interface VisitMigrationResult {
  migratedCount: number;
  alreadyMigrated: boolean;
}

const migratedVisitsDbSet = new WeakSet<IDBDatabase>();

/**
 * Idempotently ensures every existing customer record has at least one row in the "visits" store,
 * copying its stored registrationDate, businessDate (never recomputed), and name.
 */
export async function migrateCustomersToVisitsDB(): Promise<VisitMigrationResult> {
  return runWithCustomerWriteLock(async () => {
    const empty: VisitMigrationResult = { migratedCount: 0, alreadyMigrated: false };
    try {
      const db = await openDB();
      if (
        !db.objectStoreNames.contains(STORE_CUSTOMERS) ||
        !db.objectStoreNames.contains(STORE_VISITS)
      ) {
        return empty;
      }

      const hasMeta = db.objectStoreNames.contains(STORE_META_NAME);
      const stores = hasMeta
        ? [STORE_CUSTOMERS, STORE_VISITS, STORE_META_NAME]
        : [STORE_CUSTOMERS, STORE_VISITS];
      const tx = db.transaction(stores, 'readwrite');
      const customersStore = tx.objectStore(STORE_CUSTOMERS);
      const visitsStore = tx.objectStore(STORE_VISITS);
      const metaStore = hasMeta ? tx.objectStore(STORE_META_NAME) : null;

      const doneInMeta = metaStore
        ? await new Promise<boolean>((resolve, reject) => {
            const req = metaStore.get(VISITS_V19_MIGRATED_META_KEY);
            req.onsuccess = () => resolve(req.result === true);
            req.onerror = () => reject(req.error);
          })
        : false;

      if (doneInMeta) {
        migratedVisitsDbSet.add(db);
        return { migratedCount: 0, alreadyMigrated: true };
      }

      const [allCustomers, existingVisits] = await Promise.all([
        new Promise<CustomerRecord[]>((resolve, reject) => {
          const req = customersStore.getAll();
          req.onsuccess = () => resolve((req.result || []) as CustomerRecord[]);
          req.onerror = () => reject(req.error);
        }),
        new Promise<CustomerVisitRecord[]>((resolve, reject) => {
          const req = visitsStore.getAll();
          req.onsuccess = () => resolve((req.result || []) as CustomerVisitRecord[]);
          req.onerror = () => reject(req.error);
        }),
      ]);

      const existingVisitIds = new Set(existingVisits.map((v) => v.visit_id));
      const customersWithVisit = new Set(existingVisits.map((v) => v.customer_id));
      const nowIso = new Date().toISOString();
      let migratedCount = 0;

      for (const cust of allCustomers) {
        if (!cust || !cust.id) continue;
        const deterministicId = `VISIT-MIG-${cust.id}`;
        if (existingVisitIds.has(deterministicId) || customersWithVisit.has(cust.id)) {
          continue;
        }
        const visit: CustomerVisitRecord = {
          visit_id: deterministicId,
          customer_id: cust.id,
          normalized_mobile: cust.normalizedMobile,
          name: cust.name,
          registrationDate: cust.registrationDate || cust.createdAt || '',
          businessDate: cust.businessDate || '',
          createdAt: cust.createdAt || cust.registrationDate || nowIso,
        };
        visitsStore.put(visit);
        migratedCount++;
      }

      if (metaStore) {
        metaStore.put(true, VISITS_V19_MIGRATED_META_KEY);
      }

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Visit migration transaction aborted.'));
      });

      migratedVisitsDbSet.add(db);
      if (migratedCount > 0) {
        emitCustomersChanged();
      }
      return { migratedCount, alreadyMigrated: false };
    } catch (err) {
      console.error('Failed to migrate customers to visits store:', err);
      return empty;
    }
  });
}

async function ensureVisitsMigratedIfNeeded(db: IDBDatabase): Promise<void> {
  if (!migratedVisitsDbSet.has(db)) {
    await migrateCustomersToVisitsDB();
  }
}

export async function getAllVisits(): Promise<CustomerVisitRecord[]> {
  try {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_VISITS)) return [];
    await ensureVisitsMigratedIfNeeded(db);
    const tx = db.transaction(STORE_VISITS, 'readonly');
    const req = tx.objectStore(STORE_VISITS).getAll();
    return await new Promise<CustomerVisitRecord[]>((resolve, reject) => {
      req.onsuccess = () => {
        const list = (req.result || []) as CustomerVisitRecord[];
        list.sort(
          (a, b) =>
            (new Date(b.registrationDate || b.createdAt).getTime() || 0) -
            (new Date(a.registrationDate || a.createdAt).getTime() || 0)
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('getAllVisits error:', err);
    return [];
  }
}

export async function getVisitsByBusinessDate(businessDate: string): Promise<CustomerVisitRecord[]> {
  const cleanDate = (businessDate || '').trim();
  if (!cleanDate) return [];
  try {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_VISITS)) return [];
    await ensureVisitsMigratedIfNeeded(db);
    const tx = db.transaction(STORE_VISITS, 'readonly');
    const index = tx.objectStore(STORE_VISITS).index('businessDate');
    const req = index.getAll(cleanDate);
    return await new Promise<CustomerVisitRecord[]>((resolve, reject) => {
      req.onsuccess = () => {
        const list = (req.result || []) as CustomerVisitRecord[];
        list.sort(
          (a, b) =>
            (new Date(a.registrationDate || a.createdAt).getTime() || 0) -
            (new Date(b.registrationDate || b.createdAt).getTime() || 0)
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('getVisitsByBusinessDate error:', err);
    return [];
  }
}

export async function getVisitsByMobile(mobileInput: string): Promise<CustomerVisitRecord[]> {
  const norm = normalizeCustomerMobile(mobileInput);
  const mobileKey = norm.isValid ? norm.normalizedMobile : (mobileInput || '').trim();
  if (!mobileKey) return [];
  try {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_VISITS)) return [];
    await ensureVisitsMigratedIfNeeded(db);
    const tx = db.transaction(STORE_VISITS, 'readonly');
    const index = tx.objectStore(STORE_VISITS).index('normalized_mobile');
    const req = index.getAll(mobileKey);
    return await new Promise<CustomerVisitRecord[]>((resolve, reject) => {
      req.onsuccess = () => {
        const list = (req.result || []) as CustomerVisitRecord[];
        list.sort(
          (a, b) =>
            (new Date(a.registrationDate || a.createdAt).getTime() || 0) -
            (new Date(b.registrationDate || b.createdAt).getTime() || 0)
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('getVisitsByMobile error:', err);
    return [];
  }
}

export async function findVisitForMobileOnBusinessDate(
  mobileInput: string,
  businessDate: string
): Promise<CustomerVisitRecord | null> {
  const cleanDate = (businessDate || '').trim();
  if (!cleanDate) return null;
  const visits = await getVisitsByMobile(mobileInput);
  return visits.find((v) => (v.businessDate || '').trim() === cleanDate) || null;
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

/**
 * Registers a customer visit atomically across the "customers" and "visits" stores:
 * - New mobile: creates the customer profile and its first visit row.
 * - Repeat mobile on a different IST businessDate: appends a new visit row; updates the customer's
 *   current name and updatedAt ONLY if the name changed (old visit rows keep their original names).
 * - Repeat mobile on the same IST businessDate: does NOT add a second visit; returns the existing
 *   visit for that day with status 'already_registered_today' and message 'already registered today'.
 */
export async function registerCustomerVisit(
  input: RegisterCustomerInput,
  options?: { emitEvent?: boolean; activityAction?: CustomerActivityAction; activitySummary?: string }
): Promise<RegisterCustomerWithVisitResult> {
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
    if (
      !db.objectStoreNames.contains(STORE_CUSTOMERS) ||
      !db.objectStoreNames.contains(STORE_VISITS)
    ) {
      throw new Error('Customer database store is not initialized.');
    }

    const nowIso = new Date().toISOString();
    const regDateParsed = input.registrationDate ? new Date(input.registrationDate) : null;
    const registrationDate =
      regDateParsed && !Number.isNaN(regDateParsed.getTime())
        ? regDateParsed.toISOString()
        : nowIso;
    const businessDate = getBusinessDateIST(new Date(registrationDate).getTime());

    const consentGiven = input.whatsappConsent === 'yes';
    let consentDate: string | null = null;
    if (consentGiven) {
      const parsedConsent = input.consentDate ? new Date(input.consentDate) : null;
      consentDate =
        parsedConsent && !Number.isNaN(parsedConsent.getTime())
          ? parsedConsent.toISOString()
          : nowIso;
    }

    const tx = db.transaction(
      [STORE_CUSTOMERS, STORE_VISITS, STORE_CUSTOMER_ACTIVITY],
      'readwrite'
    );
    const customersStore = tx.objectStore(STORE_CUSTOMERS);
    const visitsStore = tx.objectStore(STORE_VISITS);
    const activityStore = tx.objectStore(STORE_CUSTOMER_ACTIVITY);
    const mobileIndex = customersStore.index('normalizedMobile');
    const visitMobileIndex = visitsStore.index('normalized_mobile');

    const existingByMobile = await new Promise<CustomerRecord | undefined>((resolve, reject) => {
      const checkReq = mobileIndex.get(norm.normalizedMobile);
      checkReq.onsuccess = () => resolve(checkReq.result as CustomerRecord | undefined);
      checkReq.onerror = () => reject(checkReq.error);
    });

    if (existingByMobile) {
      const existingVisits = await new Promise<CustomerVisitRecord[]>((resolve, reject) => {
        const vReq = visitMobileIndex.getAll(existingByMobile.normalizedMobile);
        vReq.onsuccess = () => resolve((vReq.result || []) as CustomerVisitRecord[]);
        vReq.onerror = () => reject(vReq.error);
      });

      const sameDayVisit = existingVisits.find(
        (v) => resolveVisitBusinessDateForSameDayCheck(v) === businessDate
      );
      if (sameDayVisit) {
        return {
          customer: existingByMobile,
          visit: sameDayVisit,
          status: 'already_registered_today',
          message: 'already registered today',
        };
      }

      const newVisit: CustomerVisitRecord = {
        visit_id: generateVisitId(),
        customer_id: existingByMobile.id,
        normalized_mobile: existingByMobile.normalizedMobile,
        name: trimmedName,
        registrationDate,
        businessDate,
        createdAt: nowIso,
      };

      await new Promise<void>((resolve, reject) => {
        const addVisitReq = visitsStore.add(newVisit);
        addVisitReq.onsuccess = () => resolve();
        addVisitReq.onerror = () => reject(addVisitReq.error);
      });

      // Update current customer profile name & updatedAt ONLY if name changed; leave old visit names intact
      const nameChanged = trimmedName !== existingByMobile.name;
      const resultCustomer: CustomerRecord = nameChanged
        ? {
            ...existingByMobile,
            name: trimmedName,
            updatedAt: nowIso,
          }
        : existingByMobile;

      if (nameChanged) {
        await new Promise<void>((resolve, reject) => {
          const putReq = customersStore.put(resultCustomer);
          putReq.onsuccess = () => resolve();
          putReq.onerror = () => reject(putReq.error);
        });
      }

      const activity: CustomerActivityEntry = {
        id: generateActivityId(),
        customerId: resultCustomer.id,
        normalizedMobile: resultCustomer.normalizedMobile,
        action: options?.activityAction || 'repeat_visit',
        summary:
          options?.activitySummary ||
          `Repeat visit for ${newVisit.name} (${resultCustomer.displayMobile}) on business date ${businessDate}.`,
        timestamp: nowIso,
        details: {
          visitId: newVisit.visit_id,
          registrationDate,
          businessDate,
          nameChanged,
        },
      };
      activityStore.put(activity);

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to save repeat visit transaction.'));
        tx.onabort = () => reject(tx.error || new Error('Repeat visit transaction aborted.'));
      });

      if (options?.emitEvent !== false) {
        emitCustomersChanged();
      }
      return {
        customer: resultCustomer,
        visit: newVisit,
        status: 'added_visit',
        message: `Visit recorded for ${newVisit.name} (${resultCustomer.displayMobile}).`,
      };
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
      businessDate,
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

    const firstVisit: CustomerVisitRecord = {
      visit_id: generateVisitId(),
      customer_id: record.id,
      normalized_mobile: record.normalizedMobile,
      name: record.name,
      registrationDate: record.registrationDate,
      businessDate: record.businessDate,
      createdAt: nowIso,
    };

    await new Promise<void>((resolve, reject) => {
      const addReq = customersStore.add(record);
      addReq.onsuccess = () => resolve();
      addReq.onerror = () => reject(addReq.error);
    });

    await new Promise<void>((resolve, reject) => {
      const addVisitReq = visitsStore.add(firstVisit);
      addVisitReq.onsuccess = () => resolve();
      addVisitReq.onerror = () => reject(addVisitReq.error);
    });

    const activity: CustomerActivityEntry = {
      id: generateActivityId(),
      customerId: record.id,
      normalizedMobile: record.normalizedMobile,
      action: options?.activityAction || 'registered',
      summary:
        options?.activitySummary ||
        `Registered ${record.name} (${record.displayMobile}) via ${record.registrationSource}. WhatsApp Consent: ${record.whatsappConsent.toUpperCase()}. Business Date: ${businessDate}.`,
      timestamp: nowIso,
      details: {
        visitId: firstVisit.visit_id,
        registrationSource: record.registrationSource,
        whatsappConsent: record.whatsappConsent,
        whatsappChannelStatus: record.whatsappChannelStatus,
        whatsappGroupStatus: record.whatsappGroupStatus,
        businessDate,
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
    return {
      customer: record,
      visit: firstVisit,
      status: 'created_customer',
      message: `Saved ${record.name} (${record.displayMobile}).`,
    };
  });
}

export async function registerCustomer(
  input: RegisterCustomerInput,
  options?: { emitEvent?: boolean; activityAction?: CustomerActivityAction; activitySummary?: string }
): Promise<CustomerRecord> {
  const result = await registerCustomerVisit(input, options);
  return result.customer;
}

const STORE_META_NAME = 'meta';
const BUSINESS_DATE_V2_META_KEY = 'customer_business_date_v2_corrected';
const BUSINESS_DATE_V2_STORAGE_KEY = 'bsm_customer_business_date_v2_corrected';
export const BUSINESS_DATE_MIDNIGHT_V1_META_KEY = 'business_date_midnight_v1';

export interface BusinessDateBackfillSample {
  id: string;
  sourceDate: string;
  before: string | undefined;
  after: string;
}

export interface BusinessDateBackfillResult {
  updatedCount: number;
  recomputedAll: boolean;
  samples: BusinessDateBackfillSample[];
}

export async function backfillCustomerBusinessDatesDB(): Promise<BusinessDateBackfillResult> {
  return runWithCustomerWriteLock(async () => {
    const emptyResult: BusinessDateBackfillResult = {
      updatedCount: 0,
      recomputedAll: false,
      samples: [],
    };
    try {
      const db = await openDB();
      if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) return emptyResult;

      let doneInLocalStorage = false;
      try {
        doneInLocalStorage =
          typeof localStorage !== 'undefined' &&
          localStorage.getItem(BUSINESS_DATE_V2_STORAGE_KEY) === '1';
      } catch {
        doneInLocalStorage = false;
      }

      const hasMetaStore = db.objectStoreNames.contains(STORE_META_NAME);
      const storeNames = hasMetaStore ? [STORE_CUSTOMERS, STORE_META_NAME] : [STORE_CUSTOMERS];
      const tx = db.transaction(storeNames, 'readwrite');
      const store = tx.objectStore(STORE_CUSTOMERS);
      const metaStore = hasMetaStore ? tx.objectStore(STORE_META_NAME) : null;

      const doneInMeta = metaStore
        ? await new Promise<boolean>((resolve, reject) => {
            const flagReq = metaStore.get(BUSINESS_DATE_V2_META_KEY);
            flagReq.onsuccess = () => resolve(flagReq.result === true);
            flagReq.onerror = () => reject(flagReq.error);
          })
        : false;

      // Run a one-time recomputation using the IST midnight-to-midnight calendar day rule.
      // Subsequent runs only populate records missing businessDate.
      const needsOneTimeCorrection = !doneInLocalStorage && !doneInMeta;

      const allCustomers = await new Promise<CustomerRecord[]>((resolve, reject) => {
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result as CustomerRecord[]);
        req.onerror = () => reject(req.error);
      });

      let updatedCount = 0;
      const samples: BusinessDateBackfillSample[] = [];

      for (const cust of allCustomers) {
        const sourceDate = cust.registrationDate || cust.createdAt || '';
        const parsedMs = sourceDate ? new Date(sourceDate).getTime() : Number.NaN;

        if (Number.isNaN(parsedMs)) {
          if (!cust.businessDate) {
            const fallbackDate = getBusinessDateIST(Date.now());
            const updated: CustomerRecord = {
              ...cust,
              businessDate: fallbackDate,
            };
            store.put(updated);
            updatedCount++;
            if (samples.length < 10) {
              samples.push({
                id: cust.id,
                sourceDate,
                before: cust.businessDate,
                after: fallbackDate,
              });
            }
          }
          continue;
        }

        const correctedBusinessDate = getBusinessDateIST(parsedMs);
        const shouldUpdate = needsOneTimeCorrection
          ? cust.businessDate !== correctedBusinessDate
          : !cust.businessDate;

        if (shouldUpdate) {
          const updated: CustomerRecord = {
            ...cust,
            businessDate: correctedBusinessDate,
          };
          store.put(updated);
          updatedCount++;
          if (samples.length < 10) {
            samples.push({
              id: cust.id,
              sourceDate,
              before: cust.businessDate,
              after: correctedBusinessDate,
            });
          }
        }
      }

      if (needsOneTimeCorrection && metaStore) {
        metaStore.put(true, BUSINESS_DATE_V2_META_KEY);
      }

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Business date backfill transaction aborted.'));
      });

      if (needsOneTimeCorrection) {
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(BUSINESS_DATE_V2_STORAGE_KEY, '1');
          }
        } catch {
          // Ignore storage access restrictions; meta store marker is already committed
        }
      }

      if (updatedCount > 0) {
        emitCustomersChanged();
      }

      return {
        updatedCount,
        recomputedAll: needsOneTimeCorrection,
        samples,
      };
    } catch (err) {
      console.error('Failed to backfill customer business dates:', err);
      return emptyResult;
    }
  });
}

export interface MidnightBusinessDateBackfillResult {
  alreadyCompleted: boolean;
  visitsUpdated: number;
  customersUpdated: number;
  totalUpdated: number;
  samples: BusinessDateBackfillSample[];
}

/**
 * Idempotent, non-destructive one-time startup backfill keyed by meta entry
 * `business_date_midnight_v1`. Recomputes `businessDate` from each row's original
 * entry timestamp (`registrationDate || createdAt`) using the midnight-to-midnight
 * IST rule across `visits` and any `customers` row that has a `businessDate` field.
 * Leaves all IDs, names, mobiles, timestamps, and other fields intact, and never deletes rows.
 */
export async function backfillBusinessDatesToMidnightISTDB(): Promise<MidnightBusinessDateBackfillResult> {
  return runWithCustomerWriteLock(async () => {
    const emptyResult: MidnightBusinessDateBackfillResult = {
      alreadyCompleted: false,
      visitsUpdated: 0,
      customersUpdated: 0,
      totalUpdated: 0,
      samples: [],
    };
    try {
      const db = await openDB();
      const hasVisits = db.objectStoreNames.contains(STORE_VISITS);
      const hasCustomers = db.objectStoreNames.contains(STORE_CUSTOMERS);
      const hasMeta = db.objectStoreNames.contains(STORE_META_NAME);
      if (!hasVisits && !hasCustomers) return emptyResult;

      const storeNames: string[] = [];
      if (hasVisits) storeNames.push(STORE_VISITS);
      if (hasCustomers) storeNames.push(STORE_CUSTOMERS);
      if (hasMeta) storeNames.push(STORE_META_NAME);

      const result = await new Promise<MidnightBusinessDateBackfillResult>((resolve, reject) => {
        const tx = db.transaction(storeNames, 'readwrite');
        const visitsStore = hasVisits ? tx.objectStore(STORE_VISITS) : null;
        const customersStore = hasCustomers ? tx.objectStore(STORE_CUSTOMERS) : null;
        const metaStore = hasMeta ? tx.objectStore(STORE_META_NAME) : null;

        let alreadyCompleted = false;
        let visitsUpdated = 0;
        let customersUpdated = 0;
        const samples: BusinessDateBackfillSample[] = [];

        const finishWithFlag = () => {
          if (metaStore) {
            metaStore.put(true, BUSINESS_DATE_MIDNIGHT_V1_META_KEY);
          }
        };

        const processCustomers = () => {
          if (!customersStore) {
            finishWithFlag();
            return;
          }
          const custReq = customersStore.getAll();
          custReq.onsuccess = () => {
            const allCustomers = (custReq.result || []) as CustomerRecord[];
            for (const cust of allCustomers) {
              if (!cust || typeof cust.businessDate !== 'string') continue;
              const sourceDate = cust.registrationDate || cust.createdAt || '';
              const parsedMs = sourceDate ? new Date(sourceDate).getTime() : Number.NaN;
              if (Number.isNaN(parsedMs)) continue;
              const nextBusinessDate = getBusinessDateIST(parsedMs);
              if (nextBusinessDate && cust.businessDate !== nextBusinessDate) {
                customersStore.put({
                  ...cust,
                  businessDate: nextBusinessDate,
                });
                customersUpdated++;
                if (samples.length < 10) {
                  samples.push({
                    id: cust.id,
                    sourceDate,
                    before: cust.businessDate,
                    after: nextBusinessDate,
                  });
                }
              }
            }
            finishWithFlag();
          };
        };

        const processVisits = () => {
          if (!visitsStore) {
            processCustomers();
            return;
          }
          const visitsReq = visitsStore.getAll();
          visitsReq.onsuccess = () => {
            const allVisits = (visitsReq.result || []) as CustomerVisitRecord[];
            for (const visit of allVisits) {
              if (!visit) continue;
              const sourceDate = visit.registrationDate || visit.createdAt || '';
              const parsedMs = sourceDate ? new Date(sourceDate).getTime() : Number.NaN;
              if (Number.isNaN(parsedMs)) continue;
              const nextBusinessDate = getBusinessDateIST(parsedMs);
              if (nextBusinessDate && visit.businessDate !== nextBusinessDate) {
                visitsStore.put({
                  ...visit,
                  businessDate: nextBusinessDate,
                });
                visitsUpdated++;
                if (samples.length < 10) {
                  samples.push({
                    id: visit.visit_id,
                    sourceDate,
                    before: visit.businessDate,
                    after: nextBusinessDate,
                  });
                }
              }
            }
            processCustomers();
          };
        };

        if (metaStore) {
          const flagReq = metaStore.get(BUSINESS_DATE_MIDNIGHT_V1_META_KEY);
          flagReq.onsuccess = () => {
            if (flagReq.result === true) {
              alreadyCompleted = true;
              return;
            }
            processVisits();
          };
        } else {
          processVisits();
        }

        tx.oncomplete = () =>
          resolve({
            alreadyCompleted,
            visitsUpdated,
            customersUpdated,
            totalUpdated: visitsUpdated + customersUpdated,
            samples,
          });
        tx.onerror = () =>
          reject(tx.error || new Error('Midnight business date backfill transaction failed.'));
        tx.onabort = () =>
          reject(tx.error || new Error('Midnight business date backfill transaction aborted.'));
      });

      if (!result.alreadyCompleted) {
        console.info(
          `[Connect IQ] Backfill ${BUSINESS_DATE_MIDNIGHT_V1_META_KEY} complete: ${result.visitsUpdated} visit(s) and ${result.customersUpdated} customer(s) updated (${result.totalUpdated} total).`
        );
      }

      if (result.totalUpdated > 0) {
        emitCustomersChanged();
      }

      return result;
    } catch (err) {
      console.error('Failed to backfill midnight IST business dates:', err);
      return emptyResult;
    }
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

export interface DeleteCustomersResult {
  deletedCustomers: number;
  deletedVisits: number;
  deletedCustomerIds: string[];
}

/**
 * Deletes one or more customers and all of their visit rows inside a single
 * IndexedDB readwrite transaction scoped strictly to `customers` and `visits`.
 * Other object stores are never opened or modified.
 */
export async function deleteCustomersAuthorized(
  customerIds: string[],
  options: { authorized: boolean }
): Promise<DeleteCustomersResult> {
  if (!options?.authorized) {
    throw new Error('Explicit authorization is required to delete a customer record.');
  }

  const uniqueIds = Array.from(
    new Set((customerIds || []).map((id) => (id || '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    return { deletedCustomers: 0, deletedVisits: 0, deletedCustomerIds: [] };
  }

  return runWithCustomerWriteLock(async () => {
    const db = await openDB();
    if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) {
      return { deletedCustomers: 0, deletedVisits: 0, deletedCustomerIds: [] };
    }

    const hasVisits = db.objectStoreNames.contains(STORE_VISITS);
    const storeNames = hasVisits ? [STORE_CUSTOMERS, STORE_VISITS] : [STORE_CUSTOMERS];

    const result = await new Promise<DeleteCustomersResult>((resolve, reject) => {
      const tx = db.transaction(storeNames, 'readwrite');
      const customersStore = tx.objectStore(STORE_CUSTOMERS);
      const visitsStore = hasVisits ? tx.objectStore(STORE_VISITS) : null;

      const idSet = new Set(uniqueIds);
      const mobileSet = new Set<string>();
      const deletedCustomerIds: string[] = [];
      let deletedVisits = 0;

      const getCustomersReq = customersStore.getAll();
      getCustomersReq.onsuccess = () => {
        const allCustomers = (getCustomersReq.result || []) as CustomerRecord[];
        for (const customer of allCustomers) {
          if (customer.id && idSet.has(customer.id)) {
            deletedCustomerIds.push(customer.id);
            if (customer.normalizedMobile) {
              mobileSet.add(customer.normalizedMobile);
            }
            customersStore.delete(customer.id);
          }
        }

        if (visitsStore) {
          const getVisitsReq = visitsStore.getAll();
          getVisitsReq.onsuccess = () => {
            const allVisits = (getVisitsReq.result || []) as CustomerVisitRecord[];
            for (const visit of allVisits) {
              const matchesId = Boolean(visit.customer_id && idSet.has(visit.customer_id));
              const matchesMobile = Boolean(
                visit.normalized_mobile && mobileSet.has(visit.normalized_mobile)
              );
              if (matchesId || matchesMobile) {
                visitsStore.delete(visit.visit_id);
                deletedVisits++;
              }
            }
          };
        }
      };

      tx.oncomplete = () =>
        resolve({
          deletedCustomers: deletedCustomerIds.length,
          deletedVisits,
          deletedCustomerIds,
        });
      tx.onerror = () => reject(tx.error || new Error('Failed to delete customer record.'));
      tx.onabort = () => reject(tx.error || new Error('Customer delete transaction was aborted.'));
    });

    if (result.deletedCustomers > 0 || result.deletedVisits > 0) {
      emitCustomersChanged();
    }

    return result;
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
  await deleteCustomersAuthorized([customerId], options);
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
