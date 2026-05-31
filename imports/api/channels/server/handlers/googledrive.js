import crypto from 'node:crypto';
import { buildArtifactPath, createBinaryArtifact, createTextArtifact, getArtifactBinary } from '../../../artifacts/index.js';
import { extractFileContentWithConverter } from '../../../files/index.js';
import { defineChannelHandler } from '../handler-definition.js';
import { logChannelServerMessage } from '../logging.js';
import {
  findConfiguredChannelByConnectorId,
  findConfiguredChannelById,
  getChannelSettingsContextFromSource,
  updateConfiguredChannelRecord,
} from '../../configured-channels.js';
import { getAppAuthConfig } from '../../../auth/index.js';
import {
  getOauthAccountById,
  getOauthGrantById,
  OauthGrants,
  updateOauthGrant,
  upsertOauthAccount,
  upsertOauthGrant,
} from '../../../oauth/index.js';
import { getPublicAppBaseUrl } from '../../../../../lib/service-defaults.js';
import {
  buildAttachmentSourceValue,
} from '../../../artifacts/index.js';
import {
  consumeChannelOauthSession,
  createChannelOauthSession,
  resolveChannelOauthResultRedirect,
} from '../oauth-sessions.js';
import {
  markOauthChannelConnected,
  markOauthChannelError,
  markOauthChannelInProgress,
} from '../oauth-channel-state.js';
import {
  CHANNEL_AUTH_STATES,
  CHANNEL_STATUSES,
  PROVIDER_OAUTH_RESULT_STATUSES,
} from '../../../../lib/cell-state.js';
import {
  buildFailedFormulaResult,
  buildResolvedFormulaResult,
} from '../../../../lib/runtime-results.js';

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

function logDrive(event, payload) {
  logChannelServerMessage('channels.googledrive', event, payload);
}

const GOOGLE_DRIVE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_DRIVE_ABOUT_FIELDS = 'user(displayName,emailAddress,permissionId)';
const GOOGLE_DRIVE_OAUTH_SESSION_TTL_MS = 15 * 60 * 1000;
const GOOGLE_DRIVE_OAUTH_CALLBACK_PATH = '/channels/googledrive/oauth/callback';

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeScopeList(value) {
  return (Array.isArray(value) ? value : String(value || '').split(/[\s,]+/))
    .map((item) => normalizeText(item))
    .filter(Boolean);
}

function normalizeGoogleDriveSettings(settings) {
  const source = asPlainObject(settings);
  return {
    accessToken: normalizeText(source.accessToken || source.oauthAccessToken),
    oauthAccessToken: normalizeText(source.oauthAccessToken || source.accessToken),
    oauthRefreshToken: normalizeText(source.oauthRefreshToken),
    oauthClientId: normalizeText(source.oauthClientId),
    oauthClientSecret: normalizeText(source.oauthClientSecret),
    accessTokenExpiresAt: normalizeText(source.accessTokenExpiresAt),
    folderId: normalizeText(source.folderId),
    workspaceFolderName: normalizeText(source.workspaceFolderName),
    autoCreateWorkspaceFolder: normalizeBoolean(source.autoCreateWorkspaceFolder, true),
    oauthScopes: normalizeScopeList(
      source.oauthScopes ||
        'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file',
    ),
    limit: Math.max(1, Math.min(100, parseInt(source.limit, 10) || 20)),
    apiBaseUrl: normalizeText(source.apiBaseUrl || 'https://www.googleapis.com/drive/v3').replace(
      /\/+$/,
      '',
    ),
    uploadBaseUrl: normalizeText(
      source.uploadBaseUrl || 'https://www.googleapis.com/upload/drive/v3',
    ).replace(/\/+$/, ''),
  };
}

function resolveGoogleDriveOauthClientSettings(settings) {
  const normalized = normalizeGoogleDriveSettings(settings);
  const appAuth = getAppAuthConfig();
  return {
    ...normalized,
    oauthClientId: normalized.oauthClientId || normalizeText(appAuth.googleClientId),
    oauthClientSecret:
      normalized.oauthClientSecret || normalizeText(appAuth.googleClientSecret),
  };
}

function validateDriveSettings(settings) {
  const normalized = resolveGoogleDriveOauthClientSettings(settings);
  if (
    !normalized.accessToken &&
    !(
      normalized.oauthRefreshToken &&
      normalized.oauthClientId &&
      normalized.oauthClientSecret
    )
  ) {
    throw new Error('Google Drive OAuth credentials are required');
  }
  if (!normalized.apiBaseUrl) {
    throw new Error('Google Drive API base URL is required');
  }
  if (!normalized.uploadBaseUrl) {
    throw new Error('Google Drive upload base URL is required');
  }
  return normalized;
}

function buildRequestBaseUrl(req) {
  const headers = (req && req.headers) || {};
  const protocolHeader = normalizeText(headers['x-forwarded-proto'] || req?.protocol || 'http');
  const protocol = protocolHeader.split(',')[0].trim() || 'http';
  const host = normalizeText(headers['x-forwarded-host'] || headers.host);
  return host ? `${protocol}://${host}` : '';
}

function normalizeGoogleDrivePublicBaseUrl(value) {
  const text = normalizeText(value).replace(/\/+$/, '');
  const callbackSuffix = GOOGLE_DRIVE_OAUTH_CALLBACK_PATH.toLowerCase();
  if (text.toLowerCase().endsWith(callbackSuffix)) {
    return text.slice(0, text.length - callbackSuffix.length).replace(/\/+$/, '');
  }
  return text;
}

function buildGoogleDriveBaseOrigin(req) {
  const configured = normalizeGoogleDrivePublicBaseUrl(getPublicAppBaseUrl());
  if (configured) return configured;
  return normalizeGoogleDrivePublicBaseUrl(buildRequestBaseUrl(req));
}

function buildGoogleDriveCallbackUrl(req) {
  const baseUrl = normalizeGoogleDrivePublicBaseUrl(
    buildGoogleDriveBaseOrigin(req),
  );
  if (!baseUrl) {
    throw new Error('Public app base URL is required for Google Drive OAuth');
  }
  if (
    new RegExp(`${GOOGLE_DRIVE_OAUTH_CALLBACK_PATH.replace(/\//g, '\\/')}(?:\\?.*)?$`).test(
      baseUrl,
    )
  ) {
    return baseUrl;
  }
  return `${baseUrl}${GOOGLE_DRIVE_OAUTH_CALLBACK_PATH}`;
}

