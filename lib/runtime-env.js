import { getPublicAppBaseUrl } from './service-defaults.js';

export const isServer = typeof window === 'undefined';
export const isClient = !isServer;
export const isDevelopment =
  typeof process !== 'undefined' ? process.env.NODE_ENV !== 'production' : true;
export const isProduction =
  typeof process !== 'undefined' ? process.env.NODE_ENV === 'production' : false;

function normalizeEnvText(value) {
  return String(value == null ? '' : value).trim();
}

function envFlagEnabled(name) {
  if (typeof process === 'undefined' || !process || !process.env) return false;
  return /^(1|true|yes|on)$/i.test(normalizeEnvText(process.env[name]));
}

export function isDesktopRuntime() {
  return envFlagEnabled('METACELLS_DESKTOP_RUNTIME');
}

export function isLocalWebRuntime() {
  return envFlagEnabled('METACELLS_LOCAL_WEB_RUNTIME');
}

export function defer(fn) {
  setTimeout(fn, 0);
}

export function delay(fn, ms) {
  return setTimeout(fn, ms);
}

export function interval(fn, ms) {
  return setInterval(fn, ms);
}

export function clearDelay(id) {
  clearTimeout(id);
}

export function clearIntervalTimer(id) {
  clearInterval(id);
}

export function absoluteUrl(pathname) {
  const rootUrl = getPublicAppBaseUrl();
  return rootUrl.replace(/\/+$/, '') + '/' + String(pathname || '').replace(/^\/+/, '');
}
