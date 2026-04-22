const AUTH_STORAGE_KEY = 'metacells.auth.session';
let inFlightRefreshPromise = null;
let cachedAppAuthConfig = null;
let inFlightAppAuthConfigPromise = null;

function canUseWindow() {
  return typeof window !== 'undefined';
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function safeJsonParse(text) {
  try {
    return JSON.parse(String(text || ''));
  } catch (_error) {
    return null;
  }
}

function normalizeAppAuthConfig(config) {
  const source = config && typeof config === 'object' ? config : {};
  return {
    enabled: source.enabled === true,
    required: source.required === true,
    configured: source.configured === true,
    provider: normalizeText(source.provider),
    loginPath: normalizeText(source.loginPath) || '/api/auth/google/start',
    callbackPath: normalizeText(source.callbackPath) || '/auth/callback',
  };
}

export function readStoredAuthSession() {
  if (!canUseWindow() || !window.localStorage) return null;
  const parsed = safeJsonParse(window.localStorage.getItem(AUTH_STORAGE_KEY));
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    accessToken: normalizeText(parsed.accessToken),
    refreshToken: normalizeText(parsed.refreshToken),
    expiresAt: normalizeText(parsed.expiresAt),
    user: parsed.user && typeof parsed.user === 'object' ? { ...parsed.user } : null,
  };
}

export function writeStoredAuthSession(session) {
  if (!canUseWindow() || !window.localStorage) return;
  const source = session && typeof session === 'object' ? session : {};
  window.localStorage.setItem(
    AUTH_STORAGE_KEY,
    JSON.stringify({
      accessToken: normalizeText(source.accessToken),
      refreshToken: normalizeText(source.refreshToken),
      expiresAt: normalizeText(source.expiresAt),
      user: source.user && typeof source.user === 'object' ? { ...source.user } : null,
    }),
  );
}

export function clearStoredAuthSession() {
  if (!canUseWindow() || !window.localStorage) return;
  window.localStorage.removeItem(AUTH_STORAGE_KEY);
}

export function getStoredAccessToken() {
  const session = readStoredAuthSession();
  return normalizeText(session && session.accessToken);
}

export function readCachedAppAuthConfig() {
  return cachedAppAuthConfig ? { ...cachedAppAuthConfig } : null;
}

export function writeCachedAppAuthConfig(config) {
  cachedAppAuthConfig = normalizeAppAuthConfig(config);
  return readCachedAppAuthConfig();
}

export async function fetchAppAuthConfig(options = {}) {
  const force = options && options.force === true;
  if (!force && cachedAppAuthConfig) {
    return readCachedAppAuthConfig();
  }
  if (!force && inFlightAppAuthConfigPromise) {
    return inFlightAppAuthConfigPromise;
  }

  inFlightAppAuthConfigPromise = (async () => {
    const response = await fetch('/api/auth/config');
    if (!response.ok) {
      throw new Error('Failed to load auth configuration');
    }
    const payload = safeJsonParse(await response.text()) || {};
    return writeCachedAppAuthConfig(payload);
  })().finally(() => {
    inFlightAppAuthConfigPromise = null;
  });

  return inFlightAppAuthConfigPromise;
}

