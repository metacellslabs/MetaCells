import { defineChannelHandler } from '../handler-definition.js';
import { logChannelServerMessage } from '../logging.js';
import { getAppAuthConfig } from '../../../auth/index.js';
import { upsertOauthAccount, upsertOauthGrant } from '../../../oauth/index.js';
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

const LINKEDIN_AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const LINKEDIN_OAUTH_CALLBACK_PATH = '/channels/linkedin/oauth/callback';
const LINKEDIN_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;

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

function logLinkedIn(event, payload) {
  logChannelServerMessage('channels.linkedin', event, payload);
}

function normalizeLinkedInSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    accessToken: normalizeText(source.accessToken),
    authorUrn: normalizeText(source.authorUrn),
    oauthScopes: normalizeScopeList(source.oauthScopes || 'openid profile w_member_social'),
    apiBaseUrl: normalizeText(source.apiBaseUrl || 'https://api.linkedin.com').replace(
      /\/+$/,
      '',
    ),
  };
}

function resolveLinkedInOauthClientSettings(settings) {
  const normalized = normalizeLinkedInSettings(settings);
  const appAuth = getAppAuthConfig();
  return {
    ...normalized,
    oauthClientId: normalizeText(appAuth.linkedInClientId),
    oauthClientSecret: normalizeText(appAuth.linkedInClientSecret),
  };
}

function validateLinkedInSettings(settings) {
  const normalized = resolveLinkedInOauthClientSettings(settings);
  if (!normalized.accessToken) {
    throw new Error('LinkedIn access token is required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('LinkedIn API base URL is required');
  }
  return normalized;
}

function validateLinkedInOauthSettings(settings) {
  const normalized = resolveLinkedInOauthClientSettings(settings);
  if (!normalized.oauthClientId || !normalized.oauthClientSecret) {
    throw new Error(
      'LinkedIn OAuth credentials are not configured in the main app environment',
    );
  }
  if (!normalized.oauthScopes.length) {
    throw new Error('LinkedIn OAuth scopes are required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('LinkedIn API base URL is required');
  }
  return normalized;
}

async function buildLinkedInRuntimeSettings(settings, channel = null) {
  const oauthContext = await resolveStoredBearerTokenSettings({
    provider: 'linkedin',
    resourceId: 'linkedin',
    accessTokenKey: 'accessToken',
    channel,
    settings,
    grantedScopes: normalizeLinkedInSettings(settings).oauthScopes,
    requiredScopes: normalizeLinkedInSettings(settings).oauthScopes,
    clientKey: normalizeText(getAppAuthConfig().linkedInClientId),
    buildAccountInput({ channel: currentChannel, settings: currentSettings }) {
      const authorUrn = normalizeText(currentSettings && currentSettings.authorUrn);
      return {
        providerAccountId:
          authorUrn ||
          normalizeText(
            currentChannel && (currentChannel.externalAccountId || currentChannel.id),
          ),
        displayName:
          normalizeText(
            currentChannel && (currentChannel.accountLabel || currentChannel.label),
          ) ||
          authorUrn ||
          'linkedin',
      };
    },
    buildMetadata({ channel: currentChannel, settings: currentSettings }) {
      return {
        connectorId: 'linkedin',
        channelId: normalizeText(currentChannel && currentChannel.id),
        authorUrn: normalizeText(currentSettings && currentSettings.authorUrn),
      };
    },
  });
  return validateLinkedInSettings(oauthContext.settings);
}

function buildLinkedInErrorMessage(payload, fallback) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return normalizeText(
    source.message ||
      source.error_description ||
      source.error ||
      source.detail ||
      source.title ||
      fallback,
  );
}

async function callLinkedInApi({ accessToken, apiBaseUrl }, path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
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
      buildLinkedInErrorMessage(
        payload,
        text || response.statusText || 'LinkedIn API request failed',
      ),
    );
  }

  return payload;
}

async function exchangeLinkedInCodeForToken(settings, code, redirectUri) {
  const response = await fetch(LINKEDIN_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: normalizeText(code),
      client_id: settings.oauthClientId,
      client_secret: settings.oauthClientSecret,
      redirect_uri: normalizeText(redirectUri),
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
      buildLinkedInErrorMessage(
        payload,
        text || response.statusText || 'LinkedIn OAuth token exchange failed',
      ),
    );
  }
  return payload || {};
}

