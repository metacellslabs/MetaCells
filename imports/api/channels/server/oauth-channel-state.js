import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  findSettingsDocByChannelId,
} from '../../settings/index.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeStringList(values) {
  return (Array.isArray(values) ? values : [])
    .map((item) => normalizeText(item))
    .filter(Boolean);
}

export async function updateOauthChannelState(channelId, patch = {}) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) {
    throw new Error('Channel id is required');
  }
  const settingsDoc = await findSettingsDocByChannelId(normalizedChannelId);
  if (!settingsDoc) {
    throw new Error('Communication channel not found');
  }
  const channels = Array.isArray(settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels
    : [];
  const nextChannels = channels.map((channel) =>
    channel && String(channel.id || '') === normalizedChannelId
      ? {
          ...channel,
          ...(patch && typeof patch === 'object' ? patch : {}),
        }
      : channel,
  );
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

export async function markOauthChannelInProgress(channelId, patch = {}) {
  const source = patch && typeof patch === 'object' ? patch : {};
  return updateOauthChannelState(channelId, {
    status: 'oauth-in-progress',
    authType: normalizeText(source.authType) || 'oauth',
    authState: 'oauth-in-progress',
    authUpdatedAt: source.authUpdatedAt || new Date(),
    authError: normalizeText(source.authError),
    ...source,
  });
}

export async function markOauthChannelConnected(channelId, patch = {}) {
  const source = patch && typeof patch === 'object' ? patch : {};
  return updateOauthChannelState(channelId, {
    status: 'connected',
    authType: normalizeText(source.authType) || 'oauth',
    authState: 'connected',
    authUpdatedAt: source.authUpdatedAt || new Date(),
    authError: '',
    accountKey: normalizeText(source.accountKey),
    accountLabel: normalizeText(source.accountLabel),
    externalAccountId: normalizeText(source.externalAccountId),
    grantedScopes: normalizeStringList(source.grantedScopes),
    requiredScopes: normalizeStringList(source.requiredScopes),
    ...source,
  });
}

export async function markOauthChannelError(channelId, message, patch = {}) {
  const source = patch && typeof patch === 'object' ? patch : {};
  return updateOauthChannelState(channelId, {
    status: 'error',
    authType: normalizeText(source.authType) || 'oauth',
    authState: 'error',
    authUpdatedAt: source.authUpdatedAt || new Date(),
    authError: normalizeText(message),
    ...source,
  });
}
