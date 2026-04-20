import { defineChannelHandler } from '../../../imports/api/channels/server/handler-definition.js';
import {
  consumeChannelOauthSession,
  createChannelOauthSession,
  resolveChannelOauthResultRedirect,
} from '../../../imports/api/channels/server/oauth-sessions.js';
import {
  markOauthChannelConnected,
  markOauthChannelError,
  markOauthChannelInProgress,
} from '../../../imports/api/channels/server/oauth-channel-state.js';

const __PROVIDER_CONSTANT__AUTHORIZE_URL = 'https://provider.example.com/oauth/authorize';
const __PROVIDER_CONSTANT__TOKEN_URL = 'https://provider.example.com/oauth/token';
const __PROVIDER_CONSTANT__CALLBACK_PATH = '/channels/__PROVIDER_SLUG__/oauth/callback';
const __PROVIDER_CONSTANT__OAUTH_TTL_MS = 15 * 60 * 1000;

// Runtime workbook contract:
// Keep attachment bodies, generated content, and fetched channel payloads outside
// workbook/runtimeWorkbook. Persist lightweight metadata plus artifact/cache refs in
// cells, then hydrate content lazily for preview/report UI or server-side compute that
// explicitly needs the body.

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeScopeList(value) {
  return (Array.isArray(value) ? value : String(value || '').split(/[\s,]+/))
    .map((item) => normalizeText(item))
    .filter(Boolean);
}

function normalizeSettings(settings) {
  const source = asPlainObject(settings);
  return {
    oauthClientId: normalizeText(source.oauthClientId),
    oauthClientSecret: normalizeText(source.oauthClientSecret),
    oauthRefreshToken: normalizeText(source.oauthRefreshToken),
    oauthAccessToken: normalizeText(source.oauthAccessToken),
    accessTokenExpiresAt: normalizeText(source.accessTokenExpiresAt),
    oauthScopes: normalizeScopeList(source.oauthScopes),
    publicBaseUrl: normalizeText(source.publicBaseUrl).replace(/\/+$/, ''),
    apiBaseUrl: normalizeText(source.apiBaseUrl || 'https://api.example.com').replace(/\/+$/, ''),
    limit: Math.max(1, Math.min(100, parseInt(source.limit, 10) || 20)),
  };
}

function validateSettings(settings) {
  const normalized = normalizeSettings(settings);
  if (!normalized.apiBaseUrl) {
    throw new Error('__PROVIDER_NAME__ API base URL is required');
  }
  return normalized;
}

function buildCallbackUrl(req, settings) {
  const normalized = normalizeSettings(settings);
  if (normalized.publicBaseUrl) {
    return `${normalized.publicBaseUrl}${__PROVIDER_CONSTANT__CALLBACK_PATH}`;
  }
  const headers = (req && req.headers) || {};
  const protocol = normalizeText(headers['x-forwarded-proto'] || req?.protocol || 'http')
    .split(',')[0]
    .trim();
  const host = normalizeText(headers['x-forwarded-host'] || headers.host);
  if (!host) {
    throw new Error('Public backend base URL is required for OAuth');
  }
  return `${protocol}://${host}${__PROVIDER_CONSTANT__CALLBACK_PATH}`;
}

async function exchangeRefreshToken(settings) {
  if (!settings.oauthRefreshToken) {
    return {
      accessToken: settings.oauthAccessToken,
      expiresAt: settings.accessTokenExpiresAt,
    };
  }

  const response = await fetch(__PROVIDER_CONSTANT__TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: settings.oauthClientId,
      client_secret: settings.oauthClientSecret,
      refresh_token: settings.oauthRefreshToken,
      grant_type: 'refresh_token',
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
          '__PROVIDER_NAME__ OAuth token exchange failed',
      ),
    );
  }

  return {
    accessToken: normalizeText(payload?.access_token || settings.oauthAccessToken),
    expiresAt:
      Number(payload?.expires_in) > 0
        ? new Date(Date.now() + Number(payload.expires_in) * 1000).toISOString()
        : settings.accessTokenExpiresAt,
  };
}

