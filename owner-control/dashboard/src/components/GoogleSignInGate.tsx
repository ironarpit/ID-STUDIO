import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, Moon, ShieldAlert, ShieldCheck, Sun } from 'lucide-react';
import type { OwnerPublicConfig } from '../types';

interface GoogleAccountsApi {
  id: {
    initialize: (config: {
      client_id: string;
      callback: (response: { credential?: string }) => void;
      auto_select?: boolean;
      use_fedcm_for_prompt?: boolean;
    }) => void;
    renderButton: (
      element: HTMLElement,
      options: {
        type?: string;
        theme?: string;
        size?: string;
        text?: string;
        shape?: string;
        width?: number;
      }
    ) => void;
  };
}

declare global {
  interface Window {
    google?: { accounts: GoogleAccountsApi };
  }
}

let gsiLoadPromise: Promise<void> | null = null;

function ensureGoogleIdentityScript(): Promise<void> {
  if (window.google?.accounts?.id) {
    return Promise.resolve();
  }
  if (!gsiLoadPromise) {
    gsiLoadPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(
        'script[src="https://accounts.google.com/gsi/client"]'
      );
      if (existing) {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In script.')), {
          once: true,
        });
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Google Identity Services script.'));
      document.head.appendChild(script);
    });
  }
  return gsiLoadPromise;
}

export function GoogleIdentityButton({
  clientId,
  text = 'signin_with',
  onCredential,
  onError,
}: {
  clientId: string;
  text?: 'signin_with' | 'continue_with' | 'signup_with';
  onCredential: (idToken: string) => void;
  onError?: (msg: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCredentialRef = useRef(onCredential);
  onCredentialRef.current = onCredential;

  useEffect(() => {
    let active = true;
    ensureGoogleIdentityScript()
      .then(() => {
        if (!active || !containerRef.current || !window.google?.accounts?.id) return;
        containerRef.current.innerHTML = '';
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => {
            if (response?.credential) {
              onCredentialRef.current(response.credential);
            } else {
              onError?.('Google Sign-In did not return an ID token.');
            }
          },
          auto_select: false,
        });
        window.google.accounts.id.renderButton(containerRef.current, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text,
          shape: 'rectangular',
          width: 320,
        });
      })
      .catch((err) => {
        if (active) {
          onError?.(err instanceof Error ? err.message : 'Unable to initialize Google Sign-In.');
        }
      });

    return () => {
      active = false;
    };
  }, [clientId, text, onError]);

  return <div ref={containerRef} className="min-h-[44px]" />;
}

export function GoogleSignInGate({
  config,
  darkMode,
  onToggleDarkMode,
  onAuthenticate,
  authError,
  busy,
}: {
  config: OwnerPublicConfig | null;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onAuthenticate: (credential: string) => Promise<void>;
  authError: string | null;
  busy: boolean;
}) {
  const [gsiError, setGsiError] = useState<string | null>(null);
  const envClientId =
    ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  const resolvedClientId = config?.googleClientId || envClientId;

  const ownerConfigured = Boolean(
    config && (config.ownerSubPinned || config.ownerEmailConfigured)
  );

  return (
    <div className="min-h-screen flex flex-col justify-between bg-slate-50 dark:bg-[#0b0f19] text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
            <span className="font-display font-semibold text-sm tracking-tight">
              ID STUDIO Owner Control
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleDarkMode}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {darkMode ? 'Light' : 'Dark'}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-3 mb-5">
            <div className="h-10 w-10 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <LockKeyhole className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Owner Console Sign-In
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Phase 1 Central Authorization Plane
              </p>
            </div>
          </div>

          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-6">
            Sign in with the dedicated Google account configured for ID STUDIO owner administration.
            All Google ID tokens are verified server-side via Google JWKS before an{' '}
            <code className="text-xs bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">
              HttpOnly
            </code>{' '}
            session cookie is issued.
          </p>

          {!resolvedClientId || !ownerConfigured ? (
            <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200 space-y-2 mb-4">
              <div className="flex items-center gap-2 font-semibold">
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                Cloudflare Worker Configuration Incomplete
              </div>
              <ul className="list-disc pl-4 space-y-1">
                {!resolvedClientId && (
                  <li>
                    Configure <code className="font-mono">GOOGLE_CLIENT_ID</code> in Worker secrets/vars
                    (or <code className="font-mono">VITE_GOOGLE_CLIENT_ID</code>).
                  </li>
                )}
                {!ownerConfigured && (
                  <li>
                    Configure <code className="font-mono">OWNER_GOOGLE_SUB</code> (recommended) or{' '}
                    <code className="font-mono">OWNER_GOOGLE_EMAIL</code> on the Cloudflare Worker.
                  </li>
                )}
              </ul>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex justify-center py-2">
                <GoogleIdentityButton
                  clientId={resolvedClientId}
                  onCredential={(token) => {
                    setGsiError(null);
                    void onAuthenticate(token);
                  }}
                  onError={(msg) => setGsiError(msg)}
                />
              </div>
              {busy && (
                <p className="text-center text-xs text-indigo-600 dark:text-indigo-400 font-medium">
                  Verifying Google ID token with Cloudflare Worker…
                </p>
              )}
            </div>
          )}

          {(authError || gsiError) && (
            <div
              role="alert"
              className="mt-4 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200"
            >
              {authError || gsiError}
            </div>
          )}

          <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1.5">
            <p className="font-medium text-slate-700 dark:text-slate-300">
              Phase 1 Deployment Guarantee
            </p>
            <p>
              Existing ID STUDIO Android, Windows, and Web builds continue opening normally and store
              all stock reports, audits, and backups strictly on-device.
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 py-3 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
        ID STUDIO Central Control · Zero business data stored remotely
      </footer>
    </div>
  );
}
