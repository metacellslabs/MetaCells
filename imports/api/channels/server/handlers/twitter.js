import crypto from 'node:crypto';
import { defineChannelHandler } from '../handler-definition.js';
import { logChannelServerMessage } from '../logging.js';
import { getAppAuthConfig } from '../../../auth/index.js';
import { updateOauthGrant, upsertOauthAccount, upsertOauthGrant } from '../../../oauth/index.js';
import {
  beginChannelOauthConnect,
  buildOauthCallbackUrl,
  buildProviderOauthStatusRedirect,
  firstNonEmpty,
  normalizeScopeList,
  normalizeText,
  renderOauthResultPage,
  resolveProviderOauthResultRedirect,
  updateChannelOauthMetadata,
} from '../oauth-connect-helpers.js';
import { consumeChannelOauthSession } from '../oauth-sessions.js';
import {
  markOauthChannelConnected,
  markOauthChannelError,
} from '../oauth-channel-state.js';
import { resolveStoredBearerTokenSettings } from '../oauth-bearer-store.js';

const TWITTER_AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize';
const TWITTER_TOKEN_URL = 'https://api.x.com/2/oauth2/token';
const TWITTER_OAUTH_CALLBACK_PATH = '/channels/twitter/oauth/callback';
const TWITTER_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;
const TWITTER_TOKEN_REFRESH_SKEW_MS = 60 * 1000;

function formatNestedError(error) {
  if (!error) return '';
  if (Array.isArray(error.errors) && error.errors.length) {
    return error.errors
      .map((item) => formatNestedError(item))
      .filter(Boolean)
      .join('; ');
  }
  if (error.cause) {
    const causeMessage = formatNestedError(error.cause);
    if (causeMessage) return causeMessage;
  }
  return String(error.message || error.code || error || '').trim();
}

function logTwitter(event, payload) {
  logChannelServerMessage('channels.twitter', event, payload);
}

function normalizeTwitterSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    accessToken: normalizeText(source.accessToken),
    oauthScopes: normalizeScopeList(
      source.oauthScopes || 'tweet.read tweet.write users.read offline.access',
    ),
    apiBaseUrl: normalizeText(source.apiBaseUrl || 'https://api.x.com').replace(
      /\/+$/,
      '',
    ),
  };
}

function resolveTwitterOauthClientSettings(settings) {
  const normalized = normalizeTwitterSettings(settings);
  const appAuth = getAppAuthConfig();
  return {
    ...normalized,
    oauthClientId: normalizeText(appAuth.xClientId),
    oauthClientSecret: normalizeText(appAuth.xClientSecret),
  };
}

function validateTwitterSettings(settings) {
  const normalized = resolveTwitterOauthClientSettings(settings);
  if (!normalized.accessToken) {
    throw new Error('Twitter/X access token is required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Twitter/X API base URL is required');
  }
  return normalized;
}

function validateTwitterOauthSettings(settings) {
  const normalized = resolveTwitterOauthClientSettings(settings);
  if (!normalized.oauthClientId || !normalized.oauthClientSecret) {
    throw new Error('X OAuth credentials are not configured in the main app environment');
  }
  if (!normalized.oauthScopes.length) {
    throw new Error('X OAuth scopes are required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Twitter/X API base URL is required');
  }
  return normalized;
}

function buildBasicAuthHeader(clientId, clientSecret) {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

function buildPkceCodeVerifier() {
  return crypto.randomBytes(48).toString('base64url');
}

function buildPkceCodeChallenge(verifier) {
  return crypto.createHash('sha256').update(String(verifier || '')).digest('base64url');
}

function shouldRefreshToken(expiresAt) {
  const timestamp = new Date(String(expiresAt || ''));
  if (Number.isNaN(timestamp.getTime())) return false;
  return timestamp.getTime() <= Date.now() + TWITTER_TOKEN_REFRESH_SKEW_MS;
}

async function exchangeTwitterToken(params, settings) {
  const response = await fetch(TWITTER_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: buildBasicAuthHeader(
        settings.oauthClientId,
        settings.oauthClientSecret,
      ),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      buildTwitterErrorMessage(
        payload,
        response.statusText || 'Twitter/X OAuth token exchange failed',
      ),
    );
  }
  return payload || {};
}

