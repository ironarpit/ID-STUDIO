import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  THEME_PALETTE,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getSystemPrefersDark,
  normalizeThemePreference,
  readStoredThemePreference,
  resolveTheme,
  writeStoredThemePreference,
} from '../src/utils/theme';

test('THEME_PALETTE matches exact Light and Dark hex specifications', () => {
  assert.deepEqual(THEME_PALETTE.light, {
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
  });

  assert.deepEqual(THEME_PALETTE.dark, {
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
  });
});

test('normalizeThemePreference defaults unset or invalid values to system', () => {
  assert.equal(normalizeThemePreference('light'), 'light');
  assert.equal(normalizeThemePreference('dark'), 'dark');
  assert.equal(normalizeThemePreference('system'), 'system');
  assert.equal(normalizeThemePreference(null), 'system');
  assert.equal(normalizeThemePreference(undefined), 'system');
  assert.equal(normalizeThemePreference('sepia'), 'system');
});

test('resolveTheme handles Light, Dark, and dynamic System Default states', () => {
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('light', false), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('dark', true), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
});

test('readStoredThemePreference and writeStoredThemePreference persist safely and handle restricted storage', () => {
  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };

  assert.equal(readStoredThemePreference(mockStorage), 'system');

  assert.equal(writeStoredThemePreference('dark', mockStorage), true);
  assert.equal(mem.get(THEME_STORAGE_KEY), 'dark');
  assert.equal(readStoredThemePreference(mockStorage), 'dark');

  assert.equal(writeStoredThemePreference('light', mockStorage), true);
  assert.equal(readStoredThemePreference(mockStorage), 'light');

  assert.equal(writeStoredThemePreference('system', mockStorage), true);
  assert.equal(readStoredThemePreference(mockStorage), 'system');

  const throwingStorage = {
    getItem: () => {
      throw new Error('Quota/Security error');
    },
    setItem: () => {
      throw new Error('Quota/Security error');
    },
  };
  assert.equal(readStoredThemePreference(throwingStorage), 'system');
  assert.equal(writeStoredThemePreference('dark', throwingStorage), false);
});

test('getSystemPrefersDark evaluates matchMedia cleanly', () => {
  assert.equal(getSystemPrefersDark(() => ({ matches: true })), true);
  assert.equal(getSystemPrefersDark(() => ({ matches: false })), false);
  assert.equal(
    getSystemPrefersDark(() => {
      throw new Error('Unsupported');
    }),
    false
  );
});

test('applyThemeToDocument updates root class, dataset, colorScheme, backgroundColor, and theme-color meta', () => {
  const classes = new Set<string>();
  const metaAttrs: Record<string, string> = { content: '#000000' };
  const mockDoc = {
    documentElement: {
      classList: {
        toggle: (cls: string, force?: boolean) => {
          if (force) classes.add(cls);
          else classes.delete(cls);
          return classes.has(cls);
        },
      },
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
    },
    querySelector: (selector: string) =>
      selector === 'meta[name="theme-color"]'
        ? {
            setAttribute: (k: string, v: string) => {
              metaAttrs[k] = v;
            },
          }
        : null,
  } as unknown as Document;

  const darkResult = applyThemeToDocument('system', true, mockDoc);
  assert.equal(darkResult, 'dark');
  assert.equal(classes.has('dark'), true);
  assert.equal(mockDoc.documentElement.dataset.theme, 'dark');
  assert.equal(mockDoc.documentElement.dataset.themePreference, 'system');
  assert.equal(mockDoc.documentElement.style.colorScheme, 'dark');
  assert.equal(mockDoc.documentElement.style.backgroundColor, '#0B0F19');
  assert.equal(metaAttrs.content, '#171D2A');

  const lightResult = applyThemeToDocument('light', true, mockDoc);
  assert.equal(lightResult, 'light');
  assert.equal(classes.has('dark'), false);
  assert.equal(mockDoc.documentElement.dataset.theme, 'light');
  assert.equal(mockDoc.documentElement.dataset.themePreference, 'light');
  assert.equal(mockDoc.documentElement.style.colorScheme, 'light');
  assert.equal(mockDoc.documentElement.style.backgroundColor, '#F1F3F5');
  assert.equal(metaAttrs.content, '#171D2A');
});

test('Tailwind v4 dark custom variant and pre-paint bootstrap script exist in source files', () => {
  const indexCss = fs.readFileSync(path.join(process.cwd(), 'src/index.css'), 'utf8');
  assert.match(indexCss, /@custom-variant\s+dark\s+\(&:where\(\.dark,\s*\.dark\s*\*\)\);/);

  const indexHtml = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.match(indexHtml, /stockscan_theme/);
  assert.match(indexHtml, /prefers-color-scheme:\s*dark/);

  const settingsModal = fs.readFileSync(
    path.join(process.cwd(), 'src/components/AdminSettingsModal.tsx'),
    'utf8'
  );
  assert.match(settingsModal, /Light Mode/);
  assert.match(settingsModal, /Dark Mode/);
  assert.match(settingsModal, /System Default/);
  assert.doesNotMatch(settingsModal, /<BarcodeOverridesManager[^>]*isDarkMode=\{false\}/);
});
