import crypto from 'node:crypto';
import net from 'node:net';

import { defineModel } from '../../../../../lib/orm.js';
import { defineChannelHandler } from '../handler-definition.js';
import { logChannelServerMessage } from '../logging.js';
import { Sheets } from '../../../sheets/index.js';
import { StorageService } from '../../../../engine/storage-service.js';
import { WorkbookStorageAdapter } from '../../../../engine/server-workbook-storage-adapter.js';
import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../../../sheets/runtime-workbook-merge.js';
import {
  normalizeChannelAttachment,
  resolveAttachmentFromWorkbookStorage,
} from '../../attachment-cell.js';
import { getArtifactBinary } from '../../../artifacts/index.js';
import {
  findConfiguredChannelByConnectorId,
  getChannelSettingsContextFromSource,
} from '../../configured-channels.js';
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
import {
  CHANNEL_STATUSES,
  PROVIDER_OAUTH_RESULT_STATUSES,
} from '../../../../lib/cell-state.js';
import {
  buildFailedFormulaResult,
  buildResolvedFormulaResult,
} from '../../../../lib/runtime-results.js';
import { resolveStoredBearerTokenSettings } from '../oauth-bearer-store.js';

const LINKEDIN_AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';
const LINKEDIN_OAUTH_CALLBACK_PATH = '/channels/linkedin/oauth/callback';
const LINKEDIN_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;
const LINKEDIN_MEDIA_FETCH_TIMEOUT_MS = 30 * 1000;
const LINKEDIN_MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const LINKEDIN_CONNECTOR_ID = 'linkedin';
const LINKEDIN_DEFAULT_OAUTH_SCOPES = [
  'openid',
  'profile',
  'email',
  'r_basicprofile',
  'w_member_social',
  'r_organization_social',
  'rw_organization_admin',
  'r_organization_admin',
  'w_organization_social',
  'r_ads',
  'r_ads_reporting',
  'rw_ads',
  'r_1st_connections_size',
].join(' ');
const LINKEDIN_DEFAULT_MARKETING_VERSION =
  process.env.METACELLS_LINKEDIN_VERSION || '202602';

export const LinkedInFormulaState = defineModel('linkedin_formula_state');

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

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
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

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function normalizeLinkedInOauthScopes(value) {
  const required = normalizeScopeList(LINKEDIN_DEFAULT_OAUTH_SCOPES);
  const configured = normalizeScopeList(value);
  return Array.from(new Set([...required, ...configured]));
}

function normalizeLinkedInSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    accessToken: normalizeText(source.accessToken),
    authorUrn: normalizeText(source.authorUrn),
    oauthScopes: normalizeLinkedInOauthScopes(source.oauthScopes),
    apiBaseUrl: normalizeText(source.apiBaseUrl || 'https://api.linkedin.com').replace(
      /\/+$/,
      '',
    ),
    linkedinVersion: normalizeText(source.linkedinVersion || LINKEDIN_DEFAULT_MARKETING_VERSION),
  };
}

function buildLinkedInPostRequestSignature(source) {
  const payload = asPlainObject(source);
  return sha256(
    JSON.stringify({
      channelId: normalizeText(payload.channelId),
      body: normalizeText(payload.body),
      mediaRef: normalizeText(payload.mediaRef),
      imageUrl: normalizeText(payload.imageUrl),
      videoUrl: normalizeText(payload.videoUrl),
      binaryArtifactId: normalizeText(payload.binaryArtifactId),
      authorUrn: normalizeLinkedInAuthorUrn(payload.authorUrn || payload.author, {
        allowEmpty: true,
      }),
    }),
  );
}

function buildLinkedInFormulaStateId(source) {
  const payload = asPlainObject(source);
  return [
    LINKEDIN_CONNECTOR_ID,
    normalizeText(payload.sheetDocumentId) || 'no-doc',
    normalizeText(payload.activeSheetId) || 'no-sheet',
    normalizeText(payload.rootCellId).toUpperCase() || 'no-cell',
    normalizeText(payload.kind).toLowerCase() || 'post',
  ].join(':');
}