async function resolveLinkedInAuthor(settings, channel = null) {
  const validated = await buildLinkedInRuntimeSettings(settings, channel);
  if (validated.authorUrn) {
    return validated.authorUrn;
  }
  const payload = await callLinkedInApi(validated, '/v2/userinfo');
  const sub = normalizeText(payload && payload.sub);
  if (!sub) {
    throw new Error(
      'LinkedIn author URN is required, or the token must support /v2/userinfo',
    );
  }
  return `urn:li:person:${sub}`;
}

async function updateLinkedInChannelAfterOauth({
  session,
  validated,
  profile,
  tokenPayload,
}) {
  const sub = normalizeText(profile && profile.sub);
  const authorUrn = `urn:li:person:${sub}`;
  const email = normalizeText(profile && profile.email).toLowerCase();
  const name = firstNonEmpty(
    profile && profile.name,
    profile && profile.given_name,
    authorUrn,
    session.label,
  );
  const grantedScopes = normalizeScopeList(
    decodeURIComponent(normalizeText(tokenPayload && tokenPayload.scope)) ||
      validated.oauthScopes,
  );
  const requiredScopes = normalizeScopeList(validated.oauthScopes);
  const expiresInSeconds = Math.max(0, Number(tokenPayload && tokenPayload.expires_in) || 0);
  const expiresAt =
    expiresInSeconds > 0
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : '';

  const account = await upsertOauthAccount({
    provider: 'linkedin',
    providerAccountId: sub || authorUrn || session.channelId,
    email,
    displayName: name,
    metadata: {
      connectorId: 'linkedin',
      channelId: session.channelId,
      authorUrn,
    },
    status: 'active',
  });

  const grant = await upsertOauthGrant({
    provider: 'linkedin',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: validated.oauthClientId,
    resourceType: 'channel-connector',
    resourceId: 'linkedin',
    grantedScopes,
    requiredScopes,
    accessToken: normalizeText(tokenPayload && tokenPayload.access_token),
    refreshToken: normalizeText(tokenPayload && tokenPayload.refresh_token),
    expiresAt,
    tokenType: normalizeText(tokenPayload && tokenPayload.token_type) || 'Bearer',
    metadata: {
      connectorId: 'linkedin',
      channelId: session.channelId,
      authorUrn,
    },
    status: 'active',
    lastUsedAt: new Date(),
  });

  const message = `Connected LinkedIn account ${name || authorUrn}`;
  await updateChannelOauthMetadata(
    session.channelId,
    {
      accessToken: '',
      authorUrn,
      apiBaseUrl: validated.apiBaseUrl,
    },
    {
      oauthProvider: 'linkedin',
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
      accountKey: authorUrn,
      accountLabel: name,
      externalAccountId: authorUrn,
      lastTestAt: new Date(),
      lastTestMessage: message,
      watchError: '',
    },
  );
  await markOauthChannelConnected(session.channelId, {
    accountKey: authorUrn,
    accountLabel: name,
    externalAccountId: authorUrn,
    grantedScopes,
    requiredScopes,
    lastTestAt: new Date(),
    lastTestMessage: message,
    watchError: '',
  });
  return message;
}

async function beginLinkedInOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  const draft = await beginChannelOauthConnect({
    connectorId: 'linkedin',
    providerKey: 'linkedin',
    channelId,
    label,
    enabled,
    settings,
    clientType,
    returnTo,
    ttlMs: LINKEDIN_OAUTH_SESSION_TTL_MS,
    validateSettings: validateLinkedInOauthSettings,
  });
  const validated = validateLinkedInOauthSettings(draft.settings);
  const redirectUri = buildOauthCallbackUrl(LINKEDIN_OAUTH_CALLBACK_PATH, req);
  const authUrl = new URL(LINKEDIN_AUTHORIZE_URL);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', validated.oauthClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', draft.state);
  authUrl.searchParams.set('scope', validated.oauthScopes.join(' '));
  authUrl.searchParams.set('enable_extended_login', 'true');
  return {
    ok: true,
    authUrl: authUrl.toString(),
    url: authUrl.toString(),
  };
}

