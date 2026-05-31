import crypto from 'node:crypto';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { getPublicAppBaseUrl } from '../../../../../lib/service-defaults.js';
import { defineModel } from '../../../../../lib/orm.js';
import { AppError } from '../../../../../lib/app-error.js';
import { check, Match } from '../../../../../lib/check.js';
import { registerMethods } from '../../../../../lib/rpc.js';
import { defineChannelHandler } from '../handler-definition.js';
import { logChannelServerMessage } from '../logging.js';
import {
  ChannelOAuthSessions,
  buildChannelOauthStatusRedirect,
  consumeChannelOauthSession,
  createChannelOauthSession,
  isAllowedChannelOauthReturnTarget,
  normalizeChannelOauthClientType,
  purgeExpiredChannelOauthSessions,
  resolveChannelOauthResultRedirect,
} from '../oauth-sessions.js';
import {
  markOauthChannelConnected,
  markOauthChannelError,
  markOauthChannelInProgress,
} from '../oauth-channel-state.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  findSettingsDocByChannelId,
  getSettingsDoc,
  listSettingsDocs,
} from '../../../settings/index.js';
import { getAppAuthConfig } from '../../../auth/index.js';
import {
  getOauthGrantById,
  updateOauthGrant,
  upsertOauthAccount,
  upsertOauthGrant,
} from '../../../oauth/index.js';
import { Sheets } from '../../../sheets/index.js';
import { decodeWorkbookDocument } from '../../../sheets/workbook-codec.js';
import {
  buildArtifactPath,
  createBinaryArtifact,
  getArtifactBinary,
} from '../../../artifacts/index.js';
import { getRegisteredChannelConnectorById } from '../../connectors/index.js';
import {
  insertChannelEvent,
  buildChannelEventPreview,
} from '../../events.js';
import { StorageService } from '../../../../engine/storage-service.js';
import { WorkbookStorageAdapter } from '../../../../engine/server-workbook-storage-adapter.js';
import {
  normalizeChannelAttachment,
  resolveAttachmentFromWorkbookStorage,
} from '../../attachment-cell.js';
import {
  CHANNEL_AUTH_STATES,
  CHANNEL_STATUSES,
  PROVIDER_OAUTH_RESULT_STATUSES,
} from '../../../../lib/cell-state.js';
import {
  buildFailedFormulaResult,
  buildResolvedFormulaResult,
} from '../../../../lib/runtime-results.js';
import {
  getWorkbookCellRecord,
  listWorkbookCellEntries,
} from '../../../sheets/cell-record-helpers.js';
import {
  listWorkbookSheetIds,
} from '../../../sheets/cell-snapshot-facade.js';
import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../../../sheets/runtime-workbook-merge.js';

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

function logInstagram(event, payload) {
  logChannelServerMessage('channels.instagram', event, payload);
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizePublicImageUrl(value) {
  const text = normalizeText(value);
  if (!text) return '';
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch (_error) {
    return '';
  }
}

function normalizeInteger(value, fallback) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value, min, max, fallback) {
  return Math.max(min, Math.min(max, normalizeInteger(value, fallback)));
}

const INSTAGRAM_FORMULA_STATE = defineModel('instagram_formula_state');
const INSTAGRAM_MEDIA_LINKS = defineModel('instagram_media_links');
const INSTAGRAM_AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const INSTAGRAM_TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const INSTAGRAM_LONG_LIVED_TOKEN_URL = 'https://graph.instagram.com/access_token';
const INSTAGRAM_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;
const INSTAGRAM_WEBHOOK_BASE_PATH = '/channels/instagram/webhook';
const INSTAGRAM_OAUTH_CALLBACK_PATH = '/channels/instagram/oauth/callback';
const INSTAGRAM_PUBLIC_MEDIA_ORIGIN = 'https://media.metacells.dev';

function normalizeChannelSettings(connector, settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  const fields = Array.isArray(connector && connector.settingsFields)
    ? connector.settingsFields
    : [];
  const next = {};
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    const key = normalizeText(field && field.key);
    if (!key) continue;
    next[key] = Object.prototype.hasOwnProperty.call(source, key)
      ? source[key]
      : field.defaultValue == null
        ? ''
        : field.defaultValue;
  }
  return next;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildRequestBaseUrl(req) {
  const protocolHeader = firstNonEmpty(
    req && req.headers && req.headers['x-forwarded-proto'],
    req && req.protocol,
    'http',
  );
  const protocol = protocolHeader.split(',')[0].trim() || 'http';
  const host = firstNonEmpty(
    req && req.headers && req.headers['x-forwarded-host'],
    req && req.headers && req.headers.host,
  );
  if (!host) return '';
  return `${protocol}://${host}`;
}

function buildOAuthRedirectBaseUrl(req, settings) {
  return normalizeInstagramPublicBaseUrl(
    firstNonEmpty(settings && settings.publicBaseUrl, buildRequestBaseUrl(req)),
  );
}

async function resolveInstagramPublicBaseUrl(settings, req = null, contextOrOptions = null) {
  const settingsDoc = await getSettingsDoc(contextOrOptions);
  return normalizeInstagramPublicBaseUrl(
    firstNonEmpty(
      settingsDoc && settingsDoc.general && settingsDoc.general.publicBaseUrl,
      settings && settings.publicBaseUrl,
      buildRequestBaseUrl(req),
      getPublicAppBaseUrl(),
    ),
  );
}

function extractWebhookSignature(req) {
  const headers = (req && req.headers) || {};
  return firstNonEmpty(headers['x-hub-signature-256'], headers['x-hub-signature']);
}

function extractWebhookMode(req) {
  return normalizeText(req && req.query && req.query['hub.mode']);
}

function extractWebhookVerifyToken(req) {
  return normalizeText(req && req.query && req.query['hub.verify_token']);
}

function extractWebhookChallenge(req) {
  return normalizeText(req && req.query && req.query['hub.challenge']);
}

function getSystemInstagramWebhookVerifyToken() {
  return firstNonEmpty(
    process.env.METACELLS_INSTAGRAM_WEBHOOK_VERIFY_TOKEN,
    process.env.METACELLS_META_WEBHOOK_VERIFY_TOKEN,
    process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN,
  );
}

function isValidSystemInstagramWebhookVerifyToken(verifyToken) {
  const configuredToken = normalizeText(getSystemInstagramWebhookVerifyToken());
  const candidateToken = normalizeText(verifyToken);
  if (!configuredToken || !candidateToken) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(candidateToken), Buffer.from(configuredToken));
  } catch (_error) {
    return false;
  }
}

function verifyWebhookSignature(req, secret) {
  const normalizedSecret = normalizeText(secret);
  if (!normalizedSecret) return true;
  const signatureHeader = extractWebhookSignature(req);
  if (!signatureHeader) return false;
  const parts = String(signatureHeader).split('=');
  const algorithm = normalizeText(parts[0] || 'sha256').toLowerCase();
  const expectedDigest = normalizeText(parts[1] || parts[0] || '');
  if (algorithm !== 'sha256' || !expectedDigest) return false;
  const rawBody = req && req.rawBody ? req.rawBody : null;
  if (!rawBody) return false;
  const actualDigest = crypto
    .createHmac('sha256', normalizedSecret)
    .update(rawBody)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expectedDigest), Buffer.from(actualDigest));
  } catch (_error) {
    return false;
  }
}

