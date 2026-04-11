import { defineModel } from '../../../lib/orm.js';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import {
  getAvailableCardProviderBlueprints,
  getCardProviderBlueprintById,
} from '../channels/extensions/card-provider/registry.js';
import {
  getAvailableSocialProviderBlueprints,
  getSocialProviderBlueprintById,
} from '../channels/extensions/social-provider/registry.js';
import { getRegisteredChannelConnectorById } from '../channels/connectors/index.js';
import { getRegisteredChannelHandlerById } from '../channels/server/handlers/index.js';

export const ChannelPackageDefinitions = defineModel('channel_package_definitions');

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeStringArray(values) {
  return (Array.isArray(values) ? values : [])
    .map((item) => normalizeText(item))
    .filter(Boolean);
}

function normalizeFeatureFlags(features) {
  const source = asPlainObject(features);
  const normalized = {};
  Object.keys(source).forEach((key) => {
    normalized[String(key)] = !!source[key];
  });
  return normalized;
}

function buildPackageId(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function sanitizeConnector(connector) {
  const source = asPlainObject(connector);
  if (!source.id) return null;
  return {
    id: normalizeText(source.id),
    type: normalizeText(source.type),
    name: normalizeText(source.name),
    description: normalizeText(source.description),
    packageName: normalizeText(source.packageName),
    providerTemplate: normalizeText(source.providerTemplate),
    providerFeatures: normalizeFeatureFlags(source.providerFeatures),
    capabilities: asPlainObject(source.capabilities),
    settingsFields: Array.isArray(source.settingsFields) ? source.settingsFields : [],
    mentioningFormulas: normalizeStringArray(source.mentioningFormulas),
    help: normalizeStringArray(source.help),
  };
}

function sanitizeHandler(handler) {
  const source = asPlainObject(handler);
  if (!source.id) return null;
  return {
    id: normalizeText(source.id),
    name: normalizeText(source.name),
    summary: normalizeText(source.summary),
    docs: normalizeStringArray(source.docs),
    providerTemplate: normalizeText(source.providerTemplate),
    providerFeatures: normalizeFeatureFlags(source.providerFeatures),
    capabilities: asPlainObject(source.capabilities),
    popularMethods: normalizeStringArray(source.popularMethods),
  };
}

export function normalizeChannelPackage(input) {
  const source = asPlainObject(input);
  const manifest = asPlainObject(source.manifest);
  const blueprint = asPlainObject(source.blueprint);
  const connector = sanitizeConnector(source.connector);
  const handler = sanitizeHandler(source.handler);
  const packageId = buildPackageId(
    manifest.id || blueprint.id || source.id || connector?.id || handler?.id || blueprint.providerKey,
  );
  if (!packageId) {
    throw new AppError('channel-package-invalid', 'Channel package is missing an id');
  }
  const title = normalizeText(
    manifest.title || blueprint.name || connector?.name || handler?.name || packageId,
  );
  const connectorId = normalizeText(
    manifest.connectorId || blueprint.connectorId || connector?.id || handler?.id,
  );
  const providerTemplate = normalizeText(
    manifest.providerTemplate || blueprint.providerTemplate || connector?.providerTemplate || handler?.providerTemplate || 'channel',
  );
  return {
    manifest: {
      format: 'metacells-hub-package',
      kind: 'channel',
      id: packageId,
      packageVersion: Number(manifest.packageVersion || manifest.version) || 1,
      title,
      description: normalizeText(
        manifest.description || blueprint.summary || connector?.description || handler?.summary,
      ),
      tags: normalizeStringArray(manifest.tags),
      connectorId,
      providerKey: normalizeText(manifest.providerKey || blueprint.providerKey || blueprint.provider),
      providerTemplate,
      exportedAt: normalizeText(manifest.exportedAt) || new Date().toISOString(),
    },
    blueprint: {
      id: normalizeText(blueprint.id || packageId),
      connectorId,
      providerKey: normalizeText(blueprint.providerKey || blueprint.provider || packageId),
      name: normalizeText(blueprint.name || title),
      provider: normalizeText(blueprint.provider || title),
      providerTemplate,
      status: normalizeText(blueprint.status || 'blueprint'),
      maturity: normalizeText(blueprint.maturity || blueprint.status || 'planned'),
      docs: normalizeStringArray(blueprint.docs),
      summary: normalizeText(blueprint.summary || manifest.description),
      popularMethods: normalizeStringArray(blueprint.popularMethods),
      entities: normalizeStringArray(blueprint.entities),
      features: normalizeFeatureFlags(
        blueprint.features ||
          connector?.providerFeatures ||
          handler?.providerFeatures,
      ),
      notes: normalizeStringArray(blueprint.notes),
    },
    connector,
    handler,
    metadata: {
      executableBuiltIn:
        !!(connectorId && getRegisteredChannelConnectorById(connectorId) && getRegisteredChannelHandlerById(connectorId)),
      activationConnectorId:
        normalizeText(source.metadata && source.metadata.activationConnectorId) || connectorId,
    },
  };
}

function getBlueprintById(providerId) {
  return getCardProviderBlueprintById(providerId) || getSocialProviderBlueprintById(providerId);
}

function getAllAvailableBlueprints() {
  return []
    .concat(getAvailableCardProviderBlueprints())
    .concat(getAvailableSocialProviderBlueprints());
}

export function exportChannelBlueprintPackage(providerId) {
  const blueprint = getBlueprintById(providerId);
  if (!blueprint) {
    throw new AppError('channel-package-not-found', `Unknown channel blueprint: ${providerId}`);
  }
  const connectorId = normalizeText(blueprint.connectorId);
  const connector = connectorId ? getRegisteredChannelConnectorById(connectorId) : null;
  const handler = connectorId ? getRegisteredChannelHandlerById(connectorId) : null;
  return normalizeChannelPackage({
    manifest: {
      id: blueprint.id,
      title: blueprint.name,
      description: blueprint.summary,
      packageVersion: 1,
      tags: ['channel', 'card-provider', normalizeText(blueprint.providerKey)],
      connectorId: blueprint.connectorId,
      providerKey: blueprint.providerKey,
      providerTemplate: blueprint.providerTemplate,
      exportedAt: new Date().toISOString(),
    },
    blueprint,
    connector,
    handler,
  });
}

async function upsertChannelPackageDefinition(normalizedPackage, publishState = 'installed') {
  const pkg = normalizeChannelPackage(normalizedPackage);
  const existing = await ChannelPackageDefinitions.findOneAsync({
    'manifest.id': pkg.manifest.id,
  });
  const payload = {
    manifest: pkg.manifest,
    blueprint: pkg.blueprint,
    connector: pkg.connector,
    handler: pkg.handler,
    metadata: pkg.metadata,
    publishState: normalizeText(publishState || 'installed').toLowerCase() || 'installed',
  };
  if (existing && existing._id) {
    await ChannelPackageDefinitions.updateAsync(existing._id, { $set: payload });
    return ChannelPackageDefinitions.findByIdAsync(existing._id);
  }
  return ChannelPackageDefinitions.createAsync(payload);
}

registerMethods({
  async 'channelPackages.exportBlueprintPackage'(providerId) {
    check(providerId, String);
    return exportChannelBlueprintPackage(providerId);
  },

  async 'channelPackages.previewImportPackage'(pkg) {
    check(pkg, Object);
    const normalized = normalizeChannelPackage(pkg);
    return {
      package: normalized,
      installable: normalized.metadata.executableBuiltIn,
      mode: normalized.metadata.executableBuiltIn ? 'activate-built-in' : 'metadata-only',
    };
  },

  async 'channelPackages.importPackage'(input) {
    check(input, {
      package: Object,
      publishState: Match.Maybe(String),
    });
    const normalized = normalizeChannelPackage(input.package || {});
    const record = await upsertChannelPackageDefinition(
      normalized,
      normalizeText(input.publishState || 'installed'),
    );
    return {
      definition: record,
      package: normalized,
      installable: normalized.metadata.executableBuiltIn,
      mode: normalized.metadata.executableBuiltIn ? 'activate-built-in' : 'metadata-only',
    };
  },

  async 'channelPackages.listLocalPackages'() {
    return ChannelPackageDefinitions.find({}, { sort: { updatedAt: -1, _id: -1 } }).fetchAsync();
  },

  async 'channelPackages.listAvailableBlueprints'() {
    return getAllAvailableBlueprints();
  },

  async 'channelPackages.removePackage'(packageId) {
    check(packageId, String);
    const normalizedPackageId = normalizeText(packageId);
    if (!normalizedPackageId) {
      throw new AppError('channel-package-invalid', 'Package id is required');
    }
    const existing = await ChannelPackageDefinitions.findOneAsync({
      'manifest.id': normalizedPackageId,
    });
    if (!existing || !existing._id) {
      throw new AppError('channel-package-not-found', 'Installed channel package not found');
    }
    await ChannelPackageDefinitions.removeAsync(existing._id);
    return { ok: true, packageId: normalizedPackageId };
  },
});
