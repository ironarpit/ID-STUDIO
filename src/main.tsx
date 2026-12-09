import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';

// Polyfill/safe-patch for BarcodeDetector to prevent "Uncaught TypeError: Illegal constructor"
// when running inside restricted iframe or browser environments.
if (typeof window !== 'undefined') {
  try {
    let isNativeWorking = false;
    if ('BarcodeDetector' in window && typeof (window as any).BarcodeDetector === 'function') {
      try {
        const instance = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
        if (instance && typeof instance.detect === 'function') {
          isNativeWorking = true;
        }
      } catch (_) {
        isNativeWorking = false;
      }
    }

    if (!isNativeWorking) {
      class SafeBarcodeDetector {
        constructor() {}
        detect() {
          return Promise.resolve([]);
        }
        static getSupportedFormats() {
          return Promise.resolve(['qr_code', 'code_128', 'ean_13', 'ean_8']);
        }
      }

      try {
        Object.defineProperty(window, 'BarcodeDetector', {
          value: SafeBarcodeDetector,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      } catch (_) {
        (window as any).BarcodeDetector = SafeBarcodeDetector;
      }
    }
  } catch (_) {
    // Ignore polyfill errors
  }
}

import App from './App.tsx';
import { CentralControlAppShell } from './components/centralControl/CentralControlAppShell.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';
import './index.css';
import { isAndroidNative, isElectronDesktop } from './utils/platform';

// Register Service Worker for Instant PWA Web App Installation in production only.
// In Vite dev mode, actively clean up any stale SW/caches so Vite dep chunks are never served stale.
if (typeof window !== 'undefined' && 'serviceWorker' in navigator && !isAndroidNative() && !isElectronDesktop()) {
  if (import.meta.env.DEV) {
    navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const reg of regs) {
        void reg.unregister();
      }
    }).catch(() => {});
    if ('caches' in window) {
      caches.keys().then((keys) => {
        for (const key of keys) {
          void caches.delete(key);
        }
      }).catch(() => {});
    }
  } else {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('Service Worker registration skipped:', err);
      });
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <CentralControlAppShell>
        <App />
      </CentralControlAppShell>
    </ThemeProvider>
  </StrictMode>,
);

