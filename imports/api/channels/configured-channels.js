import { getDb } from '../../../lib/db.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  findSettingsDocByChannelId,
  getSettingsContextUserId,
  getSettingsDoc,
  listSettingsDocs,
} from '../settings/index.js';
import { normalizeChannelLabel } from './mentioning.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function listDocChannels(settingsDoc) {
  return Array.isArray(settingsDoc && settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels.slice()
    : [];
}

export async function getChannelSettingsContextFromSource(input) {
  const source = asPlainObject(input);
  const explicitUserId = normalizeText(
    source.settingsUserId || source.ownerUserId || source.userId,
  );
  if (explicitUserId) {
    return { userId: explicitUserId };
  }

  const sheetDocumentId = normalizeText(source.sheetDocumentId);
  if (!sheetDocumentId) return null;

  try {
    const row = getDb('state')
      .prepare(`
        SELECT COALESCE(json_extract(doc, '$.ownerUserId'), '') AS ownerUserId
        FROM documents
        WHERE collection_name = 'sheets'
          AND id = ?
        LIMIT 1
      `)
      .get(sheetDocumentId);
    const ownerUserId = normalizeText(row && row.ownerUserId);
    return ownerUserId ? { userId: ownerUserId } : null;
  } catch (_error) {
    return null;
  }
}

export async function listConfiguredChannels(contextOrOptions = null) {
  const userId = getSettingsContextUserId(contextOrOptions);
  if (userId) {
    return listDocChannels(await getSettingsDoc({ userId }));
  }
  const settingsDocs = await listSettingsDocs();
  return settingsDocs.flatMap((settingsDoc) => listDocChannels(settingsDoc));
}

export async function listConfiguredChannelsByConnectorId(
  connectorId,
  contextOrOptions = null,
  options = {},
) {
  const normalizedConnectorId = normalizeText(connectorId);
  const includeDisabled = options && options.includeDisabled === true;
  const channels = await listConfiguredChannels(contextOrOptions);
  return channels.filter((channel) => {
    if (!channel) return false;
    if (!includeDisabled && channel.enabled === false) return false;
    return normalizeText(channel.connectorId || channel.type) === normalizedConnectorId;
  });
}

export async function findConfiguredChannelByConnectorId(
  connectorId,
  options = {},
) {
  const source = asPlainObject(options);
  const channels = await listConfiguredChannelsByConnectorId(
    connectorId,
    source.contextOrOptions || null,
    { includeDisabled: source.includeDisabled === true },
  );
  const channelId = normalizeText(source.channelId);
  const preferredLabel = normalizeChannelLabel(source.preferredLabel);
  const preferChannel =
    typeof source.preferChannel === 'function' ? source.preferChannel : null;

  if (channelId) {
    const exactById = channels.find(
      (channel) => normalizeText(channel && channel.id) === channelId,
    );
    if (exactById) return exactById;
  }

  if (preferredLabel) {
    const exactByLabel = channels.find(
      (channel) => normalizeChannelLabel(channel && channel.label) === preferredLabel,
    );
    if (exactByLabel) return exactByLabel;
  }

  if (preferChannel) {
    const preferred = channels.find((channel) => preferChannel(channel));
    if (preferred) return preferred;
  }

  return channels[0] || null;
}

export async function findConfiguredChannelById(channelId) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) return null;
  const settingsDoc = await findSettingsDocByChannelId(normalizedChannelId);
  if (!settingsDoc) return null;
  return (
    listDocChannels(settingsDoc).find(
      (channel) => normalizeText(channel && channel.id) === normalizedChannelId,
    ) || null
  );
}

export async function updateConfiguredChannelRecord(
  channelId,
  metaPatch = {},
  settingsPatch = {},
) {
  const normalizedChannelId = normalizeText(channelId);
  if (!normalizedChannelId) return null;
  const settingsDoc = await findSettingsDocByChannelId(normalizedChannelId);
  if (!settingsDoc) return null;

  const metaSet = Object.fromEntries(
    Object.keys(asPlainObject(metaPatch)).map((key) => [
      `communicationChannels.$.${key}`,
      metaPatch[key],
    ]),
  );
  const settingsSet = Object.fromEntries(
    Object.keys(asPlainObject(settingsPatch)).map((key) => [
      `communicationChannels.$.settings.${key}`,
      settingsPatch[key],
    ]),
  );

  await AppSettings.updateAsync(
    {
      _id: String((settingsDoc && settingsDoc._id) || DEFAULT_SETTINGS_ID),
      'communicationChannels.id': normalizedChannelId,
    },
    {
      $set: {
        ...metaSet,
        ...settingsSet,
        updatedAt: new Date(),
      },
    },
  );

  return settingsDoc;
}
