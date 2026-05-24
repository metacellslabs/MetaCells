import crypto from 'node:crypto';
import fs from 'node:fs';

import { AppError } from '../../../lib/app-error.js';
import { registerMethods } from '../../../lib/rpc.js';
import { defineModel } from '../../../lib/orm.js';
import { getPublicAppBaseUrl } from '../../../lib/service-defaults.js';
import { signHs256Token, verifyHs256Token } from './token.js';

export const AppUsers = defineModel('app_users');
export const AppAuthOneTimeTokens = defineModel('app_auth_one_time_tokens');

export const APP_AUTH_LOGIN_CALLBACK_PATH = '/auth/callback';
export const APP_AUTH_GOOGLE_CALLBACK_PATH = '/api/auth/google/callback';
export const APP_AUTH_APPLE_CALLBACK_PATH = '/api/auth/apple/callback';
const APP_AUTH_ISSUER = 'metacells-app';
const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const DEFAULT_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const ONE_TIME_ACCESS_TOKEN_TTL_SECONDS = 2 * 60;
const MOBILE_APP_AUTH_CALLBACK = 'metacells://auth/callback';
const USERNAME_MIN_LENGTH = 3;
const USERNAME_MAX_LENGTH = 30;
const RESERVED_USERNAMES = new Set([
  'admin',
  'api',
  'app',
  'auth',
  'billing',
  'dashboard',
  'formula',
  'formulas',
  'help',
  'hub',
  'login',
  'logout',
  'marketplace',
  'metacells',
  'settings',
  'support',
  'user',
  'users',
  'workbook',
  'workbooks',
]);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export function normalizeAppUsername(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/[-_]{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, USERNAME_MAX_LENGTH)
    .replace(/[-_]+$/g, '');
}

export function validateAppUsername(value) {
  const username = normalizeAppUsername(value);
  if (username.length < USERNAME_MIN_LENGTH) {
    throw new AppError(
      'username-too-short',
      `Username must be at least ${USERNAME_MIN_LENGTH} characters.`,
    );
  }
  if (username.length > USERNAME_MAX_LENGTH) {
    throw new AppError(
      'username-too-long',
      `Username must be at most ${USERNAME_MAX_LENGTH} characters.`,
    );
  }
  if (!/^[a-z0-9][a-z0-9_-]*[a-z0-9]$/.test(username)) {
    throw new AppError(
      'username-invalid',
      'Username can use lowercase letters, numbers, hyphens, and underscores.',
    );
  }
  if (RESERVED_USERNAMES.has(username)) {
    throw new AppError('username-reserved', 'This username is reserved.');
  }
  return username;
}

export function suggestAppUsername(user) {
  const source = user && typeof user === 'object' ? user : {};
  const base =
    normalizeText(source.username) ||
    normalizeText(source.name) ||
    normalizeText(source.email).split('@')[0] ||
    'builder';
  const normalized = normalizeAppUsername(base);
  if (normalized.length >= USERNAME_MIN_LENGTH && !RESERVED_USERNAMES.has(normalized)) {
    return normalized;
  }
  return `builder-${crypto.randomBytes(3).toString('hex')}`.slice(0, USERNAME_MAX_LENGTH);
}