async function buildRuntimeSettings(settings) {
  const validated = validateSettings(settings);
  const token = await exchangeRefreshToken(validated);
  return {
    ...validated,
    accessToken: normalizeText(token.accessToken || validated.oauthAccessToken),
    accessTokenExpiresAt: normalizeText(token.expiresAt || validated.accessTokenExpiresAt),
  };
}

async function callProviderApi(settings, path, options = {}) {
  const response = await fetch(`${settings.apiBaseUrl}${path}`, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${settings.accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body == null ? undefined : JSON.stringify(options.body),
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
        payload?.error?.message || payload?.message || text || '__PROVIDER_NAME__ request failed',
      ),
    );
  }

  return payload;
}

async function fetchAccountIdentity(settings) {
  const payload = await callProviderApi(settings, '/me');
  return {
    accountId: normalizeText(payload?.id),
    accountLabel: normalizeText(payload?.name || payload?.email || payload?.username),
  };
}

function buildAuthorizationUrl({
  settings,
  callbackUrl,
  state,
}) {
  const params = new URLSearchParams({
    client_id: settings.oauthClientId,
    redirect_uri: callbackUrl,
    response_type: 'code',
    state,
  });

  if (settings.oauthScopes.length) {
    params.set('scope', settings.oauthScopes.join(' '));
  }

  return `${__PROVIDER_CONSTANT__AUTHORIZE_URL}?${params.toString()}`;
}

