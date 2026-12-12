import {
  CustomerRecord,
  CustomerVisitRecord,
  RegisterCustomerWithVisitResult,
  WhatsAppConsentStatus,
} from '../types';
import { getBusinessDateIST } from './businessDay';
import {
  MobileNormalizationResult,
  findCustomerByMobile,
  getVisitsByMobile,
  normalizeCustomerMobile,
  registerCustomerVisit,
  resolveVisitBusinessDateForSameDayCheck,
  updateCustomerAuthorized,
} from './customerStorage';

export type QuickEntryStep = 'mobile' | 'name' | 'consent' | 'existing';
export type ConsentOption = 'yes' | 'no';

export interface QuickEntryNameValidation {
  valid: boolean;
  cleanedName: string;
  error?: string;
}

export interface QuickEntryLookupResult {
  validMobile: boolean;
  normalization: MobileNormalizationResult;
  existingCustomer: CustomerRecord | null;
  todayVisit: CustomerVisitRecord | null;
  totalVisits: number;
  todayBusinessDate: string;
  error?: string;
}

export interface ConsentControlState {
  highlighted: ConsentOption;
  selected: ConsentOption | null;
}

export interface ConsentKeyActionResult {
  handled: boolean;
  nextState: ConsentControlState;
  shouldConfirm: boolean;
  error?: string;
}

export function isCustomerConsentUnknown(
  consent: WhatsAppConsentStatus | string | null | undefined
): boolean {
  return consent !== 'yes' && consent !== 'no';
}

export function formatConsentDisplayLabel(
  consent: WhatsAppConsentStatus | string | null | undefined
): 'YES' | 'NO' | 'UNKNOWN' {
  if (consent === 'yes') return 'YES';
  if (consent === 'no') return 'NO';
  return 'UNKNOWN';
}

export function validateQuickEntryMobile(input: string): MobileNormalizationResult {
  return normalizeCustomerMobile(input);
}

/**
 * Validates customer names for counter Quick Entry:
 * - Preserves internal spaces while typing (caller only trims on validate/save).
 * - Rejects empty/whitespace-only or symbol/digit-only invalid names.
 */
export function validateQuickEntryName(input: string): QuickEntryNameValidation {
  const cleanedName = (input || '').trim().replace(/\s+/g, ' ');
  if (!cleanedName) {
    return {
      valid: false,
      cleanedName: '',
      error: 'Enter customer name before continuing.',
    };
  }
  if (!/\p{L}/u.test(cleanedName)) {
    return {
      valid: false,
      cleanedName,
      error: 'Enter a valid customer name containing letters.',
    };
  }
  return {
    valid: true,
    cleanedName,
  };
}

/**
 * Keyboard controller strictly scoped to focused YES/NO consent selector:
 * - ArrowLeft / ArrowRight / ArrowUp / ArrowDown: switches highlighted option and moves explicit selection between YES and NO.
 * - Space: selects the currently highlighted option.
 * - Enter: confirms ONLY if YES or NO has been explicitly selected (never assumes YES).
 */
export function resolveConsentControlKeyAction(
  key: string,
  state: ConsentControlState
): ConsentKeyActionResult {
  if (
    key === 'ArrowLeft' ||
    key === 'ArrowRight' ||
    key === 'ArrowUp' ||
    key === 'ArrowDown'
  ) {
    const nextChoice: ConsentOption =
      state.selected === null
        ? key === 'ArrowRight' || key === 'ArrowDown'
          ? 'no'
          : 'yes'
        : state.selected === 'yes'
        ? 'no'
        : 'yes';

    return {
      handled: true,
      nextState: {
        highlighted: nextChoice,
        selected: nextChoice,
      },
      shouldConfirm: false,
    };
  }

  if (key === ' ' || key === 'Spacebar') {
    return {
      handled: true,
      nextState: {
        highlighted: state.highlighted,
        selected: state.highlighted,
      },
      shouldConfirm: false,
    };
  }

  if (key === 'Enter') {
    if (state.selected === 'yes' || state.selected === 'no') {
      return {
        handled: true,
        nextState: state,
        shouldConfirm: true,
      };
    }
    return {
      handled: true,
      nextState: state,
      shouldConfirm: false,
      error: 'Select YES or NO using Arrow keys or Space before pressing Enter.',
    };
  }

  return {
    handled: false,
    nextState: state,
    shouldConfirm: false,
  };
}

/**
 * Normalizes mobile number and performs immediate duplicate check against IndexedDB.
 */
