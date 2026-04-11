import { defineModel } from '../../../lib/orm.js';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import {
  getRegisteredAIProviders,
  getRegisteredAIProviderById,
} from './providers/index.js';
import {
  getRegisteredChannelConnectorById,
} from '../channels/connectors/index.js';
import {
  DEFAULT_AI_PROVIDERS,
  DEFAULT_CHANNEL_CONNECTORS,
  DEFAULT_JOB_SETTINGS,
} from './client-defaults.js';
import { debugLog } from '../../lib/debug-log.js';

export { DEFAULT_AI_PROVIDERS, DEFAULT_CHANNEL_CONNECTORS, DEFAULT_JOB_SETTINGS };

export const AppSettings = defineModel('app_settings');

export const DEFAULT_SETTINGS_ID = 'default';
export const DEFAULT_ACTIVE_AI_PROVIDER =
  getRegisteredAIProviderById('openai');
export const DEFAULT_LM_STUDIO_PROVIDER =
  getRegisteredAIProviderById('lm-studio');
const DEFAULT_MARKETPLACE_URL = 'https://hub.metacells.dev';
export const DEFAULT_HUB_PUBLISH_SETTINGS = {
  apiBaseUrl: DEFAULT_MARKETPLACE_URL,
  username: '',
  password: '',
  token: '',
};
export const DEFAULT_WORKBOOK_UI_SETTINGS = {
  theme: 'light',
  showDebugConsole: false,
};
let cachedJobSettings = { ...DEFAULT_JOB_SETTINGS };
let cachedActiveAIProviderType = String(
  DEFAULT_ACTIVE_AI_PROVIDER?.type || DEFAULT_AI_PROVIDERS[0]?.type || '',
);

function getContainerHostAlias() {
  return String(process.env.METACELLS_CONTAINER_HOST_ALIAS || '').trim();
}

function rewriteLoopbackBaseUrl(rawUrl) {
  const baseUrl = String(rawUrl || '').trim();
  const alias = getContainerHostAlias();
  if (!baseUrl || !alias) return baseUrl;

  try {
    const parsed = new URL(baseUrl);
    const host = String(parsed.hostname || '').trim().toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]') {
      return baseUrl;
    }
    parsed.hostname = alias;
    return parsed.toString().replace(/\/$/, '');
  } catch (error) {
    return baseUrl;
  }
}

function getDefaultProviderByType(type) {
  const target = String(type || '');
  return (
    DEFAULT_AI_PROVIDERS.find(
      (provider) => provider && provider.type === target,
    ) ||
    DEFAULT_AI_PROVIDERS[0] ||
    null
  );
}

const CAPABILITY_ALIASES = {
  text2text: ['text2text', 'chat', 'textGeneration'],
  image2text: ['image2text', 'vision', 'imageUnderstanding'],
  text2image: ['text2image', 'imageGeneration'],
  text2video: ['text2video', 'videoGeneration'],
  text2audio: ['text2audio', 'audioGeneration'],
  text2embedding: ['text2embedding', 'embeddingGeneration'],
  imageGeneration: ['imageGeneration', 'text2image'],
  videoGeneration: ['videoGeneration', 'text2video'],
  audioGeneration: ['audioGeneration', 'text2audio'],
  embeddingGeneration: ['embeddingGeneration', 'text2embedding'],
};

function getCapabilityAliases(capabilityKey) {
  const normalized = String(capabilityKey || '').trim();
  if (!normalized) return [];
  return Array.from(new Set(CAPABILITY_ALIASES[normalized] || [normalized]));
}

function providerLooksConfigured(provider) {
  const source = provider && typeof provider === 'object' ? provider : null;
  if (!source) return false;
  const rawBaseUrl = String(source.baseUrl || '').trim();
  if (!rawBaseUrl) return false;
  try {
    const hostname = String(new URL(rawBaseUrl).hostname || '')
      .trim()
      .toLowerCase();
    if (!hostname) return false;
    if (
      hostname === 'ai-gateway.company.com' ||
      hostname.endsWith('.example.com') ||
      hostname.endsWith('.example.internal') ||
      hostname === 'example.com' ||
      hostname === 'example.internal'
    ) {
      return false;
    }
  } catch (_error) {
    return false;
  }
  return true;
}

function cloneObject(value, fallback = {}) {
  const source = value && typeof value === 'object' ? value : fallback;
  return JSON.parse(JSON.stringify(source && typeof source === 'object' ? source : {}));
}

function normalizeCapabilities(capabilities, fallbackCapabilities) {
  const source = capabilities && typeof capabilities === 'object' ? capabilities : {};
  const fallback =
    fallbackCapabilities && typeof fallbackCapabilities === 'object' ? fallbackCapabilities : {};
  const keys = Array.from(
    new Set([...Object.keys(fallback), ...Object.keys(source)]),
  );
  const next = {};
  keys.forEach((key) => {
    const candidate =
      source[key] && typeof source[key] === 'object'
        ? cloneObject(source[key])
        : fallback[key] && typeof fallback[key] === 'object'
          ? cloneObject(fallback[key])
          : null;
    if (!candidate) return;
    next[key] = candidate;
    getCapabilityAliases(key).forEach((aliasKey) => {
      if (!next[aliasKey]) {
        next[aliasKey] = cloneObject(candidate);
      }
    });
  });
  return next;
}

