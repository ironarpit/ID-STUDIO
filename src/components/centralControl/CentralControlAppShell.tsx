import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CentralControlClient,
  CentralControlStatusSnapshot,
} from '../../utils/centralControlClient';
import {
  CentralControlRuntimeConfig,
  getCentralControlConfig,
} from '../../utils/centralControlConfig';
import { CentralControlGate } from './CentralControlGate';

interface CentralControlActiveGateProps {
  config: CentralControlRuntimeConfig;
  children: React.ReactNode;
}

const BACKGROUND_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const ONLINE_EVENT_COOLDOWN_MS = 4_000;
export const STARTUP_CHECK_TIMEOUT_MS = 15_000;

export async function evaluateAccessWithTimeout(
  client: Pick<CentralControlClient, 'evaluateAccess'> & {
    evaluateLocalAccess?: () => Promise<CentralControlStatusSnapshot>;
  },
  options: { forceOnlineRefresh: boolean; timeoutMs?: number; localOnly?: boolean }
): Promise<CentralControlStatusSnapshot> {
  const timeoutMs = options.timeoutMs ?? STARTUP_CHECK_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const evalPromise =
      options.localOnly && client.evaluateLocalAccess
        ? client.evaluateLocalAccess()
        : client.evaluateAccess({ forceOnlineRefresh: options.forceOnlineRefresh });
    return await Promise.race([
      evalPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              'Startup authorization check timed out. Check your internet connection or retry.'
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const CentralControlActiveGate: React.FC<CentralControlActiveGateProps> = ({
  config,
  children,
}) => {
  const client = useMemo(() => new CentralControlClient({ config }), [config]);
  const [snapshot, setSnapshot] = useState<CentralControlStatusSnapshot>({
    screen: 'checking',
    enforcementActive: true,
    authorized: false,
    offlineMode: false,
    inGracePeriod: false,
    message: '',
    platform: config.targetPlatform,
  });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const lastOnlineRefreshAttemptRef = useRef(0);
  const interactiveSignInInFlightRef = useRef(false);

  const runInteractiveEvaluate = useCallback(
    async (forceOnlineRefresh: boolean) => {
      setBusy(true);
      setActionError(null);
      lastOnlineRefreshAttemptRef.current = Date.now();
      try {
        const result = await evaluateAccessWithTimeout(client, {
          forceOnlineRefresh,
          timeoutMs: STARTUP_CHECK_TIMEOUT_MS,
        });
        if (mountedRef.current) {
          setSnapshot(result);
        }
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : 'Unable to verify access.';
        if (mountedRef.current) {
          setActionError(errMsg);
          setSnapshot((prev) =>
            prev.screen === 'checking'
              ? {
                  screen: 'connection_required',
                  enforcementActive: true,
                  authorized: false,
                  offlineMode: true,
                  inGracePeriod: false,
                  message: errMsg,
                  serverCode: 'startup_check_failed',
                  platform: config.targetPlatform,
                  lastCheckedAtMs: Date.now(),
                }
              : prev
          );
        }
      } finally {
        if (mountedRef.current) {
          setBusy(false);
        }
      }
    },
    [client, config.targetPlatform]
  );

  const runSilentBackgroundRefresh = useCallback(
    async (forceOnlineRefresh: boolean) => {
      if (interactiveSignInInFlightRef.current) return;
      lastOnlineRefreshAttemptRef.current = Date.now();
      try {
        const result = await evaluateAccessWithTimeout(client, {
          forceOnlineRefresh,
          timeoutMs: STARTUP_CHECK_TIMEOUT_MS,
        });
        if (mountedRef.current && !interactiveSignInInFlightRef.current) {
          setSnapshot(result);
        }
      } catch {
        // Silent background refresh never disrupts an active local session on transient network failure;
        // explicit revocation/expiration is returned as a snapshot update rather than thrown.
      }
    },
    [client]
  );

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;

    const bootstrapStartup = async () => {
      let localResult: CentralControlStatusSnapshot | null = null;
      try {
        localResult = await evaluateAccessWithTimeout(client, {
          forceOnlineRefresh: false,
          localOnly: true,
          timeoutMs: STARTUP_CHECK_TIMEOUT_MS,
        });
        if (!cancelled && mountedRef.current) {
          setSnapshot(localResult);
        }
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : 'Unable to initialize access state.';
        if (!cancelled && mountedRef.current) {
          setActionError(errMsg);
          setSnapshot((prev) =>
            prev.screen === 'checking'
              ? {
                  screen: 'connection_required',
                  enforcementActive: true,
                  authorized: false,
                  offlineMode: true,
                  inGracePeriod: false,
                  message: errMsg,
                  serverCode: 'startup_check_failed',
                  platform: config.targetPlatform,
                  lastCheckedAtMs: Date.now(),
                }
              : prev
          );
        }
        return;
      }

      if (
        !cancelled &&
        mountedRef.current &&
        localResult &&
        localResult.screen !== 'google_signin' &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void runSilentBackgroundRefresh(true);
      }
    };

    void bootstrapStartup();

    const handleOnline = () => {
      if (Date.now() - lastOnlineRefreshAttemptRef.current < ONLINE_EVENT_COOLDOWN_MS) {
        return;
      }
      void runSilentBackgroundRefresh(true);
    };

    const intervalId = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      void runSilentBackgroundRefresh(false);
    }, BACKGROUND_CHECK_INTERVAL_MS);

    window.addEventListener('online', handleOnline);
    return () => {
      cancelled = true;
      mountedRef.current = false;
      window.clearInterval(intervalId);
      window.removeEventListener('online', handleOnline);
    };
  }, [client, config.targetPlatform, runSilentBackgroundRefresh]);

  useEffect(() => {
    if (snapshot.screen === 'google_signin') {
      console.info('[CentralControl] Google Login screen displayed');
    }
  }, [snapshot.screen]);

  const handleGoogleSignIn = useCallback(async () => {
    console.info('[CentralControl] Login button clicked');
    interactiveSignInInFlightRef.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const result = await client.signInWithGoogleAndRegister();
      if (mountedRef.current) {
        setSnapshot(result);
      }
    } catch (err) {
      console.error('[CentralControl] Authentication failed:', err);
      if (mountedRef.current) {
        setActionError(
          err instanceof Error ? err.message : 'Google Sign-In failed. Please try again.'
        );
      }
    } finally {
      interactiveSignInInFlightRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  }, [client]);

  const handleRetryCheck = useCallback(() => {
    void runInteractiveEvaluate(true);
  }, [runInteractiveEvaluate]);

  const handleSwitchAccount = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    try {
      const result = await client.switchGoogleAccount();
      if (mountedRef.current) {
        setSnapshot(result);
      }
    } catch (err) {
      if (mountedRef.current) {
        setActionError(
          err instanceof Error ? err.message : 'Unable to switch Google account.'
        );
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  }, [client]);

  if (snapshot.authorized) {
    return <>{children}</>;
  }

  if (snapshot.screen === 'checking') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F1F3F5] dark:bg-[#0B0F19] text-[#171D2A] dark:text-[#F8FAFC] px-4">
        <p className="text-xs font-semibold tracking-[0.25em] uppercase text-[#64748B] dark:text-[#CBD5E1]">
          ID STUDIO
        </p>
      </div>
    );
  }

  return (
    <CentralControlGate
      snapshot={snapshot}
      busy={busy}
      actionError={actionError}
      onGoogleSignIn={handleGoogleSignIn}
      onRetryCheck={handleRetryCheck}
      onSwitchAccount={handleSwitchAccount}
    />
  );
};

export const CentralControlAppShell: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const config = useMemo(() => getCentralControlConfig(), []);

  if (!config.enforcementActive) {
    return <>{children}</>;
  }

  return <CentralControlActiveGate config={config}>{children}</CentralControlActiveGate>;
};
