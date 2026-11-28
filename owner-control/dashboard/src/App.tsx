import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  Users,
  X,
} from 'lucide-react';
import {
  ApiRequestError,
  fetchAdminOverview,
  fetchOwnerConfig,
  performAccountAction,
  performDeviceAction,
  preApproveAccount,
  signInWithGoogleCredential,
  signOutOwner,
  updateApprovalPolicy,
  updateGlobalControl,
} from './api';
import { AccountsView } from './components/AccountsView';
import { AuditHistoryView } from './components/AuditHistoryView';
import { DevicesView } from './components/DevicesView';
import { GlobalControlView } from './components/GlobalControlView';
import { GoogleSignInGate } from './components/GoogleSignInGate';
import { OverviewView } from './components/OverviewView';
import type { AdminOverviewPayload, OwnerPublicConfig } from './types';

type TabKey = 'overview' | 'devices' | 'accounts' | 'global' | 'audit';

const THEME_KEY = 'idstudio_owner_console_theme';

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [config, setConfig] = useState<OwnerPublicConfig | null>(null);
  const [overview, setOverview] = useState<AdminOverviewPayload | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(THEME_KEY, darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [darkMode]);

  const showToast = useCallback((kind: 'success' | 'error', message: string) => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(id);
  }, [toast]);

  const loadSessionAndOverview = useCallback(async () => {
    try {
      const cfg = await fetchOwnerConfig();
      setConfig(cfg);
    } catch {
      // Backend might be unavailable during standalone preview
    }

    try {
      const data = await fetchAdminOverview();
      setOverview(data);
      setAuthError(null);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        setOverview(null);
      } else if (err instanceof ApiRequestError) {
        setAuthError(err.message);
      }
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessionAndOverview();
  }, [loadSessionAndOverview]);

  const handleAuthenticate = async (credential: string) => {
    setActionBusy(true);
    setAuthError(null);
    try {
      await signInWithGoogleCredential(credential);
      const data = await fetchAdminOverview();
      setOverview(data);
      showToast('success', `Signed in cleanly as ${data.session.ownerEmail}`);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google Sign-In verification failed.'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleLogout = async () => {
    if (!overview) return;
    setActionBusy(true);
    try {
      await signOutOwner(overview.session.csrfToken);
      setOverview(null);
      setAuthError(null);
    } catch (err) {
      showToast(
        'error',
        err instanceof Error ? err.message : 'Failed to sign out cleanly.'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleRefresh = async () => {
    setActionBusy(true);
    try {
      const data = await fetchAdminOverview();
      setOverview(data);
      showToast('success', 'Refreshed control plane state');
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        setOverview(null);
        setAuthError('Session expired. Please sign in again.');
      } else {
        showToast('error', err instanceof Error ? err.message : 'Refresh failed.');
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeviceAction = async (params: {
    installationId: string;
    action: 'approve' | 'reject' | 'block' | 'restore' | 'reset';
    reason: string;
  }) => {
    if (!overview) return;
    setActionBusy(true);
    try {
      await performDeviceAction({
        csrfToken: overview.session.csrfToken,
        ...params,
      });
      const updated = await fetchAdminOverview();
      setOverview(updated);
      showToast('success', `Installation ${params.action} succeeded.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Device update failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAccountAction = async (params: {
    googleSub?: string | null;
    accountId?: string;
    email?: string;
    action: 'approve' | 'reject' | 'revoke' | 'restore' | 'reset';
    reason: string;
  }) => {
    if (!overview) return;
    setActionBusy(true);
    try {
      await performAccountAction({
        csrfToken: overview.session.csrfToken,
        ...params,
      });
      const updated = await fetchAdminOverview();
      setOverview(updated);
      showToast('success', `Google account ${params.action} succeeded.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Account update failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePreApproveUser = async (params: { email: string; reason?: string }) => {
    if (!overview) return;
    setActionBusy(true);
    try {
      await preApproveAccount({
        csrfToken: overview.session.csrfToken,
        email: params.email,
        reason: params.reason,
      });
      const updated = await fetchAdminOverview();
      setOverview(updated);
      showToast(
        'success',
        `Pre-approved ${params.email.trim().toLowerCase()}. New devices will still require separate device approval.`
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'User pre-approval failed.');
      throw err;
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdateApprovalPolicy = async (params: {
    autoApproveAccounts: boolean;
    autoApproveDevices: boolean;
    reason?: string;
  }) => {
    if (!overview) return;
    setActionBusy(true);
    try {
      await updateApprovalPolicy({
        csrfToken: overview.session.csrfToken,
        ...params,
      });
      const updated = await fetchAdminOverview();
      setOverview(updated);
      showToast(
        'success',
        `Updated enrollment policies: Accounts ${params.autoApproveAccounts ? 'Auto' : 'Manual'}, Devices ${params.autoApproveDevices ? 'Auto' : 'Manual'}.`
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to update approval policy.');
      throw err;
    } finally {
      setActionBusy(false);
    }
  };

  const handleGlobalUpdate = async (params: {
    enabled: boolean;
    reason: string;
    confirmationText?: string;
    confirm?: boolean;
    reauthCredential?: string;
  }) => {
    if (!overview) return;
    setActionBusy(true);
    try {
      await updateGlobalControl({
        csrfToken: overview.session.csrfToken,
        ...params,
      });
      const updated = await fetchAdminOverview();
      setOverview(updated);
      showToast(
        'success',
        params.enabled ? 'Global application access enabled.' : 'Global application access disabled.'
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Global update failed.');
    } finally {
      setActionBusy(false);
    }
  };

  if (initialLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0b0f19] text-slate-600 dark:text-slate-300 text-sm">
        Connecting to ID STUDIO Owner Control…
      </div>
    );
  }

  if (!overview) {
    return (
      <GoogleSignInGate
        config={config}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onAuthenticate={handleAuthenticate}
        authError={authError}
        busy={actionBusy}
      />
    );
  }

  const navItems: Array<{
    key: TabKey;
    label: string;
    icon: typeof LayoutDashboard;
    count?: number;
  }> = [
    { key: 'overview', label: 'Overview', icon: LayoutDashboard },
    {
      key: 'devices',
      label: 'Devices',
      icon: Smartphone,
      count: overview.stats.pendingDevices > 0 ? overview.stats.pendingDevices : undefined,
    },
    {
      key: 'accounts',
      label: 'Google Accounts',
      icon: Users,
      count: overview.stats.pendingAccounts > 0 ? overview.stats.pendingAccounts : undefined,
    },
    { key: 'global', label: 'Global Access', icon: Power },
    { key: 'audit', label: 'Audit History', icon: Activity },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0b0f19] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] px-4 lg:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Toggle navigation menu"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="lg:hidden rounded-md p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <span className="font-display font-semibold text-sm tracking-tight">
              ID STUDIO Owner Control
            </span>
          </div>
        </div>

        <div className="hidden md:flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <span className="text-slate-400">Policy:</span>
          <span
            className={`font-semibold ${
              overview.globalControl.appEnabled
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {overview.globalControl.appEnabled ? 'Global Access Enabled' : 'Global Access Disabled'}
          </span>
          <span className="text-slate-400">·</span>
          <span className="truncate max-w-[200px]">{overview.session.ownerEmail}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${actionBusy ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Toggle color theme"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            disabled={actionBusy}
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </header>

      <div className="flex-1 flex max-w-[1600px] w-full mx-auto">
        {/* Sidebar Navigation (240px desktop + overlay drawer on mobile) */}
        <aside
          className={`${
            mobileMenuOpen ? 'fixed inset-y-14 left-0 z-40 block' : 'hidden'
          } lg:block lg:static w-60 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-4`}
        >
          <nav aria-label="Owner console sections" className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.key);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-xs font-medium transition-colors ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0" />
                    {item.label}
                  </span>
                  {typeof item.count === 'number' && (
                    <span
                      className={`font-mono tabular-nums text-[11px] font-semibold ${
                        active ? 'text-indigo-100' : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="mt-8 pt-4 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-1.5">
            <p className="font-semibold text-slate-700 dark:text-slate-300">Authenticated Owner</p>
            <p className="truncate">{overview.session.ownerName}</p>
            <p className="truncate">{overview.session.ownerEmail}</p>
            <p className="font-mono break-all text-[10px] text-slate-400">
              sub: {overview.session.ownerSub}
            </p>
          </div>
        </aside>

        {/* Main Workspace */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
                {navItems.find((i) => i.key === activeTab)?.label}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Central authorization control plane for ID STUDIO (Android APK · Windows EXE · Web)
              </p>
            </div>
          </div>

          {toast && (
            <div
              role="status"
              className={`rounded-lg border px-4 py-2.5 text-xs font-medium flex items-center justify-between ${
                toast.kind === 'success'
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                  : 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200'
              }`}
            >
              <span>{toast.message}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="ml-4 underline text-[11px]"
              >
                Dismiss
              </button>
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewView data={overview} onNavigate={setActiveTab} />
          )}
          {activeTab === 'devices' && (
            <DevicesView
              devices={overview.devices}
              busy={actionBusy}
              onAction={handleDeviceAction}
            />
          )}
          {activeTab === 'accounts' && (
            <AccountsView
              accounts={overview.accounts}
              devices={overview.devices}
              busy={actionBusy}
              onAction={handleAccountAction}
              onPreApprove={handlePreApproveUser}
            />
          )}
          {activeTab === 'global' && (
            <GlobalControlView
              data={overview}
              busy={actionBusy}
              onUpdateGlobal={handleGlobalUpdate}
              onUpdateApprovalPolicy={handleUpdateApprovalPolicy}
            />
          )}
          {activeTab === 'audit' && <AuditHistoryView auditLogs={overview.auditLogs} />}
        </main>
      </div>
    </div>
  );
}
