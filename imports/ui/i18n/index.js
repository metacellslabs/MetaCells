import { en } from './en.js';

export const DEFAULT_UI_LANGUAGE = 'en';

export const uiTextByLanguage = {
  en,
};

export function getUiText(key, params = {}, language = DEFAULT_UI_LANGUAGE) {
  const catalog = uiTextByLanguage[language] || uiTextByLanguage[DEFAULT_UI_LANGUAGE];
  const fallbackCatalog = uiTextByLanguage[DEFAULT_UI_LANGUAGE] || {};
  const value = Object.prototype.hasOwnProperty.call(catalog, key)
    ? catalog[key]
    : fallbackCatalog[key];

  if (typeof value === 'function') {
    return value(params || {});
  }
  if (value == null) {
    return key;
  }
  return String(value);
}

export const t = getUiText;