async function buildInstagramCallbackUrl(req, settings, contextOrOptions = null) {
  const baseUrl = await resolveInstagramPublicBaseUrl(settings, req, contextOrOptions);
  if (!baseUrl) throw new Error('Public backend base URL is required for Instagram OAuth');
  if (
    new RegExp(`${INSTAGRAM_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
      baseUrl,
    )
  ) {
    return baseUrl;
  }
  return `${baseUrl}${INSTAGRAM_OAUTH_CALLBACK_PATH}`;
}

function normalizeOAuthScopes(value) {
  return (Array.isArray(value) ? value : String(value || '').split(','))
    .map((item) => normalizeText(item))
    .filter(Boolean)
    .join(',');
}

async function validateInstagramOAuthSettings(settings, req = null, contextOrOptions = null) {
  const validated = normalizeInstagramSettings(settings);
  const appAuth = getAppAuthConfig();
  const instagramAppId = normalizeText(
    (settings && settings.instagramAppId) || appAuth.metaAppId,
  );
  const instagramAppSecret = normalizeText(
    (settings && settings.instagramAppSecret) || appAuth.metaAppSecret,
  );
  const oauthScopes = normalizeOAuthScopes(
    settings && settings.oauthScopes
      ? settings.oauthScopes
      : 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages',
  );
  const redirectUri = await buildInstagramCallbackUrl(req, settings, contextOrOptions);

  if (!instagramAppId) throw new Error('Instagram app ID is required for OAuth connect');
  if (!instagramAppSecret) throw new Error('Instagram app secret is required for OAuth connect');
  if (!oauthScopes) throw new Error('Instagram OAuth scopes are required');
  if (!validated.apiBaseUrl) throw new Error('Instagram API base URL is required');

  return {
    ...validated,
    instagramAppId,
    instagramAppSecret,
    oauthScopes,
    redirectUri,
  };
}

function buildInstagramOAuthStatusRedirect(status, channelId, message) {
  return buildChannelOauthStatusRedirect(
    {
      tab: 'channels',
      statusParam: 'instagram_oauth',
      channelIdParam: 'instagram_channel_id',
      messageParam: 'instagram_oauth_message',
    },
    status,
    channelId,
    message,
  );
}

function buildDefaultInstagramClientReturnTarget(clientType) {
  const normalizedClientType = normalizeChannelOauthClientType(clientType);
  if (normalizedClientType === 'mobile') {
    return 'metacells://oauth?provider=instagram';
  }
  if (normalizedClientType === 'desktop') {
    return 'metacells://oauth?provider=instagram';
  }
  return '/settings?tab=channels';
}

function resolveInstagramOauthResultRedirect(session, status, message) {
  return resolveChannelOauthResultRedirect(session, status, message, {
    mobileTarget: 'metacells://oauth?provider=instagram',
    tab: 'channels',
    statusParam: 'instagram_oauth',
    channelIdParam: 'instagram_channel_id',
    messageParam: 'instagram_oauth_message',
  });
}

function renderInstagramOauthResultPage(status, message, redirectPath) {
  const safeMessage = escapeHtml(message || '');
  const safeStatus = escapeHtml(status || '');
  const safeRedirectPath = escapeHtml(redirectPath || '/settings?tab=channels');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Instagram Connect</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; margin:0; background:#f6f5ef; color:#1d2e29; }
      main { max-width:560px; margin:64px auto; background:#fff; border:1px solid #ddd5c5; border-radius:18px; padding:28px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 10px; font-size:28px; }
      p { line-height:1.5; }
      a { color:#0d5c4f; font-weight:600; }
    </style>
  </head>
  <body>
    <main>
      <h1>Instagram ${safeStatus}</h1>
      <p>${safeMessage || 'Returning…'}</p>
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

function normalizeInstagramSettings(settings) {
  const accessToken = normalizeText(settings && settings.accessToken);
  const instagramUserId = normalizeText(settings && settings.instagramUserId);
  const defaultImageUrl = normalizeText(settings && settings.defaultImageUrl);
  const defaultVideoUrl = normalizeText(settings && settings.defaultVideoUrl);
  const defaultCaption = normalizeText(settings && settings.defaultCaption);
  const defaultPublishKind = normalizeText(settings && settings.defaultPublishKind) || 'image';
  const connectedUsername = normalizeText(settings && settings.connectedUsername);
  const accessTokenExpiresAt = normalizeText(settings && settings.accessTokenExpiresAt);
  const rawApiBaseUrl = normalizeText(
    (settings && settings.apiBaseUrl) || 'https://graph.instagram.com/v23.0',
  ).replace(/\/+$/, '');
  const apiBaseUrl = /graph\.facebook\.com/i.test(rawApiBaseUrl)
    ? 'https://graph.instagram.com/v23.0'
    : rawApiBaseUrl || 'https://graph.instagram.com/v23.0';
  const pollLookbackDays = clamp(settings && settings.pollLookbackDays, 1, 90, 14);
  const mediaLimit = clamp(settings && settings.mediaLimit, 1, 50, 10);
  const commentsLimit = clamp(settings && settings.commentsLimit, 1, 100, 25);
  const commentTextLimit = clamp(settings && settings.commentTextLimit, 200, 5000, 2000);

  return {
    accessToken,
    instagramUserId,
    defaultImageUrl,
    defaultVideoUrl,
    defaultCaption,
    defaultPublishKind,
    connectedUsername,
    accessTokenExpiresAt,
    apiBaseUrl,
    pollLookbackDays,
    mediaLimit,
    commentsLimit,
    commentTextLimit,
  };
}

function buildStoredInstagramSettings(settings) {
  const source = asPlainObject(settings);
  const normalized = normalizeInstagramSettings(source);
  return {
    ...source,
    accessToken: '',
    instagramUserId: normalized.instagramUserId,
    defaultImageUrl: normalized.defaultImageUrl,
    defaultVideoUrl: normalized.defaultVideoUrl,
    defaultCaption: normalized.defaultCaption,
    defaultPublishKind: normalized.defaultPublishKind,
    connectedUsername: normalized.connectedUsername,
    accessTokenExpiresAt: '',
    apiBaseUrl: normalized.apiBaseUrl,
    pollLookbackDays: normalized.pollLookbackDays,
    mediaLimit: normalized.mediaLimit,
    commentsLimit: normalized.commentsLimit,
    commentTextLimit: normalized.commentTextLimit,
  };
}

function validateInstagramSettings(settings) {
  const normalized = normalizeInstagramSettings(settings);
  if (!normalized.accessToken) throw new Error('Instagram access token is required');
  if (!normalized.instagramUserId) throw new Error('Instagram user ID is required');
  if (!normalized.apiBaseUrl) throw new Error('Instagram API base URL is required');
  return normalized;
}

async function updateInstagramChannelSettings(channelId, settingsPatch = {}, metaPatch = {}) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) return;
  const settingsSet = Object.fromEntries(
    Object.keys(asPlainObject(settingsPatch)).map((key) => [
      `communicationChannels.$.settings.${key}`,
      settingsPatch[key],
    ]),
  );
  const metaSet = Object.fromEntries(
    Object.keys(asPlainObject(metaPatch)).map((key) => [`communicationChannels.$.${key}`, metaPatch[key]]),
  );
  const settingsDoc = await findSettingsDocByChannelId(normalizedChannelId);
  if (!settingsDoc) return;
  await AppSettings.updateAsync(
    {
      _id: String((settingsDoc && settingsDoc._id) || DEFAULT_SETTINGS_ID),
      'communicationChannels.id': normalizedChannelId,
    },
    {
      $set: {
        ...settingsSet,
        ...metaSet,
        updatedAt: new Date(),
      },
    },
  );
}

async function ensureLegacyInstagramOauthGrant(channel, settings) {
  const currentChannel = asPlainObject(channel);
  const normalizedSettings = normalizeInstagramSettings(settings);
  const existingGrantId = normalizeText(currentChannel.oauthGrantId);
  if (!normalizedSettings.accessToken && existingGrantId) {
    return {
      oauthGrantId: existingGrantId,
      oauthAccountId: normalizeText(currentChannel.oauthAccountId),
      grant: await getOauthGrantById(existingGrantId),
    };
  }
  if (!normalizedSettings.accessToken) {
    return {
      oauthGrantId: '',
      oauthAccountId: normalizeText(currentChannel.oauthAccountId),
      grant: null,
    };
  }

  const account = await upsertOauthAccount({
    provider: 'instagram',
    providerAccountId:
      normalizeText(currentChannel.externalAccountId) ||
      normalizeText(currentChannel.accountKey) ||
      normalizeText(normalizedSettings.instagramUserId) ||
      normalizeText(currentChannel.id),
    displayName:
      normalizeText(currentChannel.accountLabel) ||
      normalizeText(normalizedSettings.connectedUsername) ||
      normalizeText(currentChannel.label) ||
      'instagram',
    metadata: {
      connectorId: 'instagram',
      channelId: normalizeText(currentChannel.id),
      instagramUserId: normalizedSettings.instagramUserId,
    },
  });
  const grant = await upsertOauthGrant({
    id: existingGrantId,
    provider: 'instagram',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: normalizeText(settings && settings.instagramAppId),
    resourceType: 'channel-connector',
    resourceId: 'instagram',
    grantedScopes:
      Array.isArray(currentChannel.grantedScopes) && currentChannel.grantedScopes.length
        ? currentChannel.grantedScopes
        : normalizeOAuthScopes(settings && settings.oauthScopes).split(',').filter(Boolean),
    requiredScopes:
      Array.isArray(currentChannel.requiredScopes) && currentChannel.requiredScopes.length
        ? currentChannel.requiredScopes
        : normalizeOAuthScopes(settings && settings.oauthScopes).split(',').filter(Boolean),
    accessToken: normalizedSettings.accessToken,
    expiresAt: normalizedSettings.accessTokenExpiresAt,
    metadata: {
      connectorId: 'instagram',
      channelId: normalizeText(currentChannel.id),
      instagramUserId: normalizedSettings.instagramUserId,
      connectedUsername: normalizedSettings.connectedUsername,
    },
    status: CHANNEL_STATUSES.ACTIVE,
    lastUsedAt: new Date(),
  });
  await updateInstagramChannelSettings(
    currentChannel.id,
    {
      accessToken: '',
      accessTokenExpiresAt: '',
    },
    {
      oauthProvider: 'instagram',
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
    },
  );
  return {
    oauthGrantId: String(grant && grant._id ? grant._id : ''),
    oauthAccountId: String(account && account._id ? account._id : ''),
    grant,
  };
}

async function buildInstagramRuntimeSettings(settings, channel = null) {
  const currentChannel = asPlainObject(channel);
  const migrated = await ensureLegacyInstagramOauthGrant(currentChannel, settings);
  const oauthGrantId = normalizeText(
    (migrated && migrated.oauthGrantId) || currentChannel.oauthGrantId,
  );
  const grant =
    migrated && migrated.grant
      ? migrated.grant
      : oauthGrantId
        ? await getOauthGrantById(oauthGrantId)
        : null;
  const merged = {
    ...normalizeInstagramSettings(settings),
    accessToken:
      normalizeText(settings && settings.accessToken) || normalizeText(grant && grant.accessToken),
    accessTokenExpiresAt:
      normalizeText(settings && settings.accessTokenExpiresAt) ||
      normalizeText(grant && grant.expiresAt),
  };
  const validated = validateInstagramSettings(merged);
  if (oauthGrantId) {
    await updateOauthGrant(oauthGrantId, {
      accessToken: validated.accessToken,
      expiresAt: validated.accessTokenExpiresAt,
      lastUsedAt: new Date(),
      lastError: '',
      status: CHANNEL_STATUSES.ACTIVE,
      metadata: {
        instagramUserId: validated.instagramUserId,
        connectedUsername: validated.connectedUsername,
      },
    });
  }
  return validated;
}

function buildInstagramErrorMessage(payload, fallback) {
  const source = asPlainObject(payload);
  const error = asPlainObject(source.error);
  return normalizeText(
    error.message ||
      error.error_user_msg ||
      error.error_user_title ||
      source.message ||
      fallback,
  );
}

async function callInstagramApi(validated, path, options = {}) {
  const method = normalizeText(options.method || 'GET') || 'GET';
  const url = new URL(`${validated.apiBaseUrl}${path}`);
  const query = asPlainObject(options.query);
  Object.keys(query).forEach((key) => {
    const value = query[key];
    if (value == null || value === '') return;
    url.searchParams.set(String(key), String(value));
  });
  url.searchParams.set('access_token', validated.accessToken);

  const response = await fetch(url.toString(), {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (error) {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(
      buildInstagramErrorMessage(
        payload,
        text || response.statusText || 'Instagram Graph API request failed',
      ),
    );
  }

  return payload;
}

async function exchangeInstagramCodeForShortLivedToken(validated, code) {
  const body = new URLSearchParams();
  body.set('client_id', validated.instagramAppId);
  body.set('client_secret', validated.instagramAppSecret);
  body.set('grant_type', 'authorization_code');
  body.set('redirect_uri', validated.redirectUri);
  body.set('code', code);

  const response = await fetch(INSTAGRAM_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      buildInstagramErrorMessage(payload, text || 'Instagram short-lived token exchange failed'),
    );
  }
  return payload;
}

async function exchangeInstagramShortTokenForLongLivedToken(validated, shortLivedAccessToken) {
  const url = new URL(INSTAGRAM_LONG_LIVED_TOKEN_URL);
  url.searchParams.set('grant_type', 'ig_exchange_token');
  url.searchParams.set('client_secret', validated.instagramAppSecret);
  url.searchParams.set('access_token', shortLivedAccessToken);

  const response = await fetch(url.toString(), {
    method: 'GET',
  });
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      buildInstagramErrorMessage(payload, text || 'Instagram long-lived token exchange failed'),
    );
  }
  return payload;
}

async function fetchInstagramOauthProfile(accessToken) {
  const normalizedAccessToken = normalizeText(accessToken);
  if (!normalizedAccessToken) {
    throw new Error('Instagram access token is required for profile lookup');
  }
  const url = new URL('https://graph.instagram.com/me');
  url.searchParams.set('fields', 'id,username,profile_picture_url');
  url.searchParams.set('access_token', normalizedAccessToken);

  const response = await fetch(url.toString(), {
    method: 'GET',
  });
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    const fallbackUrl = new URL('https://graph.instagram.com/me');
    fallbackUrl.searchParams.set('fields', 'id,username');
    fallbackUrl.searchParams.set('access_token', normalizedAccessToken);
    const fallbackResponse = await fetch(fallbackUrl.toString(), {
      method: 'GET',
    });
    const fallbackText = normalizeText(await fallbackResponse.text());
    let fallbackPayload = null;
    try {
      fallbackPayload = fallbackText ? JSON.parse(fallbackText) : null;
    } catch (_error) {
      fallbackPayload = null;
    }
    if (fallbackResponse.ok) return fallbackPayload;
    throw new Error(
      buildInstagramErrorMessage(payload, text || 'Instagram profile lookup failed'),
    );
  }
  return payload;
}

function buildInstagramPermalink(username, mediaId, commentId) {
  const normalizedUsername = normalizeText(username);
  const normalizedMediaId = normalizeText(mediaId);
  const normalizedCommentId = normalizeText(commentId);
  if (normalizedUsername && normalizedMediaId && normalizedCommentId) {
    return `https://www.instagram.com/${normalizedUsername}/p/${normalizedMediaId}/c/${normalizedCommentId}/`;
  }
  return '';
}

async function loadConfiguredInstagramChannels() {
  const settingsDocs = await listSettingsDocs();
  return settingsDocs
    .flatMap((settingsDoc) =>
      Array.isArray(settingsDoc && settingsDoc.communicationChannels)
        ? settingsDoc.communicationChannels
        : [],
    )
    .filter((channel) => channel && String(channel.connectorId || '') === 'instagram');
}

async function findConfiguredInstagramChannelsByWebhookPayload(payload) {
  const channels = await loadConfiguredInstagramChannels();
  const entries = asArray(payload && payload.entry);
  const instagramUserIds = new Set();

  entries.forEach((entry) => {
    const entrySource = asPlainObject(entry);
    const entryId = normalizeText(entrySource.id);
    if (entryId) instagramUserIds.add(entryId);
    asArray(entrySource.changes).forEach((change) => {
      const value = asPlainObject(change && change.value);
      const fromId = firstNonEmpty(
        value.from && value.from.id,
        value.instagram_user_id,
        value.media_owner_id,
        value.user_id,
      );
      if (fromId) instagramUserIds.add(fromId);
    });
  });

  return channels.filter((channel) => {
    const settings = asPlainObject(channel && channel.settings);
    const instagramUserId = normalizeText(settings.instagramUserId);
    return instagramUserId && instagramUserIds.has(instagramUserId);
  });
}

async function updateInstagramChannelRuntimeState(channel, eventDoc) {
  const channelId = normalizeText(channel && channel.id);
  if (!channelId || !eventDoc) return;
  const uid = Number(eventDoc.uid) || Date.now();
  const settingsDoc = await findSettingsDocByChannelId(channelId);
  if (!settingsDoc) return;
  await AppSettings.updateAsync(
    {
      _id: String((settingsDoc && settingsDoc._id) || DEFAULT_SETTINGS_ID),
      'communicationChannels.id': channelId,
    },
    {
      $set: {
        'communicationChannels.$.status': CHANNEL_STATUSES.CONNECTED,
        'communicationChannels.$.watchError': '',
        'communicationChannels.$.lastEventId': normalizeText(eventDoc && eventDoc._id),
        'communicationChannels.$.lastEventPreview': buildChannelEventPreview(eventDoc),
        'communicationChannels.$.lastEventAt': new Date(),
        'communicationChannels.$.lastSeenUid': uid,
        'communicationChannels.$.lastPolledAt': new Date(),
        updatedAt: new Date(),
      },
    },
  );
}

async function storeInstagramWebhookEvent(channel, payload) {
  const savedEvent = await insertChannelEvent({
    ...(payload && typeof payload === 'object' ? payload : {}),
    channelId: normalizeText(channel && channel.id),
    label: normalizeText(channel && channel.label) || 'instagram',
    connectorId: 'instagram',
  });
  await updateInstagramChannelRuntimeState(channel, savedEvent);
  try {
    const { enqueueChannelAutomationTriggersForEvent } = await import(
      '../../../automations/index.js'
    );
    await enqueueChannelAutomationTriggersForEvent(channel, savedEvent);
  } catch (error) {
    logInstagram('automation-trigger.enqueue.failed', {
      channelId: normalizeText(channel && channel.id),
      label: normalizeText(channel && channel.label),
      eventId: normalizeText(savedEvent && savedEvent._id),
      message: error && error.message ? error.message : String(error),
    });
  }
  return savedEvent;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function firstNonEmpty(...values) {
  for (let i = 0; i < values.length; i += 1) {
    const text = normalizeText(values[i]);
    if (text) return text;
  }
  return '';
}

function normalizeTimestampUid(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0;
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, Number(ms) || 0));
  });
}