async function consumeLinkedInOAuthCallback(req) {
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
    const message = 'LinkedIn authorization session is missing or expired.';
    return {
      status: 'error',
      message,
      redirectPath: buildProviderOauthStatusRedirect('linkedin', 'error', '', message),
    };
  }

  if (oauthError) {
    const message = firstNonEmpty(
      oauthErrorDescription,
      oauthError,
      'LinkedIn authorization failed',
    );
    return {
      status: 'error',
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        'error',
        message,
      ),
    };
  }

  if (!code) {
    const message = 'LinkedIn authorization code is missing.';
    return {
      status: 'error',
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        'error',
        message,
      ),
    };
  }

  try {
    const validated = validateLinkedInOauthSettings(session.settings);
    const redirectUri = buildOauthCallbackUrl(LINKEDIN_OAUTH_CALLBACK_PATH, req);
    const tokenPayload = await exchangeLinkedInCodeForToken(validated, code, redirectUri);
    const accessToken = normalizeText(tokenPayload && tokenPayload.access_token);
    if (!accessToken) {
      throw new Error('LinkedIn OAuth token exchange did not return an access token');
    }
    const profile = await callLinkedInApi(
      { accessToken, apiBaseUrl: validated.apiBaseUrl },
      '/v2/userinfo',
    );
    const message = await updateLinkedInChannelAfterOauth({
      session,
      validated,
      profile,
      tokenPayload,
    });
    return {
      status: 'success',
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        'success',
        message,
      ),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'LinkedIn OAuth connect failed';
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
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        'error',
        message,
      ),
    };
  }
}

export async function testLinkedInConnection(settings, channel = null) {
  const validated = await buildLinkedInRuntimeSettings(settings, channel);

  try {
    logLinkedIn('test.start', { apiBaseUrl: validated.apiBaseUrl });
    const payload = await callLinkedInApi(validated, '/v2/userinfo');
    const sub = normalizeText(payload && payload.sub);
    const name = normalizeText(
      payload && (payload.name || payload.localizedFirstName || payload.given_name),
    );
    const authorUrn = validated.authorUrn || (sub ? `urn:li:person:${sub}` : '');
    logLinkedIn('test.success', { sub, authorUrn });
    return {
      ok: true,
      message: `Connected LinkedIn account ${name || authorUrn || sub || '(unknown author)'}`,
    };
  } catch (error) {
    if (validated.authorUrn) {
      logLinkedIn('test.userinfo.skipped', {
        message: formatNestedError(error),
        authorUrn: validated.authorUrn,
      });
      return {
        ok: true,
        message: `LinkedIn token configured for ${validated.authorUrn}`,
      };
    }
    const message =
      formatNestedError(error) || 'Failed to connect to LinkedIn channel';
    logLinkedIn('test.failed', { message });
    throw new Error(message);
  }
}

export async function sendLinkedInMessage(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const settings =
    source.settings && typeof source.settings === 'object'
      ? source.settings
      : {};
  const validated = await buildLinkedInRuntimeSettings(settings, source.channel || null);
  const body = normalizeText(source.body);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.filter((item) => item && typeof item === 'object')
    : [];

  if (!body) {
    throw new Error('LinkedIn send requires a message body');
  }
  if (attachments.length) {
    throw new Error('LinkedIn send does not support attachments yet');
  }

  const author = await resolveLinkedInAuthor(settings, source.channel || null);
  const response = await callLinkedInApi(validated, '/v2/ugcPosts', {
    method: 'POST',
    body: {
      author,
      lifecycleState: 'PUBLISHED',
      specificContent: {
        'com.linkedin.ugc.ShareContent': {
          shareCommentary: {
            text: body,
          },
          shareMediaCategory: 'NONE',
        },
      },
      visibility: {
        'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC',
      },
    },
  });

  const id = normalizeText(response && (response.id || response.entityUrn));

  return {
    ok: true,
    postId: id,
    author,
  };
}

const LINKEDIN_HANDLER = defineChannelHandler({
  id: 'linkedin',
  name: 'LinkedIn',
  summary: 'LinkedIn posting channel for member shares/posts.',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsMultiAccount: true,
  },
  docs: ['https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin'],
  popularMethods: ['ugcPosts', 'posts', 'userinfo'],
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
    entities: ['member', 'post'],
  },
  testConnection: async ({ channel, settings }) => testLinkedInConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendLinkedInMessage({ ...(payload || {}), settings, channel }),
  getConnectUrl: async (input) =>
    beginLinkedInOAuthConnect({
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
        new RegExp(`^${LINKEDIN_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
          url,
        ) &&
        method === 'GET'
      ) {
        const result = await consumeLinkedInOAuthCallback(req);
        res.statusCode = result.status === 'success' ? 200 : 400;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          renderOauthResultPage('LinkedIn', result.status, result.message, result.redirectPath),
        );
        return;
      }
      next();
    };
  },
});

export default LINKEDIN_HANDLER;
