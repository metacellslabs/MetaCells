import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buildAppApiUrl,
  clearStoredAuthSession,
  ensureFreshAuthSession,
  fetchAppAuthConfig,
  fetchWithAppAuth,
  readStoredAuthSession,
  writeStoredAuthSession,
} from '../../../lib/auth-client.js';
import { closeWorkbookEventSocket } from '../../../lib/transport/ws-client.js';
import { useLocation, useNavigate } from './router.jsx';
import { MetaCellsLogo } from './components/MetaCellsLogo.jsx';
import { isTauriDesktopApp } from '../metacell/runtime/browser-runtime.js';

const AuthContext = createContext(null);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeUsername(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/[-_]{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 30)
    .replace(/[-_]+$/g, '');
}

function buildCurrentRelativeUrl(location) {
  const source = location && typeof location === 'object' ? location : {};
  return `${normalizeText(source.pathname || '/') || '/'}${normalizeText(source.search)}${normalizeText(source.hash)}`;
}

function consumeOneTimeTokenFromCurrentUrl() {
  if (typeof window === 'undefined' || !window.location) return null;
  let url = null;
  try {
    url = new URL(window.location.href);
  } catch (_error) {
    return null;
  }
  const oneTimeToken = normalizeText(
    url.searchParams.get('one_time_token') ||
      url.searchParams.get('oneTimeToken') ||
      url.searchParams.get('ott'),
  );
  if (!oneTimeToken) return null;
  url.searchParams.delete('one_time_token');
  url.searchParams.delete('oneTimeToken');
  url.searchParams.delete('ott');
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
  return oneTimeToken;
}

async function exchangeOneTimeTokenFromCurrentUrl() {
  const token = consumeOneTimeTokenFromCurrentUrl();
  if (!token) return null;
  const response = await fetch(buildAppApiUrl('/api/auth/one-time/exchange'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      normalizeText(payload && payload.error) || 'Failed to exchange one-time token',
    );
  }
  const session = {
    accessToken: normalizeText(payload && payload.accessToken),
    refreshToken: normalizeText(payload && payload.refreshToken),
    expiresAt: normalizeText(payload && payload.expiresAt),
    user: payload && payload.user && typeof payload.user === 'object' ? payload.user : null,
  };
  writeStoredAuthSession(session);
  return session;
}

function isSafeRelativeAppPath(value) {
  const normalized = normalizeText(value);
  return Boolean(normalized) && normalized.startsWith('/') && !normalized.startsWith('//');
}

function buildFirstSignInBillingPath(returnTo) {
  if (isTauriDesktopApp()) return '/settings?tab=ai';
  const normalizedReturnTo = isSafeRelativeAppPath(returnTo) ? normalizeText(returnTo) : '/';
  if (isMarketplaceWorkbookExperimentPath(normalizedReturnTo)) {
    return normalizedReturnTo;
  }
  const pathname = normalizedReturnTo.split('?')[0].split('#')[0] || '/';
  if (pathname === '/billing' || pathname.startsWith('/billing/')) {
    return normalizedReturnTo;
  }
  const params = new URLSearchParams();
  params.set('first_signin', '1');
  params.set('return_to', normalizedReturnTo);
  return `/billing/top-up?${params.toString()}`;
}

function shouldShowFirstSignInBilling(user, returnTo) {
  if (isTauriDesktopApp()) return false;
  if (!(user && user.firstSignIn === true)) return false;
  const normalizedReturnTo = isSafeRelativeAppPath(returnTo) ? normalizeText(returnTo) : '/';
  if (isMarketplaceWorkbookExperimentPath(normalizedReturnTo)) return false;
  const pathname = normalizedReturnTo.split('?')[0].split('#')[0] || '/';
  return !(pathname === '/billing' || pathname.startsWith('/billing/'));
}

export function isMarketplaceWorkbookExperimentPath(value) {
  const normalized = normalizeText(value);
  if (!isSafeRelativeAppPath(normalized)) return false;
  const [pathAndSearch] = normalized.split('#');
  const [pathname, search = ''] = String(pathAndSearch || '').split('?');
  const segments = String(pathname || '/').split('/').filter(Boolean);
  if (segments[0] !== 'marketplace') return false;
  if (segments.length === 2 && segments[1]) return true;
  if (
    segments.length === 3 &&
    (segments[1] === 'workbook' || segments[1] === 'workbooks') &&
    segments[2]
  ) {
    return true;
  }
  if (segments.length !== 1) return false;
  const params = new URLSearchParams(search);
  return Boolean(
    normalizeText(
      params.get('workbookId') || params.get('workbook') || params.get('workbookSlug'),
    ),
  );
}