function pickProviderModelIds(provider) {
  const models = [];
  const source = provider && typeof provider === 'object' ? provider : {};
  if (Array.isArray(source.availableModels)) {
    source.availableModels.forEach((item) => {
      const modelId = String(item || '').trim();
      if (modelId) models.push(modelId);
    });
  }
  if (source.capabilities && typeof source.capabilities === 'object') {
    Object.values(source.capabilities).forEach((capability) => {
      if (!capability || typeof capability !== 'object') return;
      const capabilityModel = String(
        capability.defaultModelId || capability.model || '',
      ).trim();
      if (capabilityModel) models.push(capabilityModel);
      (Array.isArray(capability.models) ? capability.models : []).forEach((item) => {
        const modelId = String(item || '').trim();
        if (modelId) models.push(modelId);
      });
    });
  }
  return Array.from(new Set(models));
}

function buildInstalledProviderFields(providerRecord) {
  const fields = [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: String(
        (providerRecord && providerRecord.baseUrl) || 'http://127.0.0.1:0000',
      ).trim(),
    },
    {
      key: 'model',
      label: 'Model',
      type: 'text',
      placeholder: String(
        (providerRecord && providerRecord.defaultModelId) || '',
      ).trim() || 'model-id',
    },
  ];
  if (providerRecord && providerRecord.auth && providerRecord.auth.apiKey === true) {
    fields.push({
      key: 'apiKey',
      label: 'API key',
      type: 'password',
      placeholder: 'secret',
    });
  }
  return fields;
}

function normalizeInstalledProviderPackageRecord(definition, runtimeState) {
  const pkg = definition && typeof definition === 'object' ? definition : {};
  const provider = pkg.provider && typeof pkg.provider === 'object' ? pkg.provider : {};
  const runtime = pkg.runtime && typeof pkg.runtime === 'object' ? pkg.runtime : {};
  const network = runtime.network && typeof runtime.network === 'object' ? runtime.network : {};
  const state = runtimeState && typeof runtimeState === 'object' ? runtimeState : {};
  const availableModels = pickProviderModelIds(provider);
  const primaryModel =
    String(provider.defaultModelId || '').trim() ||
    availableModels[0] ||
    '';
  const baseUrl = String(state.baseUrl || provider.baseUrl || pkg.metadata?.baseUrl || '').trim();
  const name = String(provider.name || pkg.manifest?.title || provider.id || '').trim();
  return {
    id: String(provider.id || '').trim(),
    packageId: String(pkg.manifest?.id || '').trim(),
    packageTitle: String(pkg.manifest?.title || name).trim(),
    sourceKind: 'package',
    sourceType: 'local',
    name,
    type: String(provider.type || '').trim(),
    baseUrl,
    model: primaryModel,
    defaultModelId: primaryModel,
    apiKey: '',
    enabled: provider.enabled !== false,
    availableModels,
    credentialLinks: [],
    credentialSteps: [],
    fields: buildInstalledProviderFields({
      ...provider,
      baseUrl,
      defaultModelId: primaryModel,
    }),
    capabilities: normalizeCapabilities(provider.capabilities),
    runtimeState: {
      status: String(state.status || 'installed').trim(),
      host: String(state.host || network.host || '').trim(),
      port: Number(state.port || network.preferredPort || 0) || 0,
      baseUrl,
      lastHealthStatus: String(state.lastHealthStatus || '').trim(),
      lastHealthError: String(state.lastHealthError || '').trim(),
      lastHealthAt: state.lastHealthAt || null,
    },
  };
}

async function listAvailableAIProviders() {
  const builtInProviders = getRegisteredAIProviders().map((provider) =>
    normalizeProvider(provider, provider),
  );
  try {
    const { ProviderPackageDefinitions, ProviderRuntimeStates } = await import('../provider-packages/index.js');
    const [definitions, runtimeStates] = await Promise.all([
      ProviderPackageDefinitions.find(
        {},
        { sort: { updatedAt: -1, _id: -1 } },
      ).fetchAsync(),
      ProviderRuntimeStates.find({}).fetchAsync(),
    ]);
    const runtimeByPackageId = new Map(
      (Array.isArray(runtimeStates) ? runtimeStates : []).map((item) => [
        String(item && item.packageId ? item.packageId : '').trim(),
        item,
      ]),
    );
    const installedProviders = (Array.isArray(definitions) ? definitions : [])
      .map((definition) =>
        normalizeInstalledProviderPackageRecord(
          definition,
          runtimeByPackageId.get(String(definition?.manifest?.id || '').trim()) || null,
        ),
      )
      .filter((item) => item && item.id);
    const seenIds = new Set();
    return installedProviders
      .concat(builtInProviders)
      .filter((provider) => {
        const providerId = String(provider && provider.id ? provider.id : '').trim();
        if (!providerId || seenIds.has(providerId)) return false;
        seenIds.add(providerId);
        return true;
      });
  } catch (_error) {
    return builtInProviders;
  }
}

