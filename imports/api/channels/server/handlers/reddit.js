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
import {
  CHANNEL_STATUSES,
  PROVIDER_OAUTH_RESULT_STATUSES,
} from '../../../../lib/cell-state.js';

const REDDIT_AUTHORIZE_URL = 'https://www.reddit.com/api/v1/authorize';
const REDDIT_TOKEN_URL = 'https://www.reddit.com/api/v1/access_token';
const REDDIT_OAUTH_CALLBACK_PATH = '/channels/reddit/oauth/callback';
const REDDIT_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;
const REDDIT_TOKEN_REFRESH_SKEW_MS = 60 * 1000;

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

function logReddit(event, payload) {
  logChannelServerMessage('channels.reddit', event, payload);
}

function normalizeRedditSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    accessToken: normalizeText(source.accessToken),
    defaultSubreddit: normalizeText(source.defaultSubreddit).replace(/^r\//i, ''),
    oauthScopes: normalizeScopeList(source.oauthScopes || 'identity submit'),
    apiBaseUrl: normalizeText(source.apiBaseUrl || 'https://oauth.reddit.com').replace(
      /\/+$/,
      '',
    ),
  };
}

function resolveRedditOauthClientSettings(settings) {
  const normalized = normalizeRedditSettings(settings);
  const appAuth = getAppAuthConfig();
  return {
    ...normalized,
    oauthClientId: normalizeText(appAuth.redditClientId),
    oauthClientSecret: normalizeText(appAuth.redditClientSecret),
  };
}

function validateRedditSettings(settings) {
  const normalized = resolveRedditOauthClientSettings(settings);
  if (!normalized.accessToken) {
    throw new Error('Reddit access token is required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Reddit API base URL is required');
  }
  return normalized;
}

function validateRedditOauthSettings(settings) {
  const normalized = resolveRedditOauthClientSettings(settings);
  if (!normalized.oauthClientId || !normalized.oauthClientSecret) {
    throw new Error('Reddit OAuth credentials are not configured in the main app environment');
  }
  if (!normalized.oauthScopes.length) {
    throw new Error('Reddit OAuth scopes are required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Reddit API base URL is required');
  }
  return normalized;
}

function buildBasicAuthHeader(clientId, clientSecret) {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

function shouldRefreshToken(expiresAt) {
  const timestamp = new Date(String(expiresAt || ''));
  if (Number.isNaN(timestamp.getTime())) return false;
  return timestamp.getTime() <= Date.now() + REDDIT_TOKEN_REFRESH_SKEW_MS;
}

function buildRedditErrorMessage(payload, fallback) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const json = source.json && typeof source.json === 'object' ? source.json : {};
  const errors = Array.isArray(json.errors)
    ? json.errors
        .map((item) => (Array.isArray(item) ? item.join(': ') : String(item || '')))
        .filter(Boolean)
    : [];
  return normalizeText(
    source.message ||
      source.error ||
      source.reason ||
      (errors.length ? errors.join('; ') : '') ||
      fallback,
  );
}

async function exchangeRedditToken(params, settings) {
  const response = await fetch(REDDIT_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: buildBasicAuthHeader(
        settings.oauthClientId,
        settings.oauthClientSecret,
      ),
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'MetaCells/1.0',
    },
    body: new URLSearchParams(params).toString(),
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
      buildRedditErrorMessage(
        payload,
        text || response.statusText || 'Reddit OAuth token exchange failed',
      ),
    );
  }
  return payload || {};
}

async function maybeRefreshRedditAccessToken(oauthContext, currentSettings) {
  const grant = oauthContext && oauthContext.grant;
  if (!grant || !normalizeText(grant.refreshToken) || !shouldRefreshToken(grant.expiresAt)) {
    return oauthContext.settings;
  }
  const settings = validateRedditOauthSettings(currentSettings);
  const payload = await exchangeRedditToken(
    {
      grant_type: 'refresh_token',
      refresh_token: normalizeText(grant.refreshToken),
    },
    settings,
  );
  const refreshedAccessToken = normalizeText(payload && payload.access_token);
  if (!refreshedAccessToken) {
    throw new Error('Reddit refresh token exchange did not return an access token');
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
    status: CHANNEL_STATUSES.ACTIVE,
  });
  return {
    ...oauthContext.settings,
    accessToken: refreshedAccessToken,
  };
}

