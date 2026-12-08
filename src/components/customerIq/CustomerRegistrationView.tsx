import React, { useEffect, useRef, useState } from 'react';
import {
  UserPlus,
  Search,
  CheckCircle2,
  AlertCircle,
  Phone,
  RotateCcw,
  ShieldCheck,
  Unlock,
  Users,
} from 'lucide-react';
import {
  AnalyticsViewType,
  CustomerRecord,
  WhatsAppChannelStatus,
  WhatsAppConsentStatus,
  WhatsAppGroupStatus,
} from '../../types';
import {
  DuplicateCustomerError,
  findCustomerByMobile,
  normalizeCustomerMobile,
  registerCustomer,
} from '../../utils/customerStorage';
import {
  CustomerDetailModal,
  formatChannelLabel,
  formatDateTimeReadable,
  formatGroupLabel,
} from './CustomerDetailModal';

interface CustomerRegistrationViewProps {
  onNavigateView: (view: AnalyticsViewType) => void;
  onReloadCustomers: () => Promise<void>;
  isDarkMode?: boolean;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

type LookupPhase = 'idle' | 'invalid' | 'existing' | 'new_form' | 'registered_success';

export const CustomerRegistrationView: React.FC<CustomerRegistrationViewProps> = ({
  onNavigateView,
  onReloadCustomers,
  isDarkMode = false,
  showToast,
}) => {
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const [mobileInput, setMobileInput] = useState('');
  const [lookupPhase, setLookupPhase] = useState<LookupPhase>('idle');
  const [isChecking, setIsChecking] = useState(false);
  const [existingCustomer, setExistingCustomer] = useState<CustomerRecord | null>(null);
  const [createdCustomer, setCreatedCustomer] = useState<CustomerRecord | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Step 4 New Customer Form Fields
  const [customerName, setCustomerName] = useState('');
  const [whatsappConsent, setWhatsappConsent] = useState<WhatsAppConsentStatus | ''>('');
  const [consentDateInput, setConsentDateInput] = useState<string>(() =>
    new Date().toISOString().slice(0, 16)
  );
  const [registrationDateInput, setRegistrationDateInput] = useState<string>(() =>
    new Date().toISOString().slice(0, 16)
  );
  const [registrationSource, setRegistrationSource] = useState('billing_counter');
  const [whatsappChannelStatus, setWhatsappChannelStatus] =
    useState<WhatsAppChannelStatus>('unknown');
  const [whatsappGroupStatus, setWhatsappGroupStatus] =
    useState<WhatsAppGroupStatus>('unknown');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Detail/Edit Modal for Existing Customer
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editModalInitialEdit, setEditModalInitialEdit] = useState(false);

  const norm = normalizeCustomerMobile(mobileInput);

  // STEP 2: Immediately search local database when mobile reaches a valid 10-digit Indian mobile
  useEffect(() => {
    let active = true;
    const trimmed = mobileInput.trim();

    if (!trimmed) {
      setLookupPhase('idle');
      setExistingCustomer(null);
      setLookupError(null);
      return;
    }

    if (!norm.isValid) {
      setExistingCustomer(null);
      if (trimmed.replace(/\D/g, '').length >= 10) {
        setLookupPhase('invalid');
        setLookupError(norm.error || 'Enter a valid 10-digit Indian mobile number.');
      } else {
        setLookupPhase('idle');
        setLookupError(null);
      }
      return;
    }

    setIsChecking(true);
    setLookupError(null);
    findCustomerByMobile(mobileInput)
      .then(({ customer }) => {
        if (!active) return;
        if (customer) {
          setExistingCustomer(customer);
          setLookupPhase('existing');
        } else {
          setExistingCustomer(null);
          setLookupPhase('new_form');
          const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
          setRegistrationDateInput(nowLocal);
          setConsentDateInput(nowLocal);
        }
      })
      .catch((err) => {
        if (active) {
          setLookupError(err?.message || 'Error checking local customer database.');
        }
      })
      .finally(() => {
        if (active) setIsChecking(false);
      });

    return () => {
      active = false;
    };
  }, [mobileInput]);