function buildInstagramPostRequestSignature(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        channelId: normalizeText(source.channelId),
        mediaRef: normalizeText(source.mediaRef),
        mediaCell: normalizeText(source.mediaCell),
        mediaType: normalizeText(source.mediaType),
        mediaUrl: normalizeText(source.mediaUrl),
        binaryArtifactId: normalizeText(source.binaryArtifactId),
        previewUrl: normalizeText(source.previewUrl),
        caption: normalizeText(source.caption),
        publishKind: normalizeText(source.publishKind),
      }),
    )
    .digest('hex');
}

function absolutizePublicUrl(publicBaseUrl, candidateUrl) {
  const normalizedBase = normalizeInstagramPublicBaseUrl(publicBaseUrl);
  const fallbackBase = INSTAGRAM_PUBLIC_MEDIA_ORIGIN;
  let base = normalizedBase;
  try {
    const parsedBase = normalizedBase ? new URL(normalizedBase) : null;
    const baseHost = parsedBase ? normalizeText(parsedBase.hostname).toLowerCase() : '';
    if (!baseHost || baseHost === 'localhost' || baseHost === '127.0.0.1' || baseHost === '0.0.0.0') {
      base = fallbackBase;
    }
  } catch (_error) {
    base = fallbackBase;
  }
  const candidate = normalizeText(candidateUrl);
  if (!candidate) return '';
  if (!base) return candidate;
  if (candidate.startsWith('/')) return `${base}${candidate}`;
  try {
    const target = new URL(candidate);
    const publicOrigin = new URL(base);
    const host = normalizeText(target.hostname).toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') {
      target.protocol = publicOrigin.protocol;
      target.host = publicOrigin.host;
      return target.toString();
    }
    return target.toString();
  } catch (_error) {
    return `${base}/${candidate.replace(/^\/+/, '')}`;
  }
}

function normalizeInstagramPublicBaseUrl(value) {
  const text = normalizeText(value).replace(/\/+$/, '');
  if (!text) return '';
  const callbackSuffix = INSTAGRAM_OAUTH_CALLBACK_PATH.toLowerCase();
  if (text.toLowerCase().endsWith(callbackSuffix)) {
    return text.slice(0, text.length - callbackSuffix.length).replace(/\/+$/, '');
  }
  return text;
}

