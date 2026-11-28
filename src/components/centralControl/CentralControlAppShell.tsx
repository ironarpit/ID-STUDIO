import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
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
export const STARTUP_CHECK_TIMEOUT_MS = 15_000;

export async function evaluateAccessWithTimeout(
  client: Pick<CentralControlClient, 'evaluateAccess'>,
  options: { forceOnlineRefresh: boolean; timeoutMs?: number }
): Promise<CentralControlStatusSnapshot> {
  const timeoutMs = options.timeoutMs ?? STARTUP_CHECK_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      client.evaluateAccess({ forceOnlineRefresh: options.forceOnlineRefresh }),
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
    message: 'Verifying ID STUDIO device authorization…',
    platform: config.targetPlatform,
  });
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const runEvaluate = useCallback(
    async (forceOnlineRefresh: boolean) => {
      setBusy(true);
      setActionError(null);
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
            : 'Unable to evaluate device authorization.';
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

  useEffect(() => {
    mountedRef.current = true;
    void runEvaluate(true);

    const handleOnline = () => {
      void runEvaluate(true);
    };

    const intervalId = window.setInterval(() => {
      void client
        .evaluateAccess({ forceOnlineRefresh: false })
        .then((res) => {
          if (mountedRef.current) {
            setSnapshot(res);
          }
        })
        .catch(() => {
          // Next interactive or online refresh handles transient background errors
        });
    }, BACKGROUND_CHECK_INTERVAL_MS);

    window.addEventListener('online', handleOnline);
    return () => {
      mountedRef.current = false;
      window.clearInterval(intervalId);
      window.removeEventListener('online', handleOnline);
    };
  }, [client, runEvaluate]);

  const handleGoogleSignIn = useCallback(async () => {
    setBusy(true);
    setActionError(null);
    try {
      const result = await client.signInWithGoogleAndRegister();
      if (mountedRef.current) {
        setSnapshot(result);
      }
    } catch (err) {
      if (mountedRef.current) {
        setActionError(
          err instanceof Error ? err.message : 'Google Sign-In failed. Please try again.'
        );
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  }, [client]);

  const handleRetryCheck = useCallback(() => {
    void runEvaluate(true);
  }, [runEvaluate]);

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
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0b0f19] text-slate-900 dark:text-slate-100 px-4">
        <div className="max-w-sm w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131927] p-6 text-center space-y-3 shadow-sm">
          <Loader2 className="h-6 w-6 animate-spin text-indigo-600 dark:text-indigo-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Verifying Authorization
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Checking device credentials and signed offline lease…
          </p>
        </div>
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