function normalizeProvider(provider, fallback) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const base = fallback || DEFAULT_AI_PROVIDERS[0] || {};
  return {
    id: String(source.id || base.id || '').trim(),
    name: String(source.name || base.name || '').trim(),
    type: String(source.type || base.type || '').trim(),
    baseUrl: String(source.baseUrl || base.baseUrl || '').trim(),
    model: String(source.model || base.model || '').trim(),
    apiKey: String(source.apiKey || '').trim(),
    enabled: source.enabled !== false,
    packageId: String(source.packageId || base.packageId || '').trim(),
    packageTitle: String(source.packageTitle || base.packageTitle || '').trim(),
    sourceKind: String(source.sourceKind || base.sourceKind || 'built-in').trim(),
    sourceType: String(source.sourceType || base.sourceType || 'remote').trim(),
    defaultModelId: String(source.defaultModelId || base.defaultModelId || source.model || base.model || '').trim(),
    availableModels: Array.isArray(base.availableModels)
      ? Array.from(
          new Set(
            []
              .concat(base.availableModels || [])
              .concat(Array.isArray(source.availableModels) ? source.availableModels : []),
          ),
        )
      : Array.isArray(source.availableModels)
        ? source.availableModels.slice()
        : [],
    credentialLinks: Array.isArray(source.credentialLinks)
      ? source.credentialLinks.slice()
      : Array.isArray(base.credentialLinks)
        ? base.credentialLinks.slice()
        : [],
    credentialSteps: Array.isArray(source.credentialSteps)
      ? source.credentialSteps.slice()
      : Array.isArray(base.credentialSteps)
        ? base.credentialSteps.slice()
        : [],
    fields: Array.isArray(source.fields)
      ? source.fields.slice()
      : Array.isArray(base.fields)
        ? base.fields.slice()
        : [],
    capabilities: normalizeCapabilities(source.capabilities, base.capabilities),
    runtimeState:
      source.runtimeState && typeof source.runtimeState === 'object'
        ? cloneObject(source.runtimeState)
        : base.runtimeState && typeof base.runtimeState === 'object'
          ? cloneObject(base.runtimeState)
          : null,
  };
}

function normalizeProviders(providers, catalog = DEFAULT_AI_PROVIDERS) {
  const input = Array.isArray(providers) ? providers : [];
  const availableProviders = Array.isArray(catalog) && catalog.length ? catalog : DEFAULT_AI_PROVIDERS;
  const byId = new Map();
  const byType = new Map();
  const typeCounts = availableProviders.reduce((acc, provider) => {
    const type = String(provider && provider.type ? provider.type : '');
    if (!type) return acc;
    acc[type] = (acc[type] || 0) + 1;
    return acc;
  }, {});

  for (let i = 0; i < input.length; i += 1) {
    const provider = input[i];
    if (!provider || typeof provider !== 'object') continue;
    if (provider.id) byId.set(String(provider.id), provider);
    if (provider.type && typeCounts[String(provider.type)] === 1) {
      byType.set(String(provider.type), provider);
    }
  }

  const normalized = availableProviders.map((provider) => {
    const matched = byId.get(provider.id) || byType.get(provider.type) || null;
    return normalizeProvider(matched, provider);
  });
  input.forEach((provider) => {
    const providerId = String(provider && provider.id ? provider.id : '').trim();
    if (!providerId) return;
    const exists = normalized.some((item) => item && item.id === providerId);
    if (!exists) {
      normalized.push(normalizeProvider(provider, provider));
    }
  });
  return normalized;
}

async function getNormalizedSettingsDoc(rawSettings) {
  const settings = rawSettings && typeof rawSettings === 'object' ? rawSettings : {};
  const availableAIProviders = await listAvailableAIProviders();
  return {
    ...settings,
    aiProviders: normalizeProviders(settings.aiProviders, availableAIProviders),
    availableAIProviders,
  };
}

async function findProviderInCatalog(providerId, providerType) {
  const availableProviders = await listAvailableAIProviders();
  const normalizedProviderId = String(providerId || '').trim();
  const normalizedProviderType = String(providerType || '').trim();
  return (
    availableProviders.find((item) => item && item.id === normalizedProviderId) ||
    availableProviders.find((item) => item && item.type === normalizedProviderType) ||
    getRegisteredAIProviderById(normalizedProviderId) ||
    getDefaultProviderByType(normalizedProviderType)
  );
}

