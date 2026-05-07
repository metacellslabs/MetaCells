import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  findSettingsDocByChannelId,
} from '../../settings/index.js';
import { getPublicAppBaseUrl } from '../../../../lib/service-defaults.js';
import {
  buildChannelOauthStatusRedirect,
  createChannelOauthSession,
  normalizeChannelOauthClientType,
  purgeExpiredChannelOauthSessions,
  resolveChannelOauthResultRedirect,
} from './oauth-sessions.js';
import { markOauthChannelInProgress } from './oauth-channel-state.js';

export function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function firstNonEmpty(...values) {
  for (let index = 0; index < values.length; index += 1) {
    const candidate = normalizeText(values[index]);
    if (candidate) return candidate;
  }
  return '';
}

export function normalizeScopeList(value) {
  return Array.from(
    new Set(
      (Array.isArray(value) ? value : String(value || '').split(/[\s,]+/))
        .map((item) => normalizeText(item))
        .filter(Boolean),
    ),
  );
}

export function buildOauthStatusParam(providerKey, kind = 'status') {
  const provider = normalizeText(providerKey).toLowerCase();
  if (kind === 'channelId') return `${provider}_channel_id`;
  if (kind === 'message') return `${provider}_oauth_message`;
  return `${provider}_oauth`;
}

export function buildProviderOauthStatusRedirect(providerKey, status, channelId, message) {
  return buildChannelOauthStatusRedirect(
    {
      tab: 'channels',
      statusParam: buildOauthStatusParam(providerKey, 'status'),
      channelIdParam: buildOauthStatusParam(providerKey, 'channelId'),
      messageParam: buildOauthStatusParam(providerKey, 'message'),
    },
    status,
    channelId,
    message,
  );
}

export function resolveProviderOauthResultRedirect(providerKey, session, status, message) {
  return resolveChannelOauthResultRedirect(session, status, message, {
    tab: 'channels',
    statusParam: buildOauthStatusParam(providerKey, 'status'),
    channelIdParam: buildOauthStatusParam(providerKey, 'channelId'),
    messageParam: buildOauthStatusParam(providerKey, 'message'),
    mobileTarget: `metacells://oauth?provider=${normalizeText(providerKey)}`,
  });
}

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOauthResultPage(providerLabel, status, message, redirectPath) {
  const safeProviderLabel = escapeHtml(providerLabel || 'OAuth');
  const safeStatus = escapeHtml(status || '');
  const safeMessage = escapeHtml(message || '');
  const safeRedirectPath = escapeHtml(redirectPath || '/settings?tab=channels');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeProviderLabel} Connect</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; margin:0; background:#f5f7fa; color:#1f2937; }
      main { max-width:560px; margin:64px auto; background:#fff; border:1px solid #d0d7de; border-radius:12px; padding:28px; box-shadow:0 10px 28px rgba(0,0,0,0.08); }
      h1 { margin:0 0 10px; font-size:28px; }
      p { line-height:1.5; }
      a { color:#155eef; font-weight:600; }
    </style>
  </head>
  <body>
    <main>
      <h1>${safeProviderLabel} ${safeStatus}</h1>
      <p>${safeMessage || 'Returning...'}</p>
      <p><a href="${safeRedirectPath}">Continue</a></p>
    </main>
    <script>
      window.setTimeout(function () {
        window.location.replace(${JSON.stringify(redirectPath || '/settings?tab=channels')});
      }, 1200);
    </script>
  </body>
</html>`;
}

export function buildRequestBaseUrl(req) {
  const headers = (req && req.headers) || {};
  const protocolHeader = normalizeText(headers['x-forwarded-proto'] || req?.protocol || 'http');
  const protocol = protocolHeader.split(',')[0].trim() || 'http';
  const host = normalizeText(headers['x-forwarded-host'] || headers.host);
  return host ? `${protocol}://${host}` : '';
}

export function normalizeOauthPublicBaseUrl(value, callbackPath) {
  const text = normalizeText(value).replace(/\/+$/, '');
  const normalizedCallbackPath = normalizeText(callbackPath).toLowerCase();
  if (text && normalizedCallbackPath && text.toLowerCase().endsWith(normalizedCallbackPath)) {
    return text.slice(0, text.length - normalizedCallbackPath.length).replace(/\/+$/, '');
  }
  return text;
}

export function buildOauthBaseOrigin(callbackPath, req) {
  const configured = normalizeOauthPublicBaseUrl(getPublicAppBaseUrl(), callbackPath);
  if (configured) return configured;
  return normalizeOauthPublicBaseUrl(buildRequestBaseUrl(req), callbackPath);
}

export function buildOauthCallbackUrl(callbackPath, req) {
  const baseUrl = buildOauthBaseOrigin(callbackPath, req);
  if (!baseUrl) {
    throw new Error('Public app base URL is required for OAuth connect');
  }
  return `${baseUrl}${normalizeText(callbackPath)}`;
}

export async function loadOauthChannelDraft({
  channelId,
  label,
  enabled,
  settings,
}) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) {
    throw new Error('Channel id is required');
  }
  const current = await findSettingsDocByChannelId(normalizedChannelId);
  const channels = Array.isArray(current && current.communicationChannels)
    ? current.communicationChannels
    : [];
  const channel = channels.find(
    (item) => item && String(item.id || '') === normalizedChannelId,
  );
  if (!channel) {
    throw new Error('Communication channel not found');
  }
  return {
    channel,
    label: normalizeText(label) || normalizeText(channel.label) || normalizedChannelId,
    enabled: enabled !== false,
    settings: {
      ...asPlainObject(channel.settings),
      ...asPlainObject(settings),
    },
  };
}