export default defineChannelHandler({
  id: '__CHANNEL_ID__',
  name: '__PROVIDER_NAME__',
  summary: 'Replace with a provider summary.',
  docs: ['https://provider.example.com/docs'],
  providerTemplate: '__PROVIDER_NAME__ REST API',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsMultiAccount: true,
  },
  popularMethods: ['GET /me', 'GET /search', 'POST /send'],
  capabilities: {
    test: true,
    send: true,
    receive: true,
    poll: true,
    normalizeEvent: true,
    search: true,
    oauth: true,
    actions: ['test', 'send', 'poll', 'search'],
    entities: ['message'],
  },
  async testConnection({ settings }) {
    const runtime = await buildRuntimeSettings(settings);
    const identity = await fetchAccountIdentity(runtime);
    return {
      ok: true,
      accountId: identity.accountId,
      accountLabel: identity.accountLabel,
    };
  },
  async send({ settings, payload }) {
    const runtime = await buildRuntimeSettings(settings);
    const result = await callProviderApi(runtime, '/send', {
      method: 'POST',
      body: payload,
    });
    return {
      ok: true,
      id: normalizeText(result?.id),
      raw: result,
    };
  },
  async poll({ settings }) {
    const runtime = await buildRuntimeSettings(settings);
    const result = await callProviderApi(runtime, `/events?limit=${runtime.limit}`);
    return {
      ok: true,
      items: Array.isArray(result?.items) ? result.items : [],
      raw: result,
    };
  },
  async normalizeEvent({ payload }) {
    const raw = asPlainObject(payload);
    return {
      event: normalizeText(raw.type || 'message.new'),
      message: {
        id: normalizeText(raw.id),
        text: normalizeText(raw.text || raw.body),
        raw,
      },
    };
  },
  async search({ settings, query, options }) {
    const runtime = await buildRuntimeSettings(settings);
    const limit = Math.max(1, Math.min(100, parseInt(options?.limit, 10) || runtime.limit));
    const result = await callProviderApi(
      runtime,
      `/search?q=${encodeURIComponent(normalizeText(query))}&limit=${limit}`,
    );
    const items = (Array.isArray(result?.items) ? result.items : []).map((item) => ({
      id: normalizeText(item?.id),
      title: normalizeText(item?.title || item?.subject || item?.name),
      summary: normalizeText(item?.summary || item?.snippet || item?.text),
      url: normalizeText(item?.url),
      createdAt: normalizeText(item?.createdAt || item?.created_at),
      connectorId: '__CHANNEL_ID__',
      label: '__PROVIDER_SLUG__',
      event: normalizeText(item?.event || 'message.new'),
      raw: item,
    }));
    return {
      ok: true,
      query: normalizeText(query),
      source: 'remote',
      total: Number(result?.total) || items.length,
      items,
    };
  },
  async getConnectUrl({ channel, settings, req, clientType, returnTo }) {
    const normalized = normalizeSettings(settings);
    if (!normalized.oauthClientId) {
      throw new Error('__PROVIDER_NAME__ OAuth client ID is required');
    }
    const callbackUrl = buildCallbackUrl(req, normalized);
    const { state } = await createChannelOauthSession({
      connectorId: '__CHANNEL_ID__',
      channelId: channel?.id,
      label: channel?.label,
      enabled: channel?.enabled,
      settings,
      clientType,
      returnTo,
      ttlMs: __PROVIDER_CONSTANT__OAUTH_TTL_MS,
    });
    await markOauthChannelInProgress(channel?.id, {
      authType: 'oauth',
    });
    return {
      ok: true,
      url: buildAuthorizationUrl({
        settings: normalized,
        callbackUrl,
        state,
      }),
    };
  },
  createMiddleware() {
    return {
      path: __PROVIDER_CONSTANT__CALLBACK_PATH,
      async handler(req, res) {
        const code = normalizeText(req?.query?.code);
        const state = normalizeText(req?.query?.state);
        const oauthError = normalizeText(req?.query?.error);

        const session = await consumeChannelOauthSession(state);
        if (!session) {
          res.status(400).send('OAuth session expired or invalid');
          return;
        }

        if (oauthError) {
          await markOauthChannelError(session.channelId, oauthError, {
            authType: 'oauth',
          });
          res.redirect(
            resolveChannelOauthResultRedirect(session, 'error', oauthError),
          );
          return;
        }

        try {
          if (!code) {
            throw new Error('Missing OAuth code');
          }

          const settings = normalizeSettings(session.settings);
          const callbackUrl = buildCallbackUrl(req, settings);

          const tokenResponse = await fetch(__PROVIDER_CONSTANT__TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: settings.oauthClientId,
              client_secret: settings.oauthClientSecret,
              code,
              redirect_uri: callbackUrl,
              grant_type: 'authorization_code',
            }).toString(),
          });

          const text = normalizeText(await tokenResponse.text());
          let tokenPayload = null;
          try {
            tokenPayload = text ? JSON.parse(text) : null;
          } catch (_error) {
            tokenPayload = null;
          }
          if (!tokenResponse.ok) {
            throw new Error(
              normalizeText(
                tokenPayload?.error_description || tokenPayload?.error || text || 'OAuth failed',
              ),
            );
          }

          const runtimeSettings = await buildRuntimeSettings({
            ...session.settings,
            oauthRefreshToken: normalizeText(tokenPayload?.refresh_token),
            oauthAccessToken: normalizeText(tokenPayload?.access_token),
            accessTokenExpiresAt:
              Number(tokenPayload?.expires_in) > 0
                ? new Date(Date.now() + Number(tokenPayload.expires_in) * 1000).toISOString()
                : '',
          });

          const identity = await fetchAccountIdentity(runtimeSettings);

          await markOauthChannelConnected(session.channelId, {
            authType: 'oauth',
            accountKey: identity.accountId,
            accountLabel: identity.accountLabel,
            externalAccountId: identity.accountId,
            grantedScopes: normalizeScopeList(tokenPayload?.scope),
            requiredScopes: runtimeSettings.oauthScopes,
          });

          res.redirect(
            resolveChannelOauthResultRedirect(session, 'success', '__PROVIDER_NAME__ connected'),
          );
        } catch (error) {
          const message = normalizeText(error?.message || error || 'OAuth failed');
          await markOauthChannelError(session.channelId, message, {
            authType: 'oauth',
          });
          res.redirect(resolveChannelOauthResultRedirect(session, 'error', message));
        }
      },
    };
  },
});