function providerSupportsCapability(provider, capabilityKey) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const aliases = getCapabilityAliases(capabilityKey);
  const hasExplicitCapability = aliases.some((key) => {
    const capability = capabilities[key];
    return capability && typeof capability === 'object';
  });
  if (
    !hasExplicitCapability &&
    aliases.some(
      (key) => key === 'text2text' || key === 'chat' || key === 'textGeneration',
    )
  ) {
    return true;
  }
  return aliases.some((key) => {
    const capability = capabilities[key];
    return !!(capability && typeof capability === 'object' && capability.enabled === true);
  });
}

function stableStringify(value) {
  return JSON.stringify(value == null ? null : value);
}

function createDefaultSettingsDoc() {
  const now = new Date();
  return {
    _id: DEFAULT_SETTINGS_ID,
    aiProviders: normalizeProviders(DEFAULT_AI_PROVIDERS),
    activeAIProviderId: String(
      DEFAULT_ACTIVE_AI_PROVIDER?.id || DEFAULT_AI_PROVIDERS[0]?.id || '',
    ),
    communicationChannels: [],
    jobSettings: { ...DEFAULT_JOB_SETTINGS },
    hubPublish: normalizeHubPublishSettings(DEFAULT_HUB_PUBLISH_SETTINGS),
    workbookUi: normalizeWorkbookUiSettings(DEFAULT_WORKBOOK_UI_SETTINGS),
    createdAt: now,
    updatedAt: now,
  };
}

function getDefaultChannelConnectorById(connectorId) {
  const target = String(connectorId || '');
  return (
    DEFAULT_CHANNEL_CONNECTORS.find(
      (connector) => connector && connector.id === target,
    ) || null
  );
}

function normalizeChannelSettings(connector, settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  const fields = Array.isArray(connector && connector.settingsFields)
    ? connector.settingsFields
    : [];
  const next = {};

  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    const key = String(field.key || '');
    next[key] = Object.prototype.hasOwnProperty.call(source, key)
      ? source[key]
      : field.defaultValue == null
        ? ''
        : field.defaultValue;
  }

  return next;
}

function normalizeChannels(channels) {
  const input = Array.isArray(channels) ? channels : [];
  return input
    .filter((channel) => channel && typeof channel === 'object')
    .map((channel) => {
      const connector = getRegisteredChannelConnectorById(
        channel.connectorId || channel.type,
      );
      if (!connector) return null;
      return {
        id: String(channel.id || '').trim(),
        connectorId: connector.id,
        type: connector.type,
        label: String(channel.label || connector.name || '').trim(),
        packageId: String(channel.packageId || '').trim(),
        packageTitle: String(channel.packageTitle || '').trim(),
        enabled: channel.enabled !== false,
        status: String(channel.status || 'pending').trim(),
        settings: normalizeChannelSettings(connector, channel.settings),
        lastTestMessage: String(channel.lastTestMessage || '').trim(),
        lastTestAt: channel.lastTestAt || null,
        lastSeenUid: Number.isFinite(Number(channel.lastSeenUid))
          ? Number(channel.lastSeenUid)
          : 0,
        lastEventId: String(channel.lastEventId || '').trim(),
        lastEventPreview:
          channel.lastEventPreview &&
          typeof channel.lastEventPreview === 'object'
            ? { ...channel.lastEventPreview }
            : null,
        lastEventAt: channel.lastEventAt || null,
        lastPolledAt: channel.lastPolledAt || null,
        watchError: String(channel.watchError || '').trim(),
        createdAt: channel.createdAt || null,
        updatedAt: channel.updatedAt || null,
      };
    })
    .filter(Boolean);
}

function normalizeJobSettings(jobSettings) {
  const source =
    jobSettings && typeof jobSettings === 'object' ? jobSettings : {};
  return {
    workerEnabled: source.workerEnabled !== false,
    aiChatConcurrency: Math.max(
      1,
      parseInt(source.aiChatConcurrency, 10) ||
        DEFAULT_JOB_SETTINGS.aiChatConcurrency,
    ),
    aiChatMaxAttempts: Math.max(
      1,
      parseInt(source.aiChatMaxAttempts, 10) ||
        DEFAULT_JOB_SETTINGS.aiChatMaxAttempts,
    ),
    aiChatRetryDelayMs: Math.max(
      250,
      parseInt(source.aiChatRetryDelayMs, 10) ||
        DEFAULT_JOB_SETTINGS.aiChatRetryDelayMs,
    ),
    aiChatTimeoutMs: Math.max(
      1000,
      parseInt(source.aiChatTimeoutMs, 10) ||
        DEFAULT_JOB_SETTINGS.aiChatTimeoutMs,
    ),
    aiChatLeaseTimeoutMs: Math.max(
      1000,
      parseInt(source.aiChatLeaseTimeoutMs, 10) ||
        DEFAULT_JOB_SETTINGS.aiChatLeaseTimeoutMs,
    ),
    aiChatHeartbeatIntervalMs: Math.max(
      500,
      parseInt(source.aiChatHeartbeatIntervalMs, 10) ||
        DEFAULT_JOB_SETTINGS.aiChatHeartbeatIntervalMs,
    ),
    fileExtractConcurrency: Math.max(
      1,
      parseInt(source.fileExtractConcurrency, 10) ||
        DEFAULT_JOB_SETTINGS.fileExtractConcurrency,
    ),
    fileExtractMaxAttempts: Math.max(
      1,
      parseInt(source.fileExtractMaxAttempts, 10) ||
        DEFAULT_JOB_SETTINGS.fileExtractMaxAttempts,
    ),
    fileExtractRetryDelayMs: Math.max(
      250,
      parseInt(source.fileExtractRetryDelayMs, 10) ||
        DEFAULT_JOB_SETTINGS.fileExtractRetryDelayMs,
    ),
    fileExtractTimeoutMs: Math.max(
      1000,
      parseInt(source.fileExtractTimeoutMs, 10) ||
        DEFAULT_JOB_SETTINGS.fileExtractTimeoutMs,
    ),
    fileExtractLeaseTimeoutMs: Math.max(
      1000,
      parseInt(source.fileExtractLeaseTimeoutMs, 10) ||
        DEFAULT_JOB_SETTINGS.fileExtractLeaseTimeoutMs,
    ),
    fileExtractHeartbeatIntervalMs: Math.max(
      500,
      parseInt(source.fileExtractHeartbeatIntervalMs, 10) ||
        DEFAULT_JOB_SETTINGS.fileExtractHeartbeatIntervalMs,
    ),
  };
}