function renderGoogleDriveOauthResultPage(status, message, redirectPath) {
  const safeStatus = escapeHtml(status || '');
  const safeMessage = escapeHtml(message || '');
  const safeRedirectPath = escapeHtml(redirectPath || '/settings?tab=channels');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Google Drive Connect</title>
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
      <h1>Google Drive ${safeStatus}</h1>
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

function escapeDriveQueryValue(value) {
  return normalizeText(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function buildWorkspaceFolderName(channel, settings) {
  const configured = normalizeText(settings && settings.workspaceFolderName);
  if (configured) return configured;
  const channelId = normalizeText(channel && channel.id);
  return `metacells-${channelId || 'drive'}`;
}

function buildDriveStoredChannelSettings(settings) {
  const normalized = normalizeGoogleDriveSettings(settings);
  return {
    folderId: normalized.folderId,
    workspaceFolderName: normalized.workspaceFolderName,
    autoCreateWorkspaceFolder: normalized.autoCreateWorkspaceFolder,
    oauthScopes: normalized.oauthScopes,
    limit: normalized.limit,
    apiBaseUrl: normalized.apiBaseUrl,
    uploadBaseUrl: normalized.uploadBaseUrl,
  };
}

function buildGoogleOauthClientKey() {
  return normalizeText(getAppAuthConfig().googleClientId);
}

function hasDriveUsableOauthState(channel) {
  const currentChannel = asPlainObject(channel);
  const settings = normalizeGoogleDriveSettings(currentChannel.settings);
  return Boolean(
    normalizeText(currentChannel.oauthGrantId) ||
      settings.oauthRefreshToken ||
      settings.oauthAccessToken ||
      settings.accessToken,
  );
}

async function updateDriveChannelSettings(channelId, settingsPatch = {}, metaPatch = {}) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) return;
  await updateConfiguredChannelRecord(
    normalizedChannelId,
    metaPatch,
    settingsPatch,
  );
}

async function loadDriveChannelRecord(channelId) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) {
    throw new Error('Channel id is required for Google Drive OAuth');
  }
  const channel = await findConfiguredChannelById(normalizedChannelId);
  if (!channel) {
    throw new Error('Google Drive communication channel not found');
  }
  return {
    channel: asPlainObject(channel),
  };
}

async function ensureLegacyDriveOauthGrant(channel, settings) {
  const currentChannel = asPlainObject(channel);
  const currentSettings = normalizeGoogleDriveSettings(settings);
  if (normalizeText(currentChannel.oauthGrantId)) {
    return {
      oauthProvider: normalizeText(currentChannel.oauthProvider) || 'google',
      oauthAccountId: normalizeText(currentChannel.oauthAccountId),
      oauthGrantId: normalizeText(currentChannel.oauthGrantId),
      grant: await getOauthGrantById(currentChannel.oauthGrantId),
    };
  }
  if (normalizeText(currentChannel.id)) {
    const inferredGrantCandidates = await OauthGrants.find({
      provider: 'google',
      resourceType: 'channel-connector',
      resourceId: 'google-drive',
      'metadata.channelId': normalizeText(currentChannel.id),
      revokedAt: null,
      status: CHANNEL_STATUSES.ACTIVE,
    }).fetchAsync();
    const inferredGrant = inferredGrantCandidates
      .slice()
      .sort((left, right) => {
        const leftTime = Date.parse(
          String(
            (left && (left.lastRefreshAt || left.lastUsedAt || left.createdAt)) || '',
          ),
        );
        const rightTime = Date.parse(
          String(
            (right && (right.lastRefreshAt || right.lastUsedAt || right.createdAt)) || '',
          ),
        );
        return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0);
      })[0] || null;
    if (inferredGrant) {
      const inferredAccount = await getOauthAccountById(inferredGrant.accountId);
      await updateDriveChannelSettings(
        currentChannel.id,
        {},
        {
          oauthProvider: 'google',
          oauthAccountId: normalizeText(inferredGrant.accountId),
          oauthGrantId: normalizeText(inferredGrant._id),
        },
      );
      await markOauthChannelConnected(currentChannel.id, {
        authType: 'oauth',
        oauthProvider: 'google',
        oauthAccountId: normalizeText(inferredGrant.accountId),
        oauthGrantId: normalizeText(inferredGrant._id),
        accountLabel: normalizeText(
          inferredAccount &&
            (inferredAccount.displayName || inferredAccount.email || inferredAccount.providerAccountId),
        ),
        accountKey: normalizeText(
          inferredAccount &&
            (inferredAccount.email || inferredAccount.providerAccountId),
        ),
        externalAccountId: normalizeText(
          inferredAccount && inferredAccount.providerAccountId,
        ),
        grantedScopes:
          Array.isArray(inferredGrant.grantedScopes) ? inferredGrant.grantedScopes : [],
        requiredScopes:
          Array.isArray(inferredGrant.requiredScopes) ? inferredGrant.requiredScopes : [],
        lastTestAt: new Date(),
        lastTestMessage: 'Recovered Google Drive OAuth grant link',
      });
      return {
        oauthProvider: 'google',
        oauthAccountId: normalizeText(inferredGrant.accountId),
        oauthGrantId: normalizeText(inferredGrant._id),
        grant: inferredGrant,
      };
    }
  }
  if (
    !currentSettings.oauthRefreshToken &&
    !currentSettings.oauthAccessToken &&
    !currentSettings.accessToken
  ) {
    return {
      oauthProvider: normalizeText(currentChannel.oauthProvider) || 'google',
      oauthAccountId: normalizeText(currentChannel.oauthAccountId),
      oauthGrantId: '',
      grant: null,
    };
  }

  const providerAccountId =
    normalizeText(currentChannel.externalAccountId) ||
    normalizeText(currentChannel.accountKey) ||
    normalizeText(currentChannel.accountLabel) ||
    normalizeText(currentChannel.id) ||
    crypto.randomUUID();
  const emailCandidate =
    normalizeText(currentChannel.accountKey).includes('@')
      ? normalizeText(currentChannel.accountKey)
      : normalizeText(currentChannel.accountLabel).includes('@')
        ? normalizeText(currentChannel.accountLabel)
        : '';
  const account = await upsertOauthAccount({
    provider: 'google',
    providerAccountId,
    email: emailCandidate,
    displayName:
      normalizeText(currentChannel.accountLabel) ||
      normalizeText(currentChannel.label) ||
      emailCandidate,
    metadata: {
      connectorId: 'google-drive',
      channelId: normalizeText(currentChannel.id),
      migratedFrom: 'communicationChannels.settings',
    },
  });
  const grant = await upsertOauthGrant({
    provider: 'google',
    accountId: String(account && account._id ? account._id : ''),
    clientKey: buildGoogleOauthClientKey(),
    resourceType: 'channel-connector',
    resourceId: 'google-drive',
    grantedScopes:
      Array.isArray(currentChannel.grantedScopes) && currentChannel.grantedScopes.length
        ? currentChannel.grantedScopes
        : currentSettings.oauthScopes,
    requiredScopes:
      Array.isArray(currentChannel.requiredScopes) && currentChannel.requiredScopes.length
        ? currentChannel.requiredScopes
        : currentSettings.oauthScopes,
    refreshToken: currentSettings.oauthRefreshToken,
    accessToken: currentSettings.oauthAccessToken || currentSettings.accessToken,
    expiresAt: currentSettings.accessTokenExpiresAt,
    metadata: {
      connectorId: 'google-drive',
      channelId: normalizeText(currentChannel.id),
      migratedFrom: 'communicationChannels.settings',
    },
  });

  await updateDriveChannelSettings(
    currentChannel.id,
    {
      oauthRefreshToken: '',
      oauthAccessToken: '',
      accessToken: '',
      accessTokenExpiresAt: '',
    },
    {
      oauthProvider: 'google',
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
    },
  );

  return {
    oauthProvider: 'google',
    oauthAccountId: String(account && account._id ? account._id : ''),
    oauthGrantId: String(grant && grant._id ? grant._id : ''),
    grant,
  };
}