async function maybeRefreshTwitterAccessToken(oauthContext, currentSettings) {
  const grant = oauthContext && oauthContext.grant;
  if (!grant || !normalizeText(grant.refreshToken) || !shouldRefreshToken(grant.expiresAt)) {
    return oauthContext.settings;
  }
  const settings = validateTwitterOauthSettings(currentSettings);
  const payload = await exchangeTwitterToken(
    {
      grant_type: 'refresh_token',
      refresh_token: normalizeText(grant.refreshToken),
      client_id: settings.oauthClientId,
    },
    settings,
  );
  const refreshedAccessToken = normalizeText(payload && payload.access_token);
  if (!refreshedAccessToken) {
    throw new Error('Twitter/X refresh token exchange did not return an access token');
  }
  const refreshedScopes = normalizeScopeList(
    normalizeText(payload && payload.scope) || settings.oauthScopes,
  );
  const expiresInSeconds = Math.max(0, Number(payload && payload.expires_in) || 0);
  const expiresAt =
    expiresInSeconds > 0
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : '';
  await updateOauthGrant(grant._id, {
    accessToken: refreshedAccessToken,
    refreshToken: normalizeText(payload && payload.refresh_token) || normalizeText(grant.refreshToken),
    expiresAt,
    grantedScopes: refreshedScopes,
    lastRefreshAt: new Date(),
    lastError: '',
    status: 'active',
  });
  return {
    ...oauthContext.settings,
    accessToken: refreshedAccessToken,
  };
}

async function buildTwitterRuntimeSettings(settings, channel = null) {
  const normalized = normalizeTwitterSettings(settings);
  const oauthContext = await resolveStoredBearerTokenSettings({
    provider: 'twitter',
    resourceId: 'twitter',
    accessTokenKey: 'accessToken',
    channel,
    settings,
    grantedScopes: normalized.oauthScopes,
    requiredScopes: normalized.oauthScopes,
    clientKey: normalizeText(getAppAuthConfig().xClientId),
    buildAccountInput({ channel: currentChannel }) {
      return {
        providerAccountId: normalizeText(
          currentChannel && (currentChannel.externalAccountId || currentChannel.id),
        ),
        displayName:
          normalizeText(
            currentChannel && (currentChannel.accountLabel || currentChannel.label),
          ) || 'twitter',
      };
    },
    buildMetadata({ channel: currentChannel }) {
      return {
        connectorId: 'twitter',
        channelId: normalizeText(currentChannel && currentChannel.id),
      };
    },
  });
  const mergedSettings = await maybeRefreshTwitterAccessToken(oauthContext, oauthContext.settings);
  return validateTwitterSettings(mergedSettings);
}

function buildTwitterErrorMessage(payload, fallback) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const errors = Array.isArray(source.errors) ? source.errors : [];
  const detail = normalizeText(source.detail || source.title || source.error || fallback);
  if (!errors.length) return detail;
  const nested = errors
    .map((item) =>
      normalizeText(item && (item.message || item.detail || item.title || item.value)),
    )
    .filter(Boolean)
    .join('; ');
  return nested || detail;
}

async function callTwitterApi({ accessToken, apiBaseUrl }, path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(
      buildTwitterErrorMessage(
        payload,
        response.statusText || 'Twitter/X API request failed',
      ),
    );
  }

  return payload;
}