export async function lookupQuickEntryMobile(
  mobileInput: string
): Promise<QuickEntryLookupResult> {
  const todayBusinessDate = getBusinessDateIST(new Date());
  const normalization = validateQuickEntryMobile(mobileInput);
  if (!normalization.isValid) {
    return {
      validMobile: false,
      normalization,
      existingCustomer: null,
      todayVisit: null,
      totalVisits: 0,
      todayBusinessDate,
      error: normalization.error || 'Enter a valid 10-digit Indian mobile number.',
    };
  }

  const { customer } = await findCustomerByMobile(normalization.normalizedMobile);
  if (!customer) {
    return {
      validMobile: true,
      normalization,
      existingCustomer: null,
      todayVisit: null,
      totalVisits: 0,
      todayBusinessDate,
    };
  }

  const visits = await getVisitsByMobile(customer.normalizedMobile);
  const todayVisit =
    visits.find((v) => resolveVisitBusinessDateForSameDayCheck(v) === todayBusinessDate) || null;
  return {
    validMobile: true,
    normalization,
    existingCustomer: customer,
    todayVisit,
    totalVisits: visits.length,
    todayBusinessDate,
  };
}

/**
 * Registers a customer from Quick Entry Mode using Customer IQ visit-log storage.
 * Enforces explicit consent ('yes' | 'no').
 */
export async function submitQuickEntryNewCustomer(params: {
  mobileInput: string;
  customerName: string;
  whatsappConsent: ConsentOption | null;
  registrationDate?: string;
}): Promise<CustomerRecord> {
  const result = await submitQuickEntryCustomerVisit(params);
  return result.customer;
}

/**
 * Registers a customer or repeat visit and returns the full visit outcome
 * ('created_customer' | 'added_visit' | 'already_registered_today').
 */
export async function submitQuickEntryCustomerVisit(params: {
  mobileInput: string;
  customerName: string;
  whatsappConsent: ConsentOption | null;
  registrationDate?: string;
}): Promise<RegisterCustomerWithVisitResult> {
  const norm = validateQuickEntryMobile(params.mobileInput);
  if (!norm.isValid) {
    throw new Error(norm.error || 'Enter a valid 10-digit Indian mobile number.');
  }

  const nameValidation = validateQuickEntryName(params.customerName);
  if (!nameValidation.valid) {
    throw new Error(nameValidation.error || 'Enter a valid customer name.');
  }

  if (params.whatsappConsent !== 'yes' && params.whatsappConsent !== 'no') {
    throw new Error('Explicit WhatsApp marketing consent (YES or NO) is required.');
  }

  return await registerCustomerVisit({
    name: nameValidation.cleanedName,
    mobile: norm.normalizedMobile,
    registrationDate: params.registrationDate,
    registrationSource: 'quick_entry_counter',
    whatsappConsent: params.whatsappConsent,
    consentSource: 'quick_entry_counter',
    whatsappChannelStatus: 'unknown',
    whatsappGroupStatus: 'unknown',
  });
}

/**
 * Logs a repeat visit for an existing customer without altering WhatsApp consent.
 * Same-day repeats return status 'already_registered_today' and message 'already registered today'.
 */
export async function submitQuickEntryRepeatVisit(params: {
  existingCustomer: CustomerRecord;
  customerName: string;
  registrationDate?: string;
}): Promise<RegisterCustomerWithVisitResult> {
  if (!params.existingCustomer?.id) {
    throw new Error('Existing customer record is required.');
  }

  const nameValidation = validateQuickEntryName(params.customerName);
  if (!nameValidation.valid) {
    throw new Error(nameValidation.error || 'Enter a valid customer name.');
  }

  return await registerCustomerVisit({
    name: nameValidation.cleanedName,
    mobile: params.existingCustomer.normalizedMobile,
    registrationDate: params.registrationDate,
    registrationSource: 'quick_entry_counter',
    whatsappConsent: params.existingCustomer.whatsappConsent,
    consentSource: params.existingCustomer.consentSource,
  });
}

/**
 * Records explicit YES / NO consent ONLY when an existing customer currently has UNKNOWN consent.
 * Never alters an already recorded YES or NO consent automatically or silently.
 */
export async function confirmUnknownConsentForExistingCustomer(
  existingCustomer: CustomerRecord,
  newConsent: ConsentOption
): Promise<CustomerRecord> {
  if (!existingCustomer?.id) {
    throw new Error('Existing customer record is required.');
  }
  if (!isCustomerConsentUnknown(existingCustomer.whatsappConsent)) {
    throw new Error(
      `Existing customer consent is already recorded as ${existingCustomer.whatsappConsent.toUpperCase()} and cannot be overwritten in Quick Entry.`
    );
  }
  if (newConsent !== 'yes' && newConsent !== 'no') {
    throw new Error('Select YES or NO to record WhatsApp marketing consent.');
  }

  return await updateCustomerAuthorized(
    existingCustomer.id,
    {
      whatsappConsent: newConsent,
      consentSource: 'quick_entry_counter',
    },
    {
      authorized: true,
      activityAction: 'consent_updated',
      reason: 'Recorded previously unknown WhatsApp consent via Quick Entry',
    }
  );
}