function isLocalOrPrivateHostname(hostname) {
  const normalized = normalizeText(hostname).toLowerCase();
  if (!normalized) return true;
  if (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '0.0.0.0' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local')
  ) {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true;
  return false;
}

function validateInstagramPublishableMediaUrl(rawUrl) {
  const value = normalizeText(rawUrl);
  if (!value) {
    throw new Error('Instagram publish requires a media URL');
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch (_error) {
    throw new Error(`Instagram publish media URL is invalid: ${value}`);
  }
  const protocol = normalizeText(parsed.protocol).toLowerCase();
  if (protocol !== 'https:') {
    throw new Error(
      `Instagram publish media URL must use public HTTPS. Current URL: ${value}`,
    );
  }
  if (isLocalOrPrivateHostname(parsed.hostname)) {
    throw new Error(
      `Instagram publish media URL must be publicly reachable from Meta servers. Current URL: ${value}`,
    );
  }
  return parsed.toString();
}

async function resolveInstagramChannelContext(preferredLabel = '', contextOrOptions = null) {
  const settingsDoc = await getSettingsDoc(contextOrOptions);
  const channels = Array.isArray(settingsDoc && settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels
    : [];
  const targetLabel = normalizeText(preferredLabel).toLowerCase();
  const exact = channels.find((channel) => {
    if (!channel || String(channel.connectorId || '') !== 'instagram') return false;
    return normalizeText(channel.label).toLowerCase() === targetLabel;
  });
  const fallback = channels.find(
    (channel) => channel && String(channel.connectorId || '') === 'instagram' && channel.enabled !== false,
  );
  const channel = exact || fallback;
  if (!channel) {
    throw new Error('Instagram communication channel is not configured');
  }
  return {
    channel,
    settings: asPlainObject(channel.settings),
  };
}

async function loadWorkbookStorage(sheetDocumentId) {
  const normalizedId = normalizeText(sheetDocumentId);
  if (!normalizedId) throw new Error('Sheet document id is required');
  const sheetDocument = await Sheets.findOneAsync(
    { _id: normalizedId },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!sheetDocument) throw new Error('Workbook not found for Instagram formula');
  const mergedWorkbook = mergeRuntimeWorkbookIntoDocumentWorkbook(
    sheetDocument.workbook || {},
    sheetDocument.runtimeWorkbook || {},
  );

  const adapter = new WorkbookStorageAdapter(mergedWorkbook);
  const storageService = new StorageService(adapter);
  return { sheetDocument, workbook: mergedWorkbook, adapter, storageService };
}

function findSheetIdByName(storageService, sheetName) {
  const tabs =
    storageService && typeof storageService.readTabs === 'function'
      ? storageService.readTabs()
      : [];
  const target = normalizeText(sheetName).toLowerCase();
  if (!target) return '';
  for (let index = 0; index < tabs.length; index += 1) {
    const tab = tabs[index];
    if (!tab || String(tab.type || 'sheet') !== 'sheet') continue;
    if (normalizeText(tab.name).toLowerCase() === target) {
      return normalizeText(tab.id);
    }
  }
  return '';
}

function parseInstagramFormulaReference(rawReference) {
  const text = normalizeText(rawReference);
  if (!text || text.charAt(0) !== '@') return null;

  let match =
    /^@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$/i.exec(text);
  if (match) {
    return {
      kind: 'sheet-cell',
      sheetName: normalizeText(match[1] || match[2]),
      cellId: normalizeText(match[3]).toUpperCase(),
    };
  }

  match = /^@([A-Za-z]+[0-9]+)$/i.exec(text);
  if (match) {
    return {
      kind: 'cell',
      cellId: normalizeText(match[1]).toUpperCase(),
    };
  }

  match = /^@([A-Za-z_][A-Za-z0-9_]*)$/i.exec(text);
  if (match) {
    return {
      kind: 'named',
      name: normalizeText(match[1]),
    };
  }

  return null;
}

function resolveInstagramFormulaReferenceTarget(storageService, activeSheetId, rawReference) {
  const reference = parseInstagramFormulaReference(rawReference);
  if (!reference) return null;

  if (reference.kind === 'sheet-cell') {
    const sheetId = findSheetIdByName(storageService, reference.sheetName);
    return sheetId ? { sheetId, cellId: reference.cellId } : null;
  }

  if (reference.kind === 'cell') {
    return activeSheetId ? { sheetId: normalizeText(activeSheetId), cellId: reference.cellId } : null;
  }

  if (reference.kind === 'named') {
    const named =
      storageService && typeof storageService.resolveNamedCell === 'function'
        ? storageService.resolveNamedCell(reference.name)
        : null;
    if (named && named.sheetId && named.cellId) {
      return {
        sheetId: normalizeText(named.sheetId),
        cellId: normalizeText(named.cellId).toUpperCase(),
      };
    }
  }

  return null;
}

function resolveWorkbookCellText(storageService, sheetId, cellId) {
  if (!storageService || !sheetId || !cellId) return '';
  const computed =
    typeof storageService.getCellComputedValue === 'function'
      ? storageService.getCellComputedValue(sheetId, cellId)
      : '';
  const display =
    typeof storageService.getCellDisplayValue === 'function'
      ? storageService.getCellDisplayValue(sheetId, cellId)
      : '';
  const raw =
    typeof storageService.getCellValue === 'function'
      ? storageService.getCellValue(sheetId, cellId)
      : '';
  return firstNonEmpty(computed, display, raw);
}

function canonicalizeInstagramPostUrl(value) {
  const text = normalizeText(value);
  if (!text) return '';
  try {
    const url = new URL(text);
    url.hash = '';
    url.search = '';
    let pathname = url.pathname.replace(/\/+$/, '');
    if (!pathname) pathname = '/';
    url.pathname = pathname;
    return url.toString();
  } catch (_error) {
    return text.replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
}

function extractInstagramPermalinkKey(value) {
  const normalized = canonicalizeInstagramPostUrl(value);
  if (!normalized) return '';
  const match = /\/(?:p|reel|tv)\/([^/?#]+)/i.exec(normalized);
  return normalizeText(match && match[1]);
}

function replaceFilenameExtension(fileName, extension) {
  const normalizedName = normalizeText(fileName);
  const normalizedExtension = normalizeText(extension).replace(/^\.+/, '');
  if (!normalizedExtension) return normalizedName || 'attachment';
  if (!normalizedName) return `attachment.${normalizedExtension}`;
  if (/\.[A-Za-z0-9]+$/.test(normalizedName)) {
    return normalizedName.replace(/\.[A-Za-z0-9]+$/, `.${normalizedExtension}`);
  }
  return `${normalizedName}.${normalizedExtension}`;
}

async function convertPngArtifactToJpegAttachment(attachment, settings) {
  const binaryArtifactId = normalizeText(attachment && attachment.binaryArtifactId);
  if (!binaryArtifactId) {
    throw new Error(
      'Instagram image publish requires a JPEG attachment or a binary artifact that can be converted to JPEG',
    );
  }
  const binary = await getArtifactBinary(binaryArtifactId);
  if (!binary || !Buffer.isBuffer(binary.buffer) || !binary.buffer.length) {
    throw new Error('Instagram image publish could not load the source image binary');
  }

  let decoded = null;
  try {
    decoded = PNG.sync.read(binary.buffer);
  } catch (_error) {
    decoded = null;
  }
  if (!decoded || !decoded.width || !decoded.height || !decoded.data) {
    throw new Error('Instagram image publish could not convert the source PNG image to JPEG');
  }

  const encoded = jpeg.encode(
    {
      data: decoded.data,
      width: decoded.width,
      height: decoded.height,
    },
    92,
  );
  const derivedArtifact = await createBinaryArtifact({
    base64Data: Buffer.from(encoded.data).toString('base64'),
    mimeType: 'image/jpeg',
    fileName: replaceFilenameExtension(
      firstNonEmpty(attachment && attachment.name, binary.fileName, 'instagram-image'),
      'jpg',
    ),
    owner: {
      ownerType: 'channel',
      ownerId: 'instagram',
      scope: 'instagram.publish.jpeg',
    },
  });
  const absoluteUrl = absolutizePublicUrl(
    normalizeInstagramPublicBaseUrl(settings && settings.publicBaseUrl),
    buildArtifactPath(derivedArtifact && derivedArtifact._id),
  );

  return {
    ...(attachment && typeof attachment === 'object' ? attachment : {}),
    name: replaceFilenameExtension(
      firstNonEmpty(
        attachment && attachment.name,
        derivedArtifact && derivedArtifact.fileName,
        binary.fileName,
        'instagram-image',
      ),
      'jpg',
    ),
    type: 'image/jpeg',
    binaryArtifactId: normalizeText(derivedArtifact && derivedArtifact._id),
    url: absoluteUrl,
    downloadUrl: absoluteUrl,
    previewUrl: absoluteUrl,
  };
}

export async function ensureInstagramPublishableAttachment(attachment, settings) {
  const normalizedAttachment =
    attachment && typeof attachment === 'object' ? attachment : null;
  if (!normalizedAttachment) return null;

  const mediaType = normalizeText(normalizedAttachment.type).toLowerCase();
  if (mediaType.startsWith('video/')) {
    return normalizedAttachment;
  }
  if (mediaType === 'image/jpeg' || mediaType === 'image/jpg') {
    return normalizedAttachment;
  }
  if (mediaType === 'image/png') {
    return convertPngArtifactToJpegAttachment(normalizedAttachment, settings);
  }
  if (mediaType.startsWith('image/')) {
    throw new Error(
      'Instagram Publishing API accepts only JPEG images. Convert this attachment to JPEG before publishing.',
    );
  }
  throw new Error('Only photo or video can be accepted as media type.');
}

async function findInstagramMediaByUrl(validated, postUrl) {
  const normalizedUrl = canonicalizeInstagramPostUrl(postUrl);
  const targetPermalinkKey = extractInstagramPermalinkKey(normalizedUrl);
  const mediaItems = await callInstagramApi(
    { ...validated, mediaLimit: Math.max(Number(validated.mediaLimit) || 0, 50) },
    `/${encodeURIComponent(validated.instagramUserId)}/media`,
    {
      query: {
        fields:
          'id,caption,media_type,media_product_type,media_url,permalink,thumbnail_url,timestamp,comments_count,like_count,username',
        limit: Math.max(Number(validated.mediaLimit) || 0, 50),
      },
    },
  );
  const list = asArray(mediaItems && mediaItems.data);
  for (let index = 0; index < list.length; index += 1) {
    const media = asPlainObject(list[index]);
    const permalink = canonicalizeInstagramPostUrl(media.permalink);
    if (normalizedUrl && permalink === normalizedUrl) return media;
    if (targetPermalinkKey && extractInstagramPermalinkKey(permalink) === targetPermalinkKey) {
      return media;
    }
  }
  throw new Error('Instagram post URL was not found in recent media');
}

async function findIndexedInstagramMediaLink(channelId, postUrl) {
  const normalizedChannelId = normalizeText(channelId);
  const normalizedUrl = canonicalizeInstagramPostUrl(postUrl);
  const permalinkKey = extractInstagramPermalinkKey(normalizedUrl);
  if (!normalizedChannelId || (!normalizedUrl && !permalinkKey)) return null;
  if (normalizedUrl) {
    const exact = await INSTAGRAM_MEDIA_LINKS.findOneAsync({
      channelId: normalizedChannelId,
      permalink: normalizedUrl,
    });
    if (exact) return exact;
  }
  if (permalinkKey) {
    return INSTAGRAM_MEDIA_LINKS.findOneAsync({
      channelId: normalizedChannelId,
      permalinkKey,
    });
  }
  return null;
}

async function saveInstagramMediaLink({
  channelId,
  mediaId,
  permalink,
  sheetDocumentId = '',
  activeSheetId = '',
  rootCellId = '',
}) {
  const normalizedChannelId = normalizeText(channelId);
  const normalizedMediaId = normalizeText(mediaId);
  const normalizedPermalink = canonicalizeInstagramPostUrl(permalink);
  const permalinkKey = extractInstagramPermalinkKey(normalizedPermalink);
  if (!normalizedChannelId || !normalizedMediaId || (!normalizedPermalink && !permalinkKey)) {
    return null;
  }
  const selector = normalizedPermalink
    ? { channelId: normalizedChannelId, permalink: normalizedPermalink }
    : { channelId: normalizedChannelId, permalinkKey };
  const patch = {
    channelId: normalizedChannelId,
    mediaId: normalizedMediaId,
    permalink: normalizedPermalink,
    permalinkKey,
    sheetDocumentId: normalizeText(sheetDocumentId),
    activeSheetId: normalizeText(activeSheetId),
    rootCellId: normalizeText(rootCellId).toUpperCase(),
    updatedAt: new Date(),
  };
  const existing = await INSTAGRAM_MEDIA_LINKS.findOneAsync(selector);
  if (existing && existing._id) {
    await INSTAGRAM_MEDIA_LINKS.updateAsync({ _id: existing._id }, { $set: patch });
    return INSTAGRAM_MEDIA_LINKS.findOneAsync({ _id: existing._id });
  }
  await INSTAGRAM_MEDIA_LINKS.insertAsync({
    ...selector,
    ...patch,
    createdAt: new Date(),
  });
  return INSTAGRAM_MEDIA_LINKS.findOneAsync(selector);
}

function buildInstagramCommentLine(comment, reply = null) {
  const source = reply ? asPlainObject(reply) : asPlainObject(comment);
  const parent = asPlainObject(comment);
  const author = firstNonEmpty(source.username, parent.username, 'instagram');
  const timestamp = normalizeText(source.timestamp);
  const text = normalizeText(source.text).replace(/\s+/g, ' ');
  const prefix = timestamp ? `[${timestamp}] ` : '';
  if (reply) {
    return `${prefix}${author} (reply): ${text}`;
  }
  return `${prefix}${author}: ${text}`;
}

async function loadInstagramFormulaState(kind, sheetDocumentId, activeSheetId, rootCellId) {
  const key = {
    connectorId: 'instagram',
    kind: normalizeText(kind),
    sheetDocumentId: normalizeText(sheetDocumentId),
    activeSheetId: normalizeText(activeSheetId),
    rootCellId: normalizeText(rootCellId).toUpperCase(),
  };
  const existing = await INSTAGRAM_FORMULA_STATE.findOneAsync(key);
  return {
    key,
    state: existing && typeof existing === 'object' ? existing : null,
  };
}

async function saveInstagramFormulaState(key, patch) {
  const selector = {
    connectorId: 'instagram',
    kind: normalizeText(key && key.kind),
    sheetDocumentId: normalizeText(key && key.sheetDocumentId),
    activeSheetId: normalizeText(key && key.activeSheetId),
    rootCellId: normalizeText(key && key.rootCellId).toUpperCase(),
  };
  const nextPatch = {
    ...(patch && typeof patch === 'object' ? patch : {}),
    updatedAt: new Date(),
  };
  const existing = await INSTAGRAM_FORMULA_STATE.findOneAsync(selector);
  if (existing && existing._id) {
    await INSTAGRAM_FORMULA_STATE.updateAsync({ _id: existing._id }, { $set: nextPatch });
    return INSTAGRAM_FORMULA_STATE.findOneAsync({ _id: existing._id });
  }
  const doc = {
    ...selector,
    ...nextPatch,
    createdAt: new Date(),
  };
  await INSTAGRAM_FORMULA_STATE.insertAsync(doc);
  return INSTAGRAM_FORMULA_STATE.findOneAsync(selector);
}

async function fetchInstagramUserProfile(validated) {
  return callInstagramApi(
    validated,
    `/${encodeURIComponent(validated.instagramUserId)}`,
    {
      query: {
        fields: 'id,username',
      },
    },
  );
}

async function updateInstagramChannelAfterOauth({
  channelId,
  label,
  enabled,
  settings,
  profile,
  accessToken,
  expiresInSeconds,
}) {
  const connector = getRegisteredChannelConnectorById('instagram');
  if (!connector) throw new Error('Instagram channel connector not found');

  const current = await findSettingsDocByChannelId(channelId);
  const channels = Array.isArray(current && current.communicationChannels)
    ? current.communicationChannels.slice()
    : [];
  const index = channels.findIndex((item) => item && String(item.id || '') === String(channelId || ''));
  if (index === -1) throw new Error('Instagram communication channel not found');
  const existingChannel = channels[index] && typeof channels[index] === 'object' ? channels[index] : {};
  const expiresAt =
    Number(expiresInSeconds) > 0
      ? new Date(Date.now() + Number(expiresInSeconds) * 1000).toISOString()
      : '';
  const username = normalizeText(profile && profile.username);
  const avatarUrl = normalizePublicImageUrl(profile && profile.profile_picture_url);
  const nextLabel = (() => {
    const currentLabel = normalizeText(label || existingChannel.label || '');
    const normalizedCurrent = currentLabel.toLowerCase();
    if (!normalizedCurrent || normalizedCurrent === 'instagram') {
      return username || currentLabel || 'instagram';
    }
    return currentLabel;
  })();
  const instagramUserId = firstNonEmpty(profile && profile.id, settings && settings.instagramUserId);
  const account = await upsertOauthAccount({
    provider: 'instagram',
    providerAccountId:
      normalizeText(existingChannel.externalAccountId) ||
      normalizeText(existingChannel.accountKey) ||
      normalizeText(instagramUserId) ||
      normalizeText(channelId),
    displayName:
      username ||
      normalizeText(existingChannel.accountLabel) ||
      normalizeText(existingChannel.label) ||
      'instagram',
    metadata: {
      connectorId: 'instagram',
      channelId: normalizeText(channelId),
      instagramUserId: normalizeText(instagramUserId),
      avatarUrl,
    },
  });
  const requiredScopes = normalizeText(settings && settings.oauthScopes)
    ? String(settings.oauthScopes)
        .split(',')
        .map((item) => normalizeText(item))
        .filter(Boolean)
    : [];
  const grant = await upsertOauthGrant({
    id: normalizeText(existingChannel.oauthGrantId),
    provider: 'instagram',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: normalizeText((settings && settings.instagramAppId) || getAppAuthConfig().metaAppId),
    resourceType: 'channel-connector',
    resourceId: 'instagram',
    grantedScopes: requiredScopes,
    requiredScopes,
    accessToken,
    expiresAt,
    metadata: {
      connectorId: 'instagram',
      channelId: normalizeText(channelId),
      instagramUserId: normalizeText(instagramUserId),
      connectedUsername: username,
      avatarUrl,
    },
    status: CHANNEL_STATUSES.ACTIVE,
    lastUsedAt: new Date(),
  });
  const nextSettings = normalizeChannelSettings(connector, {
    ...(existingChannel && existingChannel.settings),
    ...(settings || {}),
    accessToken: '',
    instagramUserId,
    connectedUsername: username,
    profilePictureUrl: avatarUrl,
    accountAvatarUrl: avatarUrl,
    accessTokenExpiresAt: '',
  });
  const storedSettings = buildStoredInstagramSettings(nextSettings);

  channels[index] = {
    ...existingChannel,
    connectorId: connector.id,
    type: connector.type,
    label: nextLabel,
    enabled: enabled !== false,
    settings: storedSettings,
    status: CHANNEL_STATUSES.CONNECTED,
    authType: 'oauth',
    authState: CHANNEL_AUTH_STATES.CONNECTED,
    authUpdatedAt: new Date(),
    authError: '',
    accountLabel: username,
    accountAvatarUrl: avatarUrl,
    profilePictureUrl: avatarUrl,
    externalAccountId: instagramUserId,
    oauthProvider: 'instagram',
    oauthAccountId: String(account && account._id ? account._id : ''),
    oauthGrantId: String(grant && grant._id ? grant._id : ''),
    lastTestAt: new Date(),
    lastTestMessage: username
      ? `Connected Instagram account ${username}`
      : 'Connected Instagram account',
    watchError: '',
    updatedAt: new Date(),
  };

  await AppSettings.updateAsync(
    { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
    {
      $set: {
        communicationChannels: channels,
        updatedAt: new Date(),
      },
    },
  );
  await markOauthChannelConnected(channelId, {
    label: nextLabel,
    enabled: enabled !== false,
    accountKey: normalizeText(firstNonEmpty(profile && profile.id, username)),
    accountLabel: username,
    accountAvatarUrl: avatarUrl,
    profilePictureUrl: avatarUrl,
    externalAccountId: instagramUserId,
    oauthProvider: 'instagram',
    oauthAccountId: String(account && account._id ? account._id : ''),
    oauthGrantId: String(grant && grant._id ? grant._id : ''),
    requiredScopes,
    lastTestAt: new Date(),
    lastTestMessage: username
      ? `Connected Instagram account ${username}`
      : 'Connected Instagram account',
    watchError: '',
  });

  return channels[index];
}

async function fetchRecentInstagramMedia(validated) {
  const payload = await callInstagramApi(
    validated,
    `/${encodeURIComponent(validated.instagramUserId)}/media`,
    {
      query: {
        fields:
          'id,caption,media_type,media_product_type,media_url,permalink,thumbnail_url,timestamp,comments_count,like_count,username',
        limit: validated.mediaLimit,
      },
    },
  );
  return asArray(payload && payload.data);
}

async function fetchInstagramMediaById(validated, mediaId) {
  const payload = await callInstagramApi(validated, `/${encodeURIComponent(mediaId)}`, {
    query: {
      fields:
        'id,caption,media_type,media_product_type,media_url,permalink,thumbnail_url,timestamp,comments_count,like_count,username',
    },
  });
  return asPlainObject(payload);
}

async function fetchInstagramCommentById(validated, commentId) {
  const payload = await callInstagramApi(validated, `/${encodeURIComponent(commentId)}`, {
    query: {
      fields:
        'id,text,timestamp,username,like_count,hidden,parent_id,media{id,caption,media_type,media_product_type,media_url,permalink,thumbnail_url,timestamp,comments_count,like_count,username}',
    },
  });
  return asPlainObject(payload);
}

async function fetchMediaComments(validated, media) {
  const mediaId = normalizeText(media && media.id);
  if (!mediaId) return [];
  const payload = await callInstagramApi(
    validated,
    `/${encodeURIComponent(mediaId)}/comments`,
    {
      query: {
        fields:
          'id,text,timestamp,username,like_count,hidden,replies{id,text,timestamp,username,like_count,parent_id},parent_id',
        limit: validated.commentsLimit,
      },
    },
  );
  return asArray(payload && payload.data);
}

function normalizeWebhookEntryPayload(entry, change) {
  return {
    entry: asPlainObject(entry),
    change: asPlainObject(change),
    value: asPlainObject(change && change.value),
  };
}

async function buildWebhookEventsForChannel(channel, webhookPayload) {
  const settings = asPlainObject(channel && channel.settings);
  const validated = await buildInstagramRuntimeSettings(settings, channel);
  const entries = asArray(webhookPayload && webhookPayload.entry);
  const events = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = asPlainObject(entries[i]);
    const changes = asArray(entry.changes);
    for (let j = 0; j < changes.length; j += 1) {
      const change = asPlainObject(changes[j]);
      const field = normalizeText(change.field).toLowerCase();
      const payload = normalizeWebhookEntryPayload(entry, change);
      const value = payload.value;

      if (field !== 'comments' && field !== 'mentions') continue;

      const commentId = firstNonEmpty(value.id, value.comment_id);
      const mediaId = firstNonEmpty(
        value.media && value.media.id,
        value.media_id,
        value.object_id,
      );
      const changedVerb = normalizeText(value.verb || value.item || 'comment');

      if (commentId) {
        try {
          const comment = await fetchInstagramCommentById(validated, commentId);
          const media =
            (comment && comment.media && typeof comment.media === 'object'
              ? comment.media
              : mediaId
                ? await fetchInstagramMediaById(validated, mediaId)
                : null) || {};
          const parentCommentId = firstNonEmpty(comment.parent_id, value.parent_id);
          if (parentCommentId) {
            events.push(buildNormalizedCommentEvent(channel, media, { id: parentCommentId }, comment));
          } else {
            events.push(buildNormalizedCommentEvent(channel, media, comment, null));
          }
          continue;
        } catch (error) {
          logInstagram('webhook.comment.fetch_failed', {
            channelId: normalizeText(channel && channel.id),
            commentId,
            mediaId,
            message: formatNestedError(error),
          });
        }
      }

      const timestamp = firstNonEmpty(value.created_time, value.timestamp, entry.time);
      const syntheticEventType =
        field === 'mentions'
          ? 'mention.new'
          : changedVerb === 'delete'
            ? 'comment.deleted'
            : 'comment.webhook';
      events.push({
        uid: normalizeTimestampUid(timestamp) || Date.now(),
        event: syntheticEventType,
        channelId: normalizeText(channel && channel.id),
        connectorId: 'instagram',
        label: normalizeText(channel && channel.label),
        messageId: firstNonEmpty(commentId, mediaId, crypto.randomUUID()),
        threadId: firstNonEmpty(value.parent_id, commentId, mediaId),
        subject: `Instagram webhook ${field || 'event'}`,
        text: normalizeText(value.text || value.message || value.comment_text),
        summary: normalizeText(value.text || value.message || 'Instagram webhook event'),
        from: firstNonEmpty(value.from && value.from.username, value.username)
          ? [firstNonEmpty(value.from && value.from.username, value.username)]
          : [],
        to: [],
        date: timestamp,
        nativeUrl: normalizeText(value.permalink),
        instagramUserId: normalizeText(settings.instagramUserId),
        data: {
          field,
          item: changedVerb,
          rawWebhookValue: value,
          entryId: normalizeText(entry.id),
          mediaId,
          commentId,
        },
      });
    }
  }

  return events;
}

async function processInstagramWebhook(req) {
  const payload = asPlainObject(req && req.body);
  const candidateChannels = await findConfiguredInstagramChannelsByWebhookPayload(payload);
  const signatureVerifiedChannels = candidateChannels.filter((channel) =>
    verifyWebhookSignature(req, asPlainObject(channel && channel.settings).webhookSecret),
  );

  if (!signatureVerifiedChannels.length) {
    throw new Error('No configured Instagram channel matched the webhook payload or signature');
  }

  const stored = [];
  for (let i = 0; i < signatureVerifiedChannels.length; i += 1) {
    const channel = signatureVerifiedChannels[i];
    const events = await buildWebhookEventsForChannel(channel, payload);
    for (let j = 0; j < events.length; j += 1) {
      const eventDoc = await storeInstagramWebhookEvent(channel, events[j]);
      stored.push({
        channelId: normalizeText(channel && channel.id),
        eventId: normalizeText(eventDoc && eventDoc._id),
        event: normalizeText(events[j] && events[j].event),
      });
    }
  }

  logInstagram('webhook.processed', {
    channels: signatureVerifiedChannels.length,
    events: stored.length,
  });

  return {
    ok: true,
    channels: signatureVerifiedChannels.length,
    events: stored.length,
    stored,
  };
}

function buildMediaSummary(media) {
  const source = asPlainObject(media);
  const mediaType = firstNonEmpty(source.media_type, source.media_product_type, 'MEDIA');
  const caption = normalizeText(source.caption);
  const likeCount = Number(source.like_count) || 0;
  const commentCount = Number(source.comments_count) || 0;
  const metrics = [`likes ${likeCount}`, `comments ${commentCount}`];
  return `${mediaType}${caption ? ` - ${caption.slice(0, 120)}` : ''} (${metrics.join(', ')})`;
}

function buildNormalizedCommentEvent(channel, media, comment, reply = null) {
  const sourceComment = asPlainObject(comment);
  const sourceReply = reply ? asPlainObject(reply) : null;
  const target = sourceReply || sourceComment;
  const mediaSource = asPlainObject(media);
  const username = firstNonEmpty(target.username, sourceComment.username, mediaSource.username);
  const text = normalizeText(target.text).slice(0, 5000);
  const timestamp = firstNonEmpty(target.timestamp, sourceComment.timestamp);
  const messageId = firstNonEmpty(target.id, sourceComment.id);
  const parentCommentId = firstNonEmpty(target.parent_id, sourceComment.parent_id, sourceComment.id);
  const threadId = firstNonEmpty(parentCommentId, sourceComment.id);
  const mediaId = normalizeText(mediaSource.id);
  const summary = `${username || 'Instagram user'} on ${buildMediaSummary(mediaSource)}`;
  const nativeUrl =
    normalizeText(mediaSource.permalink) ||
    buildInstagramPermalink(mediaSource.username, mediaId, messageId);

  return {
    uid: normalizeTimestampUid(timestamp),
    event: sourceReply ? 'comment.reply' : 'comment.new',
    channelId: normalizeText(channel && channel.id),
    connectorId: normalizeText(channel && channel.connectorId),
    label: normalizeText(channel && channel.label),
    messageId,
    threadId,
    subject: firstNonEmpty(
      `Instagram ${sourceReply ? 'reply' : 'comment'} on ${mediaSource.media_type || 'media'}`,
      mediaSource.caption,
      'Instagram comment',
    ),
    text,
    summary,
    from: username ? [username] : [],
    to: [],
    date: timestamp,
    nativeUrl,
    instagramUserId: normalizeText(channel && channel.settings && channel.settings.instagramUserId),
    data: {
      mediaId,
      mediaType: normalizeText(mediaSource.media_type),
      mediaProductType: normalizeText(mediaSource.media_product_type),
      mediaCaption: normalizeText(mediaSource.caption),
      mediaPermalink: normalizeText(mediaSource.permalink),
      mediaUrl: firstNonEmpty(mediaSource.media_url, mediaSource.thumbnail_url),
      commentId: normalizeText(sourceComment.id),
      replyId: sourceReply ? normalizeText(sourceReply.id) : '',
      parentCommentId,
      username,
      hidden: !!sourceComment.hidden,
      likeCount: Number(target.like_count) || 0,
      commentsCount: Number(mediaSource.comments_count) || 0,
      mediaLikeCount: Number(mediaSource.like_count) || 0,
      text,
    },
  };
}

export async function testInstagramConnection(settings, channel = null) {
  const validated = await buildInstagramRuntimeSettings(settings, channel);

  try {
    logInstagram('test.start', { instagramUserId: validated.instagramUserId });
    const payload = await fetchInstagramUserProfile(validated);
    const username = normalizeText(payload && payload.username);
    logInstagram('test.success', {
      instagramUserId: validated.instagramUserId,
      username,
    });
    return {
      ok: true,
      message: `Connected Instagram account ${username || validated.instagramUserId}`,
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Failed to connect to Instagram channel';
    logInstagram('test.failed', {
      instagramUserId: validated.instagramUserId,
      message,
    });
    throw new Error(message);
  }
}

async function createInstagramMediaContainer(validated, payload) {
  const source = asPlainObject(payload);
  const caption = firstNonEmpty(source.caption, source.body, validated.defaultCaption);
  const imageUrl = firstNonEmpty(source.imageUrl, validated.defaultImageUrl);
  const videoUrl = firstNonEmpty(source.videoUrl, validated.defaultVideoUrl);
  const publishKind = normalizeText(source.publishKind || validated.defaultPublishKind || '');

  if (videoUrl || publishKind === 'video' || publishKind === 'reel') {
    return callInstagramApi(
      validated,
      `/${encodeURIComponent(validated.instagramUserId)}/media`,
      {
        method: 'POST',
        body: {
          media_type: 'REELS',
          video_url: videoUrl,
          caption,
        },
      },
    );
  }

  if (!imageUrl) {
    throw new Error('Instagram publish requires imageUrl or videoUrl');
  }

  return callInstagramApi(
    validated,
    `/${encodeURIComponent(validated.instagramUserId)}/media`,
    {
      method: 'POST',
      body: {
        image_url: imageUrl,
        caption,
      },
    },
  );
}

async function fetchInstagramMediaContainerStatus(validated, creationId) {
  const payload = await callInstagramApi(validated, `/${encodeURIComponent(creationId)}`, {
    query: {
      fields: 'id,status,status_code',
    },
  });
  return asPlainObject(payload);
}

async function waitForInstagramMediaContainerReady(validated, creationId) {
  const normalizedCreationId = normalizeText(creationId);
  if (!normalizedCreationId) {
    throw new Error('Instagram media container id is required');
  }
  const maxAttempts = 60;
  const pollIntervalMs = 3000;
  let lastStatus = '';
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const statusPayload = await fetchInstagramMediaContainerStatus(validated, normalizedCreationId);
    const status = normalizeText(
      statusPayload && (statusPayload.status_code || statusPayload.status),
    ).toUpperCase();
    lastStatus = status;
    if (!status || status === 'FINISHED' || status === 'PUBLISHED' || status === 'READY') {
      return statusPayload;
    }
    if (status === 'ERROR' || status === 'EXPIRED') {
      const details = formatNestedError(statusPayload && statusPayload.error) || JSON.stringify(statusPayload);
      throw new Error(
        `Instagram media container ${status.toLowerCase()}${details ? `: ${details}` : ''}`,
      );
    }
    await sleep(pollIntervalMs);
  }
  throw new Error(
    `Instagram media container is still processing${lastStatus ? ` (${lastStatus})` : ''}`,
  );
}

async function findRecentlyPublishedInstagramMedia(validated, source, creationStartedAt) {
  const startedAt = Number(creationStartedAt) || Date.now();
  const caption = normalizeText(source && (source.caption || source.body));
  const targetImageUrl = firstNonEmpty(source && source.imageUrl);
  const targetVideoUrl = firstNonEmpty(source && source.videoUrl);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const mediaItems = await fetchRecentInstagramMedia({
      ...validated,
      mediaLimit: Math.max(Number(validated.mediaLimit) || 0, 10),
    });
    for (let index = 0; index < mediaItems.length; index += 1) {
      const media = asPlainObject(mediaItems[index]);
      const mediaTimestamp = Date.parse(firstNonEmpty(media.timestamp));
      const mediaCaption = normalizeText(media.caption);
      const mediaUrl = firstNonEmpty(media.media_url, media.thumbnail_url);
      if (Number.isFinite(mediaTimestamp) && mediaTimestamp + 60 * 1000 < startedAt) {
        continue;
      }
      if (caption && mediaCaption && mediaCaption === caption) {
        return media;
      }
      if (targetImageUrl && mediaUrl && mediaUrl === targetImageUrl) {
        return media;
      }
      if (targetVideoUrl && mediaUrl && mediaUrl === targetVideoUrl) {
        return media;
      }
    }
    await sleep(2000);
  }
  return null;
}

async function publishInstagramMedia(validated, source) {
  const publishStartedAt = Date.now();
  const container = await createInstagramMediaContainer(validated, source);
  const creationId = normalizeText(container && container.id);
  if (!creationId) {
    throw new Error('Instagram media container creation did not return an id');
  }

  await waitForInstagramMediaContainerReady(validated, creationId);

  const publishResult = await callInstagramApi(
    validated,
    `/${encodeURIComponent(validated.instagramUserId)}/media_publish`,
    {
      method: 'POST',
      body: {
        creation_id: creationId,
      },
    },
  );

  let postId = normalizeText(publishResult && publishResult.id);
  let permalink = '';
  if (postId) {
    try {
      const media = await fetchInstagramMediaById(validated, postId);
      postId = normalizeText(media && media.id) || postId;
      permalink = canonicalizeInstagramPostUrl(media && media.permalink);
    } catch (_error) {}
  }
  if (!postId || !permalink) {
    const recentMedia = await findRecentlyPublishedInstagramMedia(
      validated,
      source,
      publishStartedAt,
    );
    if (recentMedia) {
      postId = normalizeText(recentMedia.id) || postId;
      permalink = canonicalizeInstagramPostUrl(recentMedia.permalink) || permalink;
    }
  }

  return {
    ok: true,
    action: 'publish',
    creationId,
    postId,
    permalink,
  };
}

async function replyToInstagramComment(validated, source) {
  const body = firstNonEmpty(source.body, source.text, source.caption);
  const targetCommentId = firstNonEmpty(source.parentCommentId, source.commentId);
  if (!targetCommentId) throw new Error('Instagram reply requires commentId or parentCommentId');
  if (!body) throw new Error('Instagram reply requires a message body');

  const result = await callInstagramApi(
    validated,
    `/${encodeURIComponent(targetCommentId)}/replies`,
    {
      method: 'POST',
      body: {
        message: body,
      },
    },
  );

  return {
    ok: true,
    action: 'reply',
    commentId: targetCommentId,
    replyId: normalizeText(result && result.id),
  };
}

async function commentOnInstagramMedia(validated, source) {
  const message = firstNonEmpty(source.body, source.text, source.caption);
  const mediaId = firstNonEmpty(source.mediaId, source.postId);
  if (!mediaId) throw new Error('Instagram comment requires mediaId');
  if (!message) throw new Error('Instagram comment requires text');

  const result = await callInstagramApi(
    validated,
    `/${encodeURIComponent(mediaId)}/comments`,
    {
      method: 'POST',
      body: {
        message,
      },
    },
  );

  return {
    ok: true,
    action: 'comment',
    mediaId,
    commentId: normalizeText(result && result.id),
  };
}

export async function sendInstagramMessage(payload) {
  const source = asPlainObject(payload);
  const settings = asPlainObject(source.settings);
  const validated = await buildInstagramRuntimeSettings(settings, source.channel || null);
  const attachments = asArray(source.attachments).filter(
    (item) => item && typeof item === 'object',
  );

  if (attachments.length) {
    throw new Error('Instagram send does not support workbook attachments yet');
  }

  if (source.commentId || source.parentCommentId) {
    return replyToInstagramComment(validated, source);
  }

  return publishInstagramMedia(validated, source);
}

export async function pollInstagramChannel(channel, settings) {
  const validated = await buildInstagramRuntimeSettings(settings, channel);
  const profile = await fetchInstagramUserProfile(validated);
  const mediaItems = await fetchRecentInstagramMedia(validated);
  const lastSeenUid = Number(channel && channel.lastSeenUid) || 0;
  const lookbackThreshold = Date.now() - validated.pollLookbackDays * 24 * 60 * 60 * 1000;
  const events = [];
  let nextLastSeenUid = lastSeenUid;

  for (let i = 0; i < mediaItems.length; i += 1) {
    const media = {
      ...asPlainObject(mediaItems[i]),
      username: firstNonEmpty(mediaItems[i] && mediaItems[i].username, profile && profile.username),
    };
    const comments = await fetchMediaComments(validated, media);
    for (let j = 0; j < comments.length; j += 1) {
      const comment = comments[j];
      const baseEvent = buildNormalizedCommentEvent(channel, media, comment, null);
      if (baseEvent.uid > nextLastSeenUid) nextLastSeenUid = baseEvent.uid;
      if (baseEvent.uid > lastSeenUid && baseEvent.uid >= lookbackThreshold) {
        events.push(baseEvent);
      }

      const replies = asArray(comment && comment.replies && comment.replies.data);
      for (let k = 0; k < replies.length; k += 1) {
        const replyEvent = buildNormalizedCommentEvent(channel, media, comment, replies[k]);
        if (replyEvent.uid > nextLastSeenUid) nextLastSeenUid = replyEvent.uid;
        if (replyEvent.uid > lastSeenUid && replyEvent.uid >= lookbackThreshold) {
          events.push(replyEvent);
        }
      }
    }
  }

  events.sort((left, right) => Number(left.uid || 0) - Number(right.uid || 0));

  logInstagram('poll.complete', {
    channelId: normalizeText(channel && channel.id),
    instagramUserId: validated.instagramUserId,
    mediaCount: mediaItems.length,
    events: events.length,
    lastSeenUid: nextLastSeenUid,
  });

  return {
    ok: true,
    events,
    lastSeenUid: nextLastSeenUid,
  };
}

function buildRemoteMediaSearchResult(channel, media) {
  const source = asPlainObject(media);
  const title = firstNonEmpty(source.caption, `${source.media_type || 'MEDIA'} ${source.id}`);
  const commentCount = Number(source.comments_count) || 0;
  const likeCount = Number(source.like_count) || 0;
  const summary = `${source.media_type || 'MEDIA'} with ${likeCount} likes and ${commentCount} comments`;
  return {
    id: normalizeText(source.id),
    title,
    summary,
    url: normalizeText(source.permalink),
    createdAt: normalizeText(source.timestamp),
    connectorId: normalizeText(channel && channel.connectorId),
    label: normalizeText(channel && channel.label),
    event: 'media.post',
    raw: {
      subject: title,
      text: normalizeText(source.caption),
      data: {
        mediaType: normalizeText(source.media_type),
        mediaProductType: normalizeText(source.media_product_type),
        permalink: normalizeText(source.permalink),
        mediaUrl: firstNonEmpty(source.media_url, source.thumbnail_url),
        likeCount,
        commentsCount: commentCount,
        username: normalizeText(source.username),
      },
    },
  };
}

export async function searchInstagramChannel({ channel, settings, query, options }) {
  const validated = await buildInstagramRuntimeSettings(settings, channel);
  const limit = clamp(options && options.limit, 1, 50, 20);
  const includeComments = options && options.includeComments === true;
  const normalizedQuery = normalizeText(query).toLowerCase();
  const mediaItems = await fetchRecentInstagramMedia(validated);
  const results = [];

  for (let i = 0; i < mediaItems.length; i += 1) {
    const media = mediaItems[i];
    const haystack = [
      normalizeText(media && media.caption),
      normalizeText(media && media.media_type),
      normalizeText(media && media.permalink),
    ]
      .join('\n')
      .toLowerCase();

    if (!normalizedQuery || haystack.includes(normalizedQuery)) {
      results.push(buildRemoteMediaSearchResult(channel, media));
    }

    if (includeComments && results.length < limit) {
      const comments = await fetchMediaComments(validated, media);
      comments.forEach((comment) => {
        const event = buildNormalizedCommentEvent(channel, media, comment, null);
        const commentHaystack = [event.subject, event.text, event.summary].join('\n').toLowerCase();
        if (!normalizedQuery || commentHaystack.includes(normalizedQuery)) {
          results.push({
            id: normalizeText(event.messageId),
            title: normalizeText(event.subject),
            summary: normalizeText(event.summary),
            url: normalizeText(event.nativeUrl),
            createdAt: normalizeText(event.date),
            connectorId: normalizeText(channel && channel.connectorId),
            label: normalizeText(channel && channel.label),
            event: normalizeText(event.event),
            raw: {
              subject: normalizeText(event.subject),
              text: normalizeText(event.text),
              data: asPlainObject(event.data),
            },
          });
        }
      });
    }

    if (results.length >= limit) break;
  }

  return {
    ok: true,
    query: normalizeText(query),
    source: 'remote',
    total: results.length,
    items: results.slice(0, limit),
  };
}

export async function normalizeInstagramEvent({ channel, payload }) {
  const source = asPlainObject(payload);
  return {
    event: firstNonEmpty(source.event, 'comment.new'),
    message: {
      ...source,
      channelId: normalizeText(channel && channel.id),
      connectorId: normalizeText(channel && channel.connectorId),
      label: normalizeText(channel && channel.label),
      subchannel: firstNonEmpty(source.subchannel, source.data && source.data.mediaId, 'comments'),
      summary: firstNonEmpty(source.summary, source.subject),
      nativeUrl: firstNonEmpty(source.nativeUrl, source.data && source.data.mediaPermalink),
      data: asPlainObject(source.data),
    },
  };
}

async function resolveInstagramFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind).toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || 'instagram');
  const sheetDocumentId = normalizeText(input.sheetDocumentId);
  const activeSheetId = normalizeText(input.activeSheetId);
  const rootCellId = normalizeText(input.rootCellId).toUpperCase();
  const sheetOwnerRecord = sheetDocumentId
    ? await Sheets.findOneAsync(
        { _id: sheetDocumentId },
        { fields: { ownerUserId: 1 } },
      )
    : null;
  const settingsContext = normalizeText(sheetOwnerRecord && sheetOwnerRecord.ownerUserId)
    ? { userId: normalizeText(sheetOwnerRecord && sheetOwnerRecord.ownerUserId) }
    : null;

  if (!kind) {
    return buildFailedFormulaResult({
      error: 'Instagram formula invocation is missing kind',
    });
  }

  try {
    const { channel, settings } = await resolveInstagramChannelContext(
      channelLabel,
      settingsContext,
    );
    const validated = await buildInstagramRuntimeSettings(settings, channel);

    if (kind === 'post') {
      const instagramPublicBaseUrl = await resolveInstagramPublicBaseUrl(
        settings,
        null,
        settingsContext,
      );
      const directAttachment = normalizeChannelAttachment(input.mediaAttachment, {
        publicBaseUrl: instagramPublicBaseUrl,
      });
      const { storageService } = directAttachment ? { storageService: null } : await loadWorkbookStorage(sheetDocumentId);
      const mediaTarget = directAttachment
        ? null
        : resolveInstagramFormulaReferenceTarget(
            storageService,
            activeSheetId,
            input.mediaRef,
          );
      if (!directAttachment && !mediaTarget) {
        throw new Error('INSTAGRAM_POST requires a valid @MEDIA attachment reference');
      }
      const attachment = directAttachment ||
        resolveAttachmentFromWorkbookStorage(
          storageService,
          mediaTarget.sheetId,
          mediaTarget.cellId,
          { publicBaseUrl: instagramPublicBaseUrl },
        );
      if (!attachment || !attachment.downloadUrl) {
        throw new Error('INSTAGRAM_POST attachment must expose a download URL');
      }
      const publishableAttachment = await ensureInstagramPublishableAttachment(
        attachment,
        {
          ...(settings || {}),
          publicBaseUrl: instagramPublicBaseUrl,
        },
      );
      const isVideo =
        publishableAttachment.type.startsWith('video/') ||
        /\.(mp4|mov|m4v|webm)(?:$|\?)/i.test(publishableAttachment.downloadUrl);
      const publishableMediaUrl = validateInstagramPublishableMediaUrl(
        publishableAttachment.downloadUrl,
      );
      const mediaCellKey = mediaTarget
        ? `${mediaTarget.sheetId}:${mediaTarget.cellId}`
        : 'inline-attachment';
      const requestSignature = buildInstagramPostRequestSignature({
        channelId: normalizeText(channel && channel.id),
        mediaRef: normalizeText(input.mediaRef),
        mediaCell: mediaCellKey,
        mediaType: publishableAttachment.type,
        mediaUrl: publishableMediaUrl,
        binaryArtifactId: normalizeText(publishableAttachment.binaryArtifactId),
        previewUrl: publishableAttachment.previewUrl,
        caption: normalizeText(input.caption),
        publishKind: isVideo ? 'video' : 'image',
      });
      const { key, state } = await loadInstagramFormulaState(
        kind,
        sheetDocumentId,
        activeSheetId,
        rootCellId,
      );
      const previousSignature = normalizeText(state && state.requestSignature);
      const previousPermalink = canonicalizeInstagramPostUrl(state && state.permalink);
      const previousPostId = normalizeText(state && state.postId);
      if (
        previousSignature &&
        previousSignature === requestSignature &&
        (previousPermalink || previousPostId)
      ) {
        const cachedOutput = previousPermalink || previousPostId;
        logInstagram('formula.post.reused', {
          sheetDocumentId,
          activeSheetId,
          rootCellId,
          channelId: normalizeText(channel && channel.id),
          channelLabel: normalizeText(channel && channel.label),
          mediaRef: normalizeText(input.mediaRef),
          mediaCell: mediaCellKey,
          requestSignature,
          cachedOutput,
        });
        return buildResolvedFormulaResult({
          computedValue: cachedOutput,
          displayValue: cachedOutput,
        });
      }
      logInstagram('formula.post.begin', {
        sheetDocumentId,
        activeSheetId,
        rootCellId,
        channelId: normalizeText(channel && channel.id),
        channelLabel: normalizeText(channel && channel.label),
        mediaRef: normalizeText(input.mediaRef),
        mediaCell: mediaCellKey,
        mediaType: publishableAttachment.type,
        mediaUrl: publishableMediaUrl,
        previewUrl: publishableAttachment.previewUrl,
        publishKind: isVideo ? 'video' : 'image',
        requestSignature,
      });
      const publishResult = await publishInstagramMedia(validated, {
        caption: normalizeText(input.caption),
        imageUrl: isVideo ? '' : publishableMediaUrl,
        videoUrl: isVideo ? publishableMediaUrl : '',
        publishKind: isVideo ? 'video' : 'image',
      });
      const postId = normalizeText(publishResult && publishResult.postId);
      const permalink = canonicalizeInstagramPostUrl(
        publishResult && publishResult.permalink,
      );
      const output = permalink || postId;
      if (!output) {
        throw new Error('Instagram post permalink is not available yet');
      }
      await saveInstagramFormulaState(key, {
        channelId: normalizeText(channel && channel.id),
        channelLabel: normalizeText(channel && channel.label),
        mediaRef: normalizeText(input.mediaRef),
        mediaCell: mediaCellKey,
        mediaType: publishableAttachment.type,
        mediaUrl: publishableMediaUrl,
        previewUrl: publishableAttachment.previewUrl,
        binaryArtifactId: normalizeText(publishableAttachment.binaryArtifactId),
        caption: normalizeText(input.caption),
        publishKind: isVideo ? 'video' : 'image',
        requestSignature,
        postId,
        permalink: output,
      });
      await saveInstagramMediaLink({
        channelId: normalizeText(channel && channel.id),
        mediaId: postId,
        permalink: output,
        sheetDocumentId,
        activeSheetId,
        rootCellId,
      });
      return buildResolvedFormulaResult({
        computedValue: output,
        displayValue: output,
      });
    }

    if (kind === 'comments') {
      const { storageService } = await loadWorkbookStorage(sheetDocumentId);
      let postUrl = canonicalizeInstagramPostUrl(input.postUrl);
      if (!postUrl) {
        const urlTarget = resolveInstagramFormulaReferenceTarget(
          storageService,
          activeSheetId,
          input.postUrlRef,
        );
        if (urlTarget) {
          postUrl = canonicalizeInstagramPostUrl(
            resolveWorkbookCellText(storageService, urlTarget.sheetId, urlTarget.cellId),
          );
        }
      }
      if (!postUrl) {
        throw new Error('INSTAGRAM_COMMENTS requires a valid post URL');
      }
      const indexedMediaLink = await findIndexedInstagramMediaLink(
        normalizeText(channel && channel.id),
        postUrl,
      );
      const media = indexedMediaLink && indexedMediaLink.mediaId
        ? await fetchInstagramMediaById(validated, indexedMediaLink.mediaId)
        : await findInstagramMediaByUrl(validated, postUrl);
      const comments = await fetchMediaComments(validated, media);
      const { key, state } = await loadInstagramFormulaState(
        kind,
        sheetDocumentId,
        activeSheetId,
        rootCellId,
      );
      const seenIds = new Set(
        asArray(state && state.seenCommentIds).map((item) => normalizeText(item)).filter(Boolean),
      );
      const nextSeenIds = new Set(seenIds);
      const newLines = [];

      comments.forEach((comment) => {
        const commentId = normalizeText(comment && comment.id);
        if (commentId) {
          if (!seenIds.has(commentId)) {
            newLines.push(buildInstagramCommentLine(comment));
          }
          nextSeenIds.add(commentId);
        }
        asArray(comment && comment.replies && comment.replies.data).forEach((reply) => {
          const replyId = normalizeText(reply && reply.id);
          if (replyId) {
            if (!seenIds.has(replyId)) {
              newLines.push(buildInstagramCommentLine(comment, reply));
            }
            nextSeenIds.add(replyId);
          }
        });
      });

      const previousValue = normalizeText(
        storageService.getCellComputedValue(activeSheetId, rootCellId) ||
          storageService.getCellDisplayValue(activeSheetId, rootCellId),
      );
      const appended = newLines.join('\n');
      const computedValue =
        previousValue && appended ? `${previousValue}\n${appended}` : previousValue || appended;

      await saveInstagramFormulaState(key, {
        channelId: normalizeText(channel && channel.id),
        channelLabel: normalizeText(channel && channel.label),
        postUrl,
        mediaId: normalizeText(media && media.id),
        seenCommentIds: Array.from(nextSeenIds),
      });

      return buildResolvedFormulaResult({
        computedValue,
        displayValue: computedValue,
      });
    }

    if (kind === 'comment') {
      const { storageService } = await loadWorkbookStorage(sheetDocumentId);
      let postUrl = canonicalizeInstagramPostUrl(input.postUrl);
      if (!postUrl) {
        const urlTarget = resolveInstagramFormulaReferenceTarget(
          storageService,
          activeSheetId,
          input.postUrlRef,
        );
        if (urlTarget) {
          postUrl = canonicalizeInstagramPostUrl(
            resolveWorkbookCellText(storageService, urlTarget.sheetId, urlTarget.cellId),
          );
        }
      }
      if (!postUrl) {
        throw new Error('INSTAGRAM_COMMENT requires a valid post URL');
      }
      const indexedMediaLink = await findIndexedInstagramMediaLink(
        normalizeText(channel && channel.id),
        postUrl,
      );
      const media = indexedMediaLink && indexedMediaLink.mediaId
        ? await fetchInstagramMediaById(validated, indexedMediaLink.mediaId)
        : await findInstagramMediaByUrl(validated, postUrl);
      const commentResult = await commentOnInstagramMedia(validated, {
        mediaId: normalizeText(media && media.id),
        text: normalizeText(input.text),
      });
      const output = normalizeText(commentResult && commentResult.commentId) || postUrl;
      return buildResolvedFormulaResult({
        computedValue: output,
        displayValue: output,
      });
    }

    throw new Error(`Unsupported Instagram formula kind: ${kind}`);
  } catch (error) {
    const message = formatNestedError(error) || 'Instagram formula failed';
    logInstagram('formula.failed', {
      kind,
      channelLabel,
      sheetDocumentId,
      activeSheetId,
      rootCellId,
      message,
    });
    return buildFailedFormulaResult({
      error: message,
    });
  }
}

async function beginInstagramOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  await purgeExpiredChannelOauthSessions('instagram');
  const connector = getRegisteredChannelConnectorById('instagram');
  if (!connector) {
    throw new AppError('channel-connector-not-found', 'Instagram channel connector not found');
  }
  const current = await findSettingsDocByChannelId(channelId);
  const channels = Array.isArray(current && current.communicationChannels)
    ? current.communicationChannels.slice()
    : [];
  const index = channels.findIndex((item) => item && String(item.id || '') === String(channelId || ''));
  if (index === -1) {
    throw new AppError('channel-not-found', 'Instagram communication channel not found');
  }

  const existingChannel = channels[index] && typeof channels[index] === 'object' ? channels[index] : {};
  const nextSettings = normalizeChannelSettings(connector, {
    ...(existingChannel && existingChannel.settings),
    ...(settings || {}),
  });
  const validated = await validateInstagramOAuthSettings(nextSettings, req, current);
  const nextLabel = normalizeText(label || existingChannel.label || connector.name) || connector.name;
  const normalizedClientType = normalizeChannelOauthClientType(clientType);
  const nextReturnTo = firstNonEmpty(
    returnTo,
    buildDefaultInstagramClientReturnTarget(normalizedClientType),
  );
  if (!isAllowedChannelOauthReturnTarget(nextReturnTo, normalizedClientType)) {
    throw new Error('Instagram post-auth return URL is invalid for this client');
  }
  channels[index] = {
    ...existingChannel,
    connectorId: connector.id,
    type: connector.type,
    label: nextLabel,
    enabled: enabled !== false,
    settings: nextSettings,
    status: CHANNEL_STATUSES.OAUTH_IN_PROGRESS,
    authType: 'oauth',
    authState: CHANNEL_AUTH_STATES.OAUTH_IN_PROGRESS,
    authUpdatedAt: new Date(),
    authError: '',
    updatedAt: new Date(),
  };

  await AppSettings.updateAsync(
    { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
    {
      $set: {
        communicationChannels: channels,
        updatedAt: new Date(),
      },
    },
  );
  await markOauthChannelInProgress(channelId, {
    label: nextLabel,
    enabled: enabled !== false,
  });

  const { state } = await createChannelOauthSession({
    connectorId: 'instagram',
    channelId: String(channelId || ''),
    label: nextLabel,
    enabled: enabled !== false,
    settings: nextSettings,
    clientType: normalizedClientType,
    returnTo: nextReturnTo,
    ttlMs: INSTAGRAM_OAUTH_SESSION_TTL_MS,
  });

  const authUrl = new URL(INSTAGRAM_AUTHORIZE_URL);
  authUrl.searchParams.set('client_id', validated.instagramAppId);
  authUrl.searchParams.set('redirect_uri', validated.redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', validated.oauthScopes);
  authUrl.searchParams.set('state', state);

  logInstagram('oauth.begin', {
    channelId: String(channelId || ''),
    label: nextLabel,
    clientType: normalizedClientType,
    instagramAppId: validated.instagramAppId,
    redirectUri: validated.redirectUri,
    returnTo: nextReturnTo,
    authUrl: authUrl.toString(),
  });

  return {
    ok: true,
    channelId: String(channelId || ''),
    authUrl: authUrl.toString(),
  };
}

async function consumeInstagramOauthCallback(req) {
  await purgeExpiredChannelOauthSessions('instagram');
  const state = normalizeText(req && req.query && req.query.state);
  const code = normalizeText(req && req.query && req.query.code);
  const oauthError = normalizeText(req && req.query && req.query.error);
  const oauthErrorDescription = normalizeText(req && req.query && req.query.error_description);
  logInstagram('oauth.callback.request', {
    url: normalizeText(req && req.url),
    state,
    codePresent: !!code,
    codePreview: code ? `${code.slice(0, 12)}...` : '',
    error: oauthError,
    errorDescription: oauthErrorDescription,
    query:
      req && req.query && typeof req.query === 'object'
        ? Object.keys(req.query).reduce((result, key) => {
            result[String(key)] = key === 'code'
              ? normalizeText(req.query[key])
                ? `${normalizeText(req.query[key]).slice(0, 12)}...`
                : ''
              : req.query[key];
            return result;
          }, {})
        : {},
  });
  const existingSession = state ? await ChannelOAuthSessions.findOneAsync(state) : null;
  const fallbackRedirect = buildInstagramOAuthStatusRedirect(
    PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
    existingSession && existingSession.channelId,
    'Instagram authorization session is missing or expired.',
  );

  if (!existingSession) {
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message: 'Instagram authorization session is missing or expired.',
      redirectPath: fallbackRedirect,
    };
  }

  const session = await consumeChannelOauthSession(state);
  if (!session) {
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message: 'Instagram authorization session is missing or expired.',
      redirectPath: fallbackRedirect,
    };
  }

  if (oauthError) {
    const message = firstNonEmpty(
      oauthErrorDescription,
      oauthError,
      'Instagram authorization failed',
    );
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveInstagramOauthResultRedirect(session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  if (!code) {
    const message = 'Instagram authorization code is missing.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveInstagramOauthResultRedirect(session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  try {
    const validated = await validateInstagramOAuthSettings(
      session.settings,
      req,
      await findSettingsDocByChannelId(session.channelId),
    );
    const shortLived = await exchangeInstagramCodeForShortLivedToken(validated, code);
    const shortToken = normalizeText(shortLived && shortLived.access_token);
    if (!shortToken) throw new Error('Instagram OAuth token exchange did not return an access token');
    const longLived = await exchangeInstagramShortTokenForLongLivedToken(validated, shortToken);
    const longToken = normalizeText(longLived && longLived.access_token) || shortToken;
    const profile = await fetchInstagramOauthProfile(longToken);
    await updateInstagramChannelAfterOauth({
      channelId: session.channelId,
      label: session.label,
      enabled: session.enabled,
      settings: session.settings,
      profile,
      accessToken: longToken,
      expiresInSeconds: Number(longLived && longLived.expires_in) || 0,
    });
    const message = `Connected Instagram account ${normalizeText(profile && profile.username) || normalizeText(profile && profile.id)}`;

    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
      message,
      redirectPath: resolveInstagramOauthResultRedirect(session, PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS, message),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Instagram OAuth connect failed';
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
      redirectPath: resolveInstagramOauthResultRedirect(session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }
}

registerMethods({
  async 'channels.instagram.getConnectUrl'(input) {
    check(input, {
      channelId: String,
      label: Match.Maybe(String),
      enabled: Match.Maybe(Boolean),
      settings: Match.Maybe(Object),
      clientType: Match.Maybe(String),
      returnTo: Match.Maybe(String),
    });
    return beginInstagramOAuthConnect({
      channelId: String(input.channelId || ''),
      label: input.label,
      enabled: input.enabled !== false,
      settings: input.settings || {},
      clientType: input.clientType,
      returnTo: input.returnTo,
      req: null,
    });
  },
});

const INSTAGRAM_HANDLER = defineChannelHandler({
  id: 'instagram',
  name: 'Instagram',
  summary: 'Instagram professional-account channel with publishing, comments, and media search.',
  providerTemplate: 'social-provider',
  providerFeatures: {
    supportsOAuth: true,
    supportsPublishing: true,
    supportsImagePosts: true,
    supportsVideoPosts: true,
    supportsShortVideo: true,
    supportsComments: true,
    supportsCommentReplies: true,
    supportsInsights: true,
    supportsPolling: true,
    supportsMultiAccount: true,
  },
  docs: [
    'https://developers.facebook.com/docs/instagram-platform/content-publishing',
    'https://developers.facebook.com/docs/instagram-platform/comment-moderation',
    'https://developers.facebook.com/docs/instagram-platform/insights',
  ],
  popularMethods: [
    '/{ig-user-id}',
    '/{ig-user-id}/media',
    '/{ig-user-id}/media_publish',
    '/{ig-media-id}/comments',
    '/{ig-comment-id}/replies',
  ],
  capabilities: {
    test: true,
    send: true,
    receive: true,
    poll: true,
    normalizeEvent: true,
    search: true,
    attachments: false,
    oauth: true,
    actions: ['test', 'publish', 'reply', 'poll', 'search'],
    entities: ['account', 'media', 'comment', 'reply', 'insight'],
  },
  testConnection: async ({ channel, settings }) => testInstagramConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendInstagramMessage({ ...(payload || {}), settings, channel }),
  poll: async ({ channel, settings }) => pollInstagramChannel(channel, settings),
  search: async ({ channel, settings, query, options }) =>
    searchInstagramChannel({ channel, settings, query, options }),
  normalizeEvent: async ({ channel, payload }) => normalizeInstagramEvent({ channel, payload }),
  resolveFormulaInvocation: async (input) => resolveInstagramFormulaInvocation(input),
  getConnectUrl: async (input) =>
    beginInstagramOAuthConnect({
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

      if (new RegExp(`^${INSTAGRAM_WEBHOOK_BASE_PATH}(?:\\?.*)?$`).test(url) && method === 'GET') {
        try {
          const mode = extractWebhookMode(req);
          const challenge = extractWebhookChallenge(req);
          const verifyToken = extractWebhookVerifyToken(req);
          if (mode !== 'subscribe' || !challenge || !verifyToken) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end('Invalid Instagram webhook verification request');
            return;
          }
          if (!isValidSystemInstagramWebhookVerifyToken(verifyToken)) {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end('Invalid Instagram webhook verify token');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(challenge);
          return;
        } catch (error) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(formatNestedError(error) || 'Instagram webhook verification failed');
          return;
        }
      }

      if (new RegExp(`^${INSTAGRAM_WEBHOOK_BASE_PATH}(?:\\?.*)?$`).test(url) && method === 'POST') {
        try {
          const result = await processInstagramWebhook(req);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify(result));
          return;
        } catch (error) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: formatNestedError(error) || 'Instagram webhook processing failed',
            }),
          );
          return;
        }
      }

      if (!/^\/channels\/instagram\/oauth\/callback(?:\?.*)?$/.test(url)) {
        next();
        return;
      }

      try {
        const result = await consumeInstagramOauthCallback(req);
        res.statusCode = result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 200 : 400;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          renderInstagramOauthResultPage(result.status, result.message, result.redirectPath),
        );
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          renderInstagramOauthResultPage(
            PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
            formatNestedError(error) || 'Instagram OAuth callback failed',
            buildInstagramOAuthStatusRedirect(
              PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
              '',
              formatNestedError(error) || 'Instagram OAuth callback failed',
            ),
          ),
        );
      }
    };
  },
});

export default INSTAGRAM_HANDLER;