async function fetchAuthConfig() {
  return fetchAppAuthConfig();
}

async function fetchCurrentUser() {
  const response = await fetchWithAppAuth(
    '/api/auth/session',
    { cache: 'no-store' },
    {
      retryOnUnauthorized: true,
    },
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      normalizeText(payload && payload.error) || 'Failed to load current user',
    );
  }
  return payload;
}

function AuthScreen({ loading, misconfigured, onLogin }) {
  return (
    <main className="home-page home-page--auth">
      <section className="home-card auth-card">
        <div className="auth-card__brand">
          <MetaCellsLogo className="auth-card__logo" decorative />
          <p className="auth-card__motto">Build intelligent workbooks without leaving MetaCells.</p>
        </div>
        <div className="home-section-head auth-card__head">
          <h2>Sign in</h2>
        </div>
        {loading ? (
          <div className="auth-card__loading" aria-live="polite">
            <div
              className="auth-card__progress"
              role="progressbar"
              aria-label="Checking your session"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <span className="auth-card__progress-bar" />
            </div>
            <p className="home-empty-note">Checking your session...</p>
          </div>
        ) : (
          <p className="home-empty-note">
            {misconfigured
              ? 'Google sign-in is enabled but not fully configured on the server.'
              : 'Continue with your Google account.'}
          </p>
        )}
        {!loading && !misconfigured ? (
          <button
            type="button"
            className="settings-primary-button auth-card__button"
            onClick={onLogin}
          >
            Continue with Google
          </button>
        ) : null}
      </section>
    </main>
  );
}

function UsernameScreen({ suggestedUsername, submitting, errorText, onSubmit }) {
  const [username, setUsername] = useState(() => normalizeUsername(suggestedUsername) || 'builder');

  useEffect(() => {
    const nextUsername = normalizeUsername(suggestedUsername);
    if (nextUsername) setUsername(nextUsername);
  }, [suggestedUsername]);

  const normalizedUsername = normalizeUsername(username);
  const canSubmit = normalizedUsername.length >= 3 && !submitting;

  return (
    <main className="home-page home-page--auth">
      <section className="home-card auth-card username-card">
        <div className="auth-card__brand">
          <MetaCellsLogo className="auth-card__logo" decorative />
          <p className="auth-card__motto">Choose your public MetaCells namespace.</p>
        </div>
        <div className="home-section-head auth-card__head">
          <h2>Choose username</h2>
        </div>
        <form
          className="username-card__form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) onSubmit(normalizedUsername);
          }}
        >
          <label className="workbook-publish-field username-card__field">
            <span>Username</span>
            <div className="username-card__input-row">
              <span className="username-card__prefix">@</span>
              <input
                className="app-dialog-input username-card__input"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                minLength={3}
                maxLength={30}
                pattern="[a-zA-Z0-9_-]+"
                autoComplete="username"
                required
              />
            </div>
          </label>
          <p className="home-empty-note username-card__note">
            Your username is used as the namespace for formulas and workbooks you publish to Hub.
          </p>
          {errorText ? (
            <p className="home-empty-note username-card__error" role="alert">
              {errorText}
            </p>
          ) : null}
          <button
            type="submit"
            className="settings-primary-button auth-card__button"
            disabled={!canSubmit}
          >
            {submitting ? 'Saving...' : `Continue as @${normalizedUsername || 'username'}`}
          </button>
        </form>
      </section>
    </main>
  );
}