async function resolveDriveOauthContext(channel, settings) {
  const currentChannel = asPlainObject(channel);
  const migrated = await ensureLegacyDriveOauthGrant(currentChannel, settings);
  const oauthGrantId = normalizeText(
    (migrated && migrated.oauthGrantId) || currentChannel.oauthGrantId,
  );
  const grant =
    migrated && migrated.grant
      ? migrated.grant
      : oauthGrantId
        ? await getOauthGrantById(oauthGrantId)
        : null;
  const normalized = normalizeGoogleDriveSettings(settings);
  const grantRefreshToken = normalizeText(grant && grant.refreshToken);
  const grantAccessToken = normalizeText(grant && grant.accessToken);
  const grantExpiresAt = normalizeText(grant && grant.expiresAt);

  return {
    oauthProvider: normalizeText(
      (migrated && migrated.oauthProvider) || currentChannel.oauthProvider || 'google',
    ),
    oauthAccountId: normalizeText(
      (migrated && migrated.oauthAccountId) || currentChannel.oauthAccountId,
    ),
    oauthGrantId,
    grant,
    settings: {
      ...normalized,
      oauthRefreshToken: normalized.oauthRefreshToken || grantRefreshToken,
      oauthAccessToken: normalized.oauthAccessToken || grantAccessToken,
      accessToken: normalized.accessToken || grantAccessToken,
      accessTokenExpiresAt: normalized.accessTokenExpiresAt || grantExpiresAt,
    },
  };
}

async function exchangeGoogleRefreshToken(validated) {
  if (!validated.oauthRefreshToken) {
    return {
      accessToken: validated.oauthAccessToken || validated.accessToken,
      expiresAt: validated.accessTokenExpiresAt || '',
    };
  }
  const response = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: validated.oauthClientId,
      client_secret: validated.oauthClientSecret,
      refresh_token: validated.oauthRefreshToken,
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
        payload &&
          (payload.error_description ||
            payload.error ||
            (payload.error && payload.error.message)) ||
          text ||
          `Google OAuth refresh failed with HTTP ${response.status}`,
      ),
    );
  }
  const accessToken = normalizeText(
    (payload && (payload.access_token || payload.accessToken)) ||
      validated.oauthAccessToken ||
      validated.accessToken,
  );
  if (!accessToken) {
    throw new Error('Google OAuth token response did not include access_token');
  }
  return {
    accessToken,
    expiresAt:
      Number(payload && payload.expires_in) > 0
        ? new Date(Date.now() + Number(payload.expires_in) * 1000).toISOString()
        : normalizeText(validated.accessTokenExpiresAt),
  };
}

async function buildDriveRuntimeSettings(settings, channel = null) {
  const oauthContext = await resolveDriveOauthContext(channel, settings);
  const validated = validateDriveSettings(oauthContext.settings);
  const token = await exchangeGoogleRefreshToken(validated);
  const runtimeSettings = {
    ...validated,
    accessToken: normalizeText(
      token.accessToken || validated.accessToken || validated.oauthAccessToken,
    ),
    accessTokenExpiresAt: normalizeText(token.expiresAt || validated.accessTokenExpiresAt),
  };
  if (oauthContext.oauthGrantId) {
    await updateOauthGrant(oauthContext.oauthGrantId, {
      accessToken: runtimeSettings.accessToken,
      refreshToken: validated.oauthRefreshToken,
      expiresAt: runtimeSettings.accessTokenExpiresAt,
      grantedScopes:
        (oauthContext.grant && oauthContext.grant.grantedScopes) ||
        (channel && channel.grantedScopes) ||
        validated.oauthScopes,
      requiredScopes:
        (channel && channel.requiredScopes) ||
        (oauthContext.grant && oauthContext.grant.requiredScopes) ||
        validated.oauthScopes,
      lastRefreshAt: new Date(),
      lastUsedAt: new Date(),
      lastError: '',
      status: CHANNEL_STATUSES.ACTIVE,
    });
  }
  return runtimeSettings;
}

async function callDriveApi(validated, path, options = {}) {
  const response = await fetch(`${validated.apiBaseUrl}${path}`, {
    method: String(options.method || 'GET'),
    headers: {
      Authorization: `Bearer ${validated.accessToken}`,
      ...(options.headers || {}),
    },
    body:
      options.body == null
        ? undefined
        : options.bodyIsJson === false
          ? options.body
          : JSON.stringify(options.body),
  });

  const text = String(await response.text()).trim();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (error) {
    payload = null;
  }

  if (!response.ok) {
    throw new Error(
      String(
        (payload &&
          payload.error &&
          (payload.error.message || payload.error.status || payload.error.code)) ||
          text ||
          response.statusText ||
          'Google Drive API request failed',
      ).trim(),
    );
  }
  return payload;
}

