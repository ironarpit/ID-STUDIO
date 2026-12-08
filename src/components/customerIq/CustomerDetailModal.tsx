import React, { useEffect, useState } from 'react';
import {
  X,
  Phone,
  Calendar,
  MessageSquare,
  CheckCircle2,
  AlertCircle,
  Lock,
  Unlock,
  Trash2,
  Clock,
  Save,
  ShieldAlert,
} from 'lucide-react';
import {
  CustomerActivityEntry,
  CustomerRecord,
  CustomerStatus,
  WhatsAppChannelStatus,
  WhatsAppConsentStatus,
  WhatsAppGroupStatus,
} from '../../types';
import {
  deleteCustomerAuthorized,
  getCustomerActivityHistory,
  normalizeCustomerMobile,
  updateCustomerAuthorized,
} from '../../utils/customerStorage';

interface CustomerDetailModalProps {
  customer: CustomerRecord | null;
  isOpen: boolean;
  isDarkMode?: boolean;
  initialEditMode?: boolean;
  onClose: () => void;
  onCustomerUpdated: (updated: CustomerRecord) => void;
  onCustomerDeleted: (deletedId: string) => void;
  showToast?: (message: string, type: 'success' | 'error' | 'info') => void;
}

export function formatDateTimeReadable(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatChannelLabel(val: WhatsAppChannelStatus): string {
  if (val === 'following') return 'Following';
  if (val === 'not_following') return 'Not Following';
  return 'Unknown';
}

export function formatGroupLabel(val: WhatsAppGroupStatus): string {
  if (val === 'joined') return 'Joined';
  if (val === 'not_joined') return 'Not Joined';
  return 'Unknown';
}

export const CustomerDetailModal: React.FC<CustomerDetailModalProps> = ({
  customer,
  isOpen,
  isDarkMode = false,
  initialEditMode = false,
  onClose,
  onCustomerUpdated,
  onCustomerDeleted,
  showToast,
}) => {
  const [activity, setActivity] = useState<CustomerActivityEntry[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  const [isAuthorizedToEdit, setIsAuthorizedToEdit] = useState(false);
  const [showAuthPrompt, setShowAuthPrompt] = useState(false);
  const [authReason, setAuthReason] = useState('');

  const [editName, setEditName] = useState('');
  const [editMobile, setEditMobile] = useState('');
  const [editStatus, setEditStatus] = useState<CustomerStatus>('active');
  const [editConsent, setEditConsent] = useState<WhatsAppConsentStatus>('no');
  const [editConsentSource, setEditConsentSource] = useState('');
  const [editChannelStatus, setEditChannelStatus] = useState<WhatsAppChannelStatus>('unknown');
  const [editGroupStatus, setEditGroupStatus] = useState<WhatsAppGroupStatus>('unknown');
  const [editNotes, setEditNotes] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!isOpen || !customer) return;
    setEditName(customer.name);
    setEditMobile(customer.normalizedMobile);
    setEditStatus(customer.status);
    setEditConsent(customer.whatsappConsent);
    setEditConsentSource(customer.consentSource || 'billing_counter');
    setEditChannelStatus(customer.whatsappChannelStatus);
    setEditGroupStatus(customer.whatsappGroupStatus);
    setEditNotes(customer.notes || '');
    setIsAuthorizedToEdit(false);
    setShowAuthPrompt(initialEditMode);
    setAuthReason('');
    setFormError(null);
    setShowDeleteConfirm(false);
    setDeleteConfirmText('');

    let active = true;
    setLoadingActivity(true);
    getCustomerActivityHistory(customer.id)
      .then((list) => {
        if (active) setActivity(list);
      })
      .finally(() => {
        if (active) setLoadingActivity(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen, customer, initialEditMode]);

  if (!isOpen || !customer) return null;

  const mobilePreview = normalizeCustomerMobile(editMobile);

  const handleConfirmAuthorize = () => {
    setIsAuthorizedToEdit(true);
    setShowAuthPrompt(false);
    setFormError(null);
  };

  const handleSaveChanges = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedToEdit) {
      setShowAuthPrompt(true);
      return;
    }
    setFormError(null);
    setIsSaving(true);
    try {
      const updated = await updateCustomerAuthorized(
        customer.id,
        {
          name: editName,
          mobile: editMobile,
          status: editStatus,
          whatsappConsent: editConsent,
          consentSource: editConsentSource,
          whatsappChannelStatus: editChannelStatus,
          whatsappGroupStatus: editGroupStatus,
          notes: editNotes,
        },
        {
          authorized: true,
          reason: authReason.trim() || 'Authorized staff update',
        }
      );
      const updatedHistory = await getCustomerActivityHistory(updated.id);
      setActivity(updatedHistory);
      setIsAuthorizedToEdit(false);
      onCustomerUpdated(updated);
      showToast?.(`Customer ${updated.name} updated cleanly.`, 'success');
    } catch (err: any) {
      setFormError(err?.message || 'Unable to save customer changes.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') return;
    setIsDeleting(true);
    try {
      await deleteCustomerAuthorized(customer.id, { authorized: true });
      showToast?.(`Deleted customer record ${customer.name} (${customer.displayMobile}).`, 'info');
      onCustomerDeleted(customer.id);
      onClose();
    } catch (err: any) {
      setFormError(err?.message || 'Failed to delete customer record.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[110] bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        className={`w-full sm:max-w-2xl max-h-[92vh] flex flex-col rounded-t-2xl sm:rounded-2xl border shadow-xl overflow-hidden ${
          isDarkMode
            ? 'bg-slate-900 border-slate-800 text-slate-100'
            : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        {/* Modal Header */}
        <div
          className={`px-4 py-3.5 border-b flex items-center justify-between gap-3 shrink-0 ${
            isDarkMode ? 'border-slate-800 bg-slate-900' : 'border-slate-200 bg-slate-50/70'
          }`}
        >
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
              {customer.name}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
              <span>{customer.displayMobile}</span>
              <span aria-hidden="true">·</span>
              <span>{customer.id}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  customer.status === 'active'
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : 'text-slate-500 dark:text-slate-400 font-semibold'
                }
              >
                {customer.status === 'active' ? 'Active' : 'Inactive'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0 min-w-[40px] min-h-[40px] flex items-center justify-center"
            aria-label="Close customer details"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
          {formError && (
            <div className="p-3 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <span>{formError}</span>
            </div>
          )}

          {/* Authorization Gate Notice */}
          {!isAuthorizedToEdit && !showAuthPrompt && (
            <div
              className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                isDarkMode
                  ? 'bg-slate-950/60 border-slate-800'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <div className="flex items-start gap-2.5 text-xs">
                <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Protected Customer Record
                  </p>
                  <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                    Original registration date and identity are locked. Authorize editing to update details or manual WhatsApp statuses.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAuthPrompt(true)}
                className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5 min-h-[40px]"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Authorize Edit</span>
              </button>
            </div>
          )}

          {showAuthPrompt && !isAuthorizedToEdit && (
            <div
              className={`p-3.5 rounded-xl border space-y-3 ${
                isDarkMode
                  ? 'bg-indigo-950/30 border-indigo-800'
                  : 'bg-indigo-50/70 border-indigo-200'
              }`}
            >
              <div className="flex items-start gap-2 text-xs">
                <ShieldAlert className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-slate-900 dark:text-white">
                    Confirm Authorized Edit
                  </p>
                  <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                    Customer ID ({customer.id}) and original registration date ({formatDateTimeReadable(customer.registrationDate)}) will remain preserved.
                  </p>
                </div>
              </div>
              <input
                type="text"
                value={authReason}
                onChange={(e) => setAuthReason(e.target.value)}
                placeholder="Reason for edit (optional, e.g. Name correction / Channel joined)"
                className={`w-full px-3 py-2 rounded-lg border text-xs ${
                  isDarkMode
                    ? 'bg-slate-900 border-slate-700 text-white placeholder-slate-500'
                    : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400'
                }`}
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAuthPrompt(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAuthorize}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Unlock for Editing
                </button>
              </div>
            </div>
          )}

          {/* Profile / Edit Form */}
          <form onSubmit={handleSaveChanges} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Customer Name
                </label>
                {isAuthorizedToEdit ? (
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className={`w-full px-3 py-2 rounded-lg border text-sm min-h-[42px] ${
                      isDarkMode
                        ? 'bg-slate-950 border-slate-700 text-white'
                        : 'bg-white border-slate-300 text-slate-900'
                    }`}
                  />
                ) : (
                  <p className="text-sm font-semibold text-slate-900 dark:text-white py-1">
                    {customer.name}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Mobile Number (Unique Key)
                </label>
                {isAuthorizedToEdit ? (
                  <div className="space-y-1">
                    <input
                      type="tel"
                      inputMode="tel"
                      required
                      value={editMobile}
                      onChange={(e) => setEditMobile(e.target.value)}
                      className={`w-full px-3 py-2 rounded-lg border text-sm font-mono tabular-nums min-h-[42px] ${
                        isDarkMode
                          ? 'bg-slate-950 border-slate-700 text-white'
                          : 'bg-white border-slate-300 text-slate-900'
                      }`}
                    />
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {mobilePreview.isValid
                        ? `Normalized: ${mobilePreview.normalizedMobile}`
                        : mobilePreview.error}
                    </p>
                  </div>
                ) : (
                  <p className="text-sm font-mono font-semibold tabular-nums text-slate-900 dark:text-white py-1 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    <span>{customer.displayMobile}</span>
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Customer Status
                </label>
                {isAuthorizedToEdit ? (
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as CustomerStatus)}
                    className={`w-full px-3 py-2 rounded-lg border text-sm min-h-[42px] ${
                      isDarkMode
                        ? 'bg-slate-950 border-slate-700 text-white'
                        : 'bg-white border-slate-300 text-slate-900'
                    }`}
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </select>
                ) : (
                  <p className="text-sm font-semibold text-slate-900 dark:text-white py-1">
                    {customer.status === 'active' ? 'Active' : 'Inactive'}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Original Registration
                </label>
                <p className="text-xs sm:text-sm font-mono tabular-nums text-slate-700 dark:text-slate-300 py-1 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>{formatDateTimeReadable(customer.registrationDate)}</span>
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Source: {customer.registrationSource}
                </p>
              </div>
            </div>

            {/* WhatsApp Consent & Community Section */}
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>WhatsApp Consent & Community Tracking</span>
                </h3>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Manual tracking only
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Promotional Consent
                  </label>
                  {isAuthorizedToEdit ? (
                    <select
                      value={editConsent}
                      onChange={(e) => setEditConsent(e.target.value as WhatsAppConsentStatus)}
                      className={`w-full px-3 py-2 rounded-lg border text-sm min-h-[42px] ${
                        isDarkMode
                          ? 'bg-slate-950 border-slate-700 text-white'
                          : 'bg-white border-slate-300 text-slate-900'
                      }`}
                    >
                      <option value="yes">Yes — Consent Given</option>
                      <option value="no">No — Not Consented</option>
                      <option value="unknown">Unknown — Not Recorded</option>
                    </select>
                  ) : (
                    <p
                      className={`text-sm font-semibold py-1 ${
                        customer.whatsappConsent === 'yes'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : customer.whatsappConsent === 'no'
                          ? 'text-slate-600 dark:text-slate-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {customer.whatsappConsent === 'yes'
                        ? 'Yes (Given)'
                        : customer.whatsappConsent === 'no'
                        ? 'No'
                        : 'Unknown'}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    {customer.consentDate
                      ? `${formatDateTimeReadable(customer.consentDate)} · ${customer.consentSource}`
                      : 'No consent timestamp'}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    WhatsApp Channel
                  </label>
                  {isAuthorizedToEdit ? (
                    <select
                      value={editChannelStatus}
                      onChange={(e) =>
                        setEditChannelStatus(e.target.value as WhatsAppChannelStatus)
                      }
                      className={`w-full px-3 py-2 rounded-lg border text-sm min-h-[42px] ${
                        isDarkMode
                          ? 'bg-slate-950 border-slate-700 text-white'
                          : 'bg-white border-slate-300 text-slate-900'
                      }`}
                    >
                      <option value="unknown">Unknown</option>
                      <option value="following">Following</option>
                      <option value="not_following">Not Following</option>
                    </select>
                  ) : (
                    <p className="text-sm font-semibold text-slate-900 dark:text-white py-1">
                      {formatChannelLabel(customer.whatsappChannelStatus)}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    WhatsApp Group
                  </label>
                  {isAuthorizedToEdit ? (
                    <select
                      value={editGroupStatus}
                      onChange={(e) =>
                        setEditGroupStatus(e.target.value as WhatsAppGroupStatus)
                      }
                      className={`w-full px-3 py-2 rounded-lg border text-sm min-h-[42px] ${
                        isDarkMode
                          ? 'bg-slate-950 border-slate-700 text-white'
                          : 'bg-white border-slate-300 text-slate-900'
                      }`}
                    >
                      <option value="unknown">Unknown</option>
                      <option value="joined">Joined</option>
                      <option value="not_joined">Not Joined</option>
                    </select>
                  ) : (
                    <p className="text-sm font-semibold text-slate-900 dark:text-white py-1">
                      {formatGroupLabel(customer.whatsappGroupStatus)}
                    </p>
                  )}
                </div>
              </div>

              {isAuthorizedToEdit && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Consent Source
                  </label>
                  <input
                    type="text"
                    value={editConsentSource}
                    onChange={(e) => setEditConsentSource(e.target.value)}
                    placeholder="e.g. billing_counter, whatsapp_desk"
                    className={`w-full px-3 py-2 rounded-lg border text-xs ${
                      isDarkMode
                        ? 'bg-slate-950 border-slate-700 text-white'
                        : 'bg-white border-slate-300 text-slate-900'
                    }`}
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Customer Notes
                </label>
                {isAuthorizedToEdit ? (
                  <textarea
                    rows={2}
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="Optional notes (e.g. bulk buyer, prefers weekly grocery offers)"
                    className={`w-full px-3 py-2 rounded-lg border text-xs ${
                      isDarkMode
                        ? 'bg-slate-950 border-slate-700 text-white'
                        : 'bg-white border-slate-300 text-slate-900'
                    }`}
                  />
                ) : (
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    {customer.notes || 'No notes recorded.'}
                  </p>
                )}
              </div>
            </div>

            {isAuthorizedToEdit && (
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsAuthorizedToEdit(false);
                    setEditName(customer.name);
                    setEditMobile(customer.normalizedMobile);
                    setEditStatus(customer.status);
                    setEditConsent(customer.whatsappConsent);
                    setEditChannelStatus(customer.whatsappChannelStatus);
                    setEditGroupStatus(customer.whatsappGroupStatus);
                    setEditNotes(customer.notes || '');
                    setFormError(null);
                  }}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer min-h-[40px]"
                >
                  Cancel Edit
                </button>
                <button
                  type="submit"
                  disabled={isSaving || !mobilePreview.isValid || !editName.trim()}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer flex items-center gap-1.5 min-h-[40px]"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{isSaving ? 'Saving...' : 'Save Authorized Changes'}</span>
                </button>
              </div>
            )}
          </form>

          {/* Registration & Activity History */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-slate-400" />
              <span>Registration & Change History</span>
            </h3>
            {loadingActivity ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">Loading history...</p>
            ) : activity.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Registered {formatDateTimeReadable(customer.registrationDate)} · Source: {customer.registrationSource}
              </p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                {activity.map((entry) => (
                  <div key={entry.id} className="px-3 py-2 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800 dark:text-slate-200 capitalize">
                        {entry.action.replace(/_/g, ' ')}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {formatDateTimeReadable(entry.timestamp)}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{entry.summary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Delete Customer Zone */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
            {!showDeleteConfirm ? (
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1.5 cursor-pointer py-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Customer Record</span>
              </button>
            ) : (
              <div className="p-3.5 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/30 space-y-2.5">
                <p className="text-xs font-bold text-rose-800 dark:text-rose-200">
                  Authorized Deletion Confirmation
                </p>
                <p className="text-xs text-rose-700 dark:text-rose-300">
                  Type <strong className="font-mono">DELETE</strong> to permanently remove {customer.name} ({customer.displayMobile}) from this device.
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="Type DELETE to confirm"
                    className={`flex-1 px-3 py-2 rounded-lg border text-xs font-mono ${
                      isDarkMode
                        ? 'bg-slate-900 border-rose-800 text-white'
                        : 'bg-white border-rose-300 text-slate-900'
                    }`}
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowDeleteConfirm(false);
                        setDeleteConfirmText('');
                      }}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deleteConfirmText.trim().toUpperCase() !== 'DELETE' || isDeleting}
                      onClick={handleConfirmDelete}
                      className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                    >
                      {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
