import {
  APP_AUTH_GOOGLE_CALLBACK_PATH,
  appendAppAuthResultToReturnTarget,
  authenticateAccessToken,
  buildAppAuthCallbackUrl,
  exchangeOneTimeAccessToken,
  getAppAuthConfig,
  getPublicAppAuthConfig,
  isAppAuthEnabled,
  issueAppAuthSession,
  issueGoogleOauthState,
  normalizeAppAuthClientType,
  refreshAppAuthSession,
  resolveAppAuthReturnTarget,
  sanitizeAppUser,
  upsertGoogleUser,
  verifyGoogleOauthState,
} from './index.js';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const UNAUTHORIZED_STATUS = 401;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function parseBooleanEnv(value) {
  const normalized = normalizeText(value).toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(normalized);
}

function isLoopbackHost(value) {
  const normalized = normalizeText(value)
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

function readRequestHost(req) {
  const hostHeader = normalizeText(req && req.headers && req.headers.host);
  if (!hostHeader) return '';
  return normalizeText(hostHeader.split(':')[0]);
}

function readRemoteAddress(req) {
  return normalizeText(
    (req && req.socket && req.socket.remoteAddress) ||
      (req && req.ip) ||
      '',
  );
}

export function shouldBypassAppAuthForLocalDev(req) {
  const enabled = parseBooleanEnv(
    process.env.METACELLS_DEV_ALLOW_LOCAL_API_WITHOUT_AUTH,
  );
  if (!enabled) return false;
  if (normalizeText(process.env.NODE_ENV).toLowerCase() === 'production') {
    return false;
  }
  if (!isLoopbackHost(readRequestHost(req))) return false;
  if (!isLoopbackHost(readRemoteAddress(req))) return false;
  return true;
}

export function readBearerToken(req) {
  const header = normalizeText(req && req.headers && req.headers.authorization);
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? normalizeText(match[1]) : '';
}

function readQueryAccessToken(req) {
  const explicitQuery =
    req && req.query && typeof req.query === 'object' ? req.query : null;
  const candidate =
    normalizeText(explicitQuery && (explicitQuery.access_token || explicitQuery.accessToken));
  if (candidate) return candidate;

  const requestUrl = normalizeText(req && req.url);
  if (!requestUrl) return '';
  try {
    const parsed = new URL(requestUrl, 'http://localhost');
    return normalizeText(
      parsed.searchParams.get('access_token') || parsed.searchParams.get('accessToken'),
    );
  } catch (_error) {
    return '';
  }
}

export function readAccessTokenFromRequest(req, options = {}) {
  const allowQueryToken = options && options.allowQueryToken === true;
  return readBearerToken(req) || (allowQueryToken ? readQueryAccessToken(req) : '');
}

export async function authenticateAppRequest(req, options = {}) {
  if (!isAppAuthEnabled()) {
    return null;
  }
  if (req && req.auth && typeof req.auth === 'object' && req.auth.user) {
    return req.auth;
  }
  const accessToken = readAccessTokenFromRequest(req, options);
  if (!accessToken) {
    throw new Error('Access token is required');
  }
  const authenticated = await authenticateAccessToken(accessToken);
  if (req && typeof req === 'object') {
    req.auth = authenticated;
    req.user = authenticated.user;
  }
  return authenticated;
}

function sendUnauthorized(res, message = 'Unauthorized') {
  res.set('WWW-Authenticate', 'Bearer');
  res.status(UNAUTHORIZED_STATUS).json({
    error: message,
    errorType: 'unauthorized',
    statusCode: UNAUTHORIZED_STATUS,
  });
}

async function exchangeGoogleCodeForTokens(code, redirectUri) {
  const config = getAppAuthConfig();
  if (!config.configured) {
    throw new Error('Google auth is not configured');
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      code: normalizeText(code),
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      redirect_uri: normalizeText(redirectUri),
      grant_type: 'authorization_code',
    }).toString(),
  });
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      normalizeText(
        (payload && (payload.error_description || payload.error)) ||
          text ||
          `Google token exchange failed with HTTP ${response.status}`,
      ) || 'Google token exchange failed',
    );
  }

  const accessToken = normalizeText(
    payload && (payload.access_token || payload.accessToken),
  );
  if (!accessToken) {
    throw new Error('Google token response did not include an access token');
  }
  return {
    accessToken,
    scope: normalizeText(payload && payload.scope),
  };
}