function parseBooleanEnv(value, fallback = false) {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseIntegerEnv(value, fallback) {
  const parsed = parseInt(String(value || '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function listAllowedReturnOrigins() {
  return String(process.env.METACELLS_AUTH_ALLOWED_RETURN_ORIGINS || '')
    .split(',')
    .map((item) => normalizeText(item).replace(/\/+$/g, ''))
    .filter(Boolean);
}

export function getAppAuthConfig() {
  const secret = normalizeText(process.env.METACELLS_AUTH_SECRET);
  const googleClientId = normalizeText(process.env.METACELLS_GOOGLE_CLIENT_ID);
  const googleClientSecret = normalizeText(process.env.METACELLS_GOOGLE_CLIENT_SECRET);
  const appleClientId = normalizeText(
    process.env.METACELLS_APPLE_CLIENT_ID || process.env.METACELLS_APPLE_SERVICE_ID,
  );
  const appleBundleId = normalizeText(process.env.METACELLS_APPLE_BUNDLE_ID) || 'com.metacells.app';
  const appleTeamId = normalizeText(process.env.METACELLS_APPLE_TEAM_ID);
  const appleKeyId = normalizeText(process.env.METACELLS_APPLE_KEY_ID);
  const applePrivateKeyPath = normalizeText(process.env.METACELLS_APPLE_PRIVATE_KEY_PATH);
  const applePrivateKey = normalizeText(process.env.METACELLS_APPLE_PRIVATE_KEY);
  const metaAppId = normalizeText(
    process.env.METACELLS_META_APP_ID || process.env.METACELLS_FACEBOOK_APP_ID,
  );
  const metaAppSecret = normalizeText(
    process.env.METACELLS_META_APP_SECRET || process.env.METACELLS_FACEBOOK_APP_SECRET,
  );
  const linkedInClientId = normalizeText(process.env.METACELLS_LINKEDIN_CLIENT_ID);
  const linkedInClientSecret = normalizeText(process.env.METACELLS_LINKEDIN_CLIENT_SECRET);
  const xClientId = normalizeText(
    process.env.METACELLS_X_CLIENT_ID || process.env.METACELLS_TWITTER_CLIENT_ID,
  );
  const xClientSecret = normalizeText(
    process.env.METACELLS_X_CLIENT_SECRET || process.env.METACELLS_TWITTER_CLIENT_SECRET,
  );
  const redditClientId = normalizeText(process.env.METACELLS_REDDIT_CLIENT_ID);
  const redditClientSecret = normalizeText(process.env.METACELLS_REDDIT_CLIENT_SECRET);
  const tiktokClientKey = normalizeText(
    process.env.METACELLS_TIKTOK_CLIENT_KEY || process.env.METACELLS_TIKTOK_CLIENT_ID,
  );
  const tiktokClientSecret = normalizeText(process.env.METACELLS_TIKTOK_CLIENT_SECRET);
  const required = parseBooleanEnv(process.env.METACELLS_AUTH_REQUIRED, false);
  const googleConfigured = !!(googleClientId && googleClientSecret);
  const appleWebConfigured = !!(
    appleClientId &&
    appleTeamId &&
    appleKeyId &&
    (applePrivateKey || applePrivateKeyPath)
  );
  const appleNativeConfigured = !!appleBundleId;
  const appleConfigured = appleWebConfigured || appleNativeConfigured;
  const configured = !!(secret && (googleConfigured || appleConfigured));
  const providers = [
    ...(googleConfigured ? ['google'] : []),
    ...(appleConfigured ? ['apple'] : []),
  ];
  return {
    enabled: required || configured,
    required,
    configured,
    secret,
    googleClientId,
    googleClientSecret,
    googleConfigured,
    appleClientId,
    appleBundleId,
    appleTeamId,
    appleKeyId,
    applePrivateKey,
    applePrivateKeyPath,
    appleConfigured,
    appleWebConfigured,
    appleNativeConfigured,
    providers,
    metaAppId,
    metaAppSecret,
    facebookAppId: metaAppId,
    facebookAppSecret: metaAppSecret,
    linkedInClientId,
    linkedInClientSecret,
    xClientId,
    xClientSecret,
    twitterClientId: xClientId,
    twitterClientSecret: xClientSecret,
    redditClientId,
    redditClientSecret,
    tiktokClientKey,
    tiktokClientId: tiktokClientKey,
    tiktokClientSecret,
    accessTokenTtlSeconds: parseIntegerEnv(
      process.env.METACELLS_AUTH_ACCESS_TTL_SECONDS,
      DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
    ),
    refreshTokenTtlSeconds: parseIntegerEnv(
      process.env.METACELLS_AUTH_REFRESH_TTL_SECONDS,
      DEFAULT_REFRESH_TOKEN_TTL_SECONDS,
    ),
    allowedReturnOrigins: listAllowedReturnOrigins(),
  };
}

export function isAppAuthEnabled() {
  return getAppAuthConfig().enabled;
}

export function isAppAuthConfigured() {
  return getAppAuthConfig().configured;
}

export function getPublicAppAuthConfig() {
  const config = getAppAuthConfig();
  return {
    enabled: config.enabled,
    required: config.required,
    configured: config.configured,
    provider: config.configured ? config.providers[0] || '' : '',
    providers: config.configured ? config.providers : [],
    loginPath: config.configured
      ? config.googleConfigured
        ? '/api/auth/google/start'
        : config.appleWebConfigured
          ? '/api/auth/apple/start'
          : ''
      : '',
    loginPaths: {
      ...(config.configured && config.googleConfigured ? { google: '/api/auth/google/start' } : {}),
      ...(config.configured && config.appleWebConfigured ? { apple: '/api/auth/apple/start' } : {}),
    },
    callbackPath: APP_AUTH_LOGIN_CALLBACK_PATH,
  };
}

export function sanitizeAppUser(user) {
  const source = user && typeof user === 'object' ? user : {};
  const loginCount = Number(source.loginCount || 0);
  const username = normalizeAppUsername(source.username);
  return {
    id: normalizeText(source._id || source.id),
    email: normalizeText(source.email),
    name: normalizeText(source.name),
    username,
    usernameSelectedAt: source.usernameSelectedAt || null,
    needsUsername: !username,
    avatarUrl: normalizeText(source.avatarUrl),
    role: normalizeText(source.role) || 'user',
    authProvider: normalizeText(source.authProvider) || 'google',
    firstSignIn: loginCount === 1,
  };
}

export async function upsertGoogleUser(profile) {
  const source = profile && typeof profile === 'object' ? profile : {};
  const googleSub = normalizeText(source.sub || source.id);
  if (!googleSub) {
    throw new Error('Google user id is missing');
  }
  const email = normalizeText(source.email).toLowerCase();
  if (!email) {
    throw new Error('Google account email is missing');
  }
  if (source.email_verified === false) {
    throw new Error('Google account email is not verified');
  }

  const userId = `google:${googleSub}`;
  const existing = await AppUsers.findOneAsync({ _id: userId });
  const now = new Date();
  const loginCount = existing ? Math.max(1, Number(existing.loginCount || 1)) + 1 : 1;
  const nextDoc = {
    _id: userId,
    authProvider: 'google',
    googleSub,
    email,
    name:
      normalizeText(source.name) ||
      normalizeText(source.given_name) ||
      email.split('@')[0],
    avatarUrl: normalizeText(source.picture),
    username: normalizeAppUsername(existing && existing.username),
    usernameSelectedAt: existing && existing.usernameSelectedAt,
    role: normalizeText(existing && existing.role) || 'user',
    firstLoginAt:
      (existing && (existing.firstLoginAt || existing.createdAt || existing.lastLoginAt)) ||
      now,
    lastLoginAt: now,
    loginCount,
  };

  if (existing) {
    await AppUsers.updateAsync(
      { _id: userId },
      {
        $set: nextDoc,
      },
    );
  } else {
    await AppUsers.insertAsync(nextDoc);
  }

  return AppUsers.findOneAsync({ _id: userId });
}

export function readApplePrivateKey(config = getAppAuthConfig()) {
  const inlineKey = normalizeText(config.applePrivateKey);
  if (inlineKey) {
    return inlineKey.replace(/\\n/g, '\n');
  }
  const keyPath = normalizeText(config.applePrivateKeyPath);
  if (!keyPath) {
    throw new Error('Apple auth private key is missing');
  }
  return fs.readFileSync(keyPath, 'utf8');
}

export function buildAppleFallbackEmail(appleSub) {
  const safeSub = normalizeText(appleSub)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `apple-${safeSub || 'user'}@appleid.metacells.local`;
}

export async function upsertAppleUser(profile) {
  const source = profile && typeof profile === 'object' ? profile : {};
  const appleSub = normalizeText(source.sub || source.id);
  if (!appleSub) {
    throw new Error('Apple user id is missing');
  }
  const email = normalizeText(source.email).toLowerCase();
  const fallbackEmail = buildAppleFallbackEmail(appleSub);
  const userId = `apple:${appleSub}`;
  const existing = await AppUsers.findOneAsync({ _id: userId });
  if (source.email_verified === false || source.email_verified === 'false') {
    throw new Error('Apple account email is not verified');
  }

  const now = new Date();
  const loginCount = existing ? Math.max(1, Number(existing.loginCount || 1)) + 1 : 1;
  const existingEmail = normalizeText(existing && existing.email).toLowerCase();
  const nextDoc = {
    _id: userId,
    authProvider: 'apple',
    appleSub,
    email: email || existingEmail || fallbackEmail,
    name:
      normalizeText(source.name) ||
      normalizeText(existing && existing.name) ||
      (email || existingEmail || 'Apple user').split('@')[0],
    avatarUrl: normalizeText(existing && existing.avatarUrl),
    username: normalizeAppUsername(existing && existing.username),
    usernameSelectedAt: existing && existing.usernameSelectedAt,
    role: normalizeText(existing && existing.role) || 'user',
    firstLoginAt:
      (existing && (existing.firstLoginAt || existing.createdAt || existing.lastLoginAt)) ||
      now,
    lastLoginAt: now,
    loginCount,
  };

  if (existing) {
    await AppUsers.updateAsync({ _id: userId }, { $set: nextDoc });
  } else {
    await AppUsers.insertAsync(nextDoc);
  }

  return AppUsers.findOneAsync({ _id: userId });
}

function buildSignedToken(payload, expiresInSeconds) {
  const config = getAppAuthConfig();
  if (!config.secret) {
    throw new Error('METACELLS_AUTH_SECRET is required');
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  return signHs256Token(
    {
      iss: APP_AUTH_ISSUER,
      iat: nowSeconds,
      exp: nowSeconds + Math.max(60, Number(expiresInSeconds) || 0),
      ...payload,
    },
    config.secret,
  );
}

function verifySignedToken(token, expectedType) {
  const config = getAppAuthConfig();
  if (!config.secret) {
    throw new Error('METACELLS_AUTH_SECRET is required');
  }
  const payload = verifyHs256Token(token, config.secret);
  if (String(payload.iss || '') !== APP_AUTH_ISSUER) {
    throw new Error('Invalid token issuer');
  }
  if (expectedType && String(payload.type || '') !== String(expectedType)) {
    throw new Error('Invalid token type');
  }
  return payload;
}

export function issueAccessToken(user) {
  const safeUser = sanitizeAppUser(user);
  const config = getAppAuthConfig();
  return buildSignedToken(
    {
      type: 'access',
      sub: safeUser.id,
      email: safeUser.email,
      name: safeUser.name,
      username: safeUser.username,
      role: safeUser.role,
    },
    config.accessTokenTtlSeconds,
  );
}

export function issueRefreshToken(user) {
  const safeUser = sanitizeAppUser(user);
  const config = getAppAuthConfig();
  return buildSignedToken(
    {
      type: 'refresh',
      sub: safeUser.id,
      email: safeUser.email,
      username: safeUser.username,
      role: safeUser.role,
    },
    config.refreshTokenTtlSeconds,
  );
}

export function issueOneTimeAccessToken(user, options = {}) {
  const safeUser = sanitizeAppUser(user);
  const jti = crypto.randomUUID();
  return buildSignedToken(
    {
      type: 'one_time_access',
      sub: safeUser.id,
      email: safeUser.email,
      username: safeUser.username,
      role: safeUser.role,
      jti,
      purpose: normalizeText(options.purpose) || 'mobile_billing_top_up',
    },
    ONE_TIME_ACCESS_TOKEN_TTL_SECONDS,
  );
}

export function verifyAccessToken(token) {
  return verifySignedToken(token, 'access');
}

export function verifyRefreshToken(token) {
  return verifySignedToken(token, 'refresh');
}

export function verifyOneTimeAccessToken(token) {
  return verifySignedToken(token, 'one_time_access');
}

export async function getAppUserById(userId) {
  const normalizedUserId = normalizeText(userId);
  if (!normalizedUserId) return null;
  return AppUsers.findOneAsync({ _id: normalizedUserId });
}

export async function isAppUsernameAvailable(username, userId = '') {
  const normalizedUsername = validateAppUsername(username);
  const existing = await AppUsers.findOneAsync({ username: normalizedUsername });
  if (!existing) return true;
  return normalizeText(existing._id || existing.id) === normalizeText(userId);
}

export async function setAppUsernameForUser(userId, username) {
  const normalizedUserId = normalizeText(userId);
  if (!normalizedUserId) {
    throw new AppError('auth-required', 'Sign in to choose a username.');
  }
  const normalizedUsername = validateAppUsername(username);
  const user = await getAppUserById(normalizedUserId);
  if (!user) {
    throw new AppError('auth-user-missing', 'Authenticated user no longer exists.');
  }
  if (normalizeAppUsername(user.username)) {
    throw new AppError('username-already-selected', 'Username has already been selected.');
  }
  const existing = await AppUsers.findOneAsync({ username: normalizedUsername });
  if (existing && normalizeText(existing._id || existing.id) !== normalizedUserId) {
    throw new AppError('username-unavailable', 'This username is already taken.');
  }
  await AppUsers.updateAsync(
    { _id: normalizedUserId },
    {
      $set: {
        username: normalizedUsername,
        usernameSelectedAt: new Date(),
      },
    },
  );
  return sanitizeAppUser(await getAppUserById(normalizedUserId));
}

export async function authenticateAccessToken(token) {
  const payload = verifyAccessToken(token);
  const user = await getAppUserById(payload.sub);
  if (!user) {
    throw new Error('Authenticated user no longer exists');
  }
  return {
    payload,
    user: sanitizeAppUser(user),
  };
}

export async function issueAppAuthSession(user) {
  const safeUser = sanitizeAppUser(user);
  const accessToken = issueAccessToken(safeUser);
  const refreshToken = issueRefreshToken(safeUser);
  const accessPayload = verifyAccessToken(accessToken);
  return {
    accessToken,
    refreshToken,
    expiresAt: new Date(Number(accessPayload.exp || 0) * 1000).toISOString(),
    user: safeUser,
  };
}

export async function issueAccessOnlyAppAuthSession(user) {
  const safeUser = sanitizeAppUser(user);
  const accessToken = issueAccessToken(safeUser);
  const accessPayload = verifyAccessToken(accessToken);
  return {
    accessToken,
    refreshToken: '',
    expiresAt: new Date(Number(accessPayload.exp || 0) * 1000).toISOString(),
    user: safeUser,
  };
}

export async function refreshAppAuthSession(refreshToken) {
  const payload = verifyRefreshToken(refreshToken);
  const user = await getAppUserById(payload.sub);
  if (!user) {
    throw new Error('Authenticated user no longer exists');
  }
  const nextSession = await issueAppAuthSession(user);
  return {
    ...nextSession,
    refreshToken,
  };
}

function getContextUserId(context) {
  const source = context && typeof context === 'object' ? context : {};
  return normalizeText(
    source.userId ||
      (source.user && (source.user.id || source.user._id)) ||
      '',
  );
}

export async function issueOneTimeAccessTokenForUser(userId, options = {}) {
  const normalizedUserId = normalizeText(userId);
  if (!normalizedUserId) {
    throw new AppError('auth-required', 'Sign in to continue.');
  }
  const user = await getAppUserById(normalizedUserId);
  if (!user) {
    throw new AppError('auth-user-missing', 'Authenticated user no longer exists.');
  }
  const token = issueOneTimeAccessToken(user, options);
  const payload = verifyOneTimeAccessToken(token);
  const expiresAt = new Date(Number(payload.exp || 0) * 1000);
  await AppAuthOneTimeTokens.removeAsync({
    expiresAt: { $lt: new Date() },
  });
  await AppAuthOneTimeTokens.insertAsync({
    _id: normalizeText(payload.jti),
    userId: normalizedUserId,
    purpose: normalizeText(payload.purpose) || 'mobile_billing_top_up',
    expiresAt,
    redeemedAt: null,
  });
  return {
    token,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function exchangeOneTimeAccessToken(token) {
  const payload = verifyOneTimeAccessToken(token);
  const jti = normalizeText(payload.jti);
  const userId = normalizeText(payload.sub);
  const purpose = normalizeText(payload.purpose) || 'mobile_billing_top_up';
  if (!jti || !userId) {
    throw new AppError('auth-one-time-token-invalid', 'One-time token is invalid.');
  }
  const record = await AppAuthOneTimeTokens.findOneAsync({ _id: jti });
  if (!record || normalizeText(record.userId) !== userId) {
    throw new AppError('auth-one-time-token-invalid', 'One-time token is invalid.');
  }
  if (record.redeemedAt) {
    throw new AppError('auth-one-time-token-used', 'One-time token has already been used.');
  }
  if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
    throw new AppError('auth-one-time-token-expired', 'One-time token has expired.');
  }
  const updated = await AppAuthOneTimeTokens.updateAsync(
    { _id: jti, redeemedAt: null },
    {
      $set: {
        redeemedAt: new Date(),
      },
    },
  );
  if (!updated) {
    throw new AppError('auth-one-time-token-used', 'One-time token has already been used.');
  }
  const user = await getAppUserById(userId);
  if (!user) {
    throw new AppError('auth-user-missing', 'Authenticated user no longer exists.');
  }
  return {
    ...(await issueAccessOnlyAppAuthSession(user)),
    purpose,
  };
}

export function normalizeAppAuthClientType(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (normalized === 'mobile') return 'mobile';
  return 'web';
}

function isSafeRelativeTarget(value) {
  const normalized = normalizeText(value);
  return Boolean(normalized) && normalized.startsWith('/') && !normalized.startsWith('//');
}

function getRequestBaseOrigin(req) {
  const rootUrl = normalizeText(getPublicAppBaseUrl());
  if (rootUrl) {
    try {
      return new URL(rootUrl).origin;
    } catch (_error) {}
  }

  const headers = (req && req.headers) || {};
  const protocol = normalizeText(headers['x-forwarded-proto'] || req?.protocol || 'http')
    .split(',')[0]
    .trim() || 'http';
  const host = normalizeText(headers['x-forwarded-host'] || headers.host)
    .split(',')[0]
    .trim();
  return host ? `${protocol}://${host}` : '';
}

export function buildAppAuthCallbackUrl(req) {
  const baseOrigin = getRequestBaseOrigin(req);
  if (!baseOrigin) {
    throw new Error('Public app base URL is required for Google sign-in');
  }
  return `${baseOrigin}${APP_AUTH_GOOGLE_CALLBACK_PATH}`;
}

export function isAllowedAppAuthReturnTarget(target, clientType, req) {
  const normalizedTarget = normalizeText(target);
  if (!normalizedTarget) return false;

  if (isSafeRelativeTarget(normalizedTarget)) {
    return normalizeAppAuthClientType(clientType) === 'web';
  }

  let parsed = null;
  try {
    parsed = new URL(normalizedTarget);
  } catch (_error) {
    return false;
  }

  const protocol = normalizeText(parsed.protocol).toLowerCase();
  if (normalizeAppAuthClientType(clientType) === 'mobile') {
    if (protocol === 'metacells-mobile-app:' || protocol === 'metacells:') {
      return true;
    }
  }
  if (protocol !== 'https:' && protocol !== 'http:') {
    return false;
  }

  const requestOrigin = normalizeText(getRequestBaseOrigin(req)).replace(/\/+$/g, '');
  const allowedOrigins = new Set(
    [requestOrigin, ...getAppAuthConfig().allowedReturnOrigins].filter(Boolean),
  );
  return allowedOrigins.has(parsed.origin.replace(/\/+$/g, ''));
}

export function buildDefaultAppAuthReturnTarget(clientType) {
  return normalizeAppAuthClientType(clientType) === 'mobile'
    ? MOBILE_APP_AUTH_CALLBACK
    : APP_AUTH_LOGIN_CALLBACK_PATH;
}

export function resolveAppAuthReturnTarget(target, clientType, req) {
  const normalizedTarget = normalizeText(target);
  if (isAllowedAppAuthReturnTarget(normalizedTarget, clientType, req)) {
    return normalizedTarget;
  }
  return buildDefaultAppAuthReturnTarget(clientType);
}

function appendHashParamsToUrl(url, params) {
  const hash = String(url.hash || '').replace(/^#/, '');
  const hashParams = new URLSearchParams(hash);
  Object.entries(params || {}).forEach(([key, value]) => {
    const normalizedValue = value == null ? '' : String(value);
    if (!normalizedValue) {
      hashParams.delete(key);
      return;
    }
    hashParams.set(key, normalizedValue);
  });
  const hashText = hashParams.toString();
  url.hash = hashText ? `#${hashText}` : '';
  return url;
}

export function appendAppAuthResultToReturnTarget(target, params) {
  const normalizedTarget = normalizeText(target);
  if (!normalizedTarget) return buildDefaultAppAuthReturnTarget('web');

  if (isSafeRelativeTarget(normalizedTarget)) {
    const url = new URL(normalizedTarget, 'https://metacells.local');
    appendHashParamsToUrl(url, params);
    return `${url.pathname}${url.search}${url.hash}`;
  }

  const url = new URL(normalizedTarget);
  appendHashParamsToUrl(url, params);
  return url.toString();
}

export function issueGoogleOauthState({
  clientType,
  returnTo,
  redirectUri,
}) {
  return issueAppOauthState({
    provider: 'google',
    clientType,
    returnTo,
    redirectUri,
  });
}

export function issueAppOauthState({
  provider,
  clientType,
  returnTo,
  redirectUri,
}) {
  return buildSignedToken(
    {
      type: 'app_oauth_state',
      provider: normalizeText(provider),
      clientType: normalizeAppAuthClientType(clientType),
      returnTo: normalizeText(returnTo),
      redirectUri: normalizeText(redirectUri),
    },
    15 * 60,
  );
}

export function verifyGoogleOauthState(state) {
  const payload = verifySignedToken(state);
  if (payload.type === 'google_oauth_state') return payload;
  if (payload.type === 'app_oauth_state' && normalizeText(payload.provider) === 'google') {
    return payload;
  }
  throw new Error('Invalid token type');
}

export function verifyAppOauthState(state, provider) {
  const payload = verifySignedToken(state);
  if (payload.type !== 'app_oauth_state') {
    throw new Error('Invalid token type');
  }
  const expectedProvider = normalizeText(provider);
  if (expectedProvider && normalizeText(payload.provider) !== expectedProvider) {
    throw new Error('Invalid OAuth provider');
  }
  return payload;
}

registerMethods({
  async 'auth.issueOneTimeAccessToken'(options = {}) {
    const userId = getContextUserId(this);
    return issueOneTimeAccessTokenForUser(userId, options);
  },
  async 'auth.checkUsernameAvailability'(username) {
    const normalizedUsername = validateAppUsername(username);
    return {
      username: normalizedUsername,
      available: await isAppUsernameAvailable(normalizedUsername, getContextUserId(this)),
    };
  },
});