async function buildRedditRuntimeSettings(settings, channel = null) {
  const normalized = normalizeRedditSettings(settings);
  const oauthContext = await resolveStoredBearerTokenSettings({
    provider: 'reddit',
    resourceId: 'reddit',
    accessTokenKey: 'accessToken',
    channel,
    settings,
    grantedScopes: normalized.oauthScopes,
    requiredScopes: normalized.oauthScopes,
    clientKey: normalizeText(getAppAuthConfig().redditClientId),
    buildAccountInput({ channel: currentChannel }) {
      return {
        providerAccountId: normalizeText(
          currentChannel && (currentChannel.externalAccountId || currentChannel.id),
        ),
        displayName:
          normalizeText(
            currentChannel && (currentChannel.accountLabel || currentChannel.label),
          ) || 'reddit',
      };
    },
    buildMetadata({ channel: currentChannel, settings: currentSettings }) {
      return {
        connectorId: 'reddit',
        channelId: normalizeText(currentChannel && currentChannel.id),
        defaultSubreddit: normalizeText(
          currentSettings && currentSettings.defaultSubreddit,
        ),
      };
    },
  });
  const mergedSettings = await maybeRefreshRedditAccessToken(oauthContext, oauthContext.settings);
  return validateRedditSettings(mergedSettings);
}

async function callRedditApi({ accessToken, apiBaseUrl }, path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'MetaCells/1.0',
      ...(options.headers || {}),
    },
    body: options.body,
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
      buildRedditErrorMessage(
        payload,
        text || response.statusText || 'Reddit API request failed',
      ),
    );
  }

  return payload;
}