function isProtectedAppAssetPath(pathname) {
  const normalizedPath = normalizeText(pathname);
  if (!normalizedPath) return false;
  return (
    /^\/artifacts\/[^/?#]+$/i.test(normalizedPath) ||
    /^\/api\/generated-attachments\/download$/i.test(normalizedPath)
  );
}

export function buildAppAuthAssetUrl(input, session = null) {
  const raw = normalizeText(input);
  if (!raw) return '';

  const accessToken = normalizeText(
    session && typeof session === 'object' ? session.accessToken : getStoredAccessToken(),
  );
  if (!accessToken) return raw;

  const baseOrigin =
    canUseWindow() && window.location && window.location.origin
      ? window.location.origin
      : 'http://localhost';
  let parsed = null;
  try {
    parsed = new URL(raw, baseOrigin);
  } catch (_error) {
    return raw;
  }

  const isRelative = !/^[a-z][a-z0-9+.-]*:/i.test(raw);
  const isSameOrigin =
    isRelative ||
    (canUseWindow() && window.location && parsed.origin === window.location.origin);
  if (!isSameOrigin || !isProtectedAppAssetPath(parsed.pathname)) {
    return raw;
  }
  if (!normalizeText(parsed.searchParams.get('access_token'))) {
    parsed.searchParams.set('access_token', accessToken);
  }

  if (isRelative && (!canUseWindow() || parsed.origin === baseOrigin)) {
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  return parsed.toString();
}

export function buildAuthorizedHeaders(headers = {}) {
  const nextHeaders = new Headers(headers);
  const accessToken = getStoredAccessToken();
  if (accessToken && !nextHeaders.has('Authorization')) {
    nextHeaders.set('Authorization', `Bearer ${accessToken}`);
  }
  return nextHeaders;
}

async function refreshAccessToken() {
  const session = readStoredAuthSession();
  const refreshToken = normalizeText(session && session.refreshToken);
  if (!refreshToken) {
    throw new Error('Refresh token is missing');
  }
  const response = await fetch('/api/auth/refresh', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      refreshToken,
    }),
  });
  const payload = safeJsonParse(await response.text()) || {};
  if (!response.ok) {
    clearStoredAuthSession();
    throw new Error(
      normalizeText(payload.error) || 'Failed to refresh authentication session',
    );
  }

  const nextSession = {
    accessToken: normalizeText(payload.accessToken),
    refreshToken: normalizeText(payload.refreshToken || refreshToken),
    expiresAt: normalizeText(payload.expiresAt),
    user: payload.user && typeof payload.user === 'object' ? payload.user : null,
  };
  writeStoredAuthSession(nextSession);
  return nextSession;
}

export async function ensureFreshAuthSession() {
  if (!inFlightRefreshPromise) {
    inFlightRefreshPromise = refreshAccessToken().finally(() => {
      inFlightRefreshPromise = null;
    });
  }
  return inFlightRefreshPromise;
}

export async function fetchWithAppAuth(input, init = {}, options = {}) {
  const shouldRetryOnUnauthorized = options.retryOnUnauthorized !== false;
  let authConfig = readCachedAppAuthConfig();
  if (!getStoredAccessToken() && canUseWindow() && !authConfig) {
    try {
      authConfig = await fetchAppAuthConfig();
    } catch (_error) {}
  }

  if (
    authConfig &&
    authConfig.enabled === true &&
    !getStoredAccessToken() &&
    normalizeText(readStoredAuthSession()?.refreshToken)
  ) {
    try {
      await ensureFreshAuthSession();
    } catch (_error) {}
  }

  if (
    authConfig &&
    authConfig.enabled === true &&
    !getStoredAccessToken() &&
    !normalizeText(readStoredAuthSession()?.refreshToken)
  ) {
    const error = new Error('Access token is required');
    error.reason = 'Access token is required';
    error.error = 'unauthorized';
    error.statusCode = 401;
    throw error;
  }

  const firstResponse = await fetch(input, {
    ...init,
    headers: buildAuthorizedHeaders(init && init.headers),
  });
  if (
    firstResponse.status !== 401 ||
    !shouldRetryOnUnauthorized ||
    !normalizeText(readStoredAuthSession()?.refreshToken)
  ) {
    return firstResponse;
  }

  try {
    await ensureFreshAuthSession();
  } catch (_error) {
    return firstResponse;
  }

  return fetch(input, {
    ...init,
    headers: buildAuthorizedHeaders(init && init.headers),
  });
}

export const __testing = {
  reset() {
    inFlightRefreshPromise = null;
    cachedAppAuthConfig = null;
    inFlightAppAuthConfigPromise = null;
  },
};