async function updateTwitterChannelAfterOauth({
  session,
  validated,
  tokenPayload,
  profile,
}) {
  const user = profile && profile.data && typeof profile.data === 'object' ? profile.data : {};
  const userId = normalizeText(user.id);
  const handle = normalizeText(user.username);
  const accountLabel = handle ? `@${handle}` : userId || session.label;
  const grantedScopes = normalizeScopeList(
    normalizeText(tokenPayload && tokenPayload.scope) || validated.oauthScopes,
  );
  const requiredScopes = normalizeScopeList(validated.oauthScopes);
  const expiresInSeconds = Math.max(0, Number(tokenPayload && tokenPayload.expires_in) || 0);
  const expiresAt =
    expiresInSeconds > 0
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : '';

  const account = await upsertOauthAccount({
    provider: 'twitter',
    providerAccountId: userId || handle || session.channelId,
    displayName: accountLabel,
    metadata: {
      connectorId: 'twitter',
      channelId: session.channelId,
      username: handle,
    },
    status: 'active',
  });

  const grant = await upsertOauthGrant({
    provider: 'twitter',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: validated.oauthClientId,
    resourceType: 'channel-connector',
    resourceId: 'twitter',
    grantedScopes,
    requiredScopes,
    accessToken: normalizeText(tokenPayload && tokenPayload.access_token),
    refreshToken: normalizeText(tokenPayload && tokenPayload.refresh_token),
    expiresAt,
    tokenType: normalizeText(tokenPayload && tokenPayload.token_type) || 'Bearer',
    metadata: {
      connectorId: 'twitter',
      channelId: session.channelId,
      username: handle,
      userId,
    },
    status: 'active',
    lastUsedAt: new Date(),
  });

  const message = `Connected X account ${accountLabel}`;
  await updateChannelOauthMetadata(
    session.channelId,
    {
      accessToken: '',
      apiBaseUrl: validated.apiBaseUrl,
    },
    {
      oauthProvider: 'twitter',
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
      accountKey: userId,
      accountLabel,
      externalAccountId: userId,
      lastTestAt: new Date(),
      lastTestMessage: message,
      watchError: '',
    },
  );
  await markOauthChannelConnected(session.channelId, {
    accountKey: userId,
    accountLabel,
    externalAccountId: userId,
    grantedScopes,
    requiredScopes,
    lastTestAt: new Date(),
    lastTestMessage: message,
    watchError: '',
  });
  return message;
}

async function beginTwitterOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  const codeVerifier = buildPkceCodeVerifier();
  const draft = await beginChannelOauthConnect({
    connectorId: 'twitter',
    providerKey: 'twitter',
    channelId,
    label,
    enabled,
    settings,
    clientType,
    returnTo,
    ttlMs: TWITTER_OAUTH_SESSION_TTL_MS,
    metadata: {
      codeVerifier,
    },
    validateSettings: validateTwitterOauthSettings,
  });
  const validated = validateTwitterOauthSettings(draft.settings);
  const redirectUri = buildOauthCallbackUrl(TWITTER_OAUTH_CALLBACK_PATH, req);
  const authUrl = new URL(TWITTER_AUTHORIZE_URL);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', validated.oauthClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', draft.state);
  authUrl.searchParams.set('scope', validated.oauthScopes.join(' '));
  authUrl.searchParams.set('code_challenge', buildPkceCodeChallenge(codeVerifier));
  authUrl.searchParams.set('code_challenge_method', 'S256');
  return {
    ok: true,
    authUrl: authUrl.toString(),
    url: authUrl.toString(),
  };
}

async function consumeTwitterOAuthCallback(req) {
  const query =
    req && req.query && typeof req.query === 'object'
      ? req.query
      : {};
  const state = normalizeText(query.state);
  const code = normalizeText(query.code);
  const oauthError = normalizeText(query.error);
  const oauthErrorDescription = normalizeText(query.error_description);
  const session = state ? await consumeChannelOauthSession(state) : null;

  if (!session) {
    const message = 'X authorization session is missing or expired.';
    return {
      status: 'error',
      message,
      redirectPath: buildProviderOauthStatusRedirect('twitter', 'error', '', message),
    };
  }

  if (oauthError) {
    const message = firstNonEmpty(
      oauthErrorDescription,
      oauthError,
      'X authorization failed',
    );
    return {
      status: 'error',
      message,
      redirectPath: resolveProviderOauthResultRedirect('twitter', session, 'error', message),
    };
  }

  if (!code) {
    const message = 'X authorization code is missing.';
    return {
      status: 'error',
      message,
      redirectPath: resolveProviderOauthResultRedirect('twitter', session, 'error', message),
    };
  }

  try {
    const validated = validateTwitterOauthSettings(session.settings);
    const redirectUri = buildOauthCallbackUrl(TWITTER_OAUTH_CALLBACK_PATH, req);
    const tokenPayload = await exchangeTwitterToken(
      {
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: normalizeText(session.metadata && session.metadata.codeVerifier),
      },
      validated,
    );
    const accessToken = normalizeText(tokenPayload && tokenPayload.access_token);
    if (!accessToken) {
      throw new Error('Twitter/X OAuth token exchange did not return an access token');
    }
    const profile = await callTwitterApi(
      { accessToken, apiBaseUrl: validated.apiBaseUrl },
      '/2/users/me',
    );
    const message = await updateTwitterChannelAfterOauth({
      session,
      validated,
      tokenPayload,
      profile,
    });
    return {
      status: 'success',
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'twitter',
        session,
        'success',
        message,
      ),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Twitter/X OAuth connect failed';
    try {
      await markOauthChannelError(session.channelId, message, {
        lastTestAt: new Date(),
        lastTestMessage: message,
        watchError: message,
      });
    } catch (_updateError) {}
    return {
      status: 'error',
      message,
      redirectPath: resolveProviderOauthResultRedirect('twitter', session, 'error', message),
    };
  }
}