export function AuthProvider({ children }) {
  const [config, setConfig] = useState({
    enabled: false,
    configured: false,
    loginPath: '/api/auth/google/start',
  });
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState(() => readStoredAuthSession());
  const [suggestedUsername, setSuggestedUsername] = useState('');

  const hydrateSession = useCallback(async () => {
    const authConfig = await fetchAuthConfig();
    setConfig(authConfig || {});
    if (!authConfig || authConfig.enabled !== true) {
      setReady(true);
      return;
    }

    const stored = (await exchangeOneTimeTokenFromCurrentUrl()) || readStoredAuthSession();
    if (!stored || (!stored.accessToken && !stored.refreshToken)) {
      setSession(null);
      setReady(true);
      return;
    }

    try {
      if (!stored.accessToken && stored.refreshToken) {
        const refreshed = await ensureFreshAuthSession();
        setSession(refreshed);
      }
      const payload = await fetchCurrentUser();
      setSuggestedUsername(normalizeUsername(payload && payload.suggestedUsername));
      const nextSession = {
        ...(readStoredAuthSession() || stored || {}),
        user: payload && payload.user ? payload.user : null,
      };
      writeStoredAuthSession(nextSession);
      setSession(nextSession);
    } catch (_error) {
      clearStoredAuthSession();
      setSession(null);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    hydrateSession().catch(() => {
      setReady(true);
    });
  }, [hydrateSession]);

  useEffect(() => {
    if (config.enabled !== true) return;
    closeWorkbookEventSocket();
  }, [config.enabled, session && session.accessToken]);

  const login = useCallback((returnTo, provider = '') => {
    if (typeof window === 'undefined') return;
    const finalReturnTo = normalizeText(returnTo) || '/';
    const callbackUrl = new URL('/auth/callback', window.location.origin);
    callbackUrl.searchParams.set('return_to', finalReturnTo);
    const normalizedProvider = normalizeText(provider).toLowerCase();
    const loginPaths =
      config && config.loginPaths && typeof config.loginPaths === 'object'
        ? config.loginPaths
        : {};
    const selectedLoginPath =
      normalizeText(loginPaths[normalizedProvider]) ||
      normalizeText(config && config.loginPath) ||
      '/api/auth/google/start';
    const loginBaseUrl = buildAppApiUrl(selectedLoginPath);
    const authUrl = new URL(
      selectedLoginPath,
      /^https?:\/\//i.test(String(loginBaseUrl || '')) ? loginBaseUrl : window.location.origin,
    );
    authUrl.searchParams.set('clientType', 'web');
    authUrl.searchParams.set('returnTo', callbackUrl.toString());
    window.location.assign(authUrl.toString());
  }, [config]);

  const logout = useCallback(async () => {
    clearStoredAuthSession();
    setSession(null);
    setSuggestedUsername('');
    closeWorkbookEventSocket();
    try {
      await fetch(buildAppApiUrl('/api/auth/logout'), { method: 'POST' });
    } catch (_error) {}
  }, []);

  const deleteAccount = useCallback(async () => {
    const response = await fetchWithAppAuth(
      '/api/auth/delete-account',
      { method: 'POST', cache: 'no-store' },
      {
        retryOnUnauthorized: true,
      },
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        normalizeText(payload && payload.error) || 'Failed to delete account',
      );
    }
    clearStoredAuthSession();
    setSession(null);
    setSuggestedUsername('');
    closeWorkbookEventSocket();
    return payload;
  }, []);

  const completeAuthCallback = useCallback(async ({ accessToken, refreshToken, expiresAt }) => {
    const nextSession = {
      accessToken: normalizeText(accessToken),
      refreshToken: normalizeText(refreshToken),
      expiresAt: normalizeText(expiresAt),
      user: null,
    };
    writeStoredAuthSession(nextSession);
    setSession(nextSession);
    const payload = await fetchCurrentUser();
    setSuggestedUsername(normalizeUsername(payload && payload.suggestedUsername));
    const hydrated = {
      ...nextSession,
      user: payload && payload.user ? payload.user : null,
    };
    writeStoredAuthSession(hydrated);
    setSession(hydrated);
    closeWorkbookEventSocket();
    return hydrated;
  }, []);

  const setUsername = useCallback(async (username) => {
    const normalizedUsername = normalizeUsername(username);
    const response = await fetchWithAppAuth(
      '/api/auth/username',
      {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: normalizedUsername }),
      },
      {
        retryOnUnauthorized: true,
      },
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        normalizeText(payload && payload.error) || 'Failed to choose username',
      );
    }
    const current = readStoredAuthSession() || session || {};
    const nextSession = {
      ...current,
      user: payload && payload.user ? payload.user : current.user || null,
    };
    writeStoredAuthSession(nextSession);
    setSuggestedUsername('');
    setSession(nextSession);
    return nextSession.user;
  }, [session]);

  const value = useMemo(() => ({
    config,
    ready,
    enabled: config.enabled === true,
    configured: config.configured === true,
    authenticated: !!(session && session.user),
    session,
    user: session && session.user ? session.user : null,
    login,
    logout,
    deleteAccount,
    completeAuthCallback,
    setUsername,
    refreshSession: hydrateSession,
    suggestedUsername,
  }), [completeAuthCallback, config, deleteAccount, hydrateSession, login, logout, ready, session, setUsername, suggestedUsername]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error('useAuth requires AuthProvider');
  }
  return value;
}

export function canPublishToHub(auth) {
  return !!(
    auth &&
    auth.ready === true &&
    auth.authenticated === true &&
    auth.user &&
    normalizeUsername(auth.user.username)
  );
}