async function callDriveBinary(validated, url, options = {}) {
  const response = await fetch(url, {
    method: normalizeText(options.method || 'GET') || 'GET',
    headers: {
      Authorization: `Bearer ${validated.accessToken}`,
      ...(options.headers || {}),
    },
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!response.ok) {
    const text = normalizeText(buffer.toString('utf8'));
    throw new Error(text || response.statusText || 'Google Drive download failed');
  }
  return buffer;
}

function fileUid(file) {
  const stamp = Date.parse(
    String(
      (file && (file.createdTime || file.modifiedTime)) || '',
    ),
  );
  return Number.isFinite(stamp) && stamp > 0 ? stamp : Date.now();
}

function normalizeDriveFile(file) {
  const source = file && typeof file === 'object' ? file : {};
  return {
    event: 'file.new',
    uid: fileUid(source),
    fileId: String(source.id || ''),
    name: String(source.name || ''),
    mimeType: String(source.mimeType || ''),
    createdTime: String(source.createdTime || ''),
    modifiedTime: String(source.modifiedTime || ''),
    webViewLink: String(source.webViewLink || ''),
    webContentLink: String(source.webContentLink || ''),
    size: Number(source.size) || 0,
    owners: Array.isArray(source.owners)
      ? source.owners
          .map((owner) =>
            String((owner && (owner.displayName || owner.emailAddress)) || '').trim(),
          )
          .filter(Boolean)
      : [],
  };
}

function buildDriveListQuery(validated) {
  const clauses = ['trashed = false'];
  if (validated.folderId) {
    clauses.push(`'${validated.folderId.replace(/'/g, "\\'")}' in parents`);
  }
  return clauses.join(' and ');
}

async function uploadDriveMultipart(validated, metadata, binary) {
  const boundary = `metacells-${Date.now().toString(16)}`;
  const mimeType = String(binary.mimeType || 'application/octet-stream');
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
        metadata,
      )}\r\n`,
      'utf8',
    ),
    Buffer.from(
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
      'utf8',
    ),
    Buffer.isBuffer(binary.buffer) ? binary.buffer : Buffer.from(binary.buffer || ''),
    Buffer.from(`\r\n--${boundary}--`, 'utf8'),
  ]);

  const response = await fetch(
    `${validated.uploadBaseUrl}/files?uploadType=multipart`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${validated.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );

  const text = String(await response.text()).trim();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch (error) {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(
      String(
        (payload &&
          payload.error &&
          (payload.error.message || payload.error.status || payload.error.code)) ||
          text ||
          response.statusText ||
          'Google Drive upload failed',
      ).trim(),
    );
  }
  return payload;
}

async function fetchDriveAbout(validated) {
  return callDriveApi(validated, `/about?fields=${encodeURIComponent(GOOGLE_DRIVE_ABOUT_FIELDS)}`);
}

async function listDriveFiles(validated, query, pageSize) {
  return callDriveApi(
    validated,
    `/files?pageSize=${Math.max(1, Math.min(100, Number(pageSize) || validated.limit))}` +
      `&orderBy=modifiedTime desc&q=${encodeURIComponent(query)}` +
      '&fields=files(id,name,mimeType,createdTime,modifiedTime,webViewLink,webContentLink,size,parents,owners(displayName,emailAddress))',
  );
}

async function fetchDriveFileMetadata(validated, fileId) {
  const normalizedFileId = encodeURIComponent(normalizeText(fileId));
  return callDriveApi(
    validated,
    `/files/${normalizedFileId}?fields=id,name,mimeType,createdTime,modifiedTime,size,webViewLink,webContentLink,parents,exportLinks`,
  );
}

async function createDriveFolder(validated, name, parentId = '') {
  const metadata = {
    name: normalizeText(name) || 'metacells-folder',
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (normalizeText(parentId)) {
    metadata.parents = [normalizeText(parentId)];
  }
  return callDriveApi(validated, '/files?fields=id,name,webViewLink', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: metadata,
  });
}

async function findDriveFolder(validated, name, parentId = '') {
  const clauses = [
    `mimeType = 'application/vnd.google-apps.folder'`,
    `name = '${escapeDriveQueryValue(name)}'`,
    'trashed = false',
  ];
  if (normalizeText(parentId)) {
    clauses.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
  }
  const payload = await listDriveFiles(validated, clauses.join(' and '), 1);
  const files = Array.isArray(payload && payload.files) ? payload.files : [];
  return files[0] || null;
}

async function ensureDriveWorkspaceFolder(validated, channel) {
  const folderId = normalizeText(validated.folderId);
  if (folderId) {
    return { folderId, created: false, name: buildWorkspaceFolderName(channel, validated) };
  }
  if (!validated.autoCreateWorkspaceFolder) {
    return { folderId: '', created: false, name: buildWorkspaceFolderName(channel, validated) };
  }
  const folderName = buildWorkspaceFolderName(channel, validated);
  const existing = await findDriveFolder(validated, folderName);
  const folder = existing || (await createDriveFolder(validated, folderName));
  const nextFolderId = normalizeText(folder && folder.id);
  if (nextFolderId && channel && channel.id) {
    await updateDriveChannelSettings(channel.id, {
      folderId: nextFolderId,
      workspaceFolderName: folderName,
    });
  }
  return {
    folderId: nextFolderId,
    created: !existing,
    name: folderName,
    webViewLink: normalizeText(folder && folder.webViewLink),
  };
}

function buildDriveSearchQuery(validated, query, options = {}) {
  const clauses = ['trashed = false'];
  const normalizedFolderId = normalizeText(options.folderId || validated.folderId);
  if (normalizedFolderId) {
    clauses.push(`'${escapeDriveQueryValue(normalizedFolderId)}' in parents`);
  }
  if (normalizeText(query)) {
    clauses.push(`name contains '${escapeDriveQueryValue(query)}'`);
  }
  return clauses.join(' and ');
}

function buildDriveSearchItem(channel, file) {
  const normalized = normalizeDriveFile(file);
  return {
    id: normalized.fileId,
    title: normalized.name || normalized.fileId,
    summary: [
      normalized.mimeType ? `Type: ${normalized.mimeType}` : '',
      normalized.modifiedTime ? `Updated: ${normalized.modifiedTime}` : '',
      normalized.webViewLink ? `Link: ${normalized.webViewLink}` : '',
    ]
      .filter(Boolean)
      .join(' | '),
    url: normalized.webViewLink || normalized.webContentLink,
    createdAt: normalized.createdTime || normalized.modifiedTime,
    connectorId: normalizeText(channel && channel.connectorId),
    label: normalizeText(channel && channel.label),
    event: 'file',
    raw: {
      subject: normalized.name,
      text: normalized.webViewLink || normalized.webContentLink,
      data: {
        fileId: normalized.fileId,
        name: normalized.name,
        mimeType: normalized.mimeType,
        webViewLink: normalized.webViewLink,
        webContentLink: normalized.webContentLink,
        size: normalized.size,
      },
    },
  };
}

function decodeUtf8Fallback(buffer) {
  try {
    return String(Buffer.from(buffer || []).toString('utf8') || '')
      .replace(/\u0000/g, '')
      .trim();
  } catch (_error) {
    return '';
  }
}

function isTextLikeMime(type) {
  const mime = normalizeText(type).toLowerCase();
  return (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('csv') ||
    mime.includes('yaml') ||
    mime.includes('markdown') ||
    mime.includes('javascript')
  );
}

function resolveGoogleWorkspaceExport(metadata) {
  const mimeType = normalizeText(metadata && metadata.mimeType);
  const exportLinks = asPlainObject(metadata && metadata.exportLinks);
  if (mimeType === 'application/vnd.google-apps.document') {
    return {
      mimeType: 'text/plain',
      downloadMimeType: 'text/plain',
      url: normalizeText(exportLinks['text/plain']),
      fileName: `${normalizeText(metadata && metadata.name) || 'document'}.txt`,
    };
  }
  if (mimeType === 'application/vnd.google-apps.spreadsheet') {
    return {
      mimeType: 'text/csv',
      downloadMimeType: 'text/csv',
      url: normalizeText(exportLinks['text/csv']),
      fileName: `${normalizeText(metadata && metadata.name) || 'sheet'}.csv`,
    };
  }
  if (mimeType === 'application/vnd.google-apps.presentation') {
    return {
      mimeType: 'application/pdf',
      downloadMimeType: 'application/pdf',
      url: normalizeText(exportLinks['application/pdf']),
      fileName: `${normalizeText(metadata && metadata.name) || 'slides'}.pdf`,
    };
  }
  return null;
}

async function downloadDriveFileBinary(validated, metadata) {
  const exportSpec = resolveGoogleWorkspaceExport(metadata);
  if (exportSpec && exportSpec.url) {
    const buffer = await callDriveBinary(validated, exportSpec.url);
    return {
      buffer,
      mimeType: exportSpec.mimeType,
      fileName: exportSpec.fileName,
    };
  }
  const fileId = encodeURIComponent(normalizeText(metadata && metadata.id));
  const buffer = await callDriveBinary(
    validated,
    `${validated.apiBaseUrl}/files/${fileId}?alt=media`,
  );
  return {
    buffer,
    mimeType:
      normalizeText(metadata && metadata.mimeType) || 'application/octet-stream',
    fileName: normalizeText(metadata && metadata.name) || `drive-${normalizeText(metadata && metadata.id)}`,
  };
}

async function extractDriveBinaryText(binary) {
  const mimeType = normalizeText(binary && binary.mimeType);
  const fileName = normalizeText(binary && binary.fileName);
  const buffer = Buffer.isBuffer(binary && binary.buffer)
    ? binary.buffer
    : Buffer.from(binary && binary.buffer ? binary.buffer : '');
  if (isTextLikeMime(mimeType)) {
    return decodeUtf8Fallback(buffer);
  }
  try {
    return await extractFileContentWithConverter({
      fileName,
      mimeType,
      base64Data: buffer.toString('base64'),
    });
  } catch (_error) {
    return decodeUtf8Fallback(buffer);
  }
}

async function materializeDriveFileAttachment(validated, channel, fileId) {
  const metadata = await fetchDriveFileMetadata(validated, fileId);
  const binary = await downloadDriveFileBinary(validated, metadata);
  const content = await extractDriveBinaryText(binary);
  const owner = {
    ownerType: 'google-drive-file',
    ownerId: normalizeText(metadata && metadata.id) || crypto.randomUUID(),
  };
  const binaryArtifact = await createBinaryArtifact({
    base64Data: Buffer.from(binary.buffer).toString('base64'),
    mimeType: binary.mimeType,
    fileName: binary.fileName,
    owner,
  });
  const contentArtifact = content
    ? await createTextArtifact({
        text: content,
        mimeType: 'text/plain; charset=utf-8',
        fileName: `${binary.fileName}.txt`,
        owner,
      })
    : null;
  return {
    metadata,
    content,
    attachment: buildAttachmentSourceValue({
      id: `drive-${normalizeText(metadata && metadata.id)}`,
      name: binary.fileName,
      type: binary.mimeType,
      content,
      binaryArtifactId: normalizeText(binaryArtifact && binaryArtifact._id),
      contentArtifactId: normalizeText(contentArtifact && contentArtifact._id),
      downloadUrl: buildArtifactPath(binaryArtifact && binaryArtifact._id),
      url: normalizeText(metadata && metadata.webViewLink),
      sourceChannelId: normalizeText(channel && channel.id),
      sourceChannelLabel: normalizeText(channel && channel.label),
      sourceConnectorId: 'google-drive',
      externalFileId: normalizeText(metadata && metadata.id),
      previewUrl: normalizeText(metadata && metadata.webViewLink),
    }),
  };
}

async function resolveUploadBinary(source, attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  if (list.length) {
    const first = list.find((item) => item && typeof item === 'object');
    const binaryArtifactId = String(
      first && first.binaryArtifactId ? first.binaryArtifactId : '',
    ).trim();
    if (!binaryArtifactId) {
      throw new Error('Drive attachment upload requires binaryArtifactId');
    }
    const binary = await getArtifactBinary(binaryArtifactId);
    if (!binary || !binary.buffer) {
      throw new Error('Drive attachment binary could not be loaded');
    }
    return {
      fileName: String(first.name || binary.fileName || 'upload'),
      mimeType: String(first.type || binary.mimeType || 'application/octet-stream'),
      buffer: binary.buffer,
    };
  }

  const text = String(source.body == null ? '' : source.body);
  if (!text.trim()) {
    throw new Error('Google Drive send requires body text or an attachment');
  }
  return {
    fileName: String(source.name || 'metacells.txt').trim() || 'metacells.txt',
    mimeType: String(source.mimeType || 'text/plain').trim() || 'text/plain',
    buffer: Buffer.from(text, 'utf8'),
  };
}

export async function testGoogleDriveConnection(settings, channel = null) {
  const validated = await buildDriveRuntimeSettings(settings, channel);
  const payload = await callDriveApi(
    validated,
    '/files?pageSize=1&fields=files(id,name)',
  );
  const count = Array.isArray(payload && payload.files) ? payload.files.length : 0;
  const about = await fetchDriveAbout(validated);
  const user = asPlainObject(about && about.user);
  return {
    ok: true,
    message: `Connected Google Drive. Probe returned ${count} file${count === 1 ? '' : 's'}.`,
    accountLabel: normalizeText(user.displayName || user.emailAddress),
    email: normalizeText(user.emailAddress),
    accountId: normalizeText(user.permissionId),
  };
}

export async function handleGoogleDriveEvent(eventType, payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return {
    event: String(eventType || source.event || 'file.new'),
    message: {
      ...source,
      summary: [
        source.name ? `Name: ${String(source.name)}` : '',
        source.mimeType ? `Type: ${String(source.mimeType)}` : '',
        source.owners && source.owners.length
          ? `Owners: ${source.owners.join(', ')}`
          : '',
        source.webViewLink ? `Link: ${String(source.webViewLink)}` : '',
      ]
        .filter(Boolean)
        .join(' | '),
    },
  };
}

export async function pollGoogleDriveFiles(settings, channel) {
  const validated = await buildDriveRuntimeSettings(settings, channel);
  const workspace = await ensureDriveWorkspaceFolder(validated, channel);
  const scopedSettings = workspace.folderId
    ? { ...validated, folderId: workspace.folderId }
    : validated;
  const lastSeenUid = Number(channel && channel.lastSeenUid) || 0;
  const q = encodeURIComponent(buildDriveListQuery(scopedSettings));
  const payload = await callDriveApi(
    scopedSettings,
    `/files?pageSize=${scopedSettings.limit}&orderBy=createdTime desc&q=${q}&fields=files(id,name,mimeType,createdTime,modifiedTime,webViewLink,webContentLink,size,owners(displayName,emailAddress))`,
  );
  const files = Array.isArray(payload && payload.files) ? payload.files : [];
  const fresh = files
    .map(normalizeDriveFile)
    .filter((file) => Number(file.uid) > lastSeenUid)
    .sort((left, right) => Number(left.uid) - Number(right.uid));
  const nextLastSeenUid = fresh.length
    ? Number(fresh[fresh.length - 1].uid)
    : lastSeenUid;

  logDrive('poll.complete', {
    folderId: scopedSettings.folderId,
    events: fresh.length,
    lastSeenUid: nextLastSeenUid,
  });

  return {
    ok: true,
    lastSeenUid: nextLastSeenUid,
    events: fresh,
  };
}

export async function sendGoogleDriveMessage(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const settings =
    source.settings && typeof source.settings === 'object'
      ? source.settings
      : {};
  const validated = await buildDriveRuntimeSettings(settings, source.channel || null);
  const attachments = Array.isArray(source.attachments)
    ? source.attachments.filter((item) => item && typeof item === 'object')
    : [];
  const binary = await resolveUploadBinary(source, attachments);
  const workspace = await ensureDriveWorkspaceFolder(validated, source.channel || null);
  const folderId = String(
    source.folderId || workspace.folderId || validated.folderId || '',
  ).trim();
  const metadata = {
    name: String(source.name || binary.fileName || 'upload').trim() || 'upload',
  };
  if (folderId) metadata.parents = [folderId];

  const response = await uploadDriveMultipart(validated, metadata, {
    fileName: binary.fileName,
    mimeType: binary.mimeType,
    buffer: binary.buffer,
  });

  return {
    ok: true,
    fileId: String((response && response.id) || ''),
    name: String((response && response.name) || metadata.name || ''),
  };
}

export async function searchGoogleDriveChannel({ channel, settings, query, options }) {
  const validated = await buildDriveRuntimeSettings(settings, channel);
  const scopedSettings = {
    ...validated,
    folderId: normalizeText((options && options.folderId) || validated.folderId),
  };
  const limit = Math.max(1, Math.min(100, Number(options && options.limit) || scopedSettings.limit));
  const payload = await listDriveFiles(
    scopedSettings,
    buildDriveSearchQuery(scopedSettings, query, options),
    limit,
  );
  const files = Array.isArray(payload && payload.files) ? payload.files : [];
  const items = files.map((file) => buildDriveSearchItem(channel, file));
  return {
    ok: true,
    query: normalizeText(query),
    source: 'remote',
    total: items.length,
    items,
  };
}

async function resolveDriveChannelContext(preferredLabel = '', contextOrOptions = null) {
  const channel = await findConfiguredChannelByConnectorId('google-drive', {
    preferredLabel,
    contextOrOptions,
    includeDisabled: false,
    preferChannel: (candidate) =>
      hasDriveUsableOauthState(candidate) &&
      [CHANNEL_AUTH_STATES.CONNECTED, CHANNEL_AUTH_STATES.OAUTH_IN_PROGRESS].includes(
        normalizeText(candidate && (candidate.authState || candidate.status)).toLowerCase(),
      ),
  });
  if (!channel) {
    throw new Error('Google Drive communication channel is not configured');
  }
  return {
    channel,
    settings: asPlainObject(channel.settings),
  };
}

async function resolveGoogleDriveFormulaInvocation(source) {
  const input = asPlainObject(source);
  const kind = normalizeText(input.kind).toLowerCase();
  const channelLabel = normalizeText(input.channelLabel || 'drive');

  if (!kind) {
    return buildFailedFormulaResult({
      error: 'Google Drive formula invocation is missing kind',
    });
  }

  try {
    const settingsContext = await getChannelSettingsContextFromSource(input);
    const { channel, settings } = await resolveDriveChannelContext(
      channelLabel,
      settingsContext,
    );
    const validated = await buildDriveRuntimeSettings(settings, channel);

    if (kind === 'search') {
      const limit = Math.max(1, Math.min(100, parseInt(input.limit, 10) || validated.limit));
      const search = await searchGoogleDriveChannel({
        channel,
        settings,
        query: normalizeText(input.query),
        options: { limit },
      });
      const header = [['id', 'name', 'mimeType', 'url']];
      const rows = search.items.map((item) => [
        normalizeText(item.id),
        normalizeText(item.title),
        normalizeText(item.raw && item.raw.data && item.raw.data.mimeType),
        normalizeText(item.url),
      ]);
      return buildResolvedFormulaResult({
        computedValue: rows.length ? normalizeText(rows[0][0]) : '',
        displayValue: rows.length
          ? `Found ${rows.length} Google Drive file${rows.length === 1 ? '' : 's'}`
          : 'No Google Drive files found',
        spillMatrix: header.concat(rows),
      });
    }

    if (kind === 'file' || kind === 'file-text') {
      const fileId = normalizeText(input.fileId);
      if (!fileId) throw new Error('Google Drive file id is required');
      const materialized = await materializeDriveFileAttachment(validated, channel, fileId);
      const metadata = asPlainObject(materialized.metadata);
      if (kind === 'file-text') {
        return buildResolvedFormulaResult({
          computedValue: normalizeText(materialized.content),
          displayValue: normalizeText(metadata.name || fileId),
        });
      }
      return buildResolvedFormulaResult({
        computedValue: materialized.attachment,
        displayValue: normalizeText(metadata.name || fileId),
      });
    }

    throw new Error(`Unsupported Google Drive formula invocation: ${kind}`);
  } catch (error) {
    return buildFailedFormulaResult({
      error: formatNestedError(error) || 'Google Drive formula invocation failed',
    });
  }
}

async function beginGoogleDriveOAuthConnect({
  channelId,
  label,
  enabled,
  settings,
  clientType,
  returnTo,
  req,
}) {
  const normalizedChannelId = normalizeText(channelId);
  const { channel: existingChannel } = await loadDriveChannelRecord(
    normalizedChannelId,
  );
  const nextLabel =
    normalizeText(label || existingChannel.label || 'Google Drive') || 'Google Drive';
  const nextSettings = normalizeGoogleDriveSettings({
    ...asPlainObject(existingChannel.settings),
    ...asPlainObject(settings),
  });
  const redirectUri = buildGoogleDriveCallbackUrl(req);
  const validated = resolveGoogleDriveOauthClientSettings(nextSettings);
  if (!validated.oauthClientId) {
    throw new Error('OAuth client ID is required for Google Drive connect');
  }
  if (!validated.oauthClientSecret) {
    throw new Error('OAuth client secret is required for Google Drive connect');
  }
  if (!validated.oauthScopes.length) {
    throw new Error('Google Drive OAuth scopes are required');
  }

  await updateDriveChannelSettings(normalizedChannelId, nextSettings, {
    connectorId: normalizeText(existingChannel.connectorId) || 'google-drive',
    type: normalizeText(existingChannel.type) || 'google-drive',
    label: nextLabel,
    enabled: enabled !== false,
    status: CHANNEL_STATUSES.OAUTH_IN_PROGRESS,
    authType: 'oauth',
    authState: CHANNEL_AUTH_STATES.OAUTH_IN_PROGRESS,
    authUpdatedAt: new Date(),
    authError: '',
  });

  const session = await createChannelOauthSession({
    connectorId: 'google-drive',
    channelId: normalizedChannelId,
    label: nextLabel,
    enabled,
    settings: {
      ...nextSettings,
    },
    clientType,
    returnTo,
    ttlMs: GOOGLE_DRIVE_OAUTH_SESSION_TTL_MS,
    metadata: {
      redirectUri,
      oauthScopes: validated.oauthScopes,
    },
  });

  await markOauthChannelInProgress(normalizedChannelId, {
    authType: 'oauth',
    requiredScopes: validated.oauthScopes,
  });

  const url = new URL(GOOGLE_DRIVE_AUTHORIZE_URL);
  url.searchParams.set('client_id', validated.oauthClientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('scope', validated.oauthScopes.join(' '));
  url.searchParams.set('state', session.state);

  return {
    ok: true,
    authUrl: url.toString(),
    url: url.toString(),
    state: session.state,
    expiresAt: session.expiresAt,
  };
}

async function exchangeGoogleCodeForTokens(session, code) {
  const settings = resolveGoogleDriveOauthClientSettings(session && session.settings);
  const redirectUri = normalizeText(session && session.metadata && session.metadata.redirectUri);
  const response = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: settings.oauthClientId,
      client_secret: settings.oauthClientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code: normalizeText(code),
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
        payload &&
          (payload.error_description ||
            payload.error ||
            (payload.error && payload.error.message)) ||
          text ||
          `Google OAuth code exchange failed with HTTP ${response.status}`,
      ),
    );
  }
  return asPlainObject(payload);
}

async function completeGoogleDriveOAuthConnect(req) {
  const state = normalizeText(req && req.query && req.query.state);
  const session = await consumeChannelOauthSession(state);
  if (!session || session.connectorId !== 'google-drive') {
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message: 'Google Drive OAuth session is invalid or expired',
      redirectPath: '/settings?tab=channels',
    };
  }

  const errorText = normalizeText(req && req.query && req.query.error);
  if (errorText) {
    const message = normalizeText(req && req.query && req.query.error_description) || errorText;
    await markOauthChannelError(session.channelId, message);
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveChannelOauthResultRedirect(session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }

  try {
    const code = normalizeText(req && req.query && req.query.code);
    if (!code) throw new Error('Google Drive OAuth callback is missing code');
    const tokens = await exchangeGoogleCodeForTokens(session, code);
    const settings = normalizeGoogleDriveSettings(session.settings);
    const currentChannel = (await loadDriveChannelRecord(session.channelId)).channel;
    const grantedScopes = normalizeScopeList(tokens.scope || session.metadata?.oauthScopes);
    const requiredScopes = normalizeScopeList(session.metadata && session.metadata.oauthScopes);
    const runtimeSettings = await buildDriveRuntimeSettings({
      ...session.settings,
      oauthAccessToken: normalizeText(tokens.access_token),
      accessToken: normalizeText(tokens.access_token),
      oauthRefreshToken:
        normalizeText(tokens.refresh_token) || settings.oauthRefreshToken,
      accessTokenExpiresAt:
        Number(tokens.expires_in) > 0
          ? new Date(Date.now() + Number(tokens.expires_in) * 1000).toISOString()
          : '',
    });
    const about = await fetchDriveAbout(runtimeSettings);
    const user = asPlainObject(about && about.user);
    const workspace = await ensureDriveWorkspaceFolder(runtimeSettings, {
      id: session.channelId,
      label: session.label,
    });
    const account = await upsertOauthAccount({
      provider: 'google',
      providerAccountId: normalizeText(user.permissionId || user.emailAddress || session.channelId),
      email: normalizeText(user.emailAddress),
      displayName: normalizeText(user.displayName || user.emailAddress || session.label),
      metadata: {
        connectorId: 'google-drive',
        channelId: session.channelId,
      },
    });
    const grant = await upsertOauthGrant({
      id: normalizeText(currentChannel && currentChannel.oauthGrantId),
      provider: 'google',
      accountId: String(account && account._id ? account._id : ''),
      clientKey: buildGoogleOauthClientKey(),
      resourceType: 'channel-connector',
      resourceId: 'google-drive',
      grantedScopes,
      requiredScopes,
      refreshToken:
        normalizeText(tokens.refresh_token) || settings.oauthRefreshToken,
      accessToken: normalizeText(tokens.access_token),
      expiresAt:
        Number(tokens.expires_in) > 0
          ? new Date(Date.now() + Number(tokens.expires_in) * 1000).toISOString()
          : '',
      metadata: {
        connectorId: 'google-drive',
        channelId: session.channelId,
      },
      lastRefreshAt: new Date(),
      lastUsedAt: new Date(),
      lastError: '',
      status: CHANNEL_STATUSES.ACTIVE,
    });
    await updateDriveChannelSettings(
      session.channelId,
      {
        ...buildDriveStoredChannelSettings({
          ...settings,
          folderId: normalizeText(workspace.folderId),
          workspaceFolderName:
            normalizeText(workspace.name) ||
            buildWorkspaceFolderName({ id: session.channelId }, session.settings),
        }),
        oauthRefreshToken: '',
        oauthAccessToken: '',
        accessToken: '',
        accessTokenExpiresAt: '',
      },
      {
        oauthProvider: 'google',
        oauthAccountId: String(account && account._id ? account._id : ''),
        oauthGrantId: String(grant && grant._id ? grant._id : ''),
        lastTestAt: new Date(),
        lastTestMessage: 'Google Drive OAuth connected',
      },
    );
    await markOauthChannelConnected(session.channelId, {
      authType: 'oauth',
      oauthProvider: 'google',
      oauthAccountId: String(account && account._id ? account._id : ''),
      oauthGrantId: String(grant && grant._id ? grant._id : ''),
      accountLabel: normalizeText(user.displayName || user.emailAddress),
      accountKey: normalizeText(user.emailAddress || user.permissionId),
      externalAccountId: normalizeText(user.permissionId),
      grantedScopes,
      requiredScopes,
      lastTestAt: new Date(),
      lastTestMessage: 'Google Drive OAuth connected',
    });
    const message = `Connected Google Drive account ${normalizeText(user.displayName || user.emailAddress || user.permissionId)}`;
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS,
      message,
      redirectPath: resolveChannelOauthResultRedirect(session, PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS, message),
    };
  } catch (error) {
    const message = formatNestedError(error) || 'Google Drive OAuth connect failed';
    try {
      await markOauthChannelError(session.channelId, message, {
        lastTestAt: new Date(),
        lastTestMessage: message,
      });
    } catch (_updateError) {}
    return {
      status: PROVIDER_OAUTH_RESULT_STATUSES.ERROR,
      message,
      redirectPath: resolveChannelOauthResultRedirect(session, PROVIDER_OAUTH_RESULT_STATUSES.ERROR, message),
    };
  }
}

const GOOGLE_DRIVE_HANDLER = defineChannelHandler({
  id: 'google-drive',
  name: 'Google Drive',
  summary: 'Drive channel for OAuth connect, workspace folders, file search, upload, and file-content formulas.',
  docs: [
    'https://developers.google.com/drive/api/reference/rest/v3/files/list',
    'https://developers.google.com/drive/api/reference/rest/v3/changes/list',
  ],
  popularMethods: [
    'files.list',
    'files.create',
    'changes.list',
    'files.get',
  ],
  capabilities: {
    test: true,
    send: true,
    receive: true,
    poll: true,
    normalizeEvent: true,
    search: true,
    attachments: true,
    oauth: true,
    actions: ['test', 'upload', 'poll', 'search'],
    entities: ['file', 'folder', 'change'],
  },
  testConnection: async ({ channel, settings }) => testGoogleDriveConnection(settings, channel),
  send: async ({ settings, payload, channel }) =>
    sendGoogleDriveMessage({ ...(payload || {}), settings, channel }),
  poll: async ({ settings, channel }) => pollGoogleDriveFiles(settings, channel),
  search: async ({ channel, settings, query, options }) =>
    searchGoogleDriveChannel({ channel, settings, query, options }),
  normalizeEvent: async ({ eventType, payload }) =>
    handleGoogleDriveEvent(eventType, payload),
  resolveFormulaInvocation: async (input) => resolveGoogleDriveFormulaInvocation(input),
  getConnectUrl: async (input) =>
    beginGoogleDriveOAuthConnect({
      channelId: normalizeText(input && input.channelId),
      label: input && input.label,
      enabled: !input || input.enabled !== false,
      settings: asPlainObject(input && input.settings),
      clientType: normalizeText(input && input.clientType),
      returnTo: normalizeText(input && input.returnTo),
      req: null,
    }),
  createMiddleware() {
    return async (req, res, next) => {
      const url = normalizeText(req && req.url);
      const method = normalizeText(req && req.method).toUpperCase() || 'GET';
      if (method !== 'GET' || !url.startsWith(GOOGLE_DRIVE_OAUTH_CALLBACK_PATH)) {
        return next();
      }
      const result = await completeGoogleDriveOAuthConnect(req);
      res.writeHead(result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 200 : 400, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        renderGoogleDriveOauthResultPage(
          result.status === PROVIDER_OAUTH_RESULT_STATUSES.SUCCESS ? 'Connected' : 'Error',
          result.message,
          result.redirectPath,
        ),
      );
      return undefined;
    };
  },
});

export default GOOGLE_DRIVE_HANDLER;
