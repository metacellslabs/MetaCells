import crypto from 'node:crypto';

import { getPublicAppBaseUrl } from '../../../../../lib/service-defaults.js';
import { defineModel } from '../../../../../lib/orm.js';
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
import {
  findConfiguredChannelByConnectorId,
  getChannelSettingsContextFromSource,
} from '../../configured-channels.js';
import { Sheets } from '../../../sheets/index.js';
import { StorageService } from '../../../../engine/storage-service.js';
import { WorkbookStorageAdapter } from '../../../../engine/server-workbook-storage-adapter.js';
import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../../../sheets/runtime-workbook-merge.js';
import {
  normalizeChannelAttachment,
  resolveAttachmentFromWorkbookStorage,
} from '../../attachment-cell.js';
import {
  CHANNEL_STATUSES,
  PROVIDER_OAUTH_RESULT_STATUSES,
} from '../../../../lib/cell-state.js';
import {
  buildFailedFormulaResult,
  buildResolvedFormulaResult,
} from '../../../../lib/runtime-results.js';

const FACEBOOK_GRAPH_VERSION = 'v23.0';
const FACEBOOK_CONNECTOR_ID = 'facebook';
const FACEBOOK_AUTHORIZE_URL = `https://www.facebook.com/${FACEBOOK_GRAPH_VERSION}/dialog/oauth`;
const FACEBOOK_TOKEN_URL = `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/oauth/access_token`;
const FACEBOOK_OAUTH_CALLBACK_PATH = '/channels/facebook/oauth/callback';
const FACEBOOK_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;

export const FacebookFormulaState = defineModel('facebook_formula_state');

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