export function getHubPublishBlockedReason(auth) {
  if (canPublishToHub(auth)) return '';
  if (!auth || auth.ready !== true) {
    return 'Checking your Google sign-in status before publishing to Hub.';
  }
  if (auth.enabled === true && auth.configured === true) {
    if (auth.authenticated === true) {
      return 'Choose your MetaCells username before publishing to Hub.';
    }
    return 'Sign in with Google on /hub before publishing to Hub.';
  }
  if (auth.enabled === true) {
    return 'Google sign-in is enabled but not fully configured on the server.';
  }
  return 'Google sign-in on /hub is required before publishing to Hub.';
}

export function AuthGate({ children }) {
  const auth = useAuth();
  const location = useLocation();
  const currentUrl = buildCurrentRelativeUrl(location);
  const [usernameSubmitting, setUsernameSubmitting] = useState(false);
  const [usernameErrorText, setUsernameErrorText] = useState('');

  if (auth.ready !== true) {
    return <AuthScreen loading={true} misconfigured={false} onLogin={() => {}} />;
  }
  if (auth.enabled !== true) {
    return children;
  }
  if (['/auth/callback', '/__logo-icon'].includes(normalizeText(location.pathname))) {
    return children;
  }
  if (auth.authenticated) {
    if (
      !isTauriDesktopApp() &&
      !normalizeUsername(auth.user && auth.user.username)
    ) {
      return (
        <UsernameScreen
          suggestedUsername={auth.suggestedUsername || auth.user.name || auth.user.email}
          submitting={usernameSubmitting}
          errorText={usernameErrorText}
          onSubmit={(username) => {
            if (usernameSubmitting) return;
            setUsernameSubmitting(true);
            setUsernameErrorText('');
            auth
              .setUsername(username)
              .catch((error) => {
                setUsernameErrorText(
                  normalizeText(error && error.message) || 'Failed to choose username',
                );
              })
              .finally(() => {
                setUsernameSubmitting(false);
              });
          }}
        />
      );
    }
    return children;
  }
  if (isMarketplaceWorkbookExperimentPath(currentUrl)) {
    return children;
  }
  return (
    <AuthScreen
      loading={false}
      misconfigured={auth.configured !== true}
      onLogin={() => auth.login(currentUrl)}
    />
  );
}

export function AuthCallbackPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [errorText, setErrorText] = useState('');
  const completionStartedRef = useRef(false);

  useEffect(() => {
    if (auth.ready !== true || auth.enabled !== true) return;
    if (completionStartedRef.current) return;
    const hashParams = new URLSearchParams(
      String((typeof window !== 'undefined' && window.location.hash) || '').replace(/^#/, ''),
    );
    const result = normalizeText(hashParams.get('auth'));
    const accessToken = normalizeText(hashParams.get('access_token'));
    const refreshToken = normalizeText(hashParams.get('refresh_token'));
    const expiresAt = normalizeText(hashParams.get('expires_at'));
    const callbackError = normalizeText(hashParams.get('error'));
    const searchParams = new URLSearchParams(normalizeText(location.search).replace(/^\?/, ''));
    const returnTo = normalizeText(searchParams.get('return_to')) || '/';

    if (result === 'error' || callbackError) {
      setErrorText(callbackError || 'Google sign-in failed');
      return;
    }
    if (!accessToken || !refreshToken) {
      setErrorText('Google sign-in did not return an app session');
      return;
    }

    completionStartedRef.current = true;
    auth
      .completeAuthCallback({
        accessToken,
        refreshToken,
        expiresAt,
      })
      .then((session) => {
        const nextPath = shouldShowFirstSignInBilling(session && session.user, returnTo)
          ? buildFirstSignInBillingPath(returnTo)
          : returnTo;
        navigate(nextPath, { replace: true });
      })
      .catch((error) => {
        setErrorText(
          normalizeText(error && error.message) || 'Failed to finish sign-in',
        );
      });
  }, [auth, location.search, navigate]);

  return (
    <main className="home-page">
      <section className="home-card auth-card">
        <div className="home-section-head">
          <h2>{errorText ? 'Sign-in failed' : 'Signing you in...'}</h2>
        </div>
        <p className="home-empty-note">
          {errorText || 'Completing Google sign-in.'}
        </p>
        {errorText ? (
          <button
            type="button"
            className="settings-primary-button auth-card__button"
            onClick={() => auth.login('/')}
          >
            Try again
          </button>
        ) : null}
      </section>
    </main>
  );
}
