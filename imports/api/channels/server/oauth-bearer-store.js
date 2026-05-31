import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  findSettingsDocByChannelId,
} from '../../settings/index.js';
import {
  getOauthGrantById,
  updateOauthGrant,
  upsertOauthAccount,
  upsertOauthGrant,
} from '../../oauth/index.js';
import { CHANNEL_STATUSES } from '../../../lib/cell-state.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function updateChannelOauthState(channelId, settingsPatch = {}, metaPatch = {}) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) return;
  const settingsDoc = await findSettingsDocByChannelId(normalizedChannelId);
  if (!settingsDoc) return;
  const settingsSet = Object.fromEntries(
    Object.keys(asPlainObject(settingsPatch)).map((key) => [
      `communicationChannels.$.settings.${key}`,
      settingsPatch[key],
    ]),
  );
  const metaSet = Object.fromEntries(
    Object.keys(asPlainObject(metaPatch)).map((key) => [`communicationChannels.$.${key}`, metaPatch[key]]),
  );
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

export async function resolveStoredBearerTokenSettings(options = {}) {
  const source = asPlainObject(options);
  const provider = normalizeText(source.provider).toLowerCase();
  const resourceId = normalizeText(source.resourceId);
  const resourceType = normalizeText(source.resourceType) || 'channel-connector';
  const accessTokenKey = normalizeText(source.accessTokenKey) || 'accessToken';
  const expiresAtKey = normalizeText(source.expiresAtKey);
  const grantedScopes = Array.isArray(source.grantedScopes) ? source.grantedScopes : [];
  const requiredScopes = Array.isArray(source.requiredScopes) ? source.requiredScopes : grantedScopes;
  const currentChannel = asPlainObject(source.channel);
  const currentSettings = asPlainObject(source.settings);
  const buildAccountInput =
    typeof source.buildAccountInput === 'function' ? source.buildAccountInput : null;
  const buildMetadata = typeof source.buildMetadata === 'function' ? source.buildMetadata : null;
  const clearSettingKeys = Array.isArray(source.clearSettingKeys)
    ? source.clearSettingKeys.map((key) => normalizeText(key)).filter(Boolean)
    : [accessTokenKey, expiresAtKey].filter(Boolean);

  if (!provider) {
    throw new Error('OAuth bearer-store provider is required');
  }
  if (!resourceId) {
    throw new Error('OAuth bearer-store resourceId is required');
  }

  const explicitAccessToken = normalizeText(currentSettings[accessTokenKey]);
  const explicitExpiresAt = expiresAtKey ? normalizeText(currentSettings[expiresAtKey]) : '';
  const existingGrantId = normalizeText(currentChannel.oauthGrantId);
  const canPersistToChannel = !!normalizeText(currentChannel.id);

  let oauthGrantId = existingGrantId;
  let oauthAccountId = normalizeText(currentChannel.oauthAccountId);
  let grant =
    !explicitAccessToken && existingGrantId ? await getOauthGrantById(existingGrantId) : null;

  if (explicitAccessToken && canPersistToChannel) {
    const accountInput = asPlainObject(
      buildAccountInput
        ? buildAccountInput({
            channel: currentChannel,
            settings: currentSettings,
            accessToken: explicitAccessToken,
          })
        : {},
    );
    const metadata = asPlainObject(
      buildMetadata
        ? buildMetadata({
            channel: currentChannel,
            settings: currentSettings,
            accessToken: explicitAccessToken,
          })
        : {},
    );
    const account = await upsertOauthAccount({
      provider,
      providerAccountId:
        normalizeText(accountInput.providerAccountId) || normalizeText(currentChannel.id),
      email: normalizeText(accountInput.email).toLowerCase(),
      displayName:
        normalizeText(accountInput.displayName) ||
        normalizeText(currentChannel.accountLabel) ||
        normalizeText(currentChannel.label) ||
        provider,
      metadata,
      status: CHANNEL_STATUSES.ACTIVE,
    });
    grant = await upsertOauthGrant({
      id: existingGrantId,
      provider,
      accountId: String(account && account._id ? account._id : ''),
      clientKey: normalizeText(source.clientKey),
      resourceType,
      resourceId,
      grantedScopes,
      requiredScopes,
      accessToken: explicitAccessToken,
      expiresAt: explicitExpiresAt,
      metadata,
      status: CHANNEL_STATUSES.ACTIVE,
      lastUsedAt: new Date(),
    });
    oauthGrantId = String(grant && grant._id ? grant._id : '');
    oauthAccountId = String(account && account._id ? account._id : '');
    await updateChannelOauthState(
      currentChannel.id,
      Object.fromEntries(clearSettingKeys.map((key) => [key, ''])),
      {
        oauthProvider: provider,
        oauthAccountId,
        oauthGrantId,
      },
    );
  } else if (!grant && existingGrantId) {
    grant = await getOauthGrantById(existingGrantId);
  }

  const mergedSettings = {
    ...currentSettings,
    [accessTokenKey]: explicitAccessToken || normalizeText(grant && grant.accessToken),
  };
  if (expiresAtKey) {
    mergedSettings[expiresAtKey] =
      explicitExpiresAt || normalizeText(grant && grant.expiresAt);
  }

  if (oauthGrantId) {
    await updateOauthGrant(oauthGrantId, {
      accessToken: normalizeText(mergedSettings[accessTokenKey]),
      ...(expiresAtKey ? { expiresAt: normalizeText(mergedSettings[expiresAtKey]) } : {}),
      lastUsedAt: new Date(),
      lastError: '',
      status: CHANNEL_STATUSES.ACTIVE,
      metadata: asPlainObject(
        buildMetadata
          ? buildMetadata({
              channel: currentChannel,
              settings: mergedSettings,
              accessToken: normalizeText(mergedSettings[accessTokenKey]),
            })
          : {},
      ),
    });
  }

  return {
    settings: mergedSettings,
    grant,
    oauthGrantId,
    oauthAccountId,
    oauthProvider: provider,
  };
}