async function resolveLinkedInChannelContext(channelLabel, contextOrOptions = null) {
  const channel = await findConfiguredChannelByConnectorId(LINKEDIN_CONNECTOR_ID, {
    preferredLabel: channelLabel || LINKEDIN_CONNECTOR_ID,
    contextOrOptions,
    includeDisabled: false,
  });
  if (!channel) {
    throw new Error('LinkedIn channel is not configured');
  }
  return {
    channel,
    settings: asPlainObject(channel.settings),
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

async function callLinkedInApi(settings, path, options = {}) {
  const { accessToken, apiBaseUrl } = settings;
  const linkedinVersion = normalizeText(
    options.linkedinVersion ||
      (settings && settings.linkedinVersion) ||
      LINKEDIN_DEFAULT_MARKETING_VERSION,
  );
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
      ...(String(path || '').startsWith('/rest/') && linkedinVersion
        ? { 'Linkedin-Version': linkedinVersion }
        : {}),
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

function normalizeLinkedInAuthorUrn(value, options = {}) {
  const text = normalizeText(value);
  if (!text && options && options.allowEmpty) return '';
  if (/^urn:li:(?:person|organization|organizationBrand):[A-Za-z0-9_-]+$/i.test(text)) {
    return text;
  }
  if (/^\d+$/.test(text)) {
    return `urn:li:organization:${text}`;
  }
  throw new Error(
    'LinkedIn author must be a person or organization URN, such as urn:li:organization:12345',
  );
}

function normalizeLinkedInMediaKind(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (normalized === 'video' || normalized.startsWith('video/')) return 'video';
  if (normalized === 'image' || normalized.startsWith('image/')) return 'image';
  return '';
}

async function loadWorkbookStorage(sheetDocumentId) {
  const normalizedId = normalizeText(sheetDocumentId);
  if (!normalizedId) throw new Error('Sheet document id is required');
  const sheetDocument = await Sheets.findOneAsync(
    { _id: normalizedId },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!sheetDocument) throw new Error('Workbook not found for LinkedIn formula');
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

function parseLinkedInFormulaReference(rawReference) {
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

function resolveLinkedInFormulaReferenceTarget(storageService, activeSheetId, rawReference) {
  const reference = parseLinkedInFormulaReference(rawReference);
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

function normalizeLinkedInAttachmentMedia(attachment) {
  const normalized = normalizeChannelAttachment(attachment);
  if (!normalized) return null;
  const url = firstNonEmpty(normalized.url, normalized.downloadUrl, normalized.previewUrl);
  return {
    kind:
      normalizeLinkedInMediaKind(normalized.type) ||
      normalizeLinkedInMediaKind(normalized.mimeType) ||
      normalizeLinkedInMediaKind(normalized.contentType) ||
      'image',
    url,
    binaryArtifactId: normalizeText(normalized.binaryArtifactId),
    title: firstNonEmpty(normalized.name, normalized.fileName),
    description: normalizeText(normalized.description),
    contentType: firstNonEmpty(normalized.type, normalized.mimeType, normalized.contentType),
  };
}

async function resolveLinkedInFormulaMediaInput(input) {
  const payload = asPlainObject(input);
  const directMedia = resolveLinkedInMediaInput(payload);
  if (directMedia) return directMedia;

  const mediaRef = normalizeText(payload.mediaRef);
  if (!mediaRef) return null;

  const { storageService } = await loadWorkbookStorage(payload.sheetDocumentId);
  const target = resolveLinkedInFormulaReferenceTarget(
    storageService,
    payload.activeSheetId,
    mediaRef,
  );
  if (!target) {
    throw new Error('LINKEDIN_POST requires a valid @MEDIA attachment reference');
  }
  const attachment = resolveAttachmentFromWorkbookStorage(
    storageService,
    target.sheetId,
    target.cellId,
  );
  const media = normalizeLinkedInAttachmentMedia(attachment);
  if (!media || (!media.url && !media.binaryArtifactId)) {
    throw new Error('LINKEDIN_POST attachment must expose media content');
  }
  return {
    ...media,
    mediaCell: `${target.sheetId}:${target.cellId}`,
  };
}

function resolveLinkedInMediaInput(source) {
  const payload = asPlainObject(source);
  const directVideoUrl = firstNonEmpty(payload.videoUrl);
  if (directVideoUrl) {
    return {
      kind: 'video',
      url: directVideoUrl,
      title: firstNonEmpty(payload.mediaTitle, payload.title),
      description: firstNonEmpty(payload.mediaDescription, payload.description),
    };
  }
  const directImageUrl = firstNonEmpty(payload.imageUrl);
  if (directImageUrl) {
    return {
      kind: 'image',
      url: directImageUrl,
      title: firstNonEmpty(payload.mediaTitle, payload.title),
      description: firstNonEmpty(payload.mediaDescription, payload.description),
    };
  }

  const directAttachment = normalizeLinkedInAttachmentMedia(payload.mediaAttachment);
  if (directAttachment) return directAttachment;

  const attachments = Array.isArray(payload.attachments)
    ? payload.attachments.filter((item) => item && typeof item === 'object')
    : [];
  if (!attachments.length) return null;
  const attachmentMedia = normalizeLinkedInAttachmentMedia(attachments[0]);
  if (!attachmentMedia) return null;
  return {
    ...attachmentMedia,
    title: firstNonEmpty(payload.mediaTitle, payload.title, attachmentMedia.title),
    description: firstNonEmpty(
      payload.mediaDescription,
      payload.description,
      attachmentMedia.description,
    ),
  };
}

function validateFetchableLinkedInMediaUrl(value) {
  const text = normalizeText(value);
  if (!text) throw new Error('LinkedIn media URL is required');
  let url = null;
  try {
    url = new URL(text);
  } catch (_error) {
    throw new Error('LinkedIn media URL must be a valid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('LinkedIn media URL must use http or https');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('LinkedIn media URL host is not allowed');
  }
  const ipKind = net.isIP(hostname);
  if (ipKind === 4) {
    const parts = hostname.split('.').map((part) => Number(part));
    if (
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      parts[0] === 0
    ) {
      throw new Error('LinkedIn media URL host is not allowed');
    }
  } else if (ipKind === 6) {
    if (
      hostname === '::1' ||
      hostname.startsWith('fc') ||
      hostname.startsWith('fd') ||
      hostname.startsWith('fe80:')
    ) {
      throw new Error('LinkedIn media URL host is not allowed');
    }
  }
  return url.toString();
}

async function fetchLinkedInMediaBinary(media) {
  const binaryArtifactId = normalizeText(media && media.binaryArtifactId);
  if (binaryArtifactId) {
    const artifact = await getArtifactBinary(binaryArtifactId);
    if (!artifact || !Buffer.isBuffer(artifact.buffer)) {
      throw new Error('LinkedIn media artifact is not available');
    }
    if (artifact.buffer.byteLength > LINKEDIN_MAX_MEDIA_BYTES) {
      throw new Error('LinkedIn media file is too large');
    }
    return {
      buffer: artifact.buffer,
      contentType:
        normalizeText(media && media.contentType) ||
        normalizeText(artifact.mimeType) ||
        (media && media.kind === 'video' ? 'video/mp4' : 'image/jpeg'),
    };
  }
  const url = validateFetchableLinkedInMediaUrl(media && media.url);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LINKEDIN_MEDIA_FETCH_TIMEOUT_MS);
  let response = null;
  try {
    response = await fetch(url, { method: 'GET', signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
  if (!response || !response.ok) {
    throw new Error('Failed to download LinkedIn media URL');
  }
  if (response.url) {
    validateFetchableLinkedInMediaUrl(response.url);
  }
  const contentLength = Number(response.headers && response.headers.get('content-length')) || 0;
  if (contentLength > LINKEDIN_MAX_MEDIA_BYTES) {
    throw new Error('LinkedIn media file is too large');
  }
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > LINKEDIN_MAX_MEDIA_BYTES) {
    throw new Error('LinkedIn media file is too large');
  }
  const contentType = normalizeText(
    response.headers && response.headers.get('content-type'),
  );
  return {
    buffer: Buffer.from(arrayBuffer),
    contentType:
      contentType ||
      (media && media.kind === 'video' ? 'video/mp4' : 'image/jpeg'),
  };
}

async function registerLinkedInUpload(settings, owner, media) {
  const kind = media && media.kind === 'video' ? 'video' : 'image';
  const payload = await callLinkedInApi(settings, '/v2/assets?action=registerUpload', {
    method: 'POST',
    body: {
      registerUploadRequest: {
        recipes: [`urn:li:digitalmediaRecipe:feedshare-${kind}`],
        owner,
        serviceRelationships: [
          {
            relationshipType: 'OWNER',
            identifier: 'urn:li:userGeneratedContent',
          },
        ],
      },
    },
  });
  const value = asPlainObject(payload && payload.value);
  const asset = normalizeText(value.asset);
  const mechanism = asPlainObject(value.uploadMechanism);
  const uploadRequest = asPlainObject(
    mechanism['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'],
  );
  const uploadUrl = normalizeText(uploadRequest.uploadUrl);
  if (!asset || !uploadUrl) {
    throw new Error('LinkedIn media upload registration did not return an upload URL');
  }
  return { asset, uploadUrl };
}

async function uploadLinkedInMediaBinary(settings, uploadUrl, mediaBinary) {
  const response = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${settings.accessToken}`,
      'Content-Type': mediaBinary.contentType,
    },
    body: mediaBinary.buffer,
  });
  if (!response.ok) {
    const text = normalizeText(await response.text());
    throw new Error(text || response.statusText || 'LinkedIn media upload failed');
  }
}

async function prepareLinkedInShareMedia(settings, owner, media) {
  const normalized = {
    ...media,
    kind: media && media.kind === 'video' ? 'video' : 'image',
  };
  const [upload, binary] = await Promise.all([
    registerLinkedInUpload(settings, owner, normalized),
    fetchLinkedInMediaBinary(normalized),
  ]);
  await uploadLinkedInMediaBinary(settings, upload.uploadUrl, binary);
  return {
    kind: normalized.kind,
    asset: upload.asset,
    title: normalizeText(normalized.title),
    description: normalizeText(normalized.description),
  };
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

function normalizeLinkedInPageNameKey(value) {
  return normalizeText(value).replace(/\s+/g, ' ').toLowerCase();
}

function parseLinkedInPageInput(value) {
  const text = normalizeText(value);
  if (!text) return null;
  if (/^urn:li:(?:organization|organizationBrand):\d+$/i.test(text)) {
    return { author: text, label: text };
  }
  if (/^\d+$/.test(text)) {
    return { author: `urn:li:organization:${text}`, label: text };
  }
  try {
    const parsed = JSON.parse(text);
    const source = Array.isArray(parsed) ? parsed[0] : parsed;
    if (source && typeof source === 'object') {
      const author = firstNonEmpty(
        source.author,
        source.urn,
        source.organizationUrn,
        source.organization,
        source.organizationTarget,
      );
      if (author) {
        return {
          author,
          label: firstNonEmpty(source.name, source.localizedName, source.label, author),
        };
      }
      const id = firstNonEmpty(source.id, source.organizationId);
      if (id && /^\d+$/.test(id)) {
        return {
          author: `urn:li:organization:${id}`,
          label: firstNonEmpty(source.name, source.localizedName, id),
        };
      }
    }
  } catch (_error) {}
  return null;
}

async function resolveLinkedInPostAuthor(settings, channel = null, authorInput = '') {
  const text = normalizeText(authorInput);
  if (/^urn:li:(?:person|organization|organizationBrand):[A-Za-z0-9_-]+$/i.test(text)) {
    return normalizeLinkedInAuthorUrn(text);
  }
  const page = parseLinkedInPageInput(authorInput);
  if (page && page.author) {
    return normalizeLinkedInAuthorUrn(page.author);
  }
  if (text) {
    const targetKey = normalizeLinkedInPageNameKey(text);
    const pages = await listLinkedInPages(settings, channel);
    const match = pages.find((item) => {
      const candidates = [
        item.name,
        item.label,
        item.localizedName,
        item.vanityName,
        item.author,
        item.organizationUrn,
        item.urn,
      ];
      return candidates.some(
        (candidate) => normalizeLinkedInPageNameKey(candidate) === targetKey,
      );
    });
    if (match && match.author) {
      return normalizeLinkedInAuthorUrn(match.author);
    }
    throw new Error(
      `LinkedIn page "${text}" was not found. Use one of the names returned by LINKEDIN_PAGES().`,
    );
  }
  return resolveLinkedInAuthor(settings, channel);
}

function normalizeLinkedInOrganizationName(value) {
  const source = asPlainObject(value);
  const localizedName = normalizeText(source.localizedName);
  if (localizedName) return localizedName;
  const name = source.name;
  if (typeof name === 'string') return normalizeText(name);
  const localized = asPlainObject(name && name.localized);
  const preferred = asPlainObject(name && name.preferredLocale);
  const preferredKey = [preferred.language, preferred.country]
    .map((item) => normalizeText(item))
    .filter(Boolean)
    .join('_');
  return (
    normalizeText(localized[preferredKey]) ||
    normalizeText(Object.values(localized).find((item) => normalizeText(item))) ||
    normalizeText(source.vanityName)
  );
}

function normalizeLinkedInPageAcl(item) {
  const source = asPlainObject(item);
  const organization = firstNonEmpty(source.organization, source.organizationTarget);
  if (!organization) return null;
  const role = normalizeText(source.role);
  const organizationDetails = asPlainObject(source['organization~']);
  const name = normalizeLinkedInOrganizationName(organizationDetails);
  const vanityName = normalizeText(organizationDetails.vanityName);
  const idMatch = /:(\d+)$/.exec(organization);
  return {
    id: idMatch ? idMatch[1] : organization,
    urn: organization,
    author: organization,
    organizationUrn: organization,
    name: name || organization,
    vanityName,
    role,
    state: normalizeText(source.state),
  };
}

function assertLinkedInOrganizationPageScopes(channel) {
  const grantedScopes = normalizeScopeList(channel && channel.grantedScopes);
  if (!grantedScopes.length) return;
  const granted = new Set(grantedScopes);
  const missingScopes = ['r_organization_social', 'rw_organization_admin'].filter(
    (scope) => !granted.has(scope),
  );
  if (!missingScopes.length) return;
  throw new Error(
    `LinkedIn organization pages are not enabled for this LinkedIn app. Ask LinkedIn to approve organization page access, then add these OAuth scopes and reconnect: ${missingScopes.join(', ')}`,
  );
}

function assertLinkedInOrganizationPublishScopes(channel, author) {
  if (!/^urn:li:(?:organization|organizationBrand):/i.test(normalizeText(author))) return;
  const grantedScopes = normalizeScopeList(channel && channel.grantedScopes);
  if (!grantedScopes.length) return;
  const granted = new Set(grantedScopes);
  if (granted.has('w_organization_social')) return;
  throw new Error(
    'LinkedIn organization page publishing requires Community Management API access and reconnecting LinkedIn with w_organization_social.',
  );
}

export async function listLinkedInPages(settings, channel = null) {
  assertLinkedInOrganizationPageScopes(channel);
  const validated = await buildLinkedInRuntimeSettings(settings, channel);
  const allowedRoles = new Set([
    'ADMINISTRATOR',
    'DIRECT_SPONSORED_CONTENT_POSTER',
    'RECRUITING_POSTER',
  ]);
  const payload = await callLinkedInApi(
    validated,
    '/v2/organizationAcls?q=roleAssignee&state=APPROVED&projection=(elements*(*,organization~(localizedName,vanityName,name)))',
  );
  const elements = Array.isArray(payload && payload.elements) ? payload.elements : [];
  return elements
    .map((item) => normalizeLinkedInPageAcl(item))
    .filter((item) => item && (!item.role || allowedRoles.has(item.role)));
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
  const avatarUrl = normalizePublicImageUrl(profile && profile.picture);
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
      avatarUrl,
    },
    status: CHANNEL_STATUSES.ACTIVE,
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
      avatarUrl,
    },
    status: CHANNEL_STATUSES.ACTIVE,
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
      accountAvatarUrl: avatarUrl,
      profilePictureUrl: avatarUrl,
      externalAccountId: authorUrn,
      lastTestAt: new Date(),
      lastTestMessage: message,
      watchError: '',
    },
  );
  await markOauthChannelConnected(session.channelId, {
    accountKey: authorUrn,
    accountLabel: name,
    accountAvatarUrl: avatarUrl,
    profilePictureUrl: avatarUrl,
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
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: buildProviderOauthStatusRedirect('linkedin', PROVIDER_OAUTH_RESULT_STATUSES.ERROR, '', message),
    };
  }

  if (oauthError) {
    const message = firstNonEmpty(
      oauthErrorDescription,
      oauthError,
      'LinkedIn authorization failed',
    );
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
        message,
      ),
    };
  }

  if (!code) {
    const message = 'LinkedIn authorization code is missing.';
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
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
      status: PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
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
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveProviderOauthResultRedirect(
        'linkedin',
        session,
        PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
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
  const mediaInput = resolveLinkedInMediaInput(source);

  if (!body) {
    throw new Error('LinkedIn send requires a message body');
  }

  const author = await resolveLinkedInPostAuthor(
    settings,
    source.channel || null,
    source.authorUrn || source.author || source.page || source.organization,
  );
  assertLinkedInOrganizationPublishScopes(source.channel || null, author);
  const media = mediaInput
    ? await prepareLinkedInShareMedia(validated, author, mediaInput)
    : null;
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
          shareMediaCategory: media
            ? media.kind === 'video'
              ? 'VIDEO'
              : 'IMAGE'
            : 'NONE',
          ...(media
            ? {
                media: [
                  {
                    status: 'READY',
                    media: media.asset,
                    title: media.title ? { text: media.title } : undefined,
                    description: media.description
                      ? { text: media.description }
                      : undefined,
                  },
                ],
              }
            : {}),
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
    mediaAsset: media ? media.asset : '',
  };
}

async function resolveLinkedInFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind).toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || LINKEDIN_CONNECTOR_ID);
  const stateId = buildLinkedInFormulaStateId(input);

  if (!kind) {
    return buildFailedFormulaResult({
      error: 'LinkedIn formula invocation is missing kind',
    });
  }

  try {
    if (kind !== 'post' && kind !== 'pages') {
      throw new Error(`Unsupported LinkedIn formula invocation kind: ${kind}`);
    }

    const settingsContext = await getChannelSettingsContextFromSource(input);
    const { channel, settings } = await resolveLinkedInChannelContext(
      channelLabel,
      settingsContext,
    );

    if (kind === 'pages') {
      const pages = await listLinkedInPages(settings, channel);
      const spillMatrix = pages.map((page) => [
        normalizeText(page.name || page.author || page.organizationUrn || page.urn),
      ]);
      const displayValue =
        spillMatrix.length > 0 ? normalizeText(spillMatrix[0][0]) : 'No LinkedIn pages found';
      await LinkedInFormulaState.upsertAsync({ _id: stateId }, {
        $set: {
          _id: stateId,
          kind,
          connectorId: LINKEDIN_CONNECTOR_ID,
          sheetDocumentId: normalizeText(input.sheetDocumentId),
          activeSheetId: normalizeText(input.activeSheetId),
          rootCellId: normalizeText(input.rootCellId).toUpperCase(),
          record: {
            stateId,
            channelId: normalizeText(channel && channel.id),
            channelLabel,
            pages,
            listedAt: new Date().toISOString(),
          },
        },
      });
      return buildResolvedFormulaResult({
        computedValue: displayValue,
        displayValue,
        spillMatrix,
        record: {
          stateId,
          channelId: normalizeText(channel && channel.id),
          channelLabel,
          pages,
        },
      });
    }

    const authorInput = normalizeText(
      input.authorUrn || input.author || input.page || input.organization,
    );
    const author = await resolveLinkedInPostAuthor(settings, channel, authorInput);
    assertLinkedInOrganizationPublishScopes(channel, author);
    const mediaInput = await resolveLinkedInFormulaMediaInput(input);
    const mediaHasArtifact = !!normalizeText(mediaInput && mediaInput.binaryArtifactId);
    const requestSignature = buildLinkedInPostRequestSignature({
      channelId: normalizeText(channel && channel.id),
      body: input.body,
      mediaRef: input.mediaRef,
      imageUrl: mediaInput && mediaInput.kind === 'image' ? mediaInput.url : input.imageUrl,
      videoUrl: mediaInput && mediaInput.kind === 'video' ? mediaInput.url : input.videoUrl,
      binaryArtifactId: mediaInput && mediaInput.binaryArtifactId,
      authorUrn: author,
    });
    const previous = await LinkedInFormulaState.findOneAsync(stateId);
    const previousRecord = asPlainObject(previous && previous.record);
    const previousSignature = normalizeText(previous && previous.requestSignature);
    const previousPostId = normalizeText(previousRecord.postId || previous && previous.postId);

    if (previousSignature && previousSignature === requestSignature && previousPostId) {
      logLinkedIn('formula.post.reused', {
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

    const result = await sendLinkedInMessage({
      settings,
      channel,
      body: input.body,
      imageUrl:
        !mediaHasArtifact && mediaInput && mediaInput.kind === 'image'
          ? mediaInput.url
          : input.imageUrl,
      videoUrl:
        !mediaHasArtifact && mediaInput && mediaInput.kind === 'video'
          ? mediaInput.url
          : input.videoUrl,
      attachments: mediaInput ? [mediaInput] : input.attachments,
      authorUrn: author,
    });
    const postId = normalizeText(result && result.postId) || 'published';
    const record = {
      stateId,
      channelId: normalizeText(channel && channel.id),
      channelLabel,
      body: normalizeText(input.body),
      mediaRef: normalizeText(input.mediaRef),
      mediaCell: normalizeText(mediaInput && mediaInput.mediaCell),
      imageUrl: normalizeText(mediaInput && mediaInput.kind === 'image' ? mediaInput.url : input.imageUrl),
      videoUrl: normalizeText(mediaInput && mediaInput.kind === 'video' ? mediaInput.url : input.videoUrl),
      binaryArtifactId: normalizeText(mediaInput && mediaInput.binaryArtifactId),
      author: normalizeText(result && result.author),
      postId,
      mediaAsset: normalizeText(result && result.mediaAsset),
      publishedAt: new Date().toISOString(),
    };

    await LinkedInFormulaState.upsertAsync({ _id: stateId }, {
      $set: {
        _id: stateId,
        kind,
        connectorId: LINKEDIN_CONNECTOR_ID,
        sheetDocumentId: normalizeText(input.sheetDocumentId),
        activeSheetId: normalizeText(input.activeSheetId),
        rootCellId: normalizeText(input.rootCellId).toUpperCase(),
        requestSignature,
        postId,
        record,
      },
    });

    logLinkedIn('formula.post.published', {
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
    const message = formatNestedError(error) || 'LinkedIn formula invocation failed';
    logLinkedIn('formula.failed', {
      stateId,
      kind,
      channelLabel,
      message,
    });
    await LinkedInFormulaState.upsertAsync({ _id: stateId }, {
      $set: {
        _id: stateId,
        kind,
        connectorId: LINKEDIN_CONNECTOR_ID,
        sheetDocumentId: normalizeText(input.sheetDocumentId),
        activeSheetId: normalizeText(input.activeSheetId),
        rootCellId: normalizeText(input.rootCellId).toUpperCase(),
        error: message,
        record: {
          stateId,
          channelLabel,
          error: message,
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
    attachments: true,
    oauth: true,
    actions: ['test', 'post'],
    entities: ['member', 'post'],
  },
  testConnection: async ({ channel, settings }) => testLinkedInConnection(settings, channel),
  send: async ({ channel, settings, payload }) =>
    sendLinkedInMessage({ ...(payload || {}), settings, channel }),
  resolveFormulaInvocation: async (input) => resolveLinkedInFormulaInvocation(input),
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
        res.statusCode = result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 200 : 400;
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
