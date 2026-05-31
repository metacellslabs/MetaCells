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

const TIKTOK_CONNECTOR_ID = 'tiktok';
const TIKTOK_API_BASE_URL = 'https://open.tiktokapis.com';
const TIKTOK_AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const TIKTOK_TOKEN_URL = 'https://open.tiktokapis.com/v2/oauth/token/';
const TIKTOK_OAUTH_CALLBACK_PATH = '/channels/tiktok/oauth/callback';
const TIKTOK_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;
const TIKTOK_DEFAULT_SCOPES = 'user.info.basic video.publish video.upload';

export const TikTokFormulaState = defineModel('tiktok_formula_state');

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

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

function logTikTok(event, payload) {
  logChannelServerMessage('channels.tiktok', event, payload);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function normalizeTikTokScopes(value) {
  return normalizeScopeList(value || TIKTOK_DEFAULT_SCOPES);
}

function normalizeTikTokSettings(settings) {
  const source = asPlainObject(settings);
  return {
    accessToken: normalizeText(source.accessToken),
    refreshToken: normalizeText(source.refreshToken),
    openId: normalizeText(source.openId),
    oauthScopes: normalizeTikTokScopes(source.oauthScopes),
    privacyLevel: normalizeText(source.privacyLevel || 'PUBLIC_TO_EVERYONE'),
    apiBaseUrl: normalizeText(source.apiBaseUrl || TIKTOK_API_BASE_URL).replace(/\/+$/, ''),
    publicBaseUrl: normalizeText(source.publicBaseUrl),
  };
}

function resolveTikTokOauthClientSettings(settings) {
  const normalized = normalizeTikTokSettings(settings);
  const appAuth = getAppAuthConfig();
  return {
    ...normalized,
    oauthClientId: normalizeText(appAuth.tiktokClientKey || appAuth.tiktokClientId),
    oauthClientSecret: normalizeText(appAuth.tiktokClientSecret),
  };
}

function validateTikTokSettings(settings) {
  const normalized = resolveTikTokOauthClientSettings(settings);
  if (!normalized.accessToken) {
    throw new Error('TikTok access token is required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('TikTok API base URL is required');
  }
  return normalized;
}

function validateTikTokOauthSettings(settings) {
  const normalized = resolveTikTokOauthClientSettings(settings);
  if (!normalized.oauthClientId || !normalized.oauthClientSecret) {
    throw new Error('TikTok OAuth credentials are not configured in the main app environment');
  }
  if (!normalized.oauthScopes.length) {
    throw new Error('TikTok OAuth scopes are required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('TikTok API base URL is required');
  }
  return normalized;
}

async function buildTikTokRuntimeSettings(settings, channel = null) {
  const normalized = normalizeTikTokSettings(settings);
  const oauthContext = await resolveStoredBearerTokenSettings({
    provider: TIKTOK_CONNECTOR_ID,
    resourceId: TIKTOK_CONNECTOR_ID,
    accessTokenKey: 'accessToken',
    channel,
    settings,
    grantedScopes: normalized.oauthScopes,
    requiredScopes: normalized.oauthScopes,
    clientKey: normalizeText(getAppAuthConfig().tiktokClientKey || getAppAuthConfig().tiktokClientId),
    clearSettingKeys: ['accessToken'],
    buildAccountInput({ channel: currentChannel, settings: currentSettings }) {
      return {
        providerAccountId:
          normalizeText(currentSettings && currentSettings.openId) ||
          normalizeText(currentChannel && (currentChannel.externalAccountId || currentChannel.id)),
        displayName:
          normalizeText(currentChannel && (currentChannel.accountLabel || currentChannel.label)) ||
          normalizeText(currentSettings && currentSettings.openId) ||
          TIKTOK_CONNECTOR_ID,
      };
    },
    buildMetadata({ channel: currentChannel, settings: currentSettings }) {
      return {
        connectorId: TIKTOK_CONNECTOR_ID,
        channelId: normalizeText(currentChannel && currentChannel.id),
        openId: normalizeText(currentSettings && currentSettings.openId),
      };
    },
  });
  return validateTikTokSettings(oauthContext.settings);
}

function buildTikTokErrorMessage(payload, fallback) {
  const source = asPlainObject(payload);
  const error = asPlainObject(source.error);
  return normalizeText(
    source.error_description ||
      source.error ||
      error.message ||
      error.code ||
      fallback,
  );
}

async function callTikTokApi(validated, path, options = {}) {
  const url = `${validated.apiBaseUrl}${path}`;
  const response = await fetch(url, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${validated.accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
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
  const error = asPlainObject(payload && payload.error);
  if (!response.ok || (normalizeText(error.code) && normalizeText(error.code) !== 'ok')) {
    throw new Error(
      buildTikTokErrorMessage(
        payload,
        text || response.statusText || 'TikTok API request failed',
      ),
    );
  }
  return payload || {};
}

async function fetchTikTokOAuthJson(url, options = {}, fallbackMessage) {
  const response = await fetch(url, options);
  const text = normalizeText(await response.text());
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (_error) {
    payload = null;
  }
  if (!response.ok || normalizeText(payload && payload.error)) {
    throw new Error(
      buildTikTokErrorMessage(payload, text || response.statusText || fallbackMessage),
    );
  }
  return payload || {};
}

async function exchangeTikTokCodeForToken(settings, code, redirectUri) {
  return fetchTikTokOAuthJson(
    TIKTOK_TOKEN_URL,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Cache-Control': 'no-cache',
      },
      body: new URLSearchParams({
        client_key: settings.oauthClientId,
        client_secret: settings.oauthClientSecret,
        code: normalizeText(code),
        grant_type: 'authorization_code',
        redirect_uri: normalizeText(redirectUri),
      }).toString(),
    },
    'TikTok OAuth token exchange failed',
  );
}

function buildTikTokFormulaStateId(payload) {
  return [
    TIKTOK_CONNECTOR_ID,
    normalizeText(payload.sheetDocumentId) || 'no-doc',
    normalizeText(payload.activeSheetId) || 'no-sheet',
    normalizeText(payload.rootCellId).toUpperCase() || 'no-cell',
    normalizeText(payload.kind).toLowerCase() || 'post',
  ].join(':');
}

function buildTikTokPostRequestSignature(payload) {
  return sha256(
    JSON.stringify({
      channelId: normalizeText(payload.channelId),
      caption: normalizeText(payload.caption),
      mediaRef: normalizeText(payload.mediaRef),
      mediaUrl: normalizeText(payload.mediaUrl),
      privacyLevel: normalizeText(payload.privacyLevel),
      disableComment: payload.disableComment === true,
      disableDuet: payload.disableDuet === true,
      disableStitch: payload.disableStitch === true,
      isAigc: payload.isAigc === true,
    }),
  );
}

async function resolveTikTokChannelContext(channelLabel, contextOrOptions = null) {
  const channel = await findConfiguredChannelByConnectorId(TIKTOK_CONNECTOR_ID, {
    preferredLabel: channelLabel || TIKTOK_CONNECTOR_ID,
    contextOrOptions,
    includeDisabled: false,
  });
  if (!channel) {
    throw new Error('TikTok channel is not configured');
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
  if (!sheetDocument) throw new Error('Workbook not found for TikTok formula');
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

function parseTikTokFormulaReference(rawReference) {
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

function resolveTikTokFormulaReferenceTarget(storageService, activeSheetId, rawReference) {
  const reference = parseTikTokFormulaReference(rawReference);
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

function normalizeTikTokMediaKind(value) {
  const text = normalizeText(value).toLowerCase();
  if (!text) return '';
  if (text.startsWith('video/') || /\.(?:mp4|mov|m4v|webm)(?:$|[?#])/i.test(text)) {
    return 'video';
  }
  return '';
}

function normalizeTikTokAttachmentMedia(attachment, publicBaseUrl = '') {
  const normalized = normalizeChannelAttachment(attachment, { publicBaseUrl });
  if (!normalized) return null;
  const url = firstNonEmpty(normalized.url, normalized.downloadUrl, normalized.previewUrl);
  const kind =
    normalizeTikTokMediaKind(normalized.type) ||
    normalizeTikTokMediaKind(normalized.mimeType) ||
    normalizeTikTokMediaKind(normalized.contentType) ||
    normalizeTikTokMediaKind(url);
  return {
    kind,
    url,
    binaryArtifactId: normalizeText(normalized.binaryArtifactId),
    title: firstNonEmpty(normalized.name, normalized.fileName),
    contentType: firstNonEmpty(normalized.type, normalized.mimeType, normalized.contentType),
  };
}

async function resolveTikTokFormulaMediaInput(input, settings = {}) {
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
    const media = normalizeTikTokAttachmentMedia(directAttachment, publicBaseUrl);
    if (media && media.url) return media;
  }

  const mediaRef = normalizeText(payload.mediaRef);
  if (!mediaRef) return null;

  const { storageService } = await loadWorkbookStorage(payload.sheetDocumentId);
  const target = resolveTikTokFormulaReferenceTarget(
    storageService,
    payload.activeSheetId,
    mediaRef,
  );
  if (!target) {
    throw new Error('TIKTOK_POST requires a valid @MEDIA attachment reference');
  }
  const attachment = resolveAttachmentFromWorkbookStorage(
    storageService,
    target.sheetId,
    target.cellId,
    { publicBaseUrl },
  );
  const media = normalizeTikTokAttachmentMedia(attachment, publicBaseUrl);
  if (!media || !media.url) {
    throw new Error('TIKTOK_POST attachment must expose a public video URL');
  }
  return {
    ...media,
    mediaCell: `${target.sheetId}:${target.cellId}`,
  };
}

async function queryTikTokCreatorInfo(validated) {
  const payload = await callTikTokApi(validated, '/v2/post/publish/creator_info/query/', {
    method: 'POST',
  });
  return asPlainObject(payload && payload.data);
}

function resolveTikTokPrivacyLevel(settings, creatorInfo) {
  const configured = normalizeText(settings && settings.privacyLevel);
  const options = Array.isArray(creatorInfo && creatorInfo.privacy_level_options)
    ? creatorInfo.privacy_level_options.map((item) => normalizeText(item)).filter(Boolean)
    : [];
  if (configured && (!options.length || options.includes(configured))) return configured;
  if (options.includes('PUBLIC_TO_EVERYONE')) return 'PUBLIC_TO_EVERYONE';
  if (options.includes('SELF_ONLY')) return 'SELF_ONLY';
  return options[0] || configured || 'SELF_ONLY';
}

export async function testTikTokConnection(settings, channel = null) {
  const validated = await buildTikTokRuntimeSettings(settings, channel);
  try {
    const creatorInfo = await queryTikTokCreatorInfo(validated);
    const username = normalizeText(creatorInfo.creator_username);
    return {
      ok: true,
      message: `Connected TikTok account ${username || validated.openId || '(unknown account)'}`,
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Failed to connect to TikTok channel';
    logTikTok('test.failed', { message });
    throw new Error(message);
  }
}

export async function sendTikTokMessage(payload) {
  const source = asPlainObject(payload);
  const settings = asPlainObject(source.settings);
  const validated = await buildTikTokRuntimeSettings(settings, source.channel || null);
  const caption = normalizeText(source.caption || source.body);
  const media =
    source.media && typeof source.media === 'object'
      ? source.media
      : normalizeTikTokAttachmentMedia(source.mediaAttachment, validated.publicBaseUrl);
  if (!media || !media.url) {
    throw new Error('TikTok post requires a public video URL');
  }
  if (media.kind !== 'video') {
    throw new Error('TikTok post requires a video attachment');
  }

  const creatorInfo = await queryTikTokCreatorInfo(validated);
  const privacyLevel = resolveTikTokPrivacyLevel(validated, creatorInfo);
  const disableComment =
    source.disableComment === true || Boolean(creatorInfo.comment_disabled);
  const disableDuet = source.disableDuet === true || Boolean(creatorInfo.duet_disabled);
  const disableStitch =
    source.disableStitch === true || Boolean(creatorInfo.stitch_disabled);

  const postInfo = {
    title: caption,
    privacy_level: privacyLevel,
    disable_duet: disableDuet,
    disable_comment: disableComment,
    disable_stitch: disableStitch,
    brand_content_toggle: source.brandContent === true,
    brand_organic_toggle: source.brandOrganic === true,
    is_aigc: source.isAigc === true,
  };
  if (Number.isFinite(Number(source.videoCoverTimestampMs))) {
    postInfo.video_cover_timestamp_ms = Number(source.videoCoverTimestampMs);
  }

  const response = await callTikTokApi(validated, '/v2/post/publish/video/init/', {
    method: 'POST',
    body: {
      post_info: postInfo,
      source_info: {
        source: 'PULL_FROM_URL',
        video_url: media.url,
      },
    },
  });
  const data = asPlainObject(response && response.data);
  const publishId = normalizeText(data.publish_id);
  if (!publishId) {
    throw new Error('TikTok publish did not return a publish_id');
  }
  return {
    ok: true,
    publishId,
    privacyLevel,
    mediaUrl: media.url,
  };
}

async function resolveTikTokFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind).toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || TIKTOK_CONNECTOR_ID);
  const stateId = buildTikTokFormulaStateId(input);

  if (!kind) {
    return buildFailedFormulaResult({
      error: 'TikTok formula invocation is missing kind',
    });
  }

  try {
    if (kind !== 'post') {
      throw new Error(`Unsupported TikTok formula invocation kind: ${kind}`);
    }
    const settingsContext = await getChannelSettingsContextFromSource(input);
    const { channel, settings } = await resolveTikTokChannelContext(
      channelLabel,
      settingsContext,
    );
    const mediaInput = await resolveTikTokFormulaMediaInput(input, settings);
    if (!mediaInput || mediaInput.kind !== 'video') {
      throw new Error('TIKTOK_POST requires a video attachment');
    }
    const caption = normalizeText(input.caption || input.body);
    const requestSignature = buildTikTokPostRequestSignature({
      channelId: normalizeText(channel && channel.id),
      caption,
      mediaRef: input.mediaRef,
      mediaUrl: mediaInput && mediaInput.url,
      privacyLevel: settings && settings.privacyLevel,
      disableComment: input.disableComment === true,
      disableDuet: input.disableDuet === true,
      disableStitch: input.disableStitch === true,
      isAigc: input.isAigc === true,
    });
    const previous = await TikTokFormulaState.findOneAsync(stateId);
    const previousRecord = asPlainObject(previous && previous.record);
    const previousSignature = normalizeText(previous && previous.requestSignature);
    const previousPublishId = normalizeText(previousRecord.publishId || previous && previous.publishId);
    if (previousSignature && previousSignature === requestSignature && previousPublishId) {
      logTikTok('formula.post.reused', {
        stateId,
        channelId: normalizeText(channel && channel.id),
        publishId: previousPublishId,
      });
      return buildResolvedFormulaResult({
        computedValue: previousPublishId,
        displayValue: previousPublishId,
        record: {
          ...previousRecord,
          stateId,
          channelId: normalizeText(channel && channel.id),
          channelLabel,
          publishId: previousPublishId,
        },
      });
    }

    const result = await sendTikTokMessage({
      settings,
      channel,
      caption,
      media: mediaInput,
      disableComment: input.disableComment === true,
      disableDuet: input.disableDuet === true,
      disableStitch: input.disableStitch === true,
      isAigc: input.isAigc === true,
    });
    const publishId = normalizeText(result && result.publishId) || 'published';
    const record = {
      stateId,
      channelId: normalizeText(channel && channel.id),
      channelLabel,
      caption,
      mediaRef: normalizeText(input.mediaRef),
      mediaCell: normalizeText(mediaInput && mediaInput.mediaCell),
      mediaUrl: normalizeText(mediaInput && mediaInput.url),
      mediaKind: normalizeText(mediaInput && mediaInput.kind),
      publishId,
      privacyLevel: normalizeText(result && result.privacyLevel),
      publishedAt: new Date().toISOString(),
    };
    await TikTokFormulaState.upsertAsync({ _id: stateId }, {
      $set: {
        _id: stateId,
        kind,
        connectorId: TIKTOK_CONNECTOR_ID,
        sheetDocumentId: normalizeText(input.sheetDocumentId),
        activeSheetId: normalizeText(input.activeSheetId),
        rootCellId: normalizeText(input.rootCellId).toUpperCase(),
        requestSignature,
        publishId,
        record,
      },
    });
    logTikTok('formula.post.published', {
      stateId,
      channelId: normalizeText(channel && channel.id),
      publishId,
    });
    return buildResolvedFormulaResult({
      computedValue: publishId,
      displayValue: publishId,
      record,
    });
  } catch (error) {
    const message = formatNestedError(error) || 'TikTok formula invocation failed';
    logTikTok('formula.failed', { stateId, kind, channelLabel, message });
    await TikTokFormulaState.upsertAsync({ _id: stateId }, {
      $set: {
        _id: stateId,
        kind,
        connectorId: TIKTOK_CONNECTOR_ID,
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
      record: { stateId, channelLabel, error: message },
    });
  }
}

async function updateTikTokChannelAfterOauth({
  session,
  validated,
  tokenPayload,
  grantedScopes,
}) {
  const openId = normalizeText(tokenPayload && tokenPayload.open_id);
  const accountLabel = openId || session.label || TIKTOK_CONNECTOR_ID;
  const accessToken = normalizeText(tokenPayload && tokenPayload.access_token);
  const refreshToken = normalizeText(tokenPayload && tokenPayload.refresh_token);
  const expiresInSeconds = Math.max(0, Number(tokenPayload && tokenPayload.expires_in) || 0);
  const expiresAt =
    expiresInSeconds > 0
      ? new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      : '';
  const account = await upsertOauthAccount({
    provider: TIKTOK_CONNECTOR_ID,
    providerAccountId: openId || session.channelId,
    displayName: accountLabel,
    metadata: {
      connectorId: TIKTOK_CONNECTOR_ID,
      channelId: session.channelId,
      openId,
    },
    status: CHANNEL_STATUSES.ACTIVE,
  });
  const grant = await upsertOauthGrant({
    provider: TIKTOK_CONNECTOR_ID,
    accountId: String(account && account._id ? account._id : ''),
    clientKey: validated.oauthClientId,
    resourceType: 'channel-connector',
    resourceId: TIKTOK_CONNECTOR_ID,
    grantedScopes,
    requiredScopes: normalizeTikTokScopes(validated.oauthScopes),
    accessToken,
    expiresAt,
    tokenType: 'Bearer',
    metadata: {
      connectorId: TIKTOK_CONNECTOR_ID,
      channelId: session.channelId,
      openId,
      refreshToken,
    },
    status: CHANNEL_STATUSES.ACTIVE,
    lastUsedAt: new Date(),
  });
  const message = `Connected TikTok account ${accountLabel}`;
  await updateChannelOauthMetadata(
    session.channelId,
    {
      accessToken: '',
      refreshToken,
      openId,
      oauthScopes: grantedScopes.join(' '),
      apiBaseUrl: validated.apiBaseUrl,
      privacyLevel: validated.privacyLevel,
    },
    {
      oauthProvider: TIKTOK_CONNECTOR_ID,
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
      accountKey: openId,
      accountLabel,
      externalAccountId: openId,
      lastTestAt: new Date(),
      lastTestMessage: message,
      watchError: '',
    },
  );
  await markOauthChannelConnected(session.channelId, {
    accountKey: openId,
    accountLabel,
    externalAccountId: openId,
    grantedScopes,
    requiredScopes: normalizeTikTokScopes(validated.oauthScopes),
    lastTestAt: new Date(),
    lastTestMessage: message,
    watchError: '',
  });
  return message;
}

async function beginTikTokOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  const draft = await beginChannelOauthConnect({
    connectorId: TIKTOK_CONNECTOR_ID,
    providerKey: TIKTOK_CONNECTOR_ID,
    channelId,
    label,
    enabled,
    settings,
    clientType,
    returnTo,
    ttlMs: TIKTOK_OAUTH_SESSION_TTL_MS,
    validateSettings: validateTikTokOauthSettings,
  });
  const validated = validateTikTokOauthSettings(draft.settings);
  const redirectUri = buildOauthCallbackUrl(TIKTOK_OAUTH_CALLBACK_PATH, req);
  const authUrl = new URL(TIKTOK_AUTHORIZE_URL);
  authUrl.searchParams.set('client_key', validated.oauthClientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', draft.state);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', validated.oauthScopes.join(','));
  return {
    ok: true,
    authUrl: authUrl.toString(),
    url: authUrl.toString(),
  };
}

async function consumeTikTokOAuthCallback(req) {
  const query = req && req.query && typeof req.query === 'object' ? req.query : {};
  const state = normalizeText(query.state);
  const code = normalizeText(query.code);
  const oauthError = normalizeText(query.error);
  const oauthErrorDescription = normalizeText(query.error_description);
  const session = state ? await consumeChannelOauthSession(state) : null;

  if (!session) {
    const message = 'TikTok authorization session is missing or expired.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: buildProviderOauthStatusRedirect(TIKTOK_CONNECTOR_ID, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, '', message),
    };
  }
  if (oauthError) {
    const message = firstNonEmpty(oauthErrorDescription, oauthError, 'TikTok authorization failed');
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect(TIKTOK_CONNECTOR_ID, session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }
  if (!code) {
    const message = 'TikTok authorization code is missing.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect(TIKTOK_CONNECTOR_ID, session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  try {
    const validated = validateTikTokOauthSettings(session.settings);
    const redirectUri = buildOauthCallbackUrl(TIKTOK_OAUTH_CALLBACK_PATH, req);
    const tokenPayload = await exchangeTikTokCodeForToken(validated, code, redirectUri);
    const accessToken = normalizeText(tokenPayload && tokenPayload.access_token);
    if (!accessToken) {
      throw new Error('TikTok OAuth token exchange did not return an access token');
    }
    const grantedScopes = normalizeScopeList(
      normalizeText(tokenPayload && tokenPayload.scope) || validated.oauthScopes,
    );
    const message = await updateTikTokChannelAfterOauth({
      session,
      validated,
      tokenPayload,
      grantedScopes,
    });
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
      message,
      redirectPath: resolveProviderOauthResultRedirect(TIKTOK_CONNECTOR_ID, session, PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS, message),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'TikTok OAuth connect failed';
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
      redirectPath: resolveProviderOauthResultRedirect(TIKTOK_CONNECTOR_ID, session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }
}

const TIKTOK_HANDLER = defineChannelHandler({
  id: TIKTOK_CONNECTOR_ID,
  name: 'TikTok',
  summary: 'TikTok video publishing channel.',
  providerFeatures: {
    supportsOAuth: true,
    supportsInteractiveOAuth: true,
    supportsPublishing: true,
    supportsMultiAccount: true,
  },
  docs: [
    'https://developers.tiktok.com/doc/content-posting-api-reference-direct-post',
    'https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info',
  ],
  popularMethods: [
    '/v2/post/publish/creator_info/query/',
    '/v2/post/publish/video/init/',
  ],
  capabilities: {
    test: true,
    send: true,
    receive: false,
    poll: false,
    normalizeEvent: false,
    search: false,
    attachments: true,
    oauth: true,
    actions: ['test', 'post'],
    entities: ['account', 'video', 'post'],
  },
  testConnection: async ({ channel, settings }) => testTikTokConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendTikTokMessage({ ...(payload || {}), settings, channel }),
  resolveFormulaInvocation: async (input) => resolveTikTokFormulaInvocation(input),
  getConnectUrl: async (input) =>
    beginTikTokOAuthConnect({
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
        new RegExp(`^${TIKTOK_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(url) &&
        method === 'GET'
      ) {
        const result = await consumeTikTokOAuthCallback(req);
        res.statusCode = result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 200 : 400;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(
          renderOauthResultPage('TikTok', result.status, result.message, result.redirectPath),
        );
        return;
      }
      next();
    };
  },
});

export default TIKTOK_HANDLER;