async function fetchGoogleUserProfile(accessToken) {
  const response = await fetch(GOOGLE_USERINFO_URL, {
    headers: {
      Authorization: `Bearer ${normalizeText(accessToken)}`,
    },
  });
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      normalizeText(
        (payload && (payload.error_description || payload.error || payload.message)) ||
          text ||
          `Google userinfo failed with HTTP ${response.status}`,
      ) || 'Google userinfo failed',
    );
  }
  return payload || {};
}

function buildGoogleAuthorizeUrl({ clientType, returnTo, req }) {
  const config = getAppAuthConfig();
  if (!config.configured) {
    throw new Error('Google auth is not configured');
  }
  const normalizedClientType = normalizeAppAuthClientType(clientType);
  const resolvedReturnTo = resolveAppAuthReturnTarget(returnTo, normalizedClientType, req);
  const redirectUri = buildAppAuthCallbackUrl(req);
  const state = issueGoogleOauthState({
    clientType: normalizedClientType,
    returnTo: resolvedReturnTo,
    redirectUri,
  });

  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', config.googleClientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('state', state);
  return {
    authUrl: url.toString(),
    state,
    returnTo: resolvedReturnTo,
    redirectUri,
  };
}

function buildAuthErrorRedirect(target, message) {
  return appendAppAuthResultToReturnTarget(target, {
    auth: 'error',
    error: normalizeText(message) || 'Authentication failed',
  });
}

function buildAuthSuccessRedirect(target, session) {
  return appendAppAuthResultToReturnTarget(target, {
    auth: 'success',
    access_token: normalizeText(session && session.accessToken),
    refresh_token: normalizeText(session && session.refreshToken),
    expires_at: normalizeText(session && session.expiresAt),
  });
}

export function createAppAuthMiddleware() {
  return async function appAuthMiddleware(req, res, next) {
    if (!isAppAuthEnabled()) {
      next();
      return;
    }

    if (shouldBypassAppAuthForLocalDev(req)) {
      const devUser = {
        id: 'local-dev-auth-bypass',
        email: 'local-dev-auth-bypass@metacells.local',
        name: 'Local Dev Auth Bypass',
        role: 'developer',
        authProvider: 'local-dev-bypass',
      };
      req.auth = {
        localDevBypass: true,
        system: true,
        user: devUser,
      };
      req.user = devUser;
      next();
      return;
    }

    try {
      await authenticateAppRequest(req);
      next();
    } catch (error) {
      sendUnauthorized(
        res,
        normalizeText(error && error.message) || 'Invalid or expired token',
      );
    }
  };
}