  const handleManualLookup = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setLookupError(null);
    setSubmitError(null);
    if (!norm.isValid) {
      setLookupPhase('invalid');
      setLookupError(norm.error || 'Enter a valid 10-digit Indian mobile number.');
      return;
    }
    setIsChecking(true);
    try {
      const { customer } = await findCustomerByMobile(mobileInput);
      if (customer) {
        setExistingCustomer(customer);
        setLookupPhase('existing');
      } else {
        setExistingCustomer(null);
        setLookupPhase('new_form');
        setTimeout(() => nameInputRef.current?.focus(), 50);
      }
    } finally {
      setIsChecking(false);
    }
  };

  const resetForNextCustomer = () => {
    setMobileInput('');
    setExistingCustomer(null);
    setCreatedCustomer(null);
    setCustomerName('');
    setWhatsappConsent('');
    setRegistrationSource('billing_counter');
    setWhatsappChannelStatus('unknown');
    setWhatsappGroupStatus('unknown');
    setNotes('');
    setLookupError(null);
    setSubmitError(null);
    setLookupPhase('idle');
    setTimeout(() => mobileInputRef.current?.focus(), 50);
  };

  const handleSaveNewCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!norm.isValid) {
      setSubmitError(norm.error || 'Valid mobile number is required.');
      return;
    }
    if (!customerName.trim()) {
      setSubmitError('Customer name is required.');
      return;
    }
    if (whatsappConsent !== 'yes' && whatsappConsent !== 'no') {
      setSubmitError('Please record whether customer granted WhatsApp promotional consent (Yes or No).');
      return;
    }

    setIsSubmitting(true);
    try {
      const regIso = registrationDateInput
        ? new Date(registrationDateInput).toISOString()
        : new Date().toISOString();
      const consentIso =
        whatsappConsent === 'yes' && consentDateInput
          ? new Date(consentDateInput).toISOString()
          : null;

      const created = await registerCustomer({
        name: customerName.trim(),
        mobile: mobileInput,
        registrationDate: regIso,
        registrationSource,
        whatsappConsent,
        consentDate: consentIso,
        consentSource: registrationSource,
        whatsappChannelStatus,
        whatsappGroupStatus,
        notes,
      });

      setCreatedCustomer(created);
      setLookupPhase('registered_success');
      await onReloadCustomers();
      showToast?.(`Customer registered: ${created.name} (${created.displayMobile})`, 'success');
    } catch (err: any) {
      if (err instanceof DuplicateCustomerError) {
        setExistingCustomer(err.existingCustomer);
        setLookupPhase('existing');
        setSubmitError(err.message);
        showToast?.(err.message, 'error');
      } else {
        setSubmitError(err?.message || 'Failed to register customer.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-4 animate-fade-in">
      {/* Header Bar */}
      <div
        className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div>
          <h1 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <UserPlus className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
            <span>Customer Registration</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            One normalized mobile number = one unique customer record. Instant duplicate check before entry.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateView('customer_list')}
          className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Users className="w-3.5 h-3.5" />
          <span>All Customers</span>
        </button>
      </div>

      {/* STEP 1 & 2: Mobile Number Lookup */}
      <form
        onSubmit={handleManualLookup}
        className={`p-4 sm:p-5 rounded-xl border space-y-3 ${
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="customer-mobile-lookup"
            className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white"
          >
            Step 1: Enter Customer Mobile Number
          </label>
          {mobileInput.trim() && (
            <button
              type="button"
              onClick={resetForNextCustomer}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="customer-mobile-lookup"
              ref={mobileInputRef}
              type="tel"
              inputMode="tel"
              autoFocus
              value={mobileInput}
              onChange={(e) => {
                setMobileInput(e.target.value);
                setCreatedCustomer(null);
                setSubmitError(null);
              }}
              placeholder="10-digit mobile (accepts +91, 0, spaces)"
              className={`w-full pl-9 pr-3 py-2.5 rounded-lg border text-base font-mono tabular-nums min-h-[48px] ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                  : 'bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400'
              }`}
            />
          </div>

          <button
            type="submit"
            disabled={isChecking}
            className="min-h-[48px] px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Search className="w-4 h-4" />
            <span>{isChecking ? 'Checking...' : 'Check Mobile'}</span>
          </button>
        </div>

        {/* Normalization feedback */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {norm.isValid ? (
            <span className="text-emerald-600 dark:text-emerald-400 font-mono tabular-nums font-medium">
              Normalized: {norm.displayMobile} ({norm.normalizedMobile})
            </span>
          ) : lookupError ? (
            <span className="text-rose-600 dark:text-rose-400 font-medium">{lookupError}</span>
          ) : (
            <span className="text-slate-500 dark:text-slate-400">
              Spaces, +91, and leading 0 are automatically normalized to a single unique 10-digit key.
            </span>
          )}
        </div>
      </form>

      {/* STEP 3: EXISTING CUSTOMER FOUND (DUPLICATE PREVENTED) */}
      {lookupPhase === 'existing' && existingCustomer && (
        <div
          className={`p-4 sm:p-5 rounded-xl border space-y-4 ${
            isDarkMode
              ? 'bg-slate-900 border-amber-800/80'
              : 'bg-white border-amber-300'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Existing Customer Found — Duplicate Blocked
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                  This mobile number is already registered. Existing details are preserved and no duplicate record was created.
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-amber-700 dark:text-amber-300 font-mono shrink-0">
              Existing Customer
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Customer Name</span>
              <strong className="text-sm text-slate-900 dark:text-white">{existingCustomer.name}</strong>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Normalized Mobile</span>
              <strong className="text-sm font-mono tabular-nums text-slate-900 dark:text-white">
                {existingCustomer.displayMobile}
              </strong>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Customer ID</span>
              <span className="font-mono text-slate-800 dark:text-slate-200">{existingCustomer.id}</span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Original Registration Date</span>
              <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {formatDateTimeReadable(existingCustomer.registrationDate)}
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">WhatsApp Marketing Consent</span>
              <strong
                className={
                  existingCustomer.whatsappConsent === 'yes'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : existingCustomer.whatsappConsent === 'no'
                    ? 'text-slate-700 dark:text-slate-300'
                    : 'text-amber-600 dark:text-amber-400'
                }
              >
                {existingCustomer.whatsappConsent === 'yes'
                  ? 'Yes (Given)'
                  : existingCustomer.whatsappConsent === 'no'
                  ? 'No'
                  : 'Unknown'}
              </strong>
              {existingCustomer.consentDate && (
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block font-mono">
                  {formatDateTimeReadable(existingCustomer.consentDate)}
                </span>
              )}
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Channel & Group (Manual)</span>
              <span className="text-slate-800 dark:text-slate-200">
                Channel: {formatChannelLabel(existingCustomer.whatsappChannelStatus)} · Group:{' '}
                {formatGroupLabel(existingCustomer.whatsappGroupStatus)}
              </span>
            </div>
          </div>

          {existingCustomer.notes && (
            <div className="text-xs text-slate-600 dark:text-slate-300 border-t border-slate-200 dark:border-slate-800 pt-2.5">
              <span className="text-slate-500 dark:text-slate-400">Notes: </span>
              {existingCustomer.notes}
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={resetForNextCustomer}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Next Customer
            </button>
            <button
              type="button"
              onClick={() => {
                setEditModalInitialEdit(true);
                setEditModalOpen(true);
              }}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>Authorize Edit Details</span>
            </button>
          </div>
        </div>
      )}

      {/* STEP 4: NEW CUSTOMER REGISTRATION FORM */}
      {lookupPhase === 'new_form' && norm.isValid && (
        <form
          onSubmit={handleSaveNewCustomer}
          className={`p-4 sm:p-5 rounded-xl border space-y-4 ${
            isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
          }`}
        >
          <div className="pb-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Step 2: New Customer Registration
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                No existing customer with {norm.displayMobile}. Complete registration details below.
              </p>
            </div>
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
              New Number
            </span>
          </div>

          {submitError && (
            <div className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label
                htmlFor="new-customer-name"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Customer Name *
              </label>
              <input
                id="new-customer-name"
                ref={nameInputRef}
                type="text"
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Enter full customer name"
                className={`w-full px-3 py-2.5 rounded-lg border text-sm min-h-[44px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                    : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400'
                }`}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Normalized Mobile *
              </label>
              <input
                type="text"
                readOnly
                value={norm.displayMobile}
                className={`w-full px-3 py-2.5 rounded-lg border text-sm font-mono tabular-nums min-h-[44px] opacity-80 ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-800 text-slate-200'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              />
            </div>

            <div>
              <label
                htmlFor="reg-source"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Registration Source
              </label>
              <select
                id="reg-source"
                value={registrationSource}
                onChange={(e) => setRegistrationSource(e.target.value)}
                className={`w-full px-3 py-2.5 rounded-lg border text-sm min-h-[44px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              >
                <option value="billing_counter">Billing Counter</option>
                <option value="qr_poster">Store QR Poster</option>
                <option value="whatsapp_desk">WhatsApp Help Desk</option>
                <option value="manual_entry">Manual Entry</option>
              </select>
            </div>
          </div>

          {/* Explicit WhatsApp Promotional Consent Prompt */}
          <div
            className={`p-3.5 rounded-xl border space-y-2.5 ${
              isDarkMode ? 'bg-slate-950/60 border-slate-800' : 'bg-slate-50 border-slate-200'
            }`}
          >
            <p className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white">
              WhatsApp Promotional Updates Permission *
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Ask customer explicitly: "Would you like to receive Bansal Super Market offers and promotional updates on WhatsApp?"
            </p>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setWhatsappConsent('yes')}
                className={`min-h-[46px] px-3 py-2 rounded-lg border text-xs sm:text-sm font-semibold cursor-pointer transition-colors ${
                  whatsappConsent === 'yes'
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : isDarkMode
                    ? 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                    : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
                }`}
              >
                Yes — Consent Given
              </button>
              <button
                type="button"
                onClick={() => setWhatsappConsent('no')}
                className={`min-h-[46px] px-3 py-2 rounded-lg border text-xs sm:text-sm font-semibold cursor-pointer transition-colors ${
                  whatsappConsent === 'no'
                    ? 'bg-slate-700 border-slate-700 text-white dark:bg-slate-600 dark:border-slate-500'
                    : isDarkMode
                    ? 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800'
                    : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-100'
                }`}
              >
                No — Do Not Message
              </button>
            </div>
          </div>

          {/* Dates & Manual Community Statuses */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="reg-date-input"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Registration Date & Time
              </label>
              <input
                id="reg-date-input"
                type="datetime-local"
                value={registrationDateInput}
                onChange={(e) => setRegistrationDateInput(e.target.value)}
                className={`w-full px-3 py-2 rounded-lg border text-xs font-mono min-h-[42px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              />
            </div>

            <div>
              <label
                htmlFor="consent-date-input"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                Consent Date & Time
              </label>
              <input
                id="consent-date-input"
                type="datetime-local"
                disabled={whatsappConsent !== 'yes'}
                value={consentDateInput}
                onChange={(e) => setConsentDateInput(e.target.value)}
                className={`w-full px-3 py-2 rounded-lg border text-xs font-mono min-h-[42px] disabled:opacity-50 ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              />
            </div>

            <div>
              <label
                htmlFor="channel-status-select"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                WhatsApp Channel Status (Manual)
              </label>
              <select
                id="channel-status-select"
                value={whatsappChannelStatus}
                onChange={(e) =>
                  setWhatsappChannelStatus(e.target.value as WhatsAppChannelStatus)
                }
                className={`w-full px-3 py-2 rounded-lg border text-xs min-h-[42px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              >
                <option value="unknown">Unknown (Not verified)</option>
                <option value="following">Following</option>
                <option value="not_following">Not Following</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="group-status-select"
                className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
              >
                WhatsApp Group Status (Manual)
              </label>
              <select
                id="group-status-select"
                value={whatsappGroupStatus}
                onChange={(e) =>
                  setWhatsappGroupStatus(e.target.value as WhatsAppGroupStatus)
                }
                className={`w-full px-3 py-2 rounded-lg border text-xs min-h-[42px] ${
                  isDarkMode
                    ? 'bg-slate-950 border-slate-700 text-white'
                    : 'bg-white border-slate-300 text-slate-900'
                }`}
              >
                <option value="unknown">Unknown (Not verified)</option>
                <option value="joined">Joined</option>
                <option value="not_joined">Not Joined</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="customer-notes"
              className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1"
            >
              Customer Notes (Optional)
            </label>
            <textarea
              id="customer-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes..."
              className={`w-full px-3 py-2 rounded-lg border text-xs ${
                isDarkMode
                  ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                  : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400'
              }`}
            />
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={resetForNextCustomer}
              className="min-h-[46px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Reset
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !customerName.trim() || !whatsappConsent}
              className="min-h-[46px] px-6 py-2.5 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold cursor-pointer flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{isSubmitting ? 'Saving...' : 'Save Customer Record'}</span>
            </button>
          </div>
        </form>
      )}

      {/* STEP 4 SUCCESS STATE */}
      {lookupPhase === 'registered_success' && createdCustomer && (
        <div
          className={`p-5 rounded-xl border space-y-4 ${
            isDarkMode
              ? 'bg-slate-900 border-emerald-800'
              : 'bg-white border-emerald-300'
          }`}
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Customer Registered Successfully
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Saved permanently offline in IndexedDB with unique mobile protection.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs border-t border-slate-200 dark:border-slate-800 pt-3">
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Customer Name</span>
              <strong className="text-sm text-slate-900 dark:text-white">{createdCustomer.name}</strong>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Normalized Mobile</span>
              <strong className="text-sm font-mono tabular-nums text-slate-900 dark:text-white">
                {createdCustomer.displayMobile}
              </strong>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Customer ID</span>
              <span className="font-mono text-slate-800 dark:text-slate-200">{createdCustomer.id}</span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">WhatsApp Consent</span>
              <strong
                className={
                  createdCustomer.whatsappConsent === 'yes'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-600 dark:text-slate-400'
                }
              >
                {createdCustomer.whatsappConsent === 'yes' ? 'Yes — Consented' : 'No'}
              </strong>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => onNavigateView('customer_list')}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              View All Customers
            </button>
            <button
              type="button"
              onClick={resetForNextCustomer}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs sm:text-sm font-semibold cursor-pointer"
            >
              Register Next Customer
            </button>
          </div>
        </div>
      )}

      {/* Detail/Edit Modal for Existing Customer */}
      <CustomerDetailModal
        customer={existingCustomer}
        isOpen={editModalOpen}
        initialEditMode={editModalInitialEdit}
        isDarkMode={isDarkMode}
        onClose={() => setEditModalOpen(false)}
        onCustomerUpdated={async (updated) => {
          setExistingCustomer(updated);
          await onReloadCustomers();
        }}
        onCustomerDeleted={async () => {
          setEditModalOpen(false);
          resetForNextCustomer();
          await onReloadCustomers();
        }}
        showToast={showToast}
      />
    </div>
  );
};