function logFacebook(event, payload) {
  logChannelServerMessage('channels.facebook', event, payload);
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function buildFacebookFormulaStateId(payload) {
  return [
    FACEBOOK_CONNECTOR_ID,
    normalizeText(payload.sheetDocumentId) || 'no-doc',
    normalizeText(payload.activeSheetId) || 'no-sheet',
    normalizeText(payload.rootCellId).toUpperCase() || 'no-cell',
    normalizeText(payload.kind).toLowerCase() || 'post',
  ].join(':');
}

function buildFacebookPostRequestSignature(payload) {
  return sha256(
    JSON.stringify({
      channelId: normalizeText(payload.channelId),
      body: normalizeText(payload.body),
      mediaRef: normalizeText(payload.mediaRef),
      mediaUrl: normalizeText(payload.mediaUrl),
      mediaKind: normalizeText(payload.mediaKind),
      binaryArtifactId: normalizeText(payload.binaryArtifactId),
    }),
  );
}

async function resolveFacebookChannelContext(channelLabel, contextOrOptions = null) {
  const channel = await findConfiguredChannelByConnectorId(FACEBOOK_CONNECTOR_ID, {
    preferredLabel: channelLabel || FACEBOOK_CONNECTOR_ID,
    contextOrOptions,
    includeDisabled: false,
  });
  if (!channel) {
    throw new Error('Facebook channel is not configured');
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
  if (!sheetDocument) throw new Error('Workbook not found for Facebook formula');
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

function parseFacebookFormulaReference(rawReference) {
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

function resolveFacebookFormulaReferenceTarget(storageService, activeSheetId, rawReference) {
  const reference = parseFacebookFormulaReference(rawReference);
  if (!reference) return null;

  if (reference.kind === 'sheet-cell') {
    const sheetId = findSheetIdByName(storageService, reference.sheetName);
    return sheetId ? { sheetId, cellId: reference.cellId } : null;
  }

  if (reference.kind === 'cell') {
    return activeSheetId
      ? { sheetId: normalizeText(activeSheetId), cellId: reference.cellId }
      : null;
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

function normalizeFacebookMediaKind(value) {
  const text = normalizeText(value).toLowerCase();
  if (!text) return '';
  if (text.startsWith('video/') || /\.(?:mp4|mov|m4v|webm)(?:$|[?#])/i.test(text)) {
    return 'video';
  }
  if (text.startsWith('image/') || /\.(?:jpg|jpeg|png|gif|webp)(?:$|[?#])/i.test(text)) {
    return 'image';
  }
  return '';
}

function normalizeFacebookAttachmentMedia(attachment, publicBaseUrl = '') {
  const normalized = normalizeChannelAttachment(attachment, { publicBaseUrl });
  if (!normalized) return null;
  const url = firstNonEmpty(normalized.url, normalized.downloadUrl, normalized.previewUrl);
  const kind =
    normalizeFacebookMediaKind(normalized.type) ||
    normalizeFacebookMediaKind(normalized.mimeType) ||
    normalizeFacebookMediaKind(normalized.contentType) ||
    normalizeFacebookMediaKind(url) ||
    'image';
  return {
    kind,
    url,
    binaryArtifactId: normalizeText(normalized.binaryArtifactId),
    title: firstNonEmpty(normalized.name, normalized.fileName),
    contentType: firstNonEmpty(normalized.type, normalized.mimeType, normalized.contentType),
  };
}

async function resolveFacebookFormulaMediaInput(input, settings = {}) {
  const payload = asPlainObject(input);
  const publicBaseUrl =
    normalizeText(settings && settings.publicBaseUrl) || getPublicAppBaseUrl();
  const directAttachments = Array.isArray(payload.attachments)
    ? payload.attachments.filter((item) => item && typeof item === 'object')
    : [];
  const directAttachment =
    payload.mediaAttachment && typeof payload.mediaAttachment === 'object'
      ? payload.mediaAttachment
      : directAttachments[0] || null;
  if (directAttachment) {
    const media = normalizeFacebookAttachmentMedia(directAttachment, publicBaseUrl);
    if (media && media.url) return media;
  }

  const mediaRef = normalizeText(payload.mediaRef);
  if (!mediaRef) return null;

  const { storageService } = await loadWorkbookStorage(payload.sheetDocumentId);
  const target = resolveFacebookFormulaReferenceTarget(
    storageService,
    payload.activeSheetId,
    mediaRef,
  );
  if (!target) {
    throw new Error('FACEBOOK_POST requires a valid @MEDIA attachment reference');
  }
  const attachment = resolveAttachmentFromWorkbookStorage(
    storageService,
    target.sheetId,
    target.cellId,
    { publicBaseUrl },
  );
  const media = normalizeFacebookAttachmentMedia(attachment, publicBaseUrl);
  if (!media || !media.url) {
    throw new Error('FACEBOOK_POST attachment must expose a public media URL');
  }
  return {
    ...media,
    mediaCell: `${target.sheetId}:${target.cellId}`,
  };
}

function normalizeFacebookSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    pageAccessToken: normalizeText(source.pageAccessToken),
    pageId: normalizeText(source.pageId),
    oauthScopes: normalizeScopeList(
      source.oauthScopes || 'pages_show_list pages_manage_posts pages_read_engagement',
    ),
    apiBaseUrl: normalizeText(
      source.apiBaseUrl || `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}`,
    ).replace(/\/+$/, ''),
  };
}

function resolveFacebookOauthClientSettings(settings) {
  const normalized = normalizeFacebookSettings(settings);
  const appAuth = getAppAuthConfig();
  return {
    ...normalized,
    oauthClientId: normalizeText(appAuth.metaAppId || appAuth.facebookAppId),
    oauthClientSecret: normalizeText(appAuth.metaAppSecret || appAuth.facebookAppSecret),
  };
}

function validateFacebookSettings(settings) {
  const normalized = resolveFacebookOauthClientSettings(settings);
  if (!normalized.pageAccessToken) {
    throw new Error('Facebook Page access token is required');
  }
  if (!normalized.pageId) {
    throw new Error('Facebook Page ID is required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Facebook API base URL is required');
  }
  return normalized;
}

function validateFacebookOauthSettings(settings) {
  const normalized = resolveFacebookOauthClientSettings(settings);
  if (!normalized.oauthClientId || !normalized.oauthClientSecret) {
    throw new Error('Facebook OAuth credentials are not configured in the main app environment');
  }
  if (!normalized.oauthScopes.length) {
    throw new Error('Facebook OAuth scopes are required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Facebook API base URL is required');
  }
  return normalized;
}

async function buildFacebookRuntimeSettings(settings, channel = null) {
  const normalized = normalizeFacebookSettings(settings);
  const oauthContext = await resolveStoredBearerTokenSettings({
    provider: 'facebook',
    resourceId: 'facebook',
    accessTokenKey: 'pageAccessToken',
    channel,
    settings,
    grantedScopes: normalized.oauthScopes,
    requiredScopes: normalized.oauthScopes,
    clientKey: normalizeText(getAppAuthConfig().metaAppId || getAppAuthConfig().facebookAppId),
    buildAccountInput({ channel: currentChannel, settings: currentSettings }) {
      return {
        providerAccountId:
          normalizeText(
            currentSettings && currentSettings.pageId
              ? currentSettings.pageId
              : currentChannel && (currentChannel.externalAccountId || currentChannel.id),
          ),
        displayName:
          normalizeText(
            currentChannel && (currentChannel.accountLabel || currentChannel.label),
          ) ||
          normalizeText(currentSettings && currentSettings.pageId) ||
          'facebook',
      };
    },
    buildMetadata({ channel: currentChannel, settings: currentSettings }) {
      return {
        connectorId: 'facebook',
        channelId: normalizeText(currentChannel && currentChannel.id),
        pageId: normalizeText(currentSettings && currentSettings.pageId),
      };
    },
  });
  return validateFacebookSettings(oauthContext.settings);
}

function buildFacebookErrorMessage(payload, fallback) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const error =
    source.error && typeof source.error === 'object' ? source.error : source;
  return normalizeText(
    error.message ||
      error.error_user_msg ||
      error.error_user_title ||
      error.error_reason ||
      error.code ||
      fallback,
  );
}

async function callFacebookApi(validated, path, options = {}) {
  const url = new URL(`${validated.apiBaseUrl}${path}`);
  url.searchParams.set('access_token', validated.pageAccessToken);

  const response = await fetch(url.toString(), {
    method: String(options.method || 'GET'),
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
  } catch (_error) {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(
      buildFacebookErrorMessage(
        payload,
        text || response.statusText || 'Facebook Graph API request failed',
      ),
    );
  }

  return payload;
}

async function fetchFacebookOAuthJson(url, options = {}, fallbackMessage) {
  const response = await fetch(url, options);
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      buildFacebookErrorMessage(payload, text || response.statusText || fallbackMessage),
    );
  }
  return payload || {};
}

async function exchangeFacebookCodeForUserToken(settings, code, redirectUri) {
  const url = new URL(FACEBOOK_TOKEN_URL);
  url.searchParams.set('client_id', settings.oauthClientId);
  url.searchParams.set('client_secret', settings.oauthClientSecret);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('code', normalizeText(code));
  return fetchFacebookOAuthJson(
    url.toString(),
    { method: 'GET' },
    'Facebook OAuth token exchange failed',
  );
}

async function exchangeFacebookUserTokenForLongLived(settings, userAccessToken) {
  const url = new URL(FACEBOOK_TOKEN_URL);
  url.searchParams.set('grant_type', 'fb_exchange_token');
  url.searchParams.set('client_id', settings.oauthClientId);
  url.searchParams.set('client_secret', settings.oauthClientSecret);
  url.searchParams.set('fb_exchange_token', normalizeText(userAccessToken));
  return fetchFacebookOAuthJson(
    url.toString(),
    { method: 'GET' },
    'Facebook long-lived token exchange failed',
  );
}

async function fetchFacebookManagedPages(settings, userAccessToken) {
  const url = new URL(`${settings.apiBaseUrl}/me/accounts`);
  url.searchParams.set('access_token', normalizeText(userAccessToken));
  url.searchParams.set('fields', 'id,name,access_token');
  const payload = await fetchFacebookOAuthJson(
    url.toString(),
    { method: 'GET' },
    'Facebook managed Pages lookup failed',
  );
  return Array.isArray(payload && payload.data) ? payload.data : [];
}

function resolveFacebookSelectedPage(sessionSettings, pages) {
  const normalizedPageId = normalizeText(sessionSettings && sessionSettings.pageId);
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) {
    throw new Error('No Facebook Pages were returned for the connected account');
  }
  if (normalizedPageId) {
    const match = list.find(
      (item) => normalizeText(item && item.id) === normalizedPageId,
    );
    if (!match) {
      const availablePages = list
        .slice(0, 5)
        .map((item) => `${normalizeText(item && item.name) || 'Page'} (${normalizeText(item && item.id)})`)
        .filter(Boolean)
        .join(', ');
      throw new Error(
        availablePages
          ? `Configured Page ID ${normalizedPageId} was not found in the connected Facebook account. Available pages: ${availablePages}`
          : `Configured Page ID ${normalizedPageId} was not found in the connected Facebook account`,
      );
    }
    return match;
  }
  if (list.length === 1) {
    return list[0];
  }
  const availablePages = list
    .slice(0, 5)
    .map((item) => `${normalizeText(item && item.name) || 'Page'} (${normalizeText(item && item.id)})`)
    .filter(Boolean)
    .join(', ');
  throw new Error(
    availablePages
      ? `Facebook account manages multiple Pages. Set Page ID before connect. Available pages: ${availablePages}`
      : 'Facebook account manages multiple Pages. Set Page ID before connect.',
  );
}

async function updateFacebookChannelAfterOauth({
  session,
  validated,
  page,
  pageAccessToken,
  grantedScopes,
  userAccessToken,
  userTokenExpiresAt,
}) {
  const pageId = normalizeText(page && page.id);
  const pageName = normalizeText(page && page.name) || pageId || session.label;
  const requiredScopes = normalizeScopeList(validated.oauthScopes);
  const account = await upsertOauthAccount({
    provider: 'facebook',
    providerAccountId: pageId || session.channelId,
    displayName: pageName,
    metadata: {
      connectorId: 'facebook',
      channelId: session.channelId,
      pageId,
    },
    status: CHANNEL_STATUSES.ACTIVE,
  });
  const grant = await upsertOauthGrant({
    provider: 'facebook',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: validated.oauthClientId,
    resourceType: 'channel-connector',
    resourceId: 'facebook',
    grantedScopes,
    requiredScopes,
    accessToken: pageAccessToken,
    expiresAt: '',
    tokenType: 'Bearer',
    metadata: {
      connectorId: 'facebook',
      channelId: session.channelId,
      pageId,
      userAccessToken: normalizeText(userAccessToken),
      userTokenExpiresAt: normalizeText(userTokenExpiresAt),
    },
    status: CHANNEL_STATUSES.ACTIVE,
    lastUsedAt: new Date(),
  });

  const message = `Connected Facebook Page ${pageName}`;
  await updateChannelOauthMetadata(
    session.channelId,
    {
      pageAccessToken: '',
      pageId,
      oauthScopes: requiredScopes.join(' '),
      apiBaseUrl: validated.apiBaseUrl,
    },
    {
      oauthProvider: 'facebook',
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
      accountKey: pageId,
      accountLabel: pageName,
      externalAccountId: pageId,
      lastTestAt: new Date(),
      lastTestMessage: message,
      watchError: '',
    },
  );
  await markOauthChannelConnected(session.channelId, {
    accountKey: pageId,
    accountLabel: pageName,
    externalAccountId: pageId,
    grantedScopes,
    requiredScopes,
    lastTestAt: new Date(),
    lastTestMessage: message,
    watchError: '',
  });
  return message;
}

async function beginFacebookOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  const draft = await beginChannelOauthConnect({
    connectorId: 'facebook',
    providerKey: 'facebook',
    channelId,
    label,
    enabled,
    settings,
    clientType,
    returnTo,
    ttlMs: FACEBOOK_OAUTH_SESSION_TTL_MS,
    validateSettings: validateFacebookOauthSettings,
  });
  const validated = validateFacebookOauthSettings(draft.settings);
  const redirectUri = buildOauthCallbackUrl(FACEBOOK_OAUTH_CALLBACK_PATH, req);
  const authUrl = new URL(FACEBOOK_AUTHORIZE_URL);
  authUrl.searchParams.set('client_id', validated.oauthClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', draft.state);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', validated.oauthScopes.join(','));
  authUrl.searchParams.set('auth_type', 'rerequest');
  return {
    ok: true,
    authUrl: authUrl.toString(),
    url: authUrl.toString(),
  };
}

async function consumeFacebookOAuthCallback(req) {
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
    const message = 'Facebook authorization session is missing or expired.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: buildProviderOauthStatusRedirect('facebook', PROVIDER_OAUTH_RESULT_STATUSES.ERROR, '', message),
    };
  }

  if (oauthError) {
    const message = firstNonEmpty(
      oauthErrorDescription,
      oauthError,
      'Facebook authorization failed',
    );
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('facebook', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  if (!code) {
    const message = 'Facebook authorization code is missing.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect('facebook', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  try {
    const validated = validateFacebookOauthSettings(session.settings);
    const redirectUri = buildOauthCallbackUrl(FACEBOOK_OAUTH_CALLBACK_PATH, req);
    const shortLivedUserToken = await exchangeFacebookCodeForUserToken(
      validated,
      code,
      redirectUri,
    );
    const initialUserAccessToken = normalizeText(shortLivedUserToken && shortLivedUserToken.access_token);
    if (!initialUserAccessToken) {
      throw new Error('Facebook OAuth token exchange did not return a user access token');
    }
    const longLivedUserToken = await exchangeFacebookUserTokenForLongLived(
      validated,
      initialUserAccessToken,
    );
    const effectiveUserAccessToken =
      normalizeText(longLivedUserToken && longLivedUserToken.access_token) ||
      initialUserAccessToken;
    const grantedScopes = normalizeScopeList(
      normalizeText(shortLivedUserToken && shortLivedUserToken.granted_scopes) ||
        normalizeText(shortLivedUserToken && shortLivedUserToken.scope) ||
        validated.oauthScopes,
    );
    const userTokenExpiresInSeconds =
      Math.max(0, Number(longLivedUserToken && longLivedUserToken.expires_in) || 0);
    const userTokenExpiresAt =
      userTokenExpiresInSeconds > 0
        ? new Date(Date.now() + userTokenExpiresInSeconds * 1000).toISOString()
        : '';
    const pages = await fetchFacebookManagedPages(validated, effectiveUserAccessToken);
    const selectedPage = resolveFacebookSelectedPage(session.settings, pages);
    const pageAccessToken = normalizeText(selectedPage && selectedPage.access_token);
    if (!pageAccessToken) {
      throw new Error('Facebook Page access token was not returned for the selected Page');
    }
    const message = await updateFacebookChannelAfterOauth({
      session,
      validated,
      page: selectedPage,
      pageAccessToken,
      grantedScopes,
      userAccessToken: effectiveUserAccessToken,
      userTokenExpiresAt,
    });
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
      message,
      redirectPath: resolveProviderOauthResultRedirect('facebook', session, PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS, message),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Facebook OAuth connect failed';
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
      redirectPath: resolveProviderOauthResultRedirect('facebook', session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }
}

export async function testFacebookConnection(settings, channel = null) {
  const validated = await buildFacebookRuntimeSettings(settings, channel);

  try {
    logFacebook('test.start', { pageId: validated.pageId });
    const payload = await callFacebookApi(
      validated,
      `/${encodeURIComponent(validated.pageId)}?fields=name`,
    );
    const name = normalizeText(payload && payload.name);
    logFacebook('test.success', { pageId: validated.pageId, name });
    return {
      ok: true,
      message: `Connected Facebook Page ${name || validated.pageId}`,
    };
  } catch (error) {
    const message =
      formatNestedError(error) || 'Failed to connect to Facebook channel';
    logFacebook('test.failed', { pageId: validated.pageId, message });
    throw new Error(message);
  }
}

export async function sendFacebookMessage(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const settings =
    source.settings && typeof source.settings === 'object'
      ? source.settings
      : {};
  const validated = await buildFacebookRuntimeSettings(settings, source.channel || null);
  const body = normalizeText(source.body);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.filter((item) => item && typeof item === 'object')
    : [];
  const media =
    source.media && typeof source.media === 'object'
      ? source.media
      : attachments.length
        ? normalizeFacebookAttachmentMedia(
            attachments[0],
            normalizeText(settings && settings.publicBaseUrl) || getPublicAppBaseUrl(),
          )
        : null;

  if (!body) {
    throw new Error('Facebook send requires a message body');
  }

  if (media && media.url) {
    const mediaKind = media.kind === 'video' ? 'video' : 'image';
    const response = await callFacebookApi(
      validated,
      `/${encodeURIComponent(validated.pageId)}/${mediaKind === 'video' ? 'videos' : 'photos'}`,
      {
        method: 'POST',
        body:
          mediaKind === 'video'
            ? {
                file_url: media.url,
                description: body,
              }
            : {
                url: media.url,
                message: body,
              },
      },
    );

    return {
      ok: true,
      postId: firstNonEmpty(response && response.post_id, response && response.id),
      mediaId: normalizeText(response && response.id),
      mediaKind,
    };
  }

  const response = await callFacebookApi(
    validated,
    `/${encodeURIComponent(validated.pageId)}/feed`,
    {
      method: 'POST',
      body: {
        message: body,
      },
    },
  );

  return {
    ok: true,
    postId: normalizeText(response && response.id),
  };
}

async function resolveFacebookFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind).toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || FACEBOOK_CONNECTOR_ID);
  const stateId = buildFacebookFormulaStateId(input);

  if (!kind) {
    return buildFailedFormulaResult({
      error: 'Facebook formula invocation is missing kind',
    });
  }

  try {
    if (kind !== 'post') {
      throw new Error(`Unsupported Facebook formula invocation kind: ${kind}`);
    }

    const settingsContext = await getChannelSettingsContextFromSource(input);
    const { channel, settings } = await resolveFacebookChannelContext(
      channelLabel,
      settingsContext,
    );
    const body = normalizeText(input.body);
    if (!body) {
      throw new Error('FACEBOOK_POST requires a message body');
    }
    const mediaInput = await resolveFacebookFormulaMediaInput(input, settings);

    const requestSignature = buildFacebookPostRequestSignature({
      channelId: normalizeText(channel && channel.id),
      body,
      mediaRef: input.mediaRef,
      mediaUrl: mediaInput && mediaInput.url,
      mediaKind: mediaInput && mediaInput.kind,
      binaryArtifactId: mediaInput && mediaInput.binaryArtifactId,
    });
    const previous = await FacebookFormulaState.findOneAsync(stateId);
    const previousRecord = asPlainObject(previous && previous.record);
    const previousSignature = normalizeText(previous && previous.requestSignature);
    const previousPostId = normalizeText(previousRecord.postId || previous && previous.postId);

    if (previousSignature && previousSignature === requestSignature && previousPostId) {
      logFacebook('formula.post.reused', {
        stateId,
        channelId: normalizeText(channel && channel.id),
        postId: previousPostId,
      });
      return buildResolvedFormulaResult({
        computedValue: previousPostId,
        displayValue: previousPostId,
        record: {
          ...previousRecord,
          stateId,
          channelId: normalizeText(channel && channel.id),
          channelLabel,
          postId: previousPostId,
        },
      });
    }

    const result = await sendFacebookMessage({
      settings,
      channel,
      body,
      media: mediaInput,
    });
    const postId = normalizeText(result && result.postId) || 'published';
    const record = {
      stateId,
      channelId: normalizeText(channel && channel.id),
      channelLabel,
      pageId: normalizeText(settings && settings.pageId),
      body,
      mediaRef: normalizeText(input.mediaRef),
      mediaCell: normalizeText(mediaInput && mediaInput.mediaCell),
      mediaUrl: normalizeText(mediaInput && mediaInput.url),
      mediaKind: normalizeText(mediaInput && mediaInput.kind),
      binaryArtifactId: normalizeText(mediaInput && mediaInput.binaryArtifactId),
      postId,
      mediaId: normalizeText(result && result.mediaId),
      publishedAt: new Date().toISOString(),
    };

    await FacebookFormulaState.upsertAsync({ _id: stateId }, {
      $set: {
        _id: stateId,
        kind,
        connectorId: FACEBOOK_CONNECTOR_ID,
        sheetDocumentId: normalizeText(input.sheetDocumentId),
        activeSheetId: normalizeText(input.activeSheetId),
        rootCellId: normalizeText(input.rootCellId).toUpperCase(),
        requestSignature,
        postId,
        record,
      },
    });

    logFacebook('formula.post.published', {
      stateId,
      channelId: normalizeText(channel && channel.id),
      postId,
    });

    return buildResolvedFormulaResult({
      computedValue: postId,
      displayValue: postId,
      record,
    });
  } catch (error) {
    const message = formatNestedError(error) || 'Facebook formula invocation failed';
    logFacebook('formula.failed', {
      stateId,
      kind,
      channelLabel,
      message,
    });
    await FacebookFormulaState.upsertAsync({ _id: stateId }, {
      $set: {
        _id: stateId,
        kind,
        connectorId: FACEBOOK_CONNECTOR_ID,
        sheetDocumentId: normalizeText(input.sheetDocumentId),
        activeSheetId: normalizeText(input.activeSheetId),
        rootCellId: normalizeText(input.rootCellId).toUpperCase(),
        error: message,
        record: {
          stateId,
          channelLabel,
          error: message,
          failedAt: new Date().toISOString(),
        },
      },
    });
    return buildFailedFormulaResult({
      error: message,
      record: {
        stateId,
        channelLabel,
        error: message,
      },
    });
  }
}

const FACEBOOK_HANDLER = defineChannelHandler({
  id: 'facebook',
  name: 'Facebook',
  summary: 'Facebook Pages posting channel.',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsMultiAccount: true,
  },
  docs: ['https://developers.facebook.com/docs/pages-api/posts'],
  popularMethods: ['/{page-id}', '/{page-id}/feed'],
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
    entities: ['page', 'post'],
  },
  testConnection: async ({ channel, settings }) => testFacebookConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendFacebookMessage({ ...(payload || {}), settings, channel }),
  resolveFormulaInvocation: async (input) => resolveFacebookFormulaInvocation(input),
  getConnectUrl: async (input) =>
    beginFacebookOAuthConnect({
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
        new RegExp(`^${FACEBOOK_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
          url,
        ) &&
        method === 'GET'
      ) {
        const result = await consumeFacebookOAuthCallback(req);
        res.statusCode = result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 200 : 400;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          renderOauthResultPage('Facebook', result.status, result.message, result.redirectPath),
        );
        return;
      }
      next();
    };
  },
});

export default FACEBOOK_HANDLER;