export function registerAppAuthRoutes(app) {
  app.get('/api/auth/config', (_req, res) => {
    res.json(getPublicAppAuthConfig());
  });

  app.get('/api/auth/session', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isAppAuthEnabled()) {
      res.json({
        enabled: false,
        user: null,
      });
      return;
    }

    const accessToken = readBearerToken(req);
    if (!accessToken) {
      sendUnauthorized(res);
      return;
    }

    try {
      const authenticated = await authenticateAccessToken(accessToken);
      res.json({
        enabled: true,
        user: sanitizeAppUser(authenticated.user),
      });
    } catch (error) {
      sendUnauthorized(
        res,
        normalizeText(error && error.message) || 'Invalid or expired token',
      );
    }
  });

  app.post('/api/auth/refresh', async (req, res) => {
    if (!isAppAuthEnabled()) {
      res.status(400).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 400,
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const refreshToken = normalizeText(body.refreshToken);
    if (!refreshToken) {
      res.status(400).json({
        error: 'Refresh token is required',
        errorType: 'auth-refresh-token-required',
        statusCode: 400,
      });
      return;
    }

    try {
      const session = await refreshAppAuthSession(refreshToken);
      res.json(session);
    } catch (error) {
      sendUnauthorized(
        res,
        normalizeText(error && error.message) || 'Invalid or expired refresh token',
      );
    }
  });

  app.post('/api/auth/one-time/exchange', async (req, res) => {
    if (!isAppAuthEnabled()) {
      res.status(400).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 400,
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const token = normalizeText(body.token || body.oneTimeToken);
    if (!token) {
      res.status(400).json({
        error: 'One-time token is required',
        errorType: 'auth-one-time-token-required',
        statusCode: 400,
      });
      return;
    }

    try {
      const session = await exchangeOneTimeAccessToken(token);
      res.json(session);
    } catch (error) {
      sendUnauthorized(
        res,
        normalizeText(error && (error.reason || error.message)) ||
          'Invalid or expired one-time token',
      );
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.status(204).end();
  });

  app.get('/api/auth/google/start', (req, res) => {
    if (!getAppAuthConfig().enabled) {
      res.status(404).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 404,
      });
      return;
    }
    if (!getAppAuthConfig().configured) {
      res.status(503).json({
        error: 'Google auth is not configured',
        errorType: 'auth-misconfigured',
        statusCode: 503,
      });
      return;
    }

    try {
      const { authUrl } = buildGoogleAuthorizeUrl({
        clientType: req.query && req.query.clientType,
        returnTo: req.query && req.query.returnTo,
        req,
      });
      res.redirect(302, authUrl);
    } catch (error) {
      res.status(400).json({
        error: normalizeText(error && error.message) || 'Failed to start Google sign-in',
        errorType: 'auth-start-failed',
        statusCode: 400,
      });
    }
  });

  app.get(APP_AUTH_GOOGLE_CALLBACK_PATH, async (req, res) => {
    if (!getAppAuthConfig().enabled) {
      res.status(404).end('Authentication is disabled');
      return;
    }

    const state = normalizeText(req.query && req.query.state);
    let decodedState = null;
    try {
      decodedState = verifyGoogleOauthState(state);
    } catch (_error) {
      const fallbackTarget = resolveAppAuthReturnTarget('', 'web', req);
      res.redirect(302, buildAuthErrorRedirect(fallbackTarget, 'Sign-in session is invalid or expired'));
      return;
    }

    const returnTarget = resolveAppAuthReturnTarget(
      decodedState && decodedState.returnTo,
      decodedState && decodedState.clientType,
      req,
    );
    const oauthError = normalizeText(req.query && req.query.error);
    if (oauthError) {
      res.redirect(302, buildAuthErrorRedirect(returnTarget, oauthError));
      return;
    }

    const code = normalizeText(req.query && req.query.code);
    if (!code) {
      res.redirect(302, buildAuthErrorRedirect(returnTarget, 'Google did not return an authorization code'));
      return;
    }

    try {
      const tokens = await exchangeGoogleCodeForTokens(
        code,
        normalizeText(decodedState && decodedState.redirectUri) || buildAppAuthCallbackUrl(req),
      );
      const googleProfile = await fetchGoogleUserProfile(tokens.accessToken);
      const user = await upsertGoogleUser(googleProfile);
      const session = await issueAppAuthSession(user);
      res.redirect(302, buildAuthSuccessRedirect(returnTarget, session));
    } catch (error) {
      res.redirect(
        302,
        buildAuthErrorRedirect(
          returnTarget,
          normalizeText(error && error.message) || 'Google sign-in failed',
        ),
      );
    }
  });
}
