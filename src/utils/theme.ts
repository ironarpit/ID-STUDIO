export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'stockscan_theme';
export const THEME_SYNC_EVENT = 'idstudio-theme-sync';

export interface ThemePaletteTokens {
  mainBackground: string;
  cardSurface: string;
  primaryText: string;
  secondaryText: string;
  primaryButtonBg: string;
  primaryButtonText: string;
  primaryButtonHoverBg: string;
  border: string;
  inputBackground: string;
  inputText: string;
  navigationBackground: string;
  navigationText: string;
  navigationSecondaryText: string;
  navigationBorder: string;
}

export const THEME_PALETTE: Record<ResolvedTheme, ThemePaletteTokens> = {
  light: {
    mainBackground: '#F1F3F5',
    cardSurface: '#FFFFFF',
    primaryText: '#171D2A',
    secondaryText: '#64748B',
    primaryButtonBg: '#171D2A',
    primaryButtonText: '#FFFFFF',
    primaryButtonHoverBg: '#252E42',
    border: '#E2E8F0',
    inputBackground: '#FFFFFF',
    inputText: '#171D2A',
    navigationBackground: '#171D2A',
    navigationText: '#F8FAFC',
    navigationSecondaryText: '#CBD5E1',
    navigationBorder: '#334155',
  },
  dark: {
    mainBackground: '#0B0F19',
    cardSurface: '#171D2A',
    primaryText: '#F8FAFC',
    secondaryText: '#CBD5E1',
    primaryButtonBg: '#CBD5E1',
    primaryButtonText: '#171D2A',
    primaryButtonHoverBg: '#E2E8F0',
    border: '#334155',
    inputBackground: '#131927',
    inputText: '#F8FAFC',
    navigationBackground: '#171D2A',
    navigationText: '#F8FAFC',
    navigationSecondaryText: '#CBD5E1',
    navigationBorder: '#334155',
  },
};

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (raw === 'light' || raw === 'dark' || raw === 'system') {
    return raw;
  }
  return 'system';
}

export function readStoredThemePreference(
  storage?: Pick<Storage, 'getItem'> | null
): ThemePreference {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
        ? window.localStorage
        : null;
    if (!target) return 'system';
    return normalizeThemePreference(target.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function writeStoredThemePreference(
  preference: ThemePreference,
  storage?: Pick<Storage, 'setItem'> | null
): boolean {
  const normalized = normalizeThemePreference(preference);
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined'
        ? window.localStorage
        : null;
    if (!target) return false;
    target.setItem(THEME_STORAGE_KEY, normalized);
    return true;
  } catch {
    return false;
  }
}

export function getSystemPrefersDark(
  matchMediaFn?: ((query: string) => { matches: boolean }) | null
): boolean {
  try {
    const fn =
      matchMediaFn !== undefined
        ? matchMediaFn
        : typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia.bind(window)
        : null;
    if (!fn) return false;
    return Boolean(fn('(prefers-color-scheme: dark)').matches);
  } catch {
    return false;
  }
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean
): ResolvedTheme {
  const normalized = normalizeThemePreference(preference);
  if (normalized === 'dark') return 'dark';
  if (normalized === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function applyThemeToDocument(
  preference: ThemePreference,
  systemPrefersDark: boolean,
  doc?: Document | null
): ResolvedTheme {
  const resolved = resolveTheme(preference, systemPrefersDark);
  const targetDoc = doc !== undefined ? doc : typeof document !== 'undefined' ? document : null;
  if (!targetDoc || !targetDoc.documentElement) {
    return resolved;
  }

  const root = targetDoc.documentElement;
  const palette = THEME_PALETTE[resolved];

  root.classList.toggle('dark', resolved === 'dark');
  root.dataset.theme = resolved;
  root.dataset.themePreference = normalizeThemePreference(preference);
  root.style.colorScheme = resolved;
  root.style.backgroundColor = palette.mainBackground;

  const themeMeta = targetDoc.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', palette.navigationBackground);
  }

  return resolved;
}

export function notifyThemeStorageSynced(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_SYNC_EVENT));
  }
}
