import {
  APP_AUTH_APPLE_CALLBACK_PATH,
  APP_AUTH_GOOGLE_CALLBACK_PATH,
  AppUsers,
  appendAppAuthResultToReturnTarget,
  authenticateAccessToken,
  buildAppAuthCallbackUrl,
  exchangeOneTimeAccessToken,
  getAppAuthConfig,
  getPublicAppAuthConfig,
  issueOneTimeAccessTokenForUser,
  issueAppOauthState,
  isAppAuthEnabled,
  issueAppAuthSession,
  issueGoogleOauthState,
  normalizeAppAuthClientType,
  normalizeAppUsername,
  readApplePrivateKey,
  refreshAppAuthSession,
  resolveAppAuthReturnTarget,
  sanitizeAppUser,
  setAppUsernameForUser,
  suggestAppUsername,
  upsertAppleUser,
  upsertGoogleUser,
  verifyAppOauthState,
  verifyGoogleOauthState,
} from './index.js';
import { deleteAppUserAccount } from './account-deletion.js';
import { ensureBillingAccountForUser } from '../billing/index.js';
import crypto from 'node:crypto';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const APPLE_AUTHORIZE_URL = 'https://appleid.apple.com/auth/authorize';
const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';
const UNAUTHORIZED_STATUS = 401;
const DEFAULT_DEBUG_AUTH_EMAILS = ['zentelechia@gmail.com'];
let appleJwksCache = {
  fetchedAt: 0,
  keys: [],
};

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function parseBooleanEnv(value) {
  const normalized = normalizeText(value).toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(normalized);
}

function parseCommaSeparatedEnv(value) {
  return String(value || '')
    .split(',')
    .map((item) => normalizeText(item).toLowerCase())
    .filter(Boolean);
}

function readDebugAuthConfig() {
  const token = normalizeText(process.env.METACELLS_DEBUG_AUTH_TOKEN);
  const configuredEmails = parseCommaSeparatedEnv(process.env.METACELLS_DEBUG_AUTH_EMAILS);
  const allowedEmails = configuredEmails.length > 0 ? configuredEmails : DEFAULT_DEBUG_AUTH_EMAILS;
  return {
    enabled: !!token,
    token,
    allowedEmails,
  };
}

function readDebugAuthTokenFromRequest(req) {
  const bearer = readBearerToken(req);
  if (bearer) return bearer;
  const headerToken = normalizeText(
    req && req.headers
      ? req.headers['x-metacells-debug-auth-token'] || req.headers['x-debug-auth-token']
      : '',
  );
  if (headerToken) return headerToken;
  const body = req && req.body && typeof req.body === 'object' ? req.body : null;
  return normalizeText(body && (body.debugAuthToken || body.token));
}

function constantTimeTokenEquals(left, right) {
  const normalizedLeft = normalizeText(left);
  const normalizedRight = normalizeText(right);
  if (!normalizedLeft || !normalizedRight) return false;
  const leftBuffer = Buffer.from(normalizedLeft);
  const rightBuffer = Buffer.from(normalizedRight);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

async function findDebugAuthUserByEmail(email) {
  const normalizedEmail = normalizeText(email).toLowerCase();
  if (!normalizedEmail) return null;
  return AppUsers.findOneAsync({ email: normalizedEmail });
}

function decodeBase64UrlJson(value) {
  const normalized = normalizeText(value);
  if (!normalized) {
    throw new Error('JWT part is missing');
  }
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  return JSON.parse(Buffer.from(padded, 'base64url').toString('utf8'));
}

function signJwtES256(payload, privateKey, keyId) {
  const header = {
    alg: 'ES256',
    kid: normalizeText(keyId),
    typ: 'JWT',
  };
  const encode = (source) => Buffer.from(JSON.stringify(source)).toString('base64url');
  const unsigned = `${encode(header)}.${encode(payload)}`;
  const signature = crypto
    .sign('sha256', Buffer.from(unsigned), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    })
    .toString('base64url');
  return `${unsigned}.${signature}`;
}