async function updateRedditChannelAfterOauth({
  session,
  validated,
  tokenPayload,
  profile,
}) {
  const username = normalizeText(profile && profile.name);
  const userId = normalizeText(profile && profile.id);
  const accountLabel = username ? `u/${username}` : userId || session.label;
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
    provider: 'reddit',
    providerAccountId: userId || username || session.channelId,
    displayName: accountLabel,
    metadata: {
      connectorId: 'reddit',
      channelId: session.channelId,
      username,
      userId,
    },
    status: CHANNEL_STATUSES.ACTIVE,
  });

  const grant = await upsertOauthGrant({
    provider: 'reddit',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: validated.oauthClientId,
    resourceType: 'channel-connector',
    resourceId: 'reddit',
    grantedScopes,
    requiredScopes,
    accessToken: normalizeText(tokenPayload && tokenPayload.access_token),
    refreshToken: normalizeText(tokenPayload && tokenPayload.refresh_token),
    expiresAt,
    tokenType: normalizeText(tokenPayload && tokenPayload.token_type) || 'bearer',
    metadata: {
      connectorId: 'reddit',
      channelId: session.channelId,
      username,
      userId,
      defaultSubreddit: validated.defaultSubreddit,
    },
    status: CHANNEL_STATUSES.ACTIVE,
    lastUsedAt: new Date(),
  });

  const message = `Connected Reddit account ${accountLabel}`;
  await updateChannelOauthMetadata(
    session.channelId,
    {
      accessToken: '',
      defaultSubreddit: validated.defaultSubreddit,
      apiBaseUrl: validated.apiBaseUrl,
    },
    {
      oauthProvider: 'reddit',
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

async function beginRedditOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  const draft = await beginChannelOauthConnect({
    connectorId: 'reddit',
    providerKey: 'reddit',
    channelId,
    label,
    enabled,
    settings,
    clientType,
    returnTo,
    ttlMs: REDDIT_OAUTH_SESSION_TTL_MS,
    validateSettings: validateRedditOauthSettings,
  });
  const validated = validateRedditOauthSettings(draft.settings);
  const redirectUri = buildOauthCallbackUrl(REDDIT_OAUTH_CALLBACK_PATH, req);
  const authUrl = new URL(REDDIT_AUTHORIZE_URL);
  authUrl.searchParams.set('client_id', validated.oauthClientId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('state', draft.state);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('duration', 'permanent');
  authUrl.searchParams.set('scope', validated.oauthScopes.join(' '));
  return {
    ok: true,
    authUrl: authUrl.toString(),
    url: authUrl.toString(),
  };
}

async function consumeRedditOAuthCallback(req) {
  const query =
    req && req.query && typeof req.query === 'object'
      ? req.query
      : {};
  const state = normalizeText(query.state);
  const code = normalizeText(query.code);
  const oauthError = normalizeText(query.error);
  const session = state ? await consumeChannelOauthSession(state) : null;

  if (!session) {
    const message = 'Reddit authorization session is missing or expired.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: buildProviderOauthStatusRedirect('reddit', PROVIDER_OAUTH_RESULT_STATUSES.ERROR, '', message),
    };
  }

  if (oauthError) {
    const message = firstNonEmpty(oauthError, 'Reddit authorization failed');
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('reddit', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  if (!code) {
    const message = 'Reddit authorization code is missing.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('reddit', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  try {
    const validated = validateRedditOauthSettings(session.settings);
    const redirectUri = buildOauthCallbackUrl(REDDIT_OAUTH_CALLBACK_PATH, req);
    const tokenPayload = await exchangeRedditToken(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      },
      validated,
    );
    const accessToken = normalizeText(tokenPayload && tokenPayload.access_token);
    if (!accessToken) {
      throw new Error('Reddit OAuth token exchange did not return an access token');
    }
    const profile = await callRedditApi(
      { accessToken, apiBaseUrl: validated.apiBaseUrl },
      '/api/v1/me',
    );
    const message = await updateRedditChannelAfterOauth({
      session,
      validated,
      tokenPayload,
      profile,
    });
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
      message,
      redirectPath: resolveProviderOauthResultRedirect('reddit', session, PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS, message),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Reddit OAuth connect failed';
    try {
      await markOauthChannelError(session.channelId, message, {
        lastTestAt: new Date(),
        lastTestMessage: message,
        watchError: message,
      });
    } catch (_updateError) {}
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('reddit', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }
}

export async function testRedditConnection(settings, channel = null) {
  const validated = await buildRedditRuntimeSettings(settings, channel);

  try {
    logReddit('test.start', { apiBaseUrl: validated.apiBaseUrl });
    const payload = await callRedditApi(validated, '/api/v1/me');
    const name = normalizeText(payload && payload.name);
    logReddit('test.success', { name });
    return {
      ok: true,
      message: `Connected Reddit account ${name ? `u/${name}` : '(unknown user)'}`,
    };
  } catch (error) {
    const message =
      formatNestedError(error) || 'Failed to connect to Reddit channel';
    logReddit('test.failed', { message });
    throw new Error(message);
  }
}

export async function sendRedditMessage(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const settings =
    source.settings && typeof source.settings === 'object'
      ? source.settings
      : {};
  const validated = await buildRedditRuntimeSettings(settings, source.channel || null);
  const subreddit = normalizeText(source.subreddit || validated.defaultSubreddit).replace(
    /^r\//i,
    '',
  );
  const title = normalizeText(source.title);
  const body = normalizeText(source.body);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.filter((item) => item && typeof item === 'object')
    : [];

  if (!subreddit) {
    throw new Error('Reddit send requires a subreddit or a default subreddit');
  }
  if (!title) {
    throw new Error('Reddit send requires a title');
  }
  if (!body) {
    throw new Error('Reddit send requires a message body');
  }
  if (attachments.length) {
    throw new Error('Reddit send does not support attachments yet');
  }

  const form = new URLSearchParams({
    api_type: 'json',
    kind: 'self',
    sr: subreddit,
    title,
    text: body,
    resubmit: 'true',
    sendreplies: 'true',
  });

  const response = await callRedditApi(validated, '/api/submit', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });

  const json = response && response.json && typeof response.json === 'object'
    ? response.json
    : {};
  const data = json.data && typeof json.data === 'object' ? json.data : {};
  const errors = Array.isArray(json.errors) ? json.errors : [];
  if (errors.length) {
    throw new Error(buildRedditErrorMessage(response, 'Reddit submit failed'));
  }

  return {
    ok: true,
    subreddit,
    url: normalizeText(data.url),
    name: normalizeText(data.name),
    id: normalizeText(data.id),
  };
}

const REDDIT_HANDLER = defineChannelHandler({
  id: 'reddit',
  name: 'Reddit',
  summary: 'Reddit outbound posting channel for self posts.',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsMultiAccount: true,
  },
  docs: ['https://developers.reddit.com/docs/api/'],
  popularMethods: ['api/v1/me', 'api/submit', 'new', 'search'],
  capabilities: {
    test: true,
    send: true,
    receive: false,
    poll: false,
    normalizeEvent: false,
    search: false,
    attachments: false,
    oauth: true,
    actions: ['test', 'submit'],
    entities: ['subreddit', 'post', 'listing'],
  },
  testConnection: async ({ channel, settings }) => testRedditConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendRedditMessage({ ...(payload || {}), settings, channel }),
  getConnectUrl: async (input) =>
    beginRedditOAuthConnect({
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
        new RegExp(`^${REDDIT_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
          url,
        ) &&
        method === 'GET'
      ) {
        const result = await consumeRedditOAuthCallback(req);
        res.statusCode = result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 200 : 400;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          renderOauthResultPage('Reddit', result.status, result.message, result.redirectPath),
        );
        return;
      }
      next();
    };
  },
});

export default REDDIT_HANDLER;
