import { rpc } from '../../../../lib/rpc-client.js';

const SETTINGS_TTL_MS = 15000;
const WORKBOOK_THEME_STORAGE_KEY = 'metacells.workbookTheme';

export const DEFAULT_WORKBOOK_THEME = 'minimal';
export const WORKBOOK_THEME_OPTIONS = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'productive', label: 'Productive' },
];

let settingsCache = {
  data: null,
  promise: null,
  expiresAt: 0,
};

function hasFreshCache(entry) {
  return !!entry && entry.data && entry.expiresAt > Date.now();
}

export function normalizeWorkbookTheme(value) {
  const theme = String(value || '').trim().toLowerCase();
  if (theme === 'dark' || theme === 'minimal' || theme === 'productive') return theme;
  return DEFAULT_WORKBOOK_THEME;
}

export function applyWorkbookTheme(theme) {
  const nextTheme = normalizeWorkbookTheme(theme);
  if (typeof document === 'undefined') return nextTheme;
  document.documentElement.setAttribute('data-theme', nextTheme);
  if (document.body) {
    document.body.setAttribute('data-theme', nextTheme);
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(WORKBOOK_THEME_STORAGE_KEY, nextTheme);
    } catch (_error) {}
  }
  return nextTheme;
}

export function applyWorkbookThemeFromSettings(settings) {
  const workbookUi =
    settings && typeof settings === 'object' && settings.workbookUi
      ? settings.workbookUi
      : null;
  return applyWorkbookTheme(workbookUi && workbookUi.theme);
}

export function invalidateSettingsCache() {
  settingsCache = {
    data: null,
    promise: null,
    expiresAt: 0,
  };
}

export function fetchSettingsCached(options = {}) {
  const force = !!(options && options.force);
  if (!force && hasFreshCache(settingsCache)) {
    return Promise.resolve(settingsCache.data);
  }
  if (!force && settingsCache.promise) {
    return settingsCache.promise;
  }
  const request = rpc('settings.get')
    .then((data) => {
      applyWorkbookThemeFromSettings(data);
      settingsCache = {
        data,
        promise: null,
        expiresAt: Date.now() + SETTINGS_TTL_MS,
      };
      return data;
    })
    .catch((error) => {
      settingsCache.promise = null;
      throw error;
    });
  settingsCache.promise = request;
  return request;
}
