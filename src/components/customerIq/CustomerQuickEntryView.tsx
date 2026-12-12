import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Zap,
  Phone,
  User,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  RotateCcw,
  Unlock,
  Check,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  CustomerRecord,
  CustomerVisitRecord,
  WhatsAppChannelStatus,
  WhatsAppGroupStatus,
} from '../../types';
import { registerCustomerVisit } from '../../utils/customerStorage';
import {
  ConsentControlState,
  ConsentOption,
  QuickEntryStep,
  confirmUnknownConsentForExistingCustomer,
  formatConsentDisplayLabel,
  isCustomerConsentUnknown,
  lookupQuickEntryMobile,
  resolveConsentControlKeyAction,
  submitQuickEntryCustomerVisit,
  submitQuickEntryRepeatVisit,
  validateQuickEntryMobile,
  validateQuickEntryName,
} from '../../utils/customerQuickEntry';
import { formatEntryTimeIST } from '../../utils/customerImportExport';
import {
  CustomerDetailModal,
  formatChannelLabel,
  formatDateTimeReadable,
  formatGroupLabel,
} from './CustomerDetailModal';

interface CustomerQuickEntryViewProps {
  customers: CustomerRecord[];
  onReloadCustomers: () => Promise<void>;
  isDarkMode?: boolean;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

export const CustomerQuickEntryView: React.FC<CustomerQuickEntryViewProps> = ({
  customers,
  onReloadCustomers,
  isDarkMode = false,
  showToast,
}) => {
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const consentGroupRef = useRef<HTMLDivElement | null>(null);
  const existingConsentGroupRef = useRef<HTMLDivElement | null>(null);
  const repeatNameInputRef = useRef<HTMLInputElement | null>(null);
  const nextCustomerBtnRef = useRef<HTMLButtonElement | null>(null);
  const submitLockRef = useRef(false);

  const [step, setStep] = useState<QuickEntryStep>('mobile');
  const [mobileInput, setMobileInput] = useState('');
  const [validatedMobileDisplay, setValidatedMobileDisplay] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [consentState, setConsentState] = useState<ConsentControlState>({
    highlighted: 'yes',
    selected: null,
  });

  // Optional fields moved from the removed full registration screen (collapsed by default)
  const [showOptionalDetails, setShowOptionalDetails] = useState(false);
  const [registrationSource, setRegistrationSource] = useState('billing_counter');
  const [registrationDateInput, setRegistrationDateInput] = useState('');
  const [consentDateInput, setConsentDateInput] = useState('');
  const [whatsappChannelStatus, setWhatsappChannelStatus] =
    useState<WhatsAppChannelStatus>('unknown');
  const [whatsappGroupStatus, setWhatsappGroupStatus] =
    useState<WhatsAppGroupStatus>('unknown');
  const [notes, setNotes] = useState('');

  const [existingCustomer, setExistingCustomer] = useState<CustomerRecord | null>(null);
  const [existingTodayVisit, setExistingTodayVisit] = useState<CustomerVisitRecord | null>(null);
  const [existingVisitCount, setExistingVisitCount] = useState(0);
  const [repeatVisitName, setRepeatVisitName] = useState('');
  const [existingConsentState, setExistingConsentState] = useState<ConsentControlState>({
    highlighted: 'yes',
    selected: null,
  });

  const [isBusy, setIsBusy] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [flashNotice, setFlashNotice] = useState<{
    message: string;
    tone: 'success' | 'info';
  } | null>(null);

  const [recentUpdatedIds, setRecentUpdatedIds] = useState<Record<string, 'Saved' | 'Consent Updated'>>({});

  // Detail modal when user clicks EDIT DETAILS or inspects a recent row
  const [detailModalCustomer, setDetailModalCustomer] = useState<CustomerRecord | null>(null);
  const [detailModalOpenEdit, setDetailModalOpenEdit] = useState(false);

  const liveMobileNorm = useMemo(
    () => validateQuickEntryMobile(mobileInput),
    [mobileInput]
  );

  const recentRegistrations = useMemo(() => {
    return [...customers]
      .sort(
        (a, b) =>
          new Date(b.registrationDate || b.createdAt).getTime() -
          new Date(a.registrationDate || a.createdAt).getTime()
      )
      .slice(0, 8);
  }, [customers]);

  const focusMobileInput = () => {
    requestAnimationFrame(() => {
      mobileInputRef.current?.focus();
    });
  };

  // Auto-focus mobile input when Quick Entry opens
  useEffect(() => {
    focusMobileInput();
  }, []);

  // Auto-focus the right control on step transitions
  useEffect(() => {
    if (step === 'mobile') {
      focusMobileInput();
    } else if (step === 'name') {
      requestAnimationFrame(() => nameInputRef.current?.focus());
    } else if (step === 'consent') {
      requestAnimationFrame(() => consentGroupRef.current?.focus());
    } else if (step === 'existing' && existingCustomer) {
      if (!existingTodayVisit) {
        requestAnimationFrame(() => repeatNameInputRef.current?.focus());
      } else if (isCustomerConsentUnknown(existingCustomer.whatsappConsent)) {
        requestAnimationFrame(() => existingConsentGroupRef.current?.focus());
      } else {
        requestAnimationFrame(() => nextCustomerBtnRef.current?.focus());
      }
    }
  }, [step, existingCustomer, existingTodayVisit]);

  // Brief confirmation auto-clear
  useEffect(() => {
    if (!flashNotice) return;
    const t = setTimeout(() => setFlashNotice(null), 4500);
    return () => clearTimeout(t);
  }, [flashNotice]);

  const resetQuickEntry = (notice?: { message: string; tone: 'success' | 'info' }) => {
    submitLockRef.current = false;
    setStep('mobile');
    setMobileInput('');
    setValidatedMobileDisplay('');
    setCustomerName('');
    setConsentState({ highlighted: 'yes', selected: null });
    setShowOptionalDetails(false);
    setRegistrationSource('billing_counter');
    setRegistrationDateInput('');
    setConsentDateInput('');
    setWhatsappChannelStatus('unknown');
    setWhatsappGroupStatus('unknown');
    setNotes('');
    setExistingCustomer(null);
    setExistingTodayVisit(null);
    setExistingVisitCount(0);
    setRepeatVisitName('');
    setExistingConsentState({ highlighted: 'yes', selected: null });
    setStepError(null);
    setIsBusy(false);
    if (notice) {
      setFlashNotice(notice);
    }
    focusMobileInput();
  };

  // STEP 1 + 2: Mobile Validation & Duplicate Check
  const handleMobileSubmit = async () => {
    if (submitLockRef.current || isBusy) return;
    setStepError(null);

    const check = validateQuickEntryMobile(mobileInput);
    if (!check.isValid) {
      setStepError(check.error || 'Enter a valid 10-digit Indian mobile number.');
      focusMobileInput();
      return;
    }

    submitLockRef.current = true;
    setIsBusy(true);
    try {
      const lookup = await lookupQuickEntryMobile(mobileInput);
      if (!lookup.validMobile) {
        setStepError(lookup.error || 'Enter a valid 10-digit Indian mobile number.');
        focusMobileInput();
        return;
      }

      if (lookup.existingCustomer) {
        setExistingCustomer(lookup.existingCustomer);
        setExistingTodayVisit(lookup.todayVisit);
        setExistingVisitCount(lookup.totalVisits);
        setRepeatVisitName(lookup.existingCustomer.name);
        setExistingConsentState({ highlighted: 'yes', selected: null });
        setStep('existing');
      } else {
        setValidatedMobileDisplay(lookup.normalization.displayMobile);
        setCustomerName('');
        setConsentState({ highlighted: 'yes', selected: null });
        setStep('name');
      }
    } catch (err: any) {
      setStepError(err?.message || 'Unable to verify mobile number.');
      focusMobileInput();
    } finally {
      submitLockRef.current = false;
      setIsBusy(false);
    }
  };

  // STEP 3: Name Validation
  const handleNameSubmit = () => {
    if (submitLockRef.current || isBusy) return;
    setStepError(null);

    const check = validateQuickEntryName(customerName);
    if (!check.valid) {
      setStepError(check.error || 'Enter a valid customer name.');
      requestAnimationFrame(() => nameInputRef.current?.focus());
      return;
    }

    setCustomerName(check.cleanedName);
    setConsentState({ highlighted: 'yes', selected: null });
    setStep('consent');
  };

  // STEP 4 & 5: Save New Customer & Reset Immediately
  const handleSaveNewCustomer = async (explicitConsent?: ConsentOption | null) => {
    if (submitLockRef.current || isBusy) return;
    setStepError(null);

    const chosenConsent = explicitConsent ?? consentState.selected;
    if (chosenConsent !== 'yes' && chosenConsent !== 'no') {
      setStepError('Select YES or NO using Arrow keys or Space before pressing Enter.');
      consentGroupRef.current?.focus();
      return;
    }

    submitLockRef.current = true;
    setIsBusy(true);
    try {
      const hasOptionalDetails =
        registrationSource !== 'billing_counter' ||
        Boolean(registrationDateInput) ||
        (chosenConsent === 'yes' && Boolean(consentDateInput)) ||
        whatsappChannelStatus !== 'unknown' ||
        whatsappGroupStatus !== 'unknown' ||
        Boolean(notes.trim());

      const result = hasOptionalDetails
        ? await registerCustomerVisit({
            name: customerName.trim(),
            mobile: mobileInput,
            registrationDate: registrationDateInput
              ? new Date(registrationDateInput).toISOString()
              : undefined,
            registrationSource,
            whatsappConsent: chosenConsent,
            consentDate:
              chosenConsent === 'yes' && consentDateInput
                ? new Date(consentDateInput).toISOString()
                : null,
            consentSource: registrationSource,
            whatsappChannelStatus,
            whatsappGroupStatus,
            notes: notes.trim() || undefined,
          })
        : await submitQuickEntryCustomerVisit({
            mobileInput,
            customerName,
            whatsappConsent: chosenConsent,
          });

      if (result.status === 'already_registered_today') {
        setExistingCustomer(result.customer);
        setExistingTodayVisit(result.visit);
        setRepeatVisitName(result.customer.name);
        setExistingConsentState({ highlighted: 'yes', selected: null });
        setStep('existing');
        setStepError(result.message);
        showToast?.(`${result.customer.name}: ${result.message}`, 'info');
        submitLockRef.current = false;
        setIsBusy(false);
        return;
      }

      const created = result.customer;
      setRecentUpdatedIds((prev) => ({ ...prev, [created.id]: 'Saved' }));
      await onReloadCustomers();
      const label = result.status === 'added_visit' ? 'Visit saved' : 'Saved';
      showToast?.(
        `${label}: ${result.visit.name} (${created.displayMobile}) · Consent: ${chosenConsent.toUpperCase()}`,
        'success'
      );
      resetQuickEntry({
        message: `${label} ${result.visit.name} (${created.displayMobile}) · Consent: ${chosenConsent.toUpperCase()} · Ready for next customer`,
        tone: 'success',
      });
    } catch (err: any) {
      setStepError(err?.message || 'Failed to save customer.');
      submitLockRef.current = false;
      setIsBusy(false);
    }
  };

  // Returning customer on a new business date -> log a new visit row
  const handleRecordRepeatVisit = async () => {
    if (!existingCustomer || submitLockRef.current || isBusy) return;
    setStepError(null);

    const nameCheck = validateQuickEntryName(repeatVisitName);
    if (!nameCheck.valid) {
      setStepError(nameCheck.error || 'Enter a valid customer name.');
      requestAnimationFrame(() => repeatNameInputRef.current?.focus());
      return;
    }

    submitLockRef.current = true;
    setIsBusy(true);
    try {
      const result = await submitQuickEntryRepeatVisit({
        existingCustomer,
        customerName: nameCheck.cleanedName,
      });

      if (result.status === 'already_registered_today') {
        setExistingCustomer(result.customer);
        setExistingTodayVisit(result.visit);
        setStepError(result.message);
        showToast?.(`${result.visit.name}: ${result.message}`, 'info');
        submitLockRef.current = false;
        setIsBusy(false);
        return;
      }

      setRecentUpdatedIds((prev) => ({ ...prev, [result.customer.id]: 'Saved' }));
      await onReloadCustomers();
      const nextCount = existingVisitCount + 1;
      showToast?.(
        `Visit #${nextCount} recorded: ${result.visit.name} (${result.customer.displayMobile})`,
        'success'
      );
      resetQuickEntry({
        message: `Visit #${nextCount} recorded for ${result.visit.name} (${result.customer.displayMobile}) · Ready for next customer`,
        tone: 'success',
      });
    } catch (err: any) {
      setStepError(err?.message || 'Failed to record repeat visit.');
      submitLockRef.current = false;
      setIsBusy(false);
    }
  };

  // Existing customer with UNKNOWN consent -> save explicit consent only
  const handleSaveUnknownExistingConsent = async (
    explicitConsent?: ConsentOption | null
  ) => {
    if (!existingCustomer || submitLockRef.current || isBusy) return;
    setStepError(null);

    const chosen = explicitConsent ?? existingConsentState.selected;
    if (chosen !== 'yes' && chosen !== 'no') {
      setStepError('Select YES or NO before confirming.');
      existingConsentGroupRef.current?.focus();
      return;
    }

    submitLockRef.current = true;
    setIsBusy(true);
    try {
      const updated = await confirmUnknownConsentForExistingCustomer(
        existingCustomer,
        chosen
      );
      setRecentUpdatedIds((prev) => ({
        ...prev,
        [updated.id]: 'Consent Updated',
      }));
      await onReloadCustomers();
      showToast?.(
        `Consent recorded (${chosen.toUpperCase()}) for ${updated.name}.`,
        'success'
      );
      resetQuickEntry({
        message: `Updated ${updated.name} (${updated.displayMobile}) · Consent: ${chosen.toUpperCase()} · Ready for next customer`,
        tone: 'success',
      });
    } catch (err: any) {
      setStepError(err?.message || 'Unable to save WhatsApp consent.');
      submitLockRef.current = false;
      setIsBusy(false);
    }
  };

  // Scoped keyboard handlers (NO window/global listeners)
  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (detailModalCustomer) return;
    if (e.key === 'Escape') {
      const hasState =
        step !== 'mobile' || mobileInput.trim() !== '' || customerName.trim() !== '' || stepError !== null;
      if (hasState) {
        e.preventDefault();
        e.stopPropagation();
        resetQuickEntry({
          message: 'Entry cancelled — ready for next customer',
          tone: 'info',
        });
      }
    }
  };