export async function beginChannelOauthConnect({
  connectorId,
  providerKey,
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  ttlMs,
  metadata,
  validateSettings,
}) {
  const draft = await loadOauthChannelDraft({
    channelId,
    label,
    enabled,
    settings,
  });
  if (typeof validateSettings === 'function') {
    validateSettings(draft.settings);
  }
  await purgeExpiredChannelOauthSessions(normalizeText(connectorId));
  await markOauthChannelInProgress(draft.channel.id, {
    label: draft.label,
    enabled: draft.enabled,
    settings: draft.settings,
    watchError: '',
    lastTestMessage: '',
  });
  const session = await createChannelOauthSession({
    connectorId: normalizeText(connectorId),
    channelId: draft.channel.id,
    label: draft.label,
    enabled: draft.enabled,
    settings: draft.settings,
    clientType: normalizeChannelOauthClientType(clientType),
    returnTo: normalizeText(returnTo),
    ttlMs,
    metadata: asPlainObject(metadata),
  });
  return {
    ...draft,
    state: session.state,
    clientType: normalizeChannelOauthClientType(clientType),
    providerKey: normalizeText(providerKey).toLowerCase(),
  };
}

export async function updateChannelOauthMetadata(channelId, settingsPatch = {}, metaPatch = {}) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) return;
  const settingsDoc = await findSettingsDocByChannelId(normalizedChannelId);
  if (!settingsDoc) return;
  const settingsSource = asPlainObject(settingsPatch);
  const metaSource = asPlainObject(metaPatch);
  const channels = Array.isArray(settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels
    : [];
  const nextChannels = channels.map((channel) => {
    if (!channel || String(channel.id || '') !== normalizedChannelId) return channel;
    return {
      ...channel,
      ...metaSource,
      settings: {
        ...asPlainObject(channel.settings),
        ...settingsSource,
      },
    };
  });
  await AppSettings.updateAsync(
    {
      _id: String((settingsDoc && settingsDoc._id) || DEFAULT_SETTINGS_ID),
    },
    {
      $set: {
        communicationChannels: nextChannels,
        updatedAt: new Date(),
      },
    },
  );
}