function normalizeHubPublishSettings(hubPublish) {
  const source =
    hubPublish && typeof hubPublish === 'object' ? hubPublish : {};
  return {
    apiBaseUrl: String(
      source.apiBaseUrl || DEFAULT_HUB_PUBLISH_SETTINGS.apiBaseUrl || '',
    ).trim(),
    username: String(source.username || source.email || '').trim(),
    password: String(source.password || ''),
    token: String(source.token || '').trim(),
  };
}

function normalizeWorkbookUiSettings(workbookUi) {
  const source = workbookUi && typeof workbookUi === 'object' ? workbookUi : {};
  const theme = String(source.theme || DEFAULT_WORKBOOK_UI_SETTINGS.theme || 'light')
    .trim()
    .toLowerCase();
  return {
    theme:
      theme === 'dark' || theme === 'productive'
        ? theme
        : DEFAULT_WORKBOOK_UI_SETTINGS.theme,
    showDebugConsole: source.showDebugConsole === true,
  };
}

function updateCachedJobSettings(jobSettings) {
  cachedJobSettings = normalizeJobSettings(jobSettings);
  return cachedJobSettings;
}

function updateCachedActiveAIProviderType(settingsDoc) {
  const settings =
    settingsDoc && typeof settingsDoc === 'object' ? settingsDoc : {};
  const providers = normalizeProviders(settings.aiProviders);
  const fallbackActiveId = String(
    DEFAULT_ACTIVE_AI_PROVIDER?.id || DEFAULT_AI_PROVIDERS[0]?.id || '',
  );
  const activeId = String(settings.activeAIProviderId || fallbackActiveId);
  const activeProvider =
    providers.find((item) => item && item.id === activeId && item.enabled !== false) ||
    providers.find((item) => item && item.enabled !== false) ||
    normalizeProvider(DEFAULT_AI_PROVIDERS[0], DEFAULT_AI_PROVIDERS[0]);
  cachedActiveAIProviderType = String(
    (activeProvider && activeProvider.type) || '',
  ).trim();
  return cachedActiveAIProviderType;
}

export async function ensureDefaultSettings() {
  const existing = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  if (existing) {
    updateCachedJobSettings(existing.jobSettings);
    updateCachedActiveAIProviderType(existing);
    return existing;
  }

  const doc = createDefaultSettingsDoc();
  try {
    await AppSettings.insertAsync(doc);
    updateCachedJobSettings(doc.jobSettings);
    updateCachedActiveAIProviderType(doc);
    return doc;
  } catch (error) {
    if (!error || String(error.code || '') !== '11000') {
      throw error;
    }
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    if (current) {
      updateCachedJobSettings(current.jobSettings);
      updateCachedActiveAIProviderType(current);
      return current;
    }
    throw error;
  }
}