  const handleConsentGroupKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    ) {
      return;
    }

    const res = resolveConsentControlKeyAction(e.key, consentState);
    if (!res.handled) return;

    e.preventDefault();
    e.stopPropagation();
    setConsentState(res.nextState);
    if (res.error) {
      setStepError(res.error);
      return;
    }
    setStepError(null);
    if (res.shouldConfirm) {
      void handleSaveNewCustomer(res.nextState.selected);
    }
  };

  const handleExistingConsentGroupKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement
    ) {
      return;
    }

    const res = resolveConsentControlKeyAction(e.key, existingConsentState);
    if (!res.handled) return;

    e.preventDefault();
    e.stopPropagation();
    setExistingConsentState(res.nextState);
    if (res.error) {
      setStepError(res.error);
      return;
    }
    setStepError(null);
    if (res.shouldConfirm) {
      void handleSaveUnknownExistingConsent(res.nextState.selected);
    }
  };

  const renderConsentSelector = (
    groupRef: React.RefObject<HTMLDivElement | null>,
    state: ConsentControlState,
    setState: React.Dispatch<React.SetStateAction<ConsentControlState>>,
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void,
    promptLabel: string
  ) => (
    <div
      ref={groupRef}
      tabIndex={0}
      role="radiogroup"
      aria-label={promptLabel}
      onKeyDown={onKeyDown}
      className={`p-4 rounded-xl border outline-none focus:ring-2 focus:ring-violet-500 space-y-3 ${
        isDarkMode ? 'bg-[#131927] border-[#334155]' : 'bg-[#F1F3F5]/80 border-[#E2E8F0]'
      }`}
    >
      <div className="space-y-1">
        <p className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
          {promptLabel}
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Arrow Left/Right: switch · Space: select highlighted · Enter: confirm & save
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {(['yes', 'no'] as ConsentOption[]).map((opt) => {
          const isSelected = state.selected === opt;
          const isHighlighted = state.highlighted === opt;
          const isYes = opt === 'yes';

          let cardClass = isDarkMode
            ? 'bg-slate-900 border-slate-700 text-slate-200 hover:border-slate-500'
            : 'bg-white border-slate-300 text-slate-800 hover:border-slate-400';

          if (isSelected && isYes) {
            cardClass =
              'bg-emerald-600 border-emerald-700 text-white';
          } else if (isSelected && !isYes) {
            cardClass =
              'bg-slate-800 dark:bg-slate-700 border-slate-900 dark:border-slate-400 text-white';
          } else if (isHighlighted) {
            cardClass = isDarkMode
              ? 'bg-slate-900 border-violet-500 ring-2 ring-violet-500/40 text-white'
              : 'bg-white border-violet-600 ring-2 ring-violet-500/30 text-slate-900';
          }

          return (
            <button
              key={opt}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={-1}
              onClick={() => {
                setStepError(null);
                setState({ highlighted: opt, selected: opt });
                groupRef.current?.focus();
              }}
              className={`min-h-[58px] px-4 py-3 rounded-xl border-2 font-bold text-sm sm:text-base flex items-center justify-between gap-2 cursor-pointer transition-colors ${cardClass}`}
            >
              <span>{isYes ? 'YES' : 'NO'}</span>
              <span className="text-[11px] font-semibold opacity-90 flex items-center gap-1">
                {isSelected ? (
                  <>
                    <Check className="w-4 h-4 shrink-0" />
                    <span>Selected</span>
                  </>
                ) : isHighlighted ? (
                  <span>Space to select</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div
      onKeyDown={handleContainerKeyDown}
      className="max-w-4xl mx-auto space-y-4 animate-fade-in"
    >
      {/* Header */}
      <div
        className={`p-3.5 sm:p-4 rounded-xl border ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <Zap className="w-5 h-5 text-violet-600 dark:text-violet-400 shrink-0" />
            <h1 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight">
              Connect IQ Quick Entry
            </h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Mobile → Enter → Name → Enter → Yes/No → Enter · Total Registered: {customers.length.toLocaleString('en-IN')}
          </p>
        </div>
      </div>

      {/* Flash Confirmation Banner (Non-blocking, auto-focus stays on Mobile Input) */}
      {flashNotice && (
        <div
          role="status"
          aria-live="polite"
          className={`px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            flashNotice.tone === 'success'
              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
              : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="truncate">{flashNotice.message}</span>
          </span>
          <button
            type="button"
            onClick={() => setFlashNotice(null)}
            className="text-[11px] underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Counter Quick Entry Card */}
      <div
        className={`p-4 sm:p-6 rounded-xl border space-y-4 ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        {/* Step Error Banner */}
        {stepError && (
          <div
            role="alert"
            className="p-3 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-200 text-xs font-semibold flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{stepError}</span>
          </div>
        )}

        {/* STEP 1: MOBILE NUMBER */}
        {step === 'mobile' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="quick-entry-mobile"
                className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2"
              >
                <Phone className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                <span>Step 1 · Enter Customer Mobile Number</span>
              </label>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                Press Enter
              </span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="quick-entry-mobile"
                ref={mobileInputRef}
                type="tel"
                inputMode="tel"
                autoFocus
                autoComplete="off"
                value={mobileInput}
                onChange={(e) => {
                  setMobileInput(e.target.value);
                  if (stepError) setStepError(null);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleMobileSubmit();
                  }
                }}
                placeholder="Enter 10-digit mobile number (e.g. 9876543210)"
                className={`flex-1 px-4 py-3 rounded-xl border text-lg sm:text-xl font-mono tabular-nums min-h-[54px] focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                  isDarkMode
                    ? 'bg-[#131927] border-[#334155] text-[#F8FAFC] placeholder-[#94A3B8]'
                    : 'bg-white border-[#E2E8F0] text-[#171D2A] placeholder-[#64748B]'
                }`}
              />

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleMobileSubmit()}
                className="min-h-[54px] px-5 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 active:bg-violet-800 text-white text-sm font-bold flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                <span>{isBusy ? 'Checking...' : 'Check Mobile'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              {liveMobileNorm.isValid ? (
                <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">
                  Valid: {liveMobileNorm.displayMobile}
                </span>
              ) : (
                <span>Supports 10 digits, +91, or leading 0 · Instant duplicate check</span>
              )}
              {mobileInput.trim() && (
                <button
                  type="button"
                  onClick={() => resetQuickEntry()}
                  className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline cursor-pointer"
                >
                  Clear (Esc)
                </button>
              )}
            </div>
          </div>
        )}

        {/* STEP 3: NEW CUSTOMER NAME */}
        {step === 'name' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                  New Customer
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                  {validatedMobileDisplay}
                </span>
              </div>
              <button
                type="button"
                onClick={() => resetQuickEntry()}
                className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Cancel / Change Mobile (Esc)</span>
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="quick-entry-name"
                  className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2"
                >
                  <User className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                  <span>Step 2 · Enter Customer Name</span>
                </label>
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  Press Enter
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  id="quick-entry-name"
                  ref={nameInputRef}
                  type="text"
                  autoFocus
                  autoComplete="off"
                  value={customerName}
                  onChange={(e) => {
                    setCustomerName(e.target.value);
                    if (stepError) setStepError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleNameSubmit();
                    }
                  }}
                  placeholder="Enter full customer name (e.g. Ramesh Patel)"
                  className={`flex-1 px-4 py-3 rounded-xl border text-base sm:text-lg min-h-[52px] focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                    isDarkMode
                      ? 'bg-[#131927] border-[#334155] text-[#F8FAFC] placeholder-[#94A3B8]'
                      : 'bg-white border-[#E2E8F0] text-[#171D2A] placeholder-[#64748B]'
                  }`}
                />

                <button
                  type="button"
                  onClick={handleNameSubmit}
                  className="min-h-[52px] px-5 py-3 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <span>Continue</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* STEP 4: NEW CUSTOMER EXPLICIT WHATSAPP CONSENT */}
        {step === 'consent' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-900 dark:text-white text-sm">
                  {customerName}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {validatedMobileDisplay}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStepError(null);
                  setStep('name');
                }}
                className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline cursor-pointer"
              >
                Edit Name
              </button>
            </div>

            {renderConsentSelector(
              consentGroupRef,
              consentState,
              setConsentState,
              handleConsentGroupKeyDown,
              'Would the customer like to receive offers and updates on WhatsApp?'
            )}

            {/* Optional extra registration fields (collapsed by default so keyboard flow stays fast) */}
            <div>
              <button
                type="button"
                onClick={() => setShowOptionalDetails((prev) => !prev)}
                className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {showOptionalDetails ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
                <span>Optional details (source, dates, channel/group, notes)</span>
              </button>

              {showOptionalDetails && (
                <div
                  className={`mt-2.5 p-3.5 rounded-xl border space-y-3 ${
                    isDarkMode ? 'bg-[#131927] border-[#334155]' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label
                        htmlFor="qe-reg-source"
                        className="block font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Registration Source
                      </label>
                      <select
                        id="qe-reg-source"
                        value={registrationSource}
                        onChange={(e) => setRegistrationSource(e.target.value)}
                        className={`w-full px-3 py-2 rounded-lg border text-xs min-h-[38px] ${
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

                    <div>
                      <label
                        htmlFor="qe-reg-date"
                        className="block font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Registration Date &amp; Time (blank = now)
                      </label>
                      <input
                        id="qe-reg-date"
                        type="datetime-local"
                        value={registrationDateInput}
                        onChange={(e) => setRegistrationDateInput(e.target.value)}
                        className={`w-full px-3 py-2 rounded-lg border text-xs font-mono min-h-[38px] ${
                          isDarkMode
                            ? 'bg-slate-950 border-slate-700 text-white'
                            : 'bg-white border-slate-300 text-slate-900'
                        }`}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="qe-consent-date"
                        className="block font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Consent Date &amp; Time (blank = now)
                      </label>
                      <input
                        id="qe-consent-date"
                        type="datetime-local"
                        disabled={consentState.selected !== 'yes'}
                        value={consentDateInput}
                        onChange={(e) => setConsentDateInput(e.target.value)}
                        className={`w-full px-3 py-2 rounded-lg border text-xs font-mono min-h-[38px] disabled:opacity-50 ${
                          isDarkMode
                            ? 'bg-slate-950 border-slate-700 text-white'
                            : 'bg-white border-slate-300 text-slate-900'
                        }`}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="qe-channel-status"
                        className="block font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        WhatsApp Channel Status
                      </label>
                      <select
                        id="qe-channel-status"
                        value={whatsappChannelStatus}
                        onChange={(e) =>
                          setWhatsappChannelStatus(e.target.value as WhatsAppChannelStatus)
                        }
                        className={`w-full px-3 py-2 rounded-lg border text-xs min-h-[38px] ${
                          isDarkMode
                            ? 'bg-slate-950 border-slate-700 text-white'
                            : 'bg-white border-slate-300 text-slate-900'
                        }`}
                      >
                        <option value="unknown">Unknown</option>
                        <option value="following">Following</option>
                        <option value="not_following">Not Following</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="qe-group-status"
                        className="block font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        WhatsApp Group Status
                      </label>
                      <select
                        id="qe-group-status"
                        value={whatsappGroupStatus}
                        onChange={(e) =>
                          setWhatsappGroupStatus(e.target.value as WhatsAppGroupStatus)
                        }
                        className={`w-full px-3 py-2 rounded-lg border text-xs min-h-[38px] ${
                          isDarkMode
                            ? 'bg-slate-950 border-slate-700 text-white'
                            : 'bg-white border-slate-300 text-slate-900'
                        }`}
                      >
                        <option value="unknown">Unknown</option>
                        <option value="joined">Joined</option>
                        <option value="not_joined">Not Joined</option>
                      </select>
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor="qe-notes"
                        className="block font-medium text-slate-600 dark:text-slate-400 mb-1"
                      >
                        Notes
                      </label>
                      <textarea
                        id="qe-notes"
                        rows={2}
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Optional customer notes..."
                        className={`w-full px-3 py-2 rounded-lg border text-xs ${
                          isDarkMode
                            ? 'bg-slate-950 border-slate-700 text-white placeholder-slate-500'
                            : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400'
                        }`}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={() => resetQuickEntry()}
                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel (Esc)
              </button>

              <button
                type="button"
                disabled={isBusy || !consentState.selected}
                onClick={() => void handleSaveNewCustomer()}
                className="min-h-[48px] px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isBusy ? 'Saving...' : 'Confirm & Save Customer (Enter)'}</span>
              </button>
            </div>
          </div>
        )}

        {/* EXISTING CUSTOMER WORKFLOW */}
        {step === 'existing' && existingCustomer && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {existingTodayVisit
                    ? 'Already registered today'
                    : 'Returning Customer — Log New Visit'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {existingTodayVisit
                    ? 'Customer is already registered today for this business date. No duplicate visit was added.'
                    : `Previous visits recorded: ${existingVisitCount}. Saving adds a new visit and keeps earlier visits intact.`}
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {existingCustomer.id}
              </span>
            </div>

            {existingTodayVisit ? (
              <div
                className={`p-3.5 rounded-xl border text-xs grid grid-cols-1 sm:grid-cols-4 gap-3 ${
                  isDarkMode
                    ? 'bg-amber-950/30 border-amber-800 text-amber-100'
                    : 'bg-amber-50 border-amber-200 text-amber-950'
                }`}
              >
                <div>
                  <span className="text-amber-700 dark:text-amber-300 block">Today&apos;s Visit Name</span>
                  <strong className="text-sm">{existingTodayVisit.name}</strong>
                </div>
                <div>
                  <span className="text-amber-700 dark:text-amber-300 block">Time (IST)</span>
                  <strong className="font-mono tabular-nums">
                    {formatEntryTimeIST(existingTodayVisit.registrationDate)}
                  </strong>
                </div>
                <div>
                  <span className="text-amber-700 dark:text-amber-300 block">Business Date</span>
                  <strong className="font-mono tabular-nums">{existingTodayVisit.businessDate}</strong>
                </div>
                <div>
                  <span className="text-amber-700 dark:text-amber-300 block">Total Visits</span>
                  <strong className="font-mono tabular-nums">{Math.max(existingVisitCount, 1)}</strong>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <label
                  htmlFor="quick-entry-repeat-name"
                  className="text-xs font-bold text-slate-800 dark:text-slate-200 block"
                >
                  Name for this visit (edit only if changed; past visits keep their original name)
                </label>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    id="quick-entry-repeat-name"
                    ref={repeatNameInputRef}
                    type="text"
                    autoComplete="off"
                    value={repeatVisitName}
                    onChange={(e) => {
                      setRepeatVisitName(e.target.value);
                      if (stepError) setStepError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        void handleRecordRepeatVisit();
                      }
                    }}
                    className={`flex-1 px-4 py-2.5 rounded-xl border text-base min-h-[48px] focus:outline-none focus:ring-2 focus:ring-violet-500 ${
                      isDarkMode
                        ? 'bg-[#131927] border-[#334155] text-[#F8FAFC]'
                        : 'bg-white border-[#E2E8F0] text-[#171D2A]'
                    }`}
                  />
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleRecordRepeatVisit()}
                    className="min-h-[48px] px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isBusy ? 'Saving...' : 'Record Visit (Enter)'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Customer Name</span>
                <strong className="text-sm sm:text-base text-slate-900 dark:text-white">
                  {existingCustomer.name}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Mobile Number</span>
                <strong className="text-sm sm:text-base font-mono tabular-nums text-slate-900 dark:text-white">
                  {existingCustomer.displayMobile}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">First Registered</span>
                <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200 font-semibold">
                  {formatDateTimeReadable(existingCustomer.registrationDate)}
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">WhatsApp Consent</span>
                <strong
                  className={
                    existingCustomer.whatsappConsent === 'yes'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : existingCustomer.whatsappConsent === 'no'
                      ? 'text-slate-700 dark:text-slate-300'
                      : 'text-amber-600 dark:text-amber-400'
                  }
                >
                  {formatConsentDisplayLabel(existingCustomer.whatsappConsent)}
                </strong>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Channel Status</span>
                <span className="text-slate-800 dark:text-slate-200 font-medium">
                  {formatChannelLabel(existingCustomer.whatsappChannelStatus)}
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Group Status</span>
                <span className="text-slate-800 dark:text-slate-200 font-medium">
                  {formatGroupLabel(existingCustomer.whatsappGroupStatus)}
                </span>
              </div>
            </div>

            {/* Ask consent ONLY when existing consent is UNKNOWN */}
            {isCustomerConsentUnknown(existingCustomer.whatsappConsent) && (
              <div className="space-y-3 pt-1">
                {renderConsentSelector(
                  existingConsentGroupRef,
                  existingConsentState,
                  setExistingConsentState,
                  handleExistingConsentGroupKeyDown,
                  'WhatsApp marketing consent is unknown. Would the customer like to receive offers and updates on WhatsApp?'
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={isBusy || !existingConsentState.selected}
                    onClick={() => void handleSaveUnknownExistingConsent()}
                    className="min-h-[46px] px-5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isBusy ? 'Saving...' : 'Confirm & Save Consent (Enter)'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setDetailModalOpenEdit(true);
                  setDetailModalCustomer(existingCustomer);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>EDIT DETAILS</span>
              </button>

              <button
                ref={nextCustomerBtnRef}
                type="button"
                onClick={() => resetQuickEntry()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    resetQuickEntry();
                  }
                }}
                className={`min-h-[48px] px-6 py-2.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 cursor-pointer ${
                  existingTodayVisit
                    ? 'bg-violet-600 hover:bg-violet-700 text-white'
                    : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <span>DONE / NEXT CUSTOMER</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* SECTION 5: Compact Recent Registrations Panel */}
      <div
        className={`rounded-xl border overflow-hidden ${
          isDarkMode ? 'bg-[#171D2A] border-[#334155]' : 'bg-white border-[#E2E8F0]'
        }`}
      >
        <div className="px-4 py-2.5 border-b border-[#E2E8F0] dark:border-[#334155] flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#171D2A] dark:text-[#F8FAFC]">
              Recent Registrations
            </h2>
            <p className="text-[11px] text-[#64748B] dark:text-[#CBD5E1]">
              Latest customers recorded on this counter PC/device
            </p>
          </div>
        </div>

        {recentRegistrations.length === 0 ? (
          <div className="p-5 text-center text-xs text-[#64748B] dark:text-[#CBD5E1]">
            No customers registered yet. Enter the first mobile number above to begin.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  className={`border-b ${
                    isDarkMode
                      ? 'bg-[#131927] border-[#334155] text-[#CBD5E1]'
                      : 'bg-[#F1F3F5] border-[#E2E8F0] text-[#64748B]'
                  }`}
                >
                  <th className="py-2 px-3 sm:px-4 font-semibold">Customer</th>
                  <th className="py-2 px-3 sm:px-4 font-semibold">Mobile</th>
                  <th className="py-2 px-3 sm:px-4 font-semibold">Consent</th>
                  <th className="py-2 px-3 sm:px-4 font-semibold text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {recentRegistrations.map((cust) => {
                  const consentLabel = formatConsentDisplayLabel(cust.whatsappConsent);
                  const statusLabel = recentUpdatedIds[cust.id] || 'Saved';
                  return (
                    <tr
                      key={cust.id}
                      onClick={() => {
                        setDetailModalOpenEdit(false);
                        setDetailModalCustomer(cust);
                      }}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-3 sm:px-4">
                        <div className="font-semibold text-slate-900 dark:text-white truncate max-w-[180px] sm:max-w-[260px]">
                          {cust.name}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatDateTimeReadable(cust.registrationDate)}
                        </div>
                      </td>
                      <td className="py-2 px-3 sm:px-4 font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {cust.displayMobile}
                      </td>
                      <td className="py-2 px-3 sm:px-4 whitespace-nowrap font-semibold">
                        <span
                          className={
                            consentLabel === 'YES'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : consentLabel === 'NO'
                              ? 'text-slate-600 dark:text-slate-300'
                              : 'text-amber-600 dark:text-amber-400'
                          }
                        >
                          {consentLabel}
                        </span>
                      </td>
                      <td className="py-2 px-3 sm:px-4 text-right whitespace-nowrap font-semibold text-emerald-600 dark:text-emerald-400">
                        {statusLabel}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Authorized Customer Detail/Edit Modal */}
      <CustomerDetailModal
        customer={detailModalCustomer}
        isOpen={Boolean(detailModalCustomer)}
        initialEditMode={detailModalOpenEdit}
        isDarkMode={isDarkMode}
        onClose={() => {
          setDetailModalCustomer(null);
          setDetailModalOpenEdit(false);
          focusMobileInput();
        }}
        onCustomerUpdated={async (updated) => {
          setDetailModalCustomer(updated);
          if (existingCustomer && existingCustomer.id === updated.id) {
            setExistingCustomer(updated);
          }
          await onReloadCustomers();
        }}
        onCustomerDeleted={async () => {
          setDetailModalCustomer(null);
          setDetailModalOpenEdit(false);
          await onReloadCustomers();
          resetQuickEntry();
        }}
        showToast={showToast}
      />
    </div>
  );
};