export async function testTwitterConnection(settings, channel = null) {
  const validated = await buildTwitterRuntimeSettings(settings, channel);

  try {
    logTwitter('test.start', { apiBaseUrl: validated.apiBaseUrl });
    const payload = await callTwitterApi(validated, '/2/users/me');
    const user =
      payload && payload.data && typeof payload.data === 'object'
        ? payload.data
        : {};
    const handle = normalizeText(user.username);
    const userId = normalizeText(user.id);
    logTwitter('test.success', { handle, userId });
    return {
      ok: true,
      message: `Connected Twitter/X account ${handle ? `@${handle}` : userId || '(unknown user)'}`,
    };
  } catch (error) {
    const message =
      formatNestedError(error) || 'Failed to connect to Twitter/X channel';
    logTwitter('test.failed', { message });
    throw new Error(message);
  }
}

export async function sendTwitterMessage(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const settings =
    source.settings && typeof source.settings === 'object'
      ? source.settings
      : {};
  const validated = await buildTwitterRuntimeSettings(settings, source.channel || null);
  const body = normalizeText(source.body);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.filter((item) => item && typeof item === 'object')
    : [];

  if (!body) {
    throw new Error('Twitter/X send requires a message body');
  }
  if (attachments.length) {
    throw new Error('Twitter/X send does not support attachments yet');
  }

  const response = await callTwitterApi(validated, '/2/tweets', {
    method: 'POST',
    body: {
      text: body,
    },
  });
  const data =
    response && response.data && typeof response.data === 'object'
      ? response.data
      : {};

  return {
    ok: true,
    tweetId: normalizeText(data.id),
    text: normalizeText(data.text),
  };
}

const TWITTER_HANDLER = defineChannelHandler({
  id: 'twitter',
  name: 'X',
  summary: 'X/Twitter outbound posting channel.',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsMultiAccount: true,
  },
  docs: [
    'https://developer.x.com/en/docs/x-api/tweets/manage-tweets/introduction',
    'https://developer.x.com/en/docs/x-api/tweets/search/introduction',
  ],
  popularMethods: ['POST /2/tweets', 'GET /2/tweets/search/recent', 'GET /2/users/me'],
  capabilities: {
    test: true,
    send: true,
    receive: false,
    poll: false,
    normalizeEvent: false,
    search: false,
    attachments: false,
    oauth: true,
    actions: ['test', 'post'],
    entities: ['tweet', 'user'],
  },
  testConnection: async ({ channel, settings }) => testTwitterConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendTwitterMessage({ ...(payload || {}), settings, channel }),
  getConnectUrl: async (input) =>
    beginTwitterOAuthConnect({
      channelId: String(input && input.channelId ? input.channelId : ''),
      label: input && input.label,
      enabled: !input || input.enabled !== false,
      settings: (input && input.settings) || {},
      clientType: input && input.clientType,
      returnTo: input && input.returnTo,
      req: null,
    }),
  createMiddleware() {
    return async (req, res, next) => {
      const url = normalizeText(req && req.url);
      const method = normalizeText(req && req.method).toUpperCase() || 'GET';
      if (
        new RegExp(`^${TWITTER_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
          url,
        ) &&
        method === 'GET'
      ) {
        const result = await consumeTwitterOAuthCallback(req);
        res.statusCode = result.status === 'success' ? 200 : 400;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderOauthResultPage('X', result.status, result.message, result.redirectPath));
        return;
      }
      next();
    };
  },
});

export default TWITTER_HANDLER;