export async function resetLMStudioBaseUrlInDb() {
  await ensureDefaultSettings();

  const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
  const providers = normalizeProviders(current && current.aiProviders);
  const lmStudioDefault = getDefaultProviderByType('lm_studio');
  const nextProviders = providers.map((provider) => {
    if (provider.type !== 'lm_studio' || !lmStudioDefault) return provider;
    return {
      ...provider,
      id: lmStudioDefault.id,
      name: lmStudioDefault.name,
      type: lmStudioDefault.type,
      baseUrl: lmStudioDefault.baseUrl,
      model: lmStudioDefault.model,
      availableModels: lmStudioDefault.availableModels || [],
      fields: lmStudioDefault.fields || [],
    };
  });

  const fallbackActiveId = String(
    DEFAULT_ACTIVE_AI_PROVIDER?.id || DEFAULT_AI_PROVIDERS[0]?.id || '',
  );
  const nextActiveAIProviderId =
    String((current && current.activeAIProviderId) || '') || fallbackActiveId;

  const providersChanged =
    stableStringify(providers) !== stableStringify(nextProviders);
  const activeProviderChanged =
    String((current && current.activeAIProviderId) || '') !==
    nextActiveAIProviderId;

  if (!providersChanged && !activeProviderChanged) {
    updateCachedActiveAIProviderType({
      ...(current || {}),
      aiProviders: nextProviders,
      activeAIProviderId: nextActiveAIProviderId,
    });
    return String(lmStudioDefault?.baseUrl || '');
  }

  await AppSettings.updateAsync(
    { _id: DEFAULT_SETTINGS_ID },
    {
      $set: {
        aiProviders: nextProviders,
        activeAIProviderId: nextActiveAIProviderId,
        updatedAt: new Date(),
      },
    },
  );

  updateCachedActiveAIProviderType({
    ...(current || {}),
    aiProviders: nextProviders,
    activeAIProviderId: nextActiveAIProviderId,
  });

  return String(lmStudioDefault?.baseUrl || '');
}

export async function getLMStudioBaseUrl() {
  const settings = await ensureDefaultSettings();
  const providers = normalizeProviders(settings.aiProviders);
  const provider = providers.find(
    (item) => item && item.type === 'lm_studio' && item.enabled !== false,
  );
  return rewriteLoopbackBaseUrl(
    (provider && provider.baseUrl) ||
      String(DEFAULT_LM_STUDIO_PROVIDER?.baseUrl || ''),
  );
}

export async function getActiveAIProvider() {
  const rawSettings = await ensureDefaultSettings();
  const settings = await getNormalizedSettingsDoc(rawSettings);
  const providers = normalizeProviders(settings.aiProviders, settings.availableAIProviders);
  const fallbackActiveId = String(
    DEFAULT_ACTIVE_AI_PROVIDER?.id || DEFAULT_AI_PROVIDERS[0]?.id || '',
  );
  const activeId = String(
    (settings && settings.activeAIProviderId) || fallbackActiveId,
  );
  const activeProvider = providers.find(
    (item) => item && item.id === activeId && item.enabled !== false,
  );
  if (activeProvider) {
    return {
      ...activeProvider,
      baseUrl: rewriteLoopbackBaseUrl(activeProvider.baseUrl),
    };
  }
  const fallbackProvider =
    providers.find((item) => item && item.enabled !== false) ||
    normalizeProvider(DEFAULT_AI_PROVIDERS[0], DEFAULT_AI_PROVIDERS[0]);
  return {
    ...fallbackProvider,
    baseUrl: rewriteLoopbackBaseUrl(fallbackProvider.baseUrl),
  };
}

function applyAIProviderOverride(provider, override) {
  const source = provider && typeof provider === 'object' ? provider : null;
  if (!source) return null;
  const selection = override && typeof override === 'object' ? override : {};
  const modelId = String(selection.modelId || '').trim();
  if (!modelId) {
    return {
      ...source,
      baseUrl: rewriteLoopbackBaseUrl(source.baseUrl),
    };
  }
  const capabilities =
    source.capabilities && typeof source.capabilities === 'object'
      ? { ...source.capabilities }
      : {};
  Object.keys(capabilities).forEach((key) => {
    const capability = capabilities[key];
    if (!capability || typeof capability !== 'object') return;
    capabilities[key] = {
      ...capability,
      model: modelId,
      defaultModelId: modelId,
    };
  });
  return {
    ...source,
    model: modelId,
    defaultModelId: modelId,
    capabilities,
    baseUrl: rewriteLoopbackBaseUrl(source.baseUrl),
  };
}

export async function getAIProviderForCapability(capabilityKey, override) {
  const targetCapability = String(capabilityKey || '').trim();
  if (!targetCapability) {
    return getActiveAIProvider();
  }

  const rawSettings = await ensureDefaultSettings();
  const settings = await getNormalizedSettingsDoc(rawSettings);
  const providers = normalizeProviders(settings.aiProviders, settings.availableAIProviders);
  const fallbackActiveId = String(
    DEFAULT_ACTIVE_AI_PROVIDER?.id || DEFAULT_AI_PROVIDERS[0]?.id || '',
  );
  const activeId = String(
    (settings && settings.activeAIProviderId) || fallbackActiveId,
  );
  const activeProvider = providers.find(
    (item) => item && item.id === activeId && item.enabled !== false,
  );
  const requestedProviderId = String(
    override && override.providerId ? override.providerId : '',
  ).trim();
  const requestedProvider =
    requestedProviderId &&
    providers.find(
      (item) => item && item.id === requestedProviderId && item.enabled !== false,
    );
  if (requestedProvider && providerSupportsCapability(requestedProvider, targetCapability)) {
    return applyAIProviderOverride(requestedProvider, override);
  }
  if (activeProvider && providerSupportsCapability(activeProvider, targetCapability)) {
    return applyAIProviderOverride(activeProvider, override);
  }

  const matchedConfiguredProvider = providers.find(
    (item) =>
      item &&
      item.enabled !== false &&
      providerSupportsCapability(item, targetCapability) &&
      providerLooksConfigured(item),
  );

  if (matchedConfiguredProvider) {
    return applyAIProviderOverride(matchedConfiguredProvider, override);
  }

  const matchedProvider = providers.find(
    (item) => item && item.enabled !== false && providerSupportsCapability(item, targetCapability),
  );

  if (matchedProvider) {
    return applyAIProviderOverride(matchedProvider, override);
  }

  return getActiveAIProvider();
}