async function fetchAppleJwks() {
  const now = Date.now();
  if (Array.isArray(appleJwksCache.keys) && appleJwksCache.keys.length > 0) {
    if (now - Number(appleJwksCache.fetchedAt || 0) < 60 * 60 * 1000) {
      return appleJwksCache.keys;
    }
  }
  const response = await fetch(APPLE_JWKS_URL, { headers: { Accept: 'application/json' } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Apple JWKS request failed with HTTP ${response.status}`);
  }
  const keys = Array.isArray(payload && payload.keys) ? payload.keys : [];
  if (keys.length === 0) {
    throw new Error('Apple JWKS response did not include signing keys');
  }
  appleJwksCache = {
    fetchedAt: now,
    keys,
  };
  return keys;
}

async function findAppleJwk(keyId) {
  let keys = await fetchAppleJwks();
  let jwk = keys.find((item) => normalizeText(item && item.kid) === normalizeText(keyId));
  if (!jwk) {
    appleJwksCache = {
      fetchedAt: 0,
      keys: [],
    };
    keys = await fetchAppleJwks();
    jwk = keys.find((item) => normalizeText(item && item.kid) === normalizeText(keyId));
  }
  return jwk || null;
}

async function verifyAppleIdentityToken(identityToken) {
  const normalizedToken = normalizeText(identityToken);
  const parts = normalizedToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Apple identity token is invalid');
  }
  const header = decodeBase64UrlJson(parts[0]);
  const payload = decodeBase64UrlJson(parts[1]);
  if (normalizeText(header.alg) !== 'RS256') {
    throw new Error('Apple identity token uses an unsupported algorithm');
  }
  const jwk = await findAppleJwk(header.kid);
  if (!jwk) {
    throw new Error('Apple identity token signing key was not found');
  }
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const valid = verifier.verify(
    crypto.createPublicKey({
      key: jwk,
      format: 'jwk',
    }),
    Buffer.from(parts[2], 'base64url'),
  );
  if (!valid) {
    throw new Error('Apple identity token signature is invalid');
  }
  const config = getAppAuthConfig();
  if (normalizeText(payload.iss) !== APPLE_ISSUER) {
    throw new Error('Apple identity token issuer is invalid');
  }
  const allowedAudiences = [config.appleClientId, config.appleBundleId]
    .map((item) => normalizeText(item))
    .filter(Boolean);
  if (!allowedAudiences.includes(normalizeText(payload.aud))) {
    throw new Error('Apple identity token audience is invalid');
  }
  const exp = Number(payload.exp || 0);
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) {
    throw new Error('Apple identity token is expired');
  }
  return payload;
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
  if (!config.googleConfigured) {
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

function buildAppleCallbackUrl(req) {
  return buildAppAuthCallbackUrl(req).replace(
    APP_AUTH_GOOGLE_CALLBACK_PATH,
    APP_AUTH_APPLE_CALLBACK_PATH,
  );
}

function buildAppleClientSecret(clientId = '') {
  const config = getAppAuthConfig();
  const normalizedClientId = normalizeText(clientId) || config.appleClientId;
  if (
    !normalizedClientId ||
    !config.appleTeamId ||
    !config.appleKeyId ||
    !(config.applePrivateKey || config.applePrivateKeyPath)
  ) {
    throw new Error('Apple auth is not configured');
  }
  const now = Math.floor(Date.now() / 1000);
  return signJwtES256(
    {
      iss: config.appleTeamId,
      iat: now,
      exp: now + 30 * 24 * 60 * 60,
      aud: APPLE_ISSUER,
      sub: normalizedClientId,
    },
    readApplePrivateKey(config),
    config.appleKeyId,
  );
}

function buildAppleAuthorizeUrl({ clientType, returnTo, req }) {
  const config = getAppAuthConfig();
  if (!config.appleWebConfigured) {
    throw new Error('Apple auth is not configured');
  }
  const normalizedClientType = normalizeAppAuthClientType(clientType);
  const resolvedReturnTo = resolveAppAuthReturnTarget(returnTo, normalizedClientType, req);
  const redirectUri = buildAppleCallbackUrl(req);
  const state = issueAppOauthState({
    provider: 'apple',
    clientType: normalizedClientType,
    returnTo: resolvedReturnTo,
    redirectUri,
  });

  const url = new URL(APPLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', config.appleClientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('response_mode', 'form_post');
  url.searchParams.set('scope', 'name email');
  url.searchParams.set('state', state);
  return {
    authUrl: url.toString(),
    state,
    returnTo: resolvedReturnTo,
    redirectUri,
  };
}

async function exchangeAppleCodeForTokens(code, redirectUri, clientId = '') {
  const config = getAppAuthConfig();
  const normalizedClientId = normalizeText(clientId) || config.appleClientId;
  if (!normalizedClientId) {
    throw new Error('Apple auth is not configured');
  }
  const body = new URLSearchParams({
    code: normalizeText(code),
    client_id: normalizedClientId,
    client_secret: buildAppleClientSecret(normalizedClientId),
    grant_type: 'authorization_code',
  });
  if (normalizeText(redirectUri)) {
    body.set('redirect_uri', normalizeText(redirectUri));
  }

  const response = await fetch(APPLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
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
          `Apple token exchange failed with HTTP ${response.status}`,
      ) || 'Apple token exchange failed',
    );
  }
  const identityToken = normalizeText(payload && (payload.id_token || payload.idToken));
  if (!identityToken) {
    throw new Error('Apple token response did not include an identity token');
  }
  return {
    identityToken,
    claims: await verifyAppleIdentityToken(identityToken),
    accessToken: normalizeText(payload && (payload.access_token || payload.accessToken)),
    refreshToken: normalizeText(payload && (payload.refresh_token || payload.refreshToken)),
    tokenClientId: normalizedClientId,
  };
}

async function rememberAppleRevocationToken(user, tokens) {
  const userId = normalizeText(user && (user._id || user.id));
  const refreshToken = normalizeText(tokens && tokens.refreshToken);
  const accessToken = normalizeText(tokens && tokens.accessToken);
  if (!userId || (!refreshToken && !accessToken)) return;
  await AppUsers.updateAsync(
    { _id: userId },
    {
      $set: {
        appleRevocationToken: refreshToken || accessToken,
        appleRevocationTokenType: refreshToken ? 'refresh_token' : 'access_token',
        appleRevocationClientId: normalizeText(tokens && tokens.tokenClientId),
        appleRevocationTokenUpdatedAt: new Date(),
      },
    },
  );
}

function parseAppleUserName(rawUser) {
  const normalized = normalizeText(rawUser);
  if (!normalized) return '';
  let payload = null;
  try {
    payload = JSON.parse(normalized);
  } catch (_error) {
    return '';
  }
  const name = payload && typeof payload.name === 'object' ? payload.name : {};
  return [normalizeText(name.firstName), normalizeText(name.lastName)].filter(Boolean).join(' ');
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
        suggestedUsername: suggestAppUsername(authenticated.user),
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

  app.post('/api/auth/username', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isAppAuthEnabled()) {
      res.status(400).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 400,
      });
      return;
    }

    try {
      const authenticated = await authenticateAppRequest(req);
      const userId = normalizeText(authenticated && authenticated.user && authenticated.user.id);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const user = await setAppUsernameForUser(userId, body.username);
      res.json({
        user,
        username: normalizeAppUsername(user && user.username),
      });
    } catch (error) {
      const message =
        normalizeText(error && (error.reason || error.message)) ||
        'Failed to choose username';
      const normalizedMessage = message.toLowerCase();
      const statusCode =
        normalizedMessage.includes('auth') ||
        normalizedMessage.includes('token') ||
        normalizedMessage.includes('session') ||
        normalizedMessage.includes('unauthorized')
          ? 401
          : normalizedMessage.includes('taken') ||
              normalizedMessage.includes('reserved') ||
              normalizedMessage.includes('username')
            ? 400
            : 500;
      res.status(statusCode).json({
        error: message,
        errorType:
          error && error.error
            ? String(error.error)
            : statusCode === 401
              ? 'unauthorized'
              : 'username-selection-failed',
        statusCode,
      });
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

  app.post('/api/auth/debug/one-time-token', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isAppAuthEnabled()) {
      res.status(404).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 404,
      });
      return;
    }

    const debugAuthConfig = readDebugAuthConfig();
    if (!debugAuthConfig.enabled) {
      res.status(404).json({
        error: 'Debug auth is not configured',
        errorType: 'debug-auth-not-configured',
        statusCode: 404,
      });
      return;
    }

    if (!constantTimeTokenEquals(readDebugAuthTokenFromRequest(req), debugAuthConfig.token)) {
      sendUnauthorized(res);
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = normalizeText(body.email || body.userEmail).toLowerCase();
    if (!email || !debugAuthConfig.allowedEmails.includes(email)) {
      res.status(403).json({
        error: 'Debug auth email is not allowed',
        errorType: 'debug-auth-email-forbidden',
        statusCode: 403,
      });
      return;
    }

    try {
      const user = await findDebugAuthUserByEmail(email);
      if (!user) {
        res.status(404).json({
          error: 'Debug auth user was not found',
          errorType: 'debug-auth-user-not-found',
          statusCode: 404,
        });
        return;
      }
      const issued = await issueOneTimeAccessTokenForUser(user._id || user.id, {
        purpose: 'cell_state_debug',
      });
      res.json({
        token: issued.token,
        expiresAt: issued.expiresAt,
      });
    } catch (error) {
      res.status(500).json({
        error:
          normalizeText(error && (error.reason || error.message)) ||
          'Failed to issue debug auth token',
        errorType: 'debug-auth-token-issue-failed',
        statusCode: 500,
      });
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    res.status(204).end();
  });

  app.post('/api/auth/delete-account', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!isAppAuthEnabled()) {
      res.status(400).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 400,
      });
      return;
    }

    try {
      const authenticated = await authenticateAppRequest(req);
      const userId = normalizeText(authenticated && authenticated.user && authenticated.user.id);
      const result = await deleteAppUserAccount(userId);
      res.json({
        deleted: true,
        summary: result.summary || {},
      });
    } catch (error) {
      const message =
        normalizeText(error && (error.reason || error.message)) ||
        'Failed to delete account';
      const normalizedMessage = message.toLowerCase();
      const statusCode =
        normalizedMessage.includes('auth') ||
        normalizedMessage.includes('token') ||
        normalizedMessage.includes('session') ||
        normalizedMessage.includes('unauthorized')
          ? 401
          : 500;
      res.status(statusCode).json({
        error: message,
        errorType: statusCode === 401 ? 'unauthorized' : 'account-deletion-failed',
        statusCode,
      });
    }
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
    if (!getAppAuthConfig().configured || !getAppAuthConfig().googleConfigured) {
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

  app.get('/api/auth/apple/start', (req, res) => {
    if (!getAppAuthConfig().enabled) {
      res.status(404).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 404,
      });
      return;
    }
    if (!getAppAuthConfig().configured || !getAppAuthConfig().appleWebConfigured) {
      res.status(503).json({
        error: 'Apple auth is not configured',
        errorType: 'auth-misconfigured',
        statusCode: 503,
      });
      return;
    }

    try {
      const { authUrl } = buildAppleAuthorizeUrl({
        clientType: req.query && req.query.clientType,
        returnTo: req.query && req.query.returnTo,
        req,
      });
      res.redirect(302, authUrl);
    } catch (error) {
      res.status(400).json({
        error: normalizeText(error && error.message) || 'Failed to start Apple sign-in',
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
      await ensureBillingAccountForUser(user && (user._id || user.id));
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

  const handleAppleCallback = async (req, res) => {
    if (!getAppAuthConfig().enabled) {
      res.status(404).end('Authentication is disabled');
      return;
    }

    const source =
      req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : req.query;
    const state = normalizeText(source && source.state);
    let decodedState = null;
    try {
      decodedState = verifyAppOauthState(state, 'apple');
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
    const oauthError = normalizeText(source && source.error);
    if (oauthError) {
      res.redirect(302, buildAuthErrorRedirect(returnTarget, oauthError));
      return;
    }

    const code = normalizeText(source && source.code);
    if (!code) {
      res.redirect(302, buildAuthErrorRedirect(returnTarget, 'Apple did not return an authorization code'));
      return;
    }

    try {
      const tokens = await exchangeAppleCodeForTokens(
        code,
        normalizeText(decodedState && decodedState.redirectUri) || buildAppleCallbackUrl(req),
      );
      const claims = tokens.claims || {};
      const user = await upsertAppleUser({
        sub: claims.sub,
        email: claims.email,
        email_verified: claims.email_verified,
        name: parseAppleUserName(source && source.user),
      });
      await rememberAppleRevocationToken(user, tokens);
      await ensureBillingAccountForUser(user && (user._id || user.id));
      const session = await issueAppAuthSession(user);
      res.redirect(302, buildAuthSuccessRedirect(returnTarget, session));
    } catch (error) {
      res.redirect(
        302,
        buildAuthErrorRedirect(
          returnTarget,
          normalizeText(error && error.message) || 'Apple sign-in failed',
        ),
      );
    }
  };

  app.get(APP_AUTH_APPLE_CALLBACK_PATH, handleAppleCallback);
  app.post(APP_AUTH_APPLE_CALLBACK_PATH, handleAppleCallback);

  app.post('/api/auth/apple/native', async (req, res) => {
    if (!getAppAuthConfig().enabled) {
      res.status(404).json({
        error: 'Authentication is disabled',
        errorType: 'auth-disabled',
        statusCode: 404,
      });
      return;
    }
    if (!getAppAuthConfig().configured || !getAppAuthConfig().appleNativeConfigured) {
      res.status(503).json({
        error: 'Apple native auth is not configured',
        errorType: 'auth-misconfigured',
        statusCode: 503,
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const identityToken = normalizeText(body.identityToken || body.identity_token);
    const authorizationCode = normalizeText(body.authorizationCode || body.authorization_code);
    if (!identityToken) {
      res.status(400).json({
        error: 'Apple identity token is required',
        errorType: 'apple-identity-token-required',
        statusCode: 400,
      });
      return;
    }

    try {
      const claims = await verifyAppleIdentityToken(identityToken);
      const user = await upsertAppleUser({
        sub: claims.sub,
        email: normalizeText(body.email) || claims.email,
        email_verified: claims.email_verified,
        name: body.name,
      });
      if (authorizationCode) {
        try {
          const tokens = await exchangeAppleCodeForTokens(
            authorizationCode,
            '',
            getAppAuthConfig().appleBundleId,
          );
          await rememberAppleRevocationToken(user, tokens);
        } catch (error) {
          console.warn('[auth] apple native token exchange failed', {
            userId: normalizeText(user && (user._id || user.id)),
            message: normalizeText(error && error.message) || 'Apple token exchange failed',
          });
        }
      }
      await ensureBillingAccountForUser(user && (user._id || user.id));
      const session = await issueAppAuthSession(user);
      res.json(session);
    } catch (error) {
      sendUnauthorized(
        res,
        normalizeText(error && error.message) || 'Apple sign-in failed',
      );
    }
  });
}
