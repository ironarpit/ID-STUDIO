import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  ResolvedTheme,
  THEME_STORAGE_KEY,
  THEME_SYNC_EVENT,
  ThemePreference,
  applyThemeToDocument,
  getSystemPrefersDark,
  normalizeThemePreference,
  readStoredThemePreference,
  resolveTheme,
  writeStoredThemePreference,
} from '../utils/theme';

interface ThemeContextValue {
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  isDarkMode: boolean;
  systemPrefersDark: boolean;
  setThemePreference: (pref: ThemePreference) => void;
  toggleLightDark: () => void;
  syncThemeFromStorage: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [themePreference, setThemePreferenceState] = useState<ThemePreference>(() =>
    readStoredThemePreference()
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    getSystemPrefersDark()
  );

  const resolvedTheme = useMemo(
    () => resolveTheme(themePreference, systemPrefersDark),
    [themePreference, systemPrefersDark]
  );
  const isDarkMode = resolvedTheme === 'dark';

  // Apply theme synchronously whenever preference or OS dark preference changes
  useEffect(() => {
    applyThemeToDocument(themePreference, systemPrefersDark);
  }, [themePreference, systemPrefersDark]);

  // Listen dynamically for OS color-scheme changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemPrefersDark(Boolean(mediaQuery.matches));

    const handleChange = (event: MediaQueryListEvent | { matches: boolean }) => {
      setSystemPrefersDark(Boolean(event.matches));
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }

    // Legacy fallback for older Android WebView builds
    if (typeof (mediaQuery as any).addListener === 'function') {
      (mediaQuery as any).addListener(handleChange);
      return () => (mediaQuery as any).removeListener(handleChange);
    }

    return undefined;
  }, []);

  // Listen for cross-tab localStorage changes or backup restore sync events
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === THEME_STORAGE_KEY) {
        setThemePreferenceState(readStoredThemePreference());
      }
    };

    const handleThemeSync = () => {
      setThemePreferenceState(readStoredThemePreference());
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener(THEME_SYNC_EVENT, handleThemeSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(THEME_SYNC_EVENT, handleThemeSync);
    };
  }, []);

  const setThemePreference = useCallback(
    (pref: ThemePreference) => {
      const normalized = normalizeThemePreference(pref);
      const currentSysDark = getSystemPrefersDark();
      setSystemPrefersDark(currentSysDark);
      setThemePreferenceState(normalized);
      writeStoredThemePreference(normalized);
      applyThemeToDocument(normalized, currentSysDark);
    },
    []
  );

  const toggleLightDark = useCallback(() => {
    const next: ThemePreference = isDarkMode ? 'light' : 'dark';
    setThemePreference(next);
  }, [isDarkMode, setThemePreference]);

  const syncThemeFromStorage = useCallback(() => {
    const stored = readStoredThemePreference();
    const currentSysDark = getSystemPrefersDark();
    setSystemPrefersDark(currentSysDark);
    setThemePreferenceState(stored);
    applyThemeToDocument(stored, currentSysDark);
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      themePreference,
      resolvedTheme,
      isDarkMode,
      systemPrefersDark,
      setThemePreference,
      toggleLightDark,
      syncThemeFromStorage,
    }),
    [
      themePreference,
      resolvedTheme,
      isDarkMode,
      systemPrefersDark,
      setThemePreference,
      toggleLightDark,
      syncThemeFromStorage,
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    const fallbackPref = readStoredThemePreference();
    const sysDark = getSystemPrefersDark();
    const resolved = resolveTheme(fallbackPref, sysDark);
    return {
      themePreference: fallbackPref,
      resolvedTheme: resolved,
      isDarkMode: resolved === 'dark',
      systemPrefersDark: sysDark,
      setThemePreference: (pref) => {
        const norm = normalizeThemePreference(pref);
        writeStoredThemePreference(norm);
        applyThemeToDocument(norm, getSystemPrefersDark());
      },
      toggleLightDark: () => {
        const next: ThemePreference = resolved === 'dark' ? 'light' : 'dark';
        writeStoredThemePreference(next);
        applyThemeToDocument(next, getSystemPrefersDark());
      },
      syncThemeFromStorage: () => {
        const stored = readStoredThemePreference();
        applyThemeToDocument(stored, getSystemPrefersDark());
      },
    };
  }
  return ctx;
}