export async function getJobSettings() {
  const settings = await ensureDefaultSettings();
  return normalizeJobSettings(settings && settings.jobSettings);
}

export async function getHubPublishSettings() {
  const settings = await ensureDefaultSettings();
  return normalizeHubPublishSettings(settings && settings.hubPublish);
}

export async function getWorkbookUiSettings() {
  const settings = await ensureDefaultSettings();
  return normalizeWorkbookUiSettings(settings && settings.workbookUi);
}

export function getJobSettingsSync() {
  return normalizeJobSettings(cachedJobSettings);
}

export function getEffectiveAIChatConcurrencySync() {
  const providerType = String(cachedActiveAIProviderType || '')
    .trim()
    .toLowerCase();
  if (providerType === 'openai' || providerType === 'gemini') {
    return 10;
  }
  return normalizeJobSettings(cachedJobSettings).aiChatConcurrency;
}

export async function initSettings() {
  const settings = await ensureDefaultSettings();
  updateCachedJobSettings(settings && settings.jobSettings);
  updateCachedActiveAIProviderType(settings);
  const resetUrl = await resetLMStudioBaseUrlInDb();
  debugLog('settingsLmStudioBaseUrl', '[settings] lmStudioBaseUrl.reset', resetUrl);
}


registerMethods({
  async 'settings.get'() {
    const doc = await ensureDefaultSettings();
    return getNormalizedSettingsDoc(doc);
  },

  async 'settings.resetLMStudioBaseUrl'() {
    return resetLMStudioBaseUrlInDb();
  },

  async 'settings.upsertAIProvider'(provider) {
    check(provider, {
      id: String,
      name: String,
      type: String,
      baseUrl: String,
      model: Match.Maybe(String),
      apiKey: Match.Maybe(String),
      enabled: Boolean,
    });

    await ensureDefaultSettings();

    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const availableProviders = await listAvailableAIProviders();
    const nextProviders = normalizeProviders(
      current && current.aiProviders,
      availableProviders,
    );
    const fallback = await findProviderInCatalog(provider.id, provider.type);
    const nextProvider = normalizeProvider(provider, fallback);

    const index = nextProviders.findIndex(
      (item) => item && item.id === nextProvider.id,
    );
    if (index === -1) {
      nextProviders.push(nextProvider);
    } else {
      nextProviders[index] = nextProvider;
    }

    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          aiProviders: nextProviders,
          updatedAt: new Date(),
        },
      },
    );
    updateCachedActiveAIProviderType({
      ...(current || {}),
      aiProviders: nextProviders,
    });
  },

  async 'settings.setActiveAIProvider'(providerId) {
    check(providerId, String);

    await ensureDefaultSettings();
    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const availableProviders = await listAvailableAIProviders();
    const providers = normalizeProviders(current && current.aiProviders, availableProviders);
    const exists = providers.some((item) => item && item.id === providerId);
    if (!exists) {
      throw new AppError('provider-not-found', 'AI provider not found');
    }

    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          activeAIProviderId: String(providerId),
          updatedAt: new Date(),
        },
      },
    );
    updateCachedActiveAIProviderType({
      ...(current || {}),
      activeAIProviderId: String(providerId),
      aiProviders: providers,
    });
  },

  async 'settings.updateJobSettings'(jobSettings) {
    check(jobSettings, {
      workerEnabled: Boolean,
      aiChatConcurrency: Number,
      aiChatMaxAttempts: Number,
      aiChatRetryDelayMs: Number,
      aiChatTimeoutMs: Number,
      aiChatLeaseTimeoutMs: Number,
      aiChatHeartbeatIntervalMs: Number,
      fileExtractConcurrency: Number,
      fileExtractMaxAttempts: Number,
      fileExtractRetryDelayMs: Number,
      fileExtractTimeoutMs: Number,
      fileExtractLeaseTimeoutMs: Number,
      fileExtractHeartbeatIntervalMs: Number,
    });

    await ensureDefaultSettings();
    const nextJobSettings = normalizeJobSettings(jobSettings);

    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          jobSettings: nextJobSettings,
          updatedAt: new Date(),
        },
      },
    );

    updateCachedJobSettings(nextJobSettings);
    import('../jobs/index.js')
      .then((module) => {
        if (module && typeof module.pokeJobsWorker === 'function') {
          module.pokeJobsWorker();
        }
      })
      .catch(() => {});
    return nextJobSettings;
  },

  async 'settings.updateHubPublishSettings'(hubPublish) {
    check(hubPublish, {
      apiBaseUrl: String,
      username: Match.Maybe(String),
      email: Match.Maybe(String),
      password: Match.Maybe(String),
      token: Match.Maybe(String),
    });

    await ensureDefaultSettings();
    const nextHubPublish = normalizeHubPublishSettings(hubPublish);
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          hubPublish: nextHubPublish,
          updatedAt: new Date(),
        },
      },
    );
    return nextHubPublish;
  },

  async 'settings.updateWorkbookUiSettings'(workbookUi) {
    check(workbookUi, {
      theme: String,
      showDebugConsole: Boolean,
    });

    await ensureDefaultSettings();
    const nextWorkbookUi = normalizeWorkbookUiSettings(workbookUi);
    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          workbookUi: nextWorkbookUi,
          updatedAt: new Date(),
        },
      },
    );
    return nextWorkbookUi;
  },

  async 'settings.addCommunicationChannel'(connectorId) {
    check(connectorId, String);

    await ensureDefaultSettings();
    const connector = getDefaultChannelConnectorById(connectorId);
    if (!connector) {
      throw new AppError(
        'channel-connector-not-found',
        'Communication channel connector not found',
      );
    }

    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const nextChannels = normalizeChannels(
      current && current.communicationChannels,
    );
    const existing = nextChannels.find(
      (item) => item && item.connectorId === connector.id,
    );
    if (!existing) {
      nextChannels.push({
        id: `${connector.id}-${Date.now()}`,
        connectorId: connector.id,
        type: connector.type,
        label: String(
          connector.settingsFields.find((field) => field.key === 'label')
            ?.defaultValue || connector.name,
        ),
        enabled: true,
        status: 'pending',
        settings: normalizeChannelSettings(connector, {}),
        createdAt: new Date(),
        updatedAt: new Date(),
        lastTestMessage: '',
        lastTestAt: null,
        lastSeenUid: 0,
        lastEventId: '',
        lastEventPreview: null,
        lastEventAt: null,
        lastPolledAt: null,
        watchError: '',
      });
    }

    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: nextChannels,
          updatedAt: new Date(),
        },
      },
    );
  },

  async 'settings.addCommunicationChannelPackage'(packageId) {
    check(packageId, String);

    await ensureDefaultSettings();
    const { ChannelPackageDefinitions } = await import('../channel-packages/index.js');
    const normalizedPackageId = String(packageId || '').trim();
    if (!normalizedPackageId) {
      throw new AppError('channel-package-invalid', 'Package id is required');
    }

    const pkg = await ChannelPackageDefinitions.findOneAsync({
      'manifest.id': normalizedPackageId,
    });
    if (!pkg) {
      throw new AppError('channel-package-not-found', 'Installed channel package not found');
    }

    const metadata = pkg && pkg.metadata && typeof pkg.metadata === 'object' ? pkg.metadata : {};
    const activationConnectorId = String(
      metadata.activationConnectorId ||
        (pkg && pkg.manifest && pkg.manifest.connectorId) ||
        (pkg && pkg.blueprint && pkg.blueprint.connectorId) ||
        '',
    ).trim();
    const connector = getDefaultChannelConnectorById(activationConnectorId);
    if (!connector) {
      throw new AppError(
        'channel-package-not-executable',
        'Installed channel package is not executable in this app build',
      );
    }

    const current = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID);
    const nextChannels = normalizeChannels(current && current.communicationChannels);
    const packageTitle = String(
      (pkg && pkg.blueprint && pkg.blueprint.name) ||
        (pkg && pkg.manifest && pkg.manifest.title) ||
        connector.name,
    ).trim();

    const channelId = `${activationConnectorId}-${Date.now()}`;
    nextChannels.push({
      id: channelId,
      connectorId: connector.id,
      type: connector.type,
      label: packageTitle || connector.name,
      packageId: normalizedPackageId,
      packageTitle,
      enabled: true,
      status: 'pending',
      settings: normalizeChannelSettings(connector, {}),
      createdAt: new Date(),
      updatedAt: new Date(),
      lastTestMessage: '',
      lastTestAt: null,
      lastSeenUid: 0,
      lastEventId: '',
      lastEventPreview: null,
      lastEventAt: null,
      lastPolledAt: null,
      watchError: '',
    });

    await AppSettings.updateAsync(
      { _id: DEFAULT_SETTINGS_ID },
      {
        $set: {
          communicationChannels: nextChannels,
          updatedAt: new Date(),
        },
      },
    );

    return {
      ok: true,
      packageId: normalizedPackageId,
      connectorId: connector.id,
      channelId,
      packageTitle,
    };
  },
});
