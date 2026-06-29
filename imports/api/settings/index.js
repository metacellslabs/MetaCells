import crypto from 'node:crypto';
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
  DEFAULT_BILLING_SETTINGS,
  DEFAULT_CHANNEL_CONNECTORS,
  DEFAULT_JOB_SETTINGS,
} from './client-defaults.js';
import { fetchProviderModelCatalog } from './provider-model-catalog.js';
import {
  buildProviderTestSignature,
  providerLooksConfigured,
  providerHasMatchingTest,
} from './provider-status.js';
import { debugLog } from '../../lib/debug-log.js';
import {
  INTERNAL_URL_PARSE_BASE,
  getPublicAppBaseUrl,
} from '../../../lib/service-defaults.js';
import { isDesktopRuntime, isLocalWebRuntime } from '../../../lib/runtime-env.js';
import {
  getVoiceCallFeatureDisabledMessage,
  isVoiceCallFeatureEnabled,
} from '../channels/voice-config.js';
import { applySystemJobSettings } from '../jobs/system-policy.js';
import {
  AI_PROVIDER_IDS,
  AI_PROVIDER_TYPES,
  CHANNEL_AUTH_STATES,
  CHANNEL_STATUSES,
  VOICE_PROVIDER_IDS,
} from '../../lib/cell-state.js';

export { DEFAULT_AI_PROVIDERS, DEFAULT_BILLING_SETTINGS, DEFAULT_CHANNEL_CONNECTORS, DEFAULT_JOB_SETTINGS };

export const AppSettings = defineModel('app_settings');
const SheetsForSettingsMigration = defineModel('sheets', { timestamps: false });
const AppUsersForSettingsMigration = defineModel('app_users', { timestamps: false });
const HandoffPhoneVerificationEvents = defineModel('handoff_phone_verification_events');

export const DEFAULT_SETTINGS_ID = 'default';
const USER_SETTINGS_ID_PREFIX = 'user:';
export const DEFAULT_ACTIVE_AI_PROVIDER =
  getRegisteredAIProviderById(AI_PROVIDER_IDS.OPENAI);
export const DEFAULT_LM_STUDIO_PROVIDER =
  getRegisteredAIProviderById(AI_PROVIDER_IDS.LM_STUDIO);
const DESKTOP_LOCAL_AI_PROVIDER_IDS = new Set([
  AI_PROVIDER_IDS.LM_STUDIO,
  AI_PROVIDER_IDS.OLLAMA,
]);
const LOCAL_WEB_AI_PROVIDER_IDS = new Set([
  AI_PROVIDER_IDS.METACELLS_MEDIA_SERVER,
]);
const DEFAULT_MARKETPLACE_URL = 'https://hub.metacells.dev';
export const DEFAULT_HUB_PUBLISH_SETTINGS = {
  apiBaseUrl: DEFAULT_MARKETPLACE_URL,
};
export const DEFAULT_SHORTENER_SETTINGS = {
  apiBaseUrl: rewriteLoopbackBaseUrl(
    String(process.env.SHORTENER_API_URL || '').trim(),
  ),
  token: String(process.env.SHORTENER_API_TOKEN || '').trim(),
};
export const DEFAULT_WORKBOOK_UI_SETTINGS = {
  theme: 'minimal',
  showTechnicalNotifications: false,
};
const HANDOFF_CODE_TTL_MS = 10 * 60 * 1000;
const HANDOFF_RESEND_COOLDOWN_MS = 60 * 1000;
export const DEFAULT_AI_PROVIDER_DEFAULTS = {
  text2text: {
    providerId: String(
      DEFAULT_ACTIVE_AI_PROVIDER?.id || DEFAULT_AI_PROVIDERS[0]?.id || '',
    ).trim(),
    modelId: String(
      DEFAULT_ACTIVE_AI_PROVIDER?.model || DEFAULT_AI_PROVIDERS[0]?.model || '',
    ).trim(),
  },
  image2text: {
    providerId: '',
    modelId: '',
  },
  imageGeneration: {
    providerId: '',
    modelId: '',
  },
  videoGeneration: {
    providerId: '',
    modelId: '',
  },
  audioGeneration: {
    providerId: '',
    modelId: '',
  },
  musicGeneration: {
    providerId: '',
    modelId: '',
  },
  contentCreation: {
    providerId: '',
    modelId: '',
  },
};
let cachedJobSettings = { ...DEFAULT_JOB_SETTINGS };
let cachedActiveAIProviderType = String(
  DEFAULT_ACTIVE_AI_PROVIDER?.type || DEFAULT_AI_PROVIDERS[0]?.type || '',
);

export function normalizeSettingsOwnerUserId(value) {
  return String(value || '').trim();
}

export function getSettingsContextUserId(contextOrOptions = null) {
  if (typeof contextOrOptions === 'string') {
    return normalizeSettingsOwnerUserId(contextOrOptions);
  }
  const source =
    contextOrOptions && typeof contextOrOptions === 'object'
      ? contextOrOptions
      : {};
  return normalizeSettingsOwnerUserId(
    source.userId ||
      (source.user && (source.user.id || source.user._id)) ||
      '',
  );
}

export function buildSettingsDocumentId(userId = '') {
  const normalizedUserId = normalizeSettingsOwnerUserId(userId);
  return normalizedUserId
    ? `${USER_SETTINGS_ID_PREFIX}${normalizedUserId}`
    : DEFAULT_SETTINGS_ID;
}

function stripSettingsDocumentMeta(settingsDoc) {
  const source =
    settingsDoc && typeof settingsDoc === 'object' ? settingsDoc : {};
  const next = { ...source };
  delete next._id;
  delete next.userId;
  delete next.scope;
  delete next.createdAt;
  delete next.updatedAt;
  return next;
}

function getContainerHostAlias() {
  return String(process.env.METACELLS_CONTAINER_HOST_ALIAS || '').trim();
}

function normalizeProviderEnvKey(providerId) {
  return String(providerId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function readFirstEnv(...keys) {
  for (let index = 0; index < keys.length; index += 1) {
    const key = String(keys[index] || '').trim();
    if (!key || !Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    const value = String(process.env[key] || '').trim();
    if (value) return value;
  }
  return '';
}

function getProviderEnvAliases(provider) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const providerId = String(source.id || '').trim();
  const providerType = String(source.type || '').trim();
  const keys = [normalizeProviderEnvKey(providerId), normalizeProviderEnvKey(providerType)]
    .filter(Boolean);
  if (providerId === AI_PROVIDER_IDS.OPENAI || providerType === AI_PROVIDER_TYPES.OPENAI) {
    keys.push('OPENAI');
  }
  if (providerId === AI_PROVIDER_IDS.GEMINI || providerType === AI_PROVIDER_TYPES.GEMINI) {
    keys.push('GEMINI', 'GOOGLE_AI');
  }
  if (providerId === AI_PROVIDER_IDS.GROK || providerType === AI_PROVIDER_TYPES.GROK) {
    keys.push('GROK', 'XAI');
  }
  if (providerId === AI_PROVIDER_IDS.DEEPSEEK || providerType === AI_PROVIDER_TYPES.DEEPSEEK) {
    keys.push('DEEPSEEK');
  }
  if (providerId === AI_PROVIDER_IDS.NVIDIA || providerType === AI_PROVIDER_TYPES.NVIDIA) {
    keys.push('NVIDIA');
  }
  if (providerId === AI_PROVIDER_IDS.AWS_BEDROCK || providerType === AI_PROVIDER_TYPES.BEDROCK) {
    keys.push('AWS_BEDROCK', 'BEDROCK');
  }
  return Array.from(new Set(keys));
}

function readProviderOperatorEnv(provider, suffix, aliases = []) {
  const normalizedSuffix = String(suffix || '').trim().toUpperCase();
  const providerAliases = aliases.length ? aliases : getProviderEnvAliases(provider);
  const keys = [];
  providerAliases.forEach((alias) => {
    keys.push(`METACELLS_AI_PROVIDER_${alias}_${normalizedSuffix}`);
  });
  if (normalizedSuffix === 'API_KEY') {
    providerAliases.forEach((alias) => {
      keys.push(`${alias}_API_KEY`);
    });
    if (providerAliases.includes('GOOGLE_AI')) keys.push('GOOGLE_API_KEY');
  }
  return readFirstEnv(...keys);
}

function applyOperatorManagedProviderEnv(provider) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const aliases = getProviderEnvAliases(source);
  const envApiKey = readProviderOperatorEnv(source, 'API_KEY', aliases);
  const envBaseUrl = readProviderOperatorEnv(source, 'BASE_URL', aliases);
  const envModel = readProviderOperatorEnv(source, 'MODEL', aliases);
  const envEnabled = readProviderOperatorEnv(source, 'ENABLED', aliases);
  const providerType = String(source.type || '').trim().toLowerCase();
  const bedrockModel =
    providerType === AI_PROVIDER_TYPES.BEDROCK
      ? readFirstEnv('BEDROCK_MODEL_ID', 'AWS_BEDROCK_MODEL_ID')
      : '';
  const hasBedrockAwsCredentials =
    providerType === AI_PROVIDER_TYPES.BEDROCK &&
    !!(
      (readFirstEnv('AWS_ACCESS_KEY_ID') && readFirstEnv('AWS_SECRET_ACCESS_KEY')) ||
      readFirstEnv('AWS_PROFILE') ||
      readFirstEnv('AWS_SHARED_CREDENTIALS_FILE', 'METACELLS_AWS_CREDENTIALS_FILE')
    );
  if (
    !envApiKey &&
    !envBaseUrl &&
    !envModel &&
    !envEnabled &&
    !bedrockModel &&
    !hasBedrockAwsCredentials
  ) return source;

  const next = {
    ...source,
    baseUrl: envBaseUrl || source.baseUrl,
    model: envModel || bedrockModel || source.model,
    defaultModelId: envModel || bedrockModel || source.defaultModelId || source.model,
    operatorManaged: true,
    apiKeyConfigured: !!(envApiKey || hasBedrockAwsCredentials || source.apiKeyConfigured),
  };
  if (envApiKey) next.apiKey = envApiKey;
  if (envEnabled) {
    next.enabled = !/^(0|false|no|off)$/i.test(envEnabled);
  }
  return next;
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
  text2music: ['text2music', 'musicGeneration'],
  text2embedding: ['text2embedding', 'embeddingGeneration'],
  imageGeneration: ['imageGeneration', 'text2image'],
  videoGeneration: ['videoGeneration', 'text2video'],
  audioGeneration: ['audioGeneration', 'text2audio'],
  musicGeneration: ['musicGeneration', 'text2music'],
  contentCreation: ['contentCreation'],
  embeddingGeneration: ['embeddingGeneration', 'text2embedding'],
};

function getCapabilityAliases(capabilityKey) {
  const normalized = String(capabilityKey || '').trim();
  if (!normalized) return [];
  return Array.from(new Set(CAPABILITY_ALIASES[normalized] || [normalized]));
}

function getProviderCapabilityConfig(provider, capabilityKey) {
  const capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  const aliases = getCapabilityAliases(capabilityKey);
  for (let i = 0; i < aliases.length; i += 1) {
    const candidate = capabilities[aliases[i]];
    if (candidate && typeof candidate === 'object') return candidate;
  }
  return null;
}

function getProviderDefaultModelForCapability(provider, capabilityKey) {
  const capability = getProviderCapabilityConfig(provider, capabilityKey);
  if (capability) {
    const capabilityModel = String(
      capability.defaultModelId || capability.model || '',
    ).trim();
    if (capabilityModel) return capabilityModel;
    const capabilityModels = Array.isArray(capability.models) ? capability.models : [];
    for (let i = 0; i < capabilityModels.length; i += 1) {
      const item = capabilityModels[i];
      const modelId =
        item && typeof item === 'object'
          ? String(item.id || '').trim()
          : String(item || '').trim();
      if (modelId) return modelId;
    }
  }
  return String(
    (provider && (provider.defaultModelId || provider.model)) || '',
  ).trim();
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
    const sourceCandidate =
      source[key] && typeof source[key] === 'object' ? cloneObject(source[key]) : null;
    const fallbackCandidate =
      fallback[key] && typeof fallback[key] === 'object'
        ? cloneObject(fallback[key])
        : null;
    const candidate =
      sourceCandidate || fallbackCandidate
        ? {
            ...(fallbackCandidate || {}),
            ...(sourceCandidate || {}),
          }
        : null;
    if (!candidate) return;
    if (
      fallbackCandidate &&
      fallbackCandidate.enabled === true &&
      sourceCandidate &&
      sourceCandidate.enabled !== true
    ) {
      candidate.enabled = true;
    }
    next[key] = candidate;
    getCapabilityAliases(key).forEach((aliasKey) => {
      if (!next[aliasKey]) {
        next[aliasKey] = cloneObject(candidate);
      }
    });
  });
  return next;
}

const GEMINI_VEO_LEGACY_MODEL_IDS = new Set([
  'veo-3.0-fast-generate-001',
]);

const GEMINI_VEO_CURRENT_MODEL_IDS = [
  'veo-3.1-fast-generate-preview',
  'veo-3.1-generate-preview',
];

const GEMINI_IMAGE_LEGACY_MODEL_IDS = new Set([
  'gemini-2.5-flash-image',
  'gemini-3-pro-image-preview',
]);

const GEMINI_IMAGE_CURRENT_MODEL_IDS = [
  'gemini-3.1-flash-image',
  'gemini-3-pro-image',
];

function normalizeGeminiCapabilityModels(providerType, capabilities) {
  if (String(providerType || '').trim().toLowerCase() !== AI_PROVIDER_TYPES.GEMINI) {
    return capabilities;
  }
  const source = capabilities && typeof capabilities === 'object' ? capabilities : {};

  function normalizeCapability(capabilityKey, apiStyle, legacyModelIds, currentModelIds) {
    const aliases = getCapabilityAliases(capabilityKey);
    const capability = aliases
    .map((key) => source[key])
    .find((candidate) => candidate && typeof candidate === 'object');
  if (
      !capability ||
      String(capability.apiStyle || '').trim().toLowerCase() !== apiStyle
  ) {
      return null;
  }

    const currentModels = Array.isArray(capability.models)
      ? capability.models.map((item) => String(item || '').trim()).filter(Boolean)
    : [];
  const hasCurrentModel = currentModels.some((modelId) =>
      currentModelIds.includes(modelId),
  );
    const model = String(capability.model || '').trim();
    const defaultModelId = String(capability.defaultModelId || '').trim();
  const nextModel =
      legacyModelIds.has(model) || (!model && !hasCurrentModel)
        ? currentModelIds[0]
        : model || currentModelIds[0];
  const nextDefaultModelId =
      legacyModelIds.has(defaultModelId) || (!defaultModelId && !hasCurrentModel)
      ? nextModel
      : defaultModelId || nextModel;
  const nextModels = Array.from(
    new Set([
      nextModel,
      nextDefaultModelId,
        ...currentModelIds,
        ...currentModels.filter((modelId) => !legacyModelIds.has(modelId)),
    ].filter(Boolean)),
  );
  const nextCapability = {
      ...capability,
    model: nextModel,
    defaultModelId: nextDefaultModelId,
    models: nextModels,
  };
    return { aliases, nextCapability };
  }

  const normalized = [
    normalizeCapability(
      'imageGeneration',
      'gemini-images',
      GEMINI_IMAGE_LEGACY_MODEL_IDS,
      GEMINI_IMAGE_CURRENT_MODEL_IDS,
    ),
    normalizeCapability(
      'videoGeneration',
      'gemini-veo',
      GEMINI_VEO_LEGACY_MODEL_IDS,
      GEMINI_VEO_CURRENT_MODEL_IDS,
    ),
  ].filter(Boolean);
  if (!normalized.length) return capabilities;

  const nextCapabilities = { ...source };
  normalized.forEach(({ aliases, nextCapability }) => {
    aliases.forEach((key) => {
      if (nextCapabilities[key]) nextCapabilities[key] = cloneObject(nextCapability);
    });
  });
  return nextCapabilities;
}

function pickProviderModelIds(provider) {
  const models = [];
  const source = provider && typeof provider === 'object' ? provider : {};
  if (Array.isArray(source.availableModels)) {
    source.availableModels.forEach((item) => {
      const modelId =
        item && typeof item === 'object'
          ? String(item.id || item.modelId || '').trim()
          : String(item || '').trim();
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
        const modelId =
          item && typeof item === 'object'
            ? String(item.id || item.modelId || '').trim()
            : String(item || '').trim();
        if (modelId) models.push(modelId);
      });
    });
  }
  return Array.from(new Set(models));
}

function normalizeProviderModelCapabilities(capabilities) {
  const source = capabilities && typeof capabilities === 'object' ? capabilities : {};
  return {
    text2text: source.text2text === true,
    image2text: source.image2text === true,
    imageGeneration: source.imageGeneration === true,
    videoGeneration: source.videoGeneration === true,
    audioGeneration: source.audioGeneration === true,
  };
}

function modelSupportsImageInput(provider, modelId) {
  const providerType = String((provider && provider.type) || '').trim().toLowerCase();
  const modelName = String(modelId || '').trim().toLowerCase();
  if (!providerType || !modelName) return false;
  if (providerType === AI_PROVIDER_TYPES.DEEPSEEK) {
    return modelName.includes('vl') || modelName.includes('vision');
  }
  if (providerType === AI_PROVIDER_TYPES.OPENAI) {
    return modelName.includes('gpt-4o') || modelName.includes('gpt-4.1');
  }
  if (
    providerType === AI_PROVIDER_TYPES.VERTEX ||
    providerType === AI_PROVIDER_TYPES.BEDROCK ||
    providerType === AI_PROVIDER_TYPES.CORPORATE
  ) {
    return (
      modelName.includes('vision') ||
      modelName.includes('image') ||
      modelName.includes('gemini') ||
      modelName.includes('claude')
    );
  }
  if (providerType === AI_PROVIDER_TYPES.GEMINI) {
    return modelName.includes('gemini');
  }
  if (providerType === AI_PROVIDER_TYPES.LM_STUDIO) {
    return (
      modelName.includes('vision') ||
      modelName.includes('vl') ||
      modelName.includes('vlm') ||
      modelName.includes('llava') ||
      /glm.*\d+v/.test(modelName)
    );
  }
  return false;
}

function normalizeProviderModelCatalogEntry(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const models = (Array.isArray(source.models) ? source.models : [])
    .map((item) => {
      const model = item && typeof item === 'object' ? item : {};
      const modelId = String(model.id || '').trim();
      if (!modelId) return null;
      return {
        id: modelId,
        name: String(model.name || modelId).trim(),
        ownedBy: String(model.ownedBy || model.owned_by || '').trim(),
        inputModalities: normalizeStringList(model.inputModalities),
        outputModalities: normalizeStringList(model.outputModalities),
        supportedGenerationMethods: normalizeStringList(model.supportedGenerationMethods),
        capabilities: normalizeProviderModelCapabilities(model.capabilities),
      };
    })
    .filter(Boolean);
  return {
    providerId: String(source.providerId || '').trim(),
    providerType: String(source.providerType || '').trim(),
    baseUrl: String(source.baseUrl || '').trim(),
    fetchedAt: source.fetchedAt || null,
    models,
  };
}

function normalizeProviderModelCatalogs(value) {
  const source = value && typeof value === 'object' ? value : {};
  return Object.keys(source).reduce((acc, key) => {
    const entry = normalizeProviderModelCatalogEntry(source[key]);
    const providerId = String(entry.providerId || key).trim();
    if (!providerId) return acc;
    acc[providerId] = {
      ...entry,
      providerId,
    };
    return acc;
  }, {});
}

function capabilityModelIdsFromCatalog(catalogEntry, capabilityKey) {
  const source = catalogEntry && typeof catalogEntry === 'object' ? catalogEntry : {};
  const models = Array.isArray(source.models) ? source.models : [];
  const providerType = String(source.providerType || '').trim();
  const aliases = getCapabilityAliases(capabilityKey);
  return models
    .filter((model) => {
      if (
        String(capabilityKey || '').trim() === 'image2text' &&
        modelSupportsImageInput({ type: providerType }, model && model.id)
      ) {
        return true;
      }
      return aliases.some(
        (alias) => !!(model.capabilities && model.capabilities[alias] === true),
      );
    })
    .map((model) => String(model.id || '').trim())
    .filter(Boolean);
}

function applyLiveCatalogToCapabilities(capabilities, liveModelCatalog, providerModel) {
  const nextCapabilities =
    capabilities && typeof capabilities === 'object' ? cloneObject(capabilities) : {};
  const catalog = liveModelCatalog && typeof liveModelCatalog === 'object' ? liveModelCatalog : null;
  if (!catalog || !Array.isArray(catalog.models) || !catalog.models.length) {
    return nextCapabilities;
  }

  [
    'image2text',
    'imageGeneration',
    'videoGeneration',
    'audioGeneration',
    'musicGeneration',
    'contentCreation',
  ].forEach((key) => {
    const config = getProviderCapabilityConfig({ capabilities: nextCapabilities }, key);
    const supportedModels = capabilityModelIdsFromCatalog(catalog, key);
    if ((!config || typeof config !== 'object') && !supportedModels.length) return;
    const requestedModel = String(
      (config && (config.defaultModelId || config.model)) || providerModel || '',
    ).trim();
    const selectedModel =
      (requestedModel && supportedModels.includes(requestedModel) && requestedModel) ||
      supportedModels[0] ||
      '';
    const nextConfig = {
      ...(config || {}),
      enabled:
        supportedModels.length > 0 &&
        (!config || typeof config !== 'object' || config.enabled !== false),
      models: supportedModels,
      model: selectedModel,
      defaultModelId: selectedModel,
    };
    getCapabilityAliases(key).forEach((aliasKey) => {
      nextCapabilities[aliasKey] = cloneObject(nextConfig);
    });
  });

  return nextCapabilities;
}

function getProviderModelsForCapability(provider, capabilityKey) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const liveModelCatalog =
    source.liveModelCatalog && typeof source.liveModelCatalog === 'object'
      ? source.liveModelCatalog
      : null;
  const liveModelIds = capabilityModelIdsFromCatalog(liveModelCatalog, capabilityKey);
  if (liveModelIds.length) return liveModelIds;
  const capability = getProviderCapabilityConfig(source, capabilityKey);
  if (capability) {
    const models = [];
    const capabilityDefault = String(
      capability.defaultModelId || capability.model || '',
    ).trim();
    if (capabilityDefault) models.push(capabilityDefault);
    (Array.isArray(capability.models) ? capability.models : []).forEach((item) => {
      const modelId =
        item && typeof item === 'object'
          ? String(item.id || '').trim()
          : String(item || '').trim();
      if (modelId) models.push(modelId);
    });
    if (models.length || liveModelCatalog) {
      const normalizedModels = Array.from(new Set(models));
      return String(capabilityKey || '').trim() === 'image2text'
        ? normalizedModels.filter((modelId) => modelSupportsImageInput(source, modelId))
        : normalizedModels;
    }
  }
  const fallbackModels = pickProviderModelIds(source);
  return String(capabilityKey || '').trim() === 'image2text'
    ? fallbackModels.filter((modelId) => modelSupportsImageInput(source, modelId))
    : fallbackModels;
}

function buildInstalledProviderFields(providerRecord) {
  const availableModels = pickProviderModelIds(providerRecord);
  const fields = [
    {
      key: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      placeholder: String(
        (providerRecord && providerRecord.baseUrl) || INTERNAL_URL_PARSE_BASE,
      ).trim(),
    },
  ];
  if (availableModels.length > 1) {
    fields.push({
      key: 'model',
      label: 'Model',
      type: 'text',
      placeholder: String(
        (providerRecord && providerRecord.defaultModelId) || '',
      ).trim() || 'model-id',
    });
  }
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

function filterAIProvidersForSettingsRuntime(providers, options = {}) {
  const includeDesktopLocalProviders = options.includeDesktopLocalProviders === true;
  const includeLocalWebProviders = options.includeLocalWebProviders === true;
  return (Array.isArray(providers) ? providers : []).filter((provider) => {
    const providerId = String((provider && provider.id) || '').trim();
    if (!providerId) return false;
    if (!includeDesktopLocalProviders && DESKTOP_LOCAL_AI_PROVIDER_IDS.has(providerId)) {
      return false;
    }
    if (
      !includeDesktopLocalProviders &&
      !includeLocalWebProviders &&
      LOCAL_WEB_AI_PROVIDER_IDS.has(providerId)
    ) {
      return false;
    }
    return true;
  });
}

async function listAvailableAIProviders(options = {}) {
  const builtInProviders = getRegisteredAIProviders().map((provider) =>
    normalizeProvider(provider, provider),
  );
  const visibilityOptions = {
    includeDesktopLocalProviders: options.includeDesktopLocalProviders === true,
    includeLocalWebProviders: options.includeLocalWebProviders === true,
  };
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
    return filterAIProvidersForSettingsRuntime(
      installedProviders
      .concat(builtInProviders)
      .filter((provider) => {
        const providerId = String(provider && provider.id ? provider.id : '').trim();
        if (!providerId || seenIds.has(providerId)) return false;
        seenIds.add(providerId);
        return true;
      }),
      visibilityOptions,
    );
  } catch (_error) {
    return filterAIProvidersForSettingsRuntime(builtInProviders, visibilityOptions);
  }
}

function normalizeProvider(provider, fallback, liveCatalog) {
  const source = provider && typeof provider === 'object' ? provider : {};
  const base = fallback || DEFAULT_AI_PROVIDERS[0] || {};
  const normalizedLiveCatalog = normalizeProviderModelCatalogEntry(
    source.liveModelCatalog || base.liveModelCatalog || liveCatalog || null,
  );
  const liveModelIds = Array.isArray(normalizedLiveCatalog.models)
    ? normalizedLiveCatalog.models
        .map((item) => String(item && item.id ? item.id : '').trim())
        .filter(Boolean)
    : [];
  const mergedCapabilities = normalizeGeminiCapabilityModels(
    String(source.type || base.type || '').trim(),
    applyLiveCatalogToCapabilities(
    normalizeCapabilities(source.capabilities, base.capabilities),
    normalizedLiveCatalog,
    String(source.model || base.model || '').trim(),
    ),
  );
  const fallbackAvailableModels = Array.isArray(base.availableModels)
    ? Array.from(
        new Set(
          []
            .concat(base.availableModels || [])
            .concat(Array.isArray(source.availableModels) ? source.availableModels : []),
        ),
      )
    : Array.isArray(source.availableModels)
      ? source.availableModels.slice()
      : [];
  const availableModels = liveModelIds.length ? liveModelIds : fallbackAvailableModels;
  const defaultModelId = String(
    source.defaultModelId || base.defaultModelId || source.model || base.model || '',
  ).trim();
  const selectedModelId =
    (defaultModelId && availableModels.includes(defaultModelId) && defaultModelId) ||
    (String(source.model || base.model || '').trim() &&
    availableModels.includes(String(source.model || base.model || '').trim())
      ? String(source.model || base.model || '').trim()
      : '') ||
    availableModels[0] ||
    '';
  const nextProvider = {
    id: String(source.id || base.id || '').trim(),
    name: String(source.name || base.name || '').trim(),
    type: String(source.type || base.type || '').trim(),
    baseUrl: String(source.baseUrl || base.baseUrl || '').trim(),
    model: selectedModelId,
    apiKey: String(source.apiKey || '').trim(),
    auth:
      source.auth && typeof source.auth === 'object'
        ? cloneObject(source.auth)
        : base.auth && typeof base.auth === 'object'
          ? cloneObject(base.auth)
          : null,
    inferVideoParamsFromPrompt: Object.prototype.hasOwnProperty.call(
      source,
      'inferVideoParamsFromPrompt',
    )
      ? source.inferVideoParamsFromPrompt === true
      : base.inferVideoParamsFromPrompt === true,
    enabled: source.enabled !== false,
    packageId: String(source.packageId || base.packageId || '').trim(),
    packageTitle: String(source.packageTitle || base.packageTitle || '').trim(),
    sourceKind: String(source.sourceKind || base.sourceKind || 'built-in').trim(),
    sourceType: String(source.sourceType || base.sourceType || 'remote').trim(),
    defaultModelId: selectedModelId,
    availableModels,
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
    capabilities: mergedCapabilities,
    liveModelCatalog:
      normalizedLiveCatalog &&
      Array.isArray(normalizedLiveCatalog.models) &&
      normalizedLiveCatalog.models.length
        ? normalizedLiveCatalog
        : null,
    runtimeState:
      source.runtimeState && typeof source.runtimeState === 'object'
        ? cloneObject(source.runtimeState)
        : base.runtimeState && typeof base.runtimeState === 'object'
          ? cloneObject(base.runtimeState)
          : null,
    lastTestAt: source.lastTestAt || base.lastTestAt || null,
    lastTestConfigSignature: String(
      source.lastTestConfigSignature || base.lastTestConfigSignature || '',
    ).trim(),
  };
  const managedProvider = applyOperatorManagedProviderEnv(nextProvider);
  if (managedProvider !== nextProvider) {
    nextProvider.baseUrl = managedProvider.baseUrl;
    nextProvider.model = managedProvider.model;
    nextProvider.defaultModelId = managedProvider.defaultModelId;
    nextProvider.apiKey = managedProvider.apiKey;
    nextProvider.enabled = managedProvider.enabled;
    nextProvider.operatorManaged = managedProvider.operatorManaged === true;
    nextProvider.apiKeyConfigured = managedProvider.apiKeyConfigured === true;
  } else {
    nextProvider.operatorManaged = source.operatorManaged === true || base.operatorManaged === true;
    nextProvider.apiKeyConfigured =
      source.apiKeyConfigured === true ||
      base.apiKeyConfigured === true ||
      !!String(nextProvider.apiKey || '').trim();
  }
  if (!providerHasMatchingTest(nextProvider)) {
    nextProvider.lastTestAt = null;
    nextProvider.lastTestConfigSignature = '';
  } else {
    nextProvider.lastTestConfigSignature = buildProviderTestSignature(nextProvider);
  }
  return nextProvider;
}

function normalizeProviders(providers, catalog = DEFAULT_AI_PROVIDERS, liveCatalogs, options = {}) {
  const input = Array.isArray(providers) ? providers : [];
  const availableProviders = Array.isArray(catalog) && catalog.length ? catalog : DEFAULT_AI_PROVIDERS;
  const normalizedLiveCatalogs = normalizeProviderModelCatalogs(liveCatalogs);
  const includeUnknownProviders = options.includeUnknownProviders !== false;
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
    return normalizeProvider(matched, provider, normalizedLiveCatalogs[provider.id] || null);
  });
  if (includeUnknownProviders) {
    input.forEach((provider) => {
      const providerId = String(provider && provider.id ? provider.id : '').trim();
      if (!providerId) return;
      const exists = normalized.some((item) => item && item.id === providerId);
      if (!exists) {
        normalized.push(
          normalizeProvider(
            provider,
            provider,
            normalizedLiveCatalogs[providerId] || null,
          ),
        );
      }
    });
  }
  return normalized;
}

async function getNormalizedSettingsDoc(rawSettings, options = {}) {
  const settings = rawSettings && typeof rawSettings === 'object' ? rawSettings : {};
  const publicSettingsPayload = options.publicSettingsPayload === true;
  const availableAIProviders = await listAvailableAIProviders({
    includeDesktopLocalProviders:
      options.includeDesktopLocalProviders === true ||
      (!publicSettingsPayload && isDesktopRuntime()),
    includeLocalWebProviders:
      options.includeLocalWebProviders === true ||
      (!publicSettingsPayload && isLocalWebRuntime()),
  });
  const aiProviderModelCatalogs = normalizeProviderModelCatalogs(
    settings.aiProviderModelCatalogs,
  );
  const configuredActiveAIProviderId = String(
    settings.activeAIProviderId ||
      DEFAULT_ACTIVE_AI_PROVIDER?.id ||
      DEFAULT_AI_PROVIDERS[0]?.id ||
      '',
  ).trim();
  const activeAIProviderId =
    publicSettingsPayload &&
    !availableAIProviders.some(
      (provider) => provider && provider.id === configuredActiveAIProviderId,
    )
      ? String(
          DEFAULT_ACTIVE_AI_PROVIDER?.id ||
            availableAIProviders[0]?.id ||
            DEFAULT_AI_PROVIDERS[0]?.id ||
            '',
        ).trim()
      : configuredActiveAIProviderId;
  return {
    ...settings,
    aiProviders: normalizeProviders(
      settings.aiProviders,
      availableAIProviders,
      aiProviderModelCatalogs,
      { includeUnknownProviders: !publicSettingsPayload },
    ),
    defaultAIProviders: normalizeDefaultAIProviders(
      settings.defaultAIProviders,
      normalizeProviders(settings.aiProviders, availableAIProviders, aiProviderModelCatalogs, {
        includeUnknownProviders: !publicSettingsPayload,
      }),
      activeAIProviderId,
    ),
    activeAIProviderId,
    availableAIProviders: normalizeProviders(
      availableAIProviders,
      availableAIProviders,
      aiProviderModelCatalogs,
      { includeUnknownProviders: false },
    ),
    aiProviderModelCatalogs,
    general: normalizeGeneralSettings(settings.general, settings.communicationChannels),
    hubPublish: normalizeHubPublishSettings(settings.hubPublish),
    shortener: normalizeShortenerSettings(settings.shortener),
    billing: normalizeBillingSettings(settings.billing),
  };
}

function redactOperatorManagedProvider(provider) {
  const source = provider && typeof provider === 'object' ? provider : {};
  if (source.operatorManaged !== true) return source;
  return {
    ...source,
    apiKey: '',
    apiKeyConfigured: source.apiKeyConfigured === true,
  };
}

function redactOperatorManagedSettings(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  return {
    ...source,
    aiProviders: Array.isArray(source.aiProviders)
      ? source.aiProviders.map(redactOperatorManagedProvider)
      : source.aiProviders,
    availableAIProviders: Array.isArray(source.availableAIProviders)
      ? source.availableAIProviders.map(redactOperatorManagedProvider)
      : source.availableAIProviders,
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
  if (String(capabilityKey || '').trim() === 'image2text') {
    return getProviderModelsForCapability(provider, capabilityKey).length > 0;
  }
  const aliases = getCapabilityAliases(capabilityKey);
  const hasExplicitCapability = aliases.some((key) => {
    const capability = capabilities[key];
    return capability && typeof capability === 'object';
  });
  const hasDeclaredCapabilities = Object.keys(capabilities).length > 0;
  if (
    !hasExplicitCapability &&
    aliases.some(
      (key) => key === 'text2text' || key === 'chat' || key === 'textGeneration',
    )
  ) {
    const providerType = String((provider && provider.type) || '').trim().toLowerCase();
    if (!hasDeclaredCapabilities) return true;
    if (providerType === 'image_generator' || providerType === 'local_search') {
      return false;
    }
    return true;
  }
  return aliases.some((key) => {
    const capability = capabilities[key];
    return !!(capability && typeof capability === 'object' && capability.enabled === true);
  });
}

function normalizeDefaultAIProviderSelection(selection, capabilityKey, catalog, activeAIProviderId) {
  const source = selection && typeof selection === 'object' ? selection : {};
  const availableProviders = Array.isArray(catalog) && catalog.length ? catalog : DEFAULT_AI_PROVIDERS;
  const requestedProviderId = String(source.providerId || '').trim();
  const requestedProvider =
    availableProviders.find((item) => item && item.id === requestedProviderId) || null;
  const activeProvider =
    availableProviders.find(
      (item) => item && item.id === String(activeAIProviderId || '').trim(),
    ) || null;
  const fallbackProvider =
    (requestedProvider && providerSupportsCapability(requestedProvider, capabilityKey)
      ? requestedProvider
      : null) ||
    (activeProvider && providerSupportsCapability(activeProvider, capabilityKey)
      ? activeProvider
      : null) ||
    availableProviders.find(
      (item) => item && item.enabled !== false && providerSupportsCapability(item, capabilityKey),
    ) ||
    null;
  const providerId = String((fallbackProvider && fallbackProvider.id) || '').trim();
  const requestedModelId = String(source.modelId || '').trim();
  const supportedModels = getProviderModelsForCapability(fallbackProvider, capabilityKey);
  const normalizedModelId =
    (requestedModelId && supportedModels.includes(requestedModelId) && requestedModelId) ||
    getProviderDefaultModelForCapability(fallbackProvider, capabilityKey) ||
    supportedModels[0] ||
    '';
  return {
    providerId,
    modelId: normalizedModelId,
  };
}

function normalizeDefaultAIProviders(defaultAIProviders, catalog, activeAIProviderId) {
  const source =
    defaultAIProviders && typeof defaultAIProviders === 'object' ? defaultAIProviders : {};
  return {
    text2text: normalizeDefaultAIProviderSelection(
      source.text2text,
      'text2text',
      catalog,
      activeAIProviderId,
    ),
    image2text: normalizeDefaultAIProviderSelection(
      source.image2text,
      'image2text',
      catalog,
      activeAIProviderId,
    ),
    imageGeneration: normalizeDefaultAIProviderSelection(
      source.imageGeneration,
      'imageGeneration',
      catalog,
      activeAIProviderId,
    ),
    videoGeneration: normalizeDefaultAIProviderSelection(
      source.videoGeneration,
      'videoGeneration',
      catalog,
      activeAIProviderId,
    ),
    audioGeneration: normalizeDefaultAIProviderSelection(
      source.audioGeneration,
      'audioGeneration',
      catalog,
      activeAIProviderId,
    ),
    musicGeneration: normalizeDefaultAIProviderSelection(
      source.musicGeneration,
      'musicGeneration',
      catalog,
      activeAIProviderId,
    ),
    contentCreation: normalizeDefaultAIProviderSelection(
      source.contentCreation,
      'contentCreation',
      catalog,
      activeAIProviderId,
    ),
  };
}

function stableStringify(value) {
  return JSON.stringify(value == null ? null : value);
}

function createDefaultSettingsState() {
  const activeAIProviderId = String(
    DEFAULT_ACTIVE_AI_PROVIDER?.id || DEFAULT_AI_PROVIDERS[0]?.id || '',
  );
  return {
    aiProviders: normalizeProviders(DEFAULT_AI_PROVIDERS),
    aiProviderModelCatalogs: {},
    activeAIProviderId,
    defaultAIProviders: normalizeDefaultAIProviders(
      DEFAULT_AI_PROVIDER_DEFAULTS,
      DEFAULT_AI_PROVIDERS,
      activeAIProviderId,
    ),
    general: normalizeGeneralSettings(null, []),
    communicationChannels: [],
    jobSettings: { ...DEFAULT_JOB_SETTINGS },
    hubPublish: normalizeHubPublishSettings(DEFAULT_HUB_PUBLISH_SETTINGS),
    shortener: normalizeShortenerSettings(DEFAULT_SHORTENER_SETTINGS),
    workbookUi: normalizeWorkbookUiSettings(DEFAULT_WORKBOOK_UI_SETTINGS),
    billing: normalizeBillingSettings(DEFAULT_BILLING_SETTINGS),
  };
}

function createDefaultSettingsDoc(options = {}) {
  const source = options && typeof options === 'object' ? options : {};
  const userId = normalizeSettingsOwnerUserId(source.userId);
  const now = new Date();
  return {
    _id: String(source._id || buildSettingsDocumentId(userId)).trim() || DEFAULT_SETTINGS_ID,
    userId,
    scope: userId ? 'user' : 'global',
    ...createDefaultSettingsState(),
    createdAt: now,
    updatedAt: now,
  };
}

function settingsDocHasCustomState(settingsDoc) {
  return (
    stableStringify(stripSettingsDocumentMeta(settingsDoc)) !==
    stableStringify(createDefaultSettingsState())
  );
}

function cloneLegacySettingsDocForUser(settingsDoc, userId) {
  const normalizedUserId = normalizeSettingsOwnerUserId(userId);
  const now = new Date();
  return {
    _id: buildSettingsDocumentId(normalizedUserId),
    userId: normalizedUserId,
    scope: 'user',
    ...stripSettingsDocumentMeta(settingsDoc),
    createdAt: now,
    updatedAt: now,
  };
}

async function determineLegacySettingsOwnerUserId() {
  try {
    const sheets = await SheetsForSettingsMigration.find({}, {
      fields: { ownerUserId: 1 },
    }).fetchAsync();
    const ownerCounts = new Map();
    sheets.forEach((sheet) => {
      const ownerUserId = normalizeSettingsOwnerUserId(sheet && sheet.ownerUserId);
      if (!ownerUserId) return;
      ownerCounts.set(ownerUserId, (ownerCounts.get(ownerUserId) || 0) + 1);
    });
    const ownerUserId = Array.from(ownerCounts.entries())
      .sort((left, right) => {
        const countDelta = Number(right[1] || 0) - Number(left[1] || 0);
        if (countDelta) return countDelta;
        return String(left[0]).localeCompare(String(right[0]));
      })[0]?.[0];
    if (ownerUserId) return ownerUserId;
  } catch (_error) {}

  try {
    const users = await AppUsersForSettingsMigration.find({}, {
      fields: { createdAt: 1 },
      sort: { createdAt: 1, _id: 1 },
      limit: 1,
    }).fetchAsync();
    return normalizeSettingsOwnerUserId(users && users[0] ? users[0]._id : '');
  } catch (_error) {
    return '';
  }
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
  const knownKeys = new Set(fields.map((field) => String(field.key || '')));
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

  Object.keys(source).forEach((key) => {
    if (knownKeys.has(String(key || ''))) return;
    next[key] = source[key];
  });

  return next;
}

function normalizeChannelLabelValue(label) {
  return String(label || '').trim().toLowerCase();
}

function normalizeStringList(values) {
  return (Array.isArray(values) ? values : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

function buildUniqueChannelLabel(existingChannels, desiredLabel, fallbackLabel) {
  const baseLabel = String(desiredLabel || fallbackLabel || 'channel').trim() || 'channel';
  const existing = new Set(
    (Array.isArray(existingChannels) ? existingChannels : [])
      .map((item) => normalizeChannelLabelValue(item && item.label))
      .filter(Boolean),
  );
  if (!existing.has(normalizeChannelLabelValue(baseLabel))) {
    return baseLabel;
  }
  let index = 2;
  while (existing.has(normalizeChannelLabelValue(`${baseLabel} ${index}`))) {
    index += 1;
  }
  return `${baseLabel} ${index}`;
}

function normalizeChannelAuthState(channel) {
  const source = channel && typeof channel === 'object' ? channel : {};
  const rawAuthState = String(source.authState || source.status || '').trim().toLowerCase();
  if (
    rawAuthState === CHANNEL_AUTH_STATES.CONNECTED ||
    rawAuthState === CHANNEL_AUTH_STATES.REAUTH_REQUIRED ||
    rawAuthState === CHANNEL_AUTH_STATES.OAUTH_IN_PROGRESS ||
    rawAuthState === CHANNEL_AUTH_STATES.DEGRADED ||
    rawAuthState === CHANNEL_AUTH_STATES.ERROR ||
    rawAuthState === CHANNEL_AUTH_STATES.PENDING_CONFIG ||
    rawAuthState === CHANNEL_AUTH_STATES.DRAFT
  ) {
    return rawAuthState;
  }
  if (String(source.status || '').trim().toLowerCase() === CHANNEL_STATUSES.CONNECTED) {
    return CHANNEL_AUTH_STATES.CONNECTED;
  }
  if (String(source.status || '').trim().toLowerCase() === CHANNEL_STATUSES.ERROR) {
    return CHANNEL_AUTH_STATES.ERROR;
  }
  return CHANNEL_AUTH_STATES.PENDING_CONFIG;
}

function normalizeChannelStatusValue(channel) {
  const source = channel && typeof channel === 'object' ? channel : {};
  const rawStatus = String(source.status || '').trim().toLowerCase();
  if (
    rawStatus === CHANNEL_STATUSES.DRAFT ||
    rawStatus === CHANNEL_STATUSES.PENDING_CONFIG ||
    rawStatus === CHANNEL_STATUSES.OAUTH_IN_PROGRESS ||
    rawStatus === CHANNEL_STATUSES.CONNECTED ||
    rawStatus === CHANNEL_STATUSES.DEGRADED ||
    rawStatus === CHANNEL_STATUSES.REAUTH_REQUIRED ||
    rawStatus === CHANNEL_STATUSES.DISABLED ||
    rawStatus === CHANNEL_STATUSES.ERROR ||
    rawStatus === CHANNEL_STATUSES.SAVED ||
    rawStatus === CHANNEL_STATUSES.PENDING
  ) {
    return rawStatus;
  }
  return source.enabled === false
    ? CHANNEL_STATUSES.DISABLED
    : CHANNEL_STATUSES.PENDING_CONFIG;
}

function buildChannelInstanceRecord(input, connector, existingChannels = []) {
  const source = input && typeof input === 'object' ? input : {};
  const current = source.current && typeof source.current === 'object' ? source.current : null;
  const id =
    String(source.id || (current && current.id) || '').trim() ||
    `${connector.id}-${Date.now()}`;
  const desiredLabel = String(
    source.label ||
      (current && current.label) ||
      connector.settingsFields.find((field) => field.key === 'label')?.defaultValue ||
      connector.name,
  ).trim();
  const label = current
    ? desiredLabel
    : buildUniqueChannelLabel(existingChannels, desiredLabel, connector.name);
  const enabled =
    Object.prototype.hasOwnProperty.call(source, 'enabled')
      ? source.enabled !== false
      : current
        ? current.enabled !== false
        : true;
  const status = normalizeChannelStatusValue({
    ...current,
    ...source,
    enabled,
  });
  const authState = normalizeChannelAuthState({
    ...current,
    ...source,
    status,
  });
  return {
    id,
    connectorId: connector.id,
    type: connector.type,
    label,
    packageId: String(source.packageId || (current && current.packageId) || '').trim(),
    packageTitle: String(source.packageTitle || (current && current.packageTitle) || '').trim(),
    enabled,
    status,
    settings: normalizeChannelSettings(
      connector,
      Object.prototype.hasOwnProperty.call(source, 'settings')
        ? source.settings
        : current && current.settings,
    ),
    oauthProvider: String(source.oauthProvider || (current && current.oauthProvider) || '').trim(),
    oauthAccountId: String(
      source.oauthAccountId || (current && current.oauthAccountId) || '',
    ).trim(),
    oauthGrantId: String(source.oauthGrantId || (current && current.oauthGrantId) || '').trim(),
    accountKey: String(source.accountKey || (current && current.accountKey) || '').trim(),
    accountLabel: String(source.accountLabel || (current && current.accountLabel) || '').trim(),
    externalAccountId: String(
      source.externalAccountId || (current && current.externalAccountId) || '',
    ).trim(),
    authType: String(source.authType || (current && current.authType) || '').trim(),
    authState,
    authUpdatedAt: source.authUpdatedAt || (current && current.authUpdatedAt) || null,
    authError: String(source.authError || (current && current.authError) || '').trim(),
    grantedScopes: normalizeStringList(
      Object.prototype.hasOwnProperty.call(source, 'grantedScopes')
        ? source.grantedScopes
        : current && current.grantedScopes,
    ),
    requiredScopes: normalizeStringList(
      Object.prototype.hasOwnProperty.call(source, 'requiredScopes')
        ? source.requiredScopes
        : current && current.requiredScopes,
    ),
    lastTestMessage: String(source.lastTestMessage || (current && current.lastTestMessage) || '').trim(),
    lastTestAt: source.lastTestAt || (current && current.lastTestAt) || null,
    lastSeenUid: Number.isFinite(Number(source.lastSeenUid || (current && current.lastSeenUid)))
      ? Number(source.lastSeenUid || (current && current.lastSeenUid))
      : 0,
    lastEventId: String(source.lastEventId || (current && current.lastEventId) || '').trim(),
    lastEventPreview:
      (source.lastEventPreview && typeof source.lastEventPreview === 'object'
        ? source.lastEventPreview
        : current && current.lastEventPreview && typeof current.lastEventPreview === 'object'
          ? current.lastEventPreview
          : null),
    lastEventAt: source.lastEventAt || (current && current.lastEventAt) || null,
    lastPolledAt: source.lastPolledAt || (current && current.lastPolledAt) || null,
    watchError: String(source.watchError || (current && current.watchError) || '').trim(),
    createdAt: source.createdAt || (current && current.createdAt) || new Date(),
    updatedAt: source.updatedAt || new Date(),
  };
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
      return buildChannelInstanceRecord(
        {
          ...channel,
          id: String(channel.id || '').trim(),
          updatedAt: channel.updatedAt || null,
        },
        connector,
      );
    })
    .filter(Boolean);
}

function normalizeJobSettings(jobSettings) {
  const source =
    jobSettings && typeof jobSettings === 'object' ? jobSettings : {};
  return applySystemJobSettings({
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
  });
}

function normalizeHubPublishSettings(hubPublish) {
  const source =
    hubPublish && typeof hubPublish === 'object' ? hubPublish : {};
  return {
    apiBaseUrl: String(
      source.apiBaseUrl || DEFAULT_HUB_PUBLISH_SETTINGS.apiBaseUrl || '',
    ).trim(),
  };
}

function normalizePublicBaseUrl(value) {
  const text = String(value || '').trim().replace(/\/+$/, '');
  if (!text) return '';
  const callbackMatch = text.match(/^(.*)\/channels\/[^/]+\/oauth\/callback$/i);
  if (callbackMatch && callbackMatch[1]) {
    return String(callbackMatch[1]).trim().replace(/\/+$/, '');
  }
  return text;
}

function getLegacyPublicBaseUrlFromChannels(channels) {
  const list = Array.isArray(channels) ? channels : [];
  for (let index = 0; index < list.length; index += 1) {
    const candidate = normalizePublicBaseUrl(list[index]?.settings?.publicBaseUrl);
    if (candidate) return candidate;
  }
  return '';
}

function normalizeGeneralSettings(general, communicationChannels) {
  const source = general && typeof general === 'object' ? general : {};
  return {
    publicBaseUrl: normalizePublicBaseUrl(
      source.publicBaseUrl || getLegacyPublicBaseUrlFromChannels(communicationChannels),
    ),
  };
}

function normalizeShortenerSettings(shortener) {
  const source =
    shortener && typeof shortener === 'object' ? shortener : {};
  return {
    apiBaseUrl: rewriteLoopbackBaseUrl(
      String(
        source.apiBaseUrl ||
          DEFAULT_SHORTENER_SETTINGS.apiBaseUrl ||
          '',
      ).trim(),
    ),
    token: String(
      source.token || DEFAULT_SHORTENER_SETTINGS.token || '',
    ).trim(),
  };
}

function normalizeWorkbookUiSettings(workbookUi) {
  const source = workbookUi && typeof workbookUi === 'object' ? workbookUi : {};
  const theme = String(source.theme || DEFAULT_WORKBOOK_UI_SETTINGS.theme || 'minimal')
    .trim()
    .toLowerCase();
  return {
    theme:
      theme === 'dark' || theme === 'minimal' || theme === 'productive'
        ? theme
        : DEFAULT_WORKBOOK_UI_SETTINGS.theme,
    showTechnicalNotifications: source.showTechnicalNotifications === true,
  };
}

export function normalizeBillingSettings(billing) {
  const source = billing && typeof billing === 'object' ? billing : {};
  return {
    autoTopUpEnabled: source.autoTopUpEnabled === true,
    autoTopUpThresholdCents: Math.max(
      500,
      parseInt(source.autoTopUpThresholdCents, 10) ||
        DEFAULT_BILLING_SETTINGS.autoTopUpThresholdCents,
    ),
    autoTopUpAmountCents: Math.max(
      500,
      parseInt(source.autoTopUpAmountCents, 10) ||
        DEFAULT_BILLING_SETTINGS.autoTopUpAmountCents,
    ),
  };
}

function normalizePhoneNumber(value) {
  return String(value == null ? '' : value).trim().replace(/[^\d+]/g, '');
}

function isValidE164(value) {
  return /^\+[1-9]\d{6,14}$/.test(normalizePhoneNumber(value));
}

function normalizeTelnyxSmsSender(value) {
  return String(value == null ? '' : value).trim();
}

function isValidTelnyxAlphanumericSender(value) {
  const sender = normalizeTelnyxSmsSender(value);
  return (
    sender.length >= 1 &&
    sender.length <= 11 &&
    /^[A-Za-z0-9 ]+$/.test(sender) &&
    /[A-Za-z]/.test(sender)
  );
}

function requireSettingsUserId(context) {
  const userId = getSettingsContextUserId(context);
  if (!userId) {
    throw new AppError('auth-required', 'Sign in is required');
  }
  return userId;
}

function buildHandoffPhonePublicState(user) {
  const source = user && typeof user === 'object' ? user : {};
  const handoff = source.handoffPhone && typeof source.handoffPhone === 'object'
    ? source.handoffPhone
    : {};
  const phoneNumber = normalizePhoneNumber(handoff.phoneNumber);
  const verified = handoff.verified === true && isValidE164(phoneNumber);
  return {
    phoneNumber,
    verified,
    status: verified
      ? 'verified'
      : phoneNumber
        ? 'pending'
        : 'empty',
    last4: phoneNumber ? phoneNumber.slice(-4) : '',
    verifiedAt: handoff.verifiedAt || '',
    sentAt: handoff.verification && handoff.verification.sentAt
      ? handoff.verification.sentAt
      : '',
    expiresAt: handoff.verification && handoff.verification.expiresAt
      ? handoff.verification.expiresAt
      : '',
  };
}

function buildHandoffCodeHash(userId, phoneNumber, code) {
  const secret = String(
    process.env.METACELLS_AUTH_SECRET ||
      process.env.METACELLS_HANDOFF_PHONE_SECRET ||
      'metacells-local-handoff-phone',
  );
  return crypto
    .createHmac('sha256', secret)
    .update(`${String(userId || '')}\n${normalizePhoneNumber(phoneNumber)}\n${String(code || '')}`)
    .digest('hex');
}

function generateHandoffCode() {
  return String(crypto.randomInt(100000, 1000000));
}

async function callTelnyxMessagesApi({ to, text }) {
  const apiKey = readFirstEnv('TELNYX_API_KEY');
  const messagingProfileId = readFirstEnv('TELNYX_MESSAGING_PROFILE_ID');
  const from = normalizeTelnyxSmsSender(readFirstEnv('TELNYX_SMS_FROM_NUMBER', 'TELNYX_FROM_NUMBER'));
  if (!apiKey) throw new AppError('telnyx-not-configured', 'Telnyx API key is required');
  const isPhoneSender = isValidE164(from);
  const isAlphaSender = isValidTelnyxAlphanumericSender(from);
  if (!isPhoneSender && !(messagingProfileId && isAlphaSender)) {
    throw new AppError(
      'telnyx-sms-from-invalid',
      'Telnyx SMS sender must be an E.164 number or an alphanumeric sender with TELNYX_MESSAGING_PROFILE_ID',
    );
  }
  const requestPayload = {
    from,
    to,
    text,
  };
  if (messagingProfileId) requestPayload.messaging_profile_id = messagingProfileId;
  const response = await fetch('https://api.telnyx.com/v2/messages', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(requestPayload),
  });
  const body = await response.text();
  let responsePayload = {};
  try {
    responsePayload = body ? JSON.parse(body) : {};
  } catch (_error) {
    responsePayload = { message: body };
  }
  if (!response.ok) {
    const errors = Array.isArray(responsePayload.errors) ? responsePayload.errors : [];
    const firstError = errors[0] && typeof errors[0] === 'object' ? errors[0] : {};
    const message = String(firstError.detail || firstError.title || responsePayload.message || response.status).trim();
    throw new AppError('telnyx-sms-failed', `Telnyx SMS failed: ${message}`);
  }
  return responsePayload;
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

export async function ensureSettingsForUser(userId) {
  const normalizedUserId = normalizeSettingsOwnerUserId(userId);
  if (!normalizedUserId) {
    return ensureDefaultSettings();
  }

  const docId = buildSettingsDocumentId(normalizedUserId);
  const existing = await AppSettings.findOneAsync(docId);
  if (existing) {
    return existing;
  }

  const legacyDefault = await ensureDefaultSettings();
  const legacyOwnerUserId = await determineLegacySettingsOwnerUserId();
  const shouldAdoptLegacyDefault =
    settingsDocHasCustomState(legacyDefault) &&
    legacyOwnerUserId === normalizedUserId;
  const nextDoc = shouldAdoptLegacyDefault
    ? cloneLegacySettingsDocForUser(legacyDefault, normalizedUserId)
    : createDefaultSettingsDoc({ userId: normalizedUserId });

  try {
    await AppSettings.insertAsync(nextDoc);
    return nextDoc;
  } catch (error) {
    if (!error || String(error.code || '') !== '11000') {
      throw error;
    }
    const current = await AppSettings.findOneAsync(docId);
    if (current) return current;
    throw error;
  }
}

export async function getSettingsDoc(contextOrOptions = null) {
  const userId = getSettingsContextUserId(contextOrOptions);
  return userId ? ensureSettingsForUser(userId) : ensureDefaultSettings();
}

export async function listSettingsDocs() {
  await ensureDefaultSettings();
  return AppSettings.find({}).fetchAsync();
}

export async function findSettingsDocByChannelId(channelId) {
  const normalizedChannelId = String(channelId || '').trim();
  if (!normalizedChannelId) return null;

  const direct = await AppSettings.findOneAsync({
    'communicationChannels.id': normalizedChannelId,
  });
  if (direct) return direct;

  const docs = await listSettingsDocs();
  return (
    docs.find((doc) =>
      Array.isArray(doc && doc.communicationChannels)
        ? doc.communicationChannels.some(
            (channel) => String((channel && channel.id) || '').trim() === normalizedChannelId,
          )
        : false,
    ) || null
  );
}

export async function resetLMStudioBaseUrlInDb(contextOrOptions = null) {
  const current = await getSettingsDoc(contextOrOptions);
  const providers = normalizeProviders(current && current.aiProviders);
  const lmStudioDefault = getDefaultProviderByType(AI_PROVIDER_TYPES.LM_STUDIO);
  const nextProviders = providers.map((provider) => {
    if (provider.type !== AI_PROVIDER_TYPES.LM_STUDIO || !lmStudioDefault) return provider;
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
    if (!getSettingsContextUserId(contextOrOptions)) {
      updateCachedActiveAIProviderType({
        ...(current || {}),
        aiProviders: nextProviders,
        activeAIProviderId: nextActiveAIProviderId,
      });
    }
    return String(lmStudioDefault?.baseUrl || '');
  }

  await AppSettings.updateAsync(
    { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
    {
      $set: {
        aiProviders: nextProviders,
        activeAIProviderId: nextActiveAIProviderId,
        updatedAt: new Date(),
      },
    },
  );

  if (!getSettingsContextUserId(contextOrOptions)) {
    updateCachedActiveAIProviderType({
      ...(current || {}),
      aiProviders: nextProviders,
      activeAIProviderId: nextActiveAIProviderId,
    });
  }

  return String(lmStudioDefault?.baseUrl || '');
}

export async function getLMStudioBaseUrl(contextOrOptions = null) {
  const settings = await getSettingsDoc(contextOrOptions);
  const providers = normalizeProviders(settings.aiProviders);
  const provider = providers.find(
    (item) => item && item.type === AI_PROVIDER_TYPES.LM_STUDIO && item.enabled !== false,
  );
  return rewriteLoopbackBaseUrl(
    (provider && provider.baseUrl) ||
      String(DEFAULT_LM_STUDIO_PROVIDER?.baseUrl || ''),
  );
}

export async function getActiveAIProvider(contextOrOptions = null) {
  const rawSettings = await getSettingsDoc(contextOrOptions);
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

export async function getAIProviderForCapability(capabilityKey, override, contextOrOptions = null) {
  const targetCapability = String(capabilityKey || '').trim();
  if (!targetCapability) {
    return getActiveAIProvider(contextOrOptions);
  }

  const rawSettings = await getSettingsDoc(contextOrOptions);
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
  const defaultSelections = normalizeDefaultAIProviders(
    settings.defaultAIProviders,
    providers,
    activeId,
  );
  const defaultSelection =
    getCapabilityAliases(targetCapability)
      .map((aliasKey) => defaultSelections[aliasKey])
      .find((value) => value && typeof value === 'object') || null;
  const defaultProviderId = String(
    (defaultSelection && defaultSelection.providerId) || '',
  ).trim();
  const defaultProvider =
    defaultProviderId &&
    providers.find(
      (item) => item && item.id === defaultProviderId && item.enabled !== false,
    );
  if (requestedProvider && providerSupportsCapability(requestedProvider, targetCapability)) {
    return applyAIProviderOverride(requestedProvider, override);
  }
  if (defaultProvider && providerSupportsCapability(defaultProvider, targetCapability)) {
    return applyAIProviderOverride(defaultProvider, {
      ...(override && typeof override === 'object' ? override : {}),
      modelId:
        String((override && override.modelId) || '').trim() ||
        String((defaultSelection && defaultSelection.modelId) || '').trim(),
    });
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

  return getActiveAIProvider(contextOrOptions);
}

export async function getJobSettings(contextOrOptions = null) {
  const settings = await getSettingsDoc(contextOrOptions);
  return normalizeJobSettings(settings && settings.jobSettings);
}

export async function getHubPublishSettings(contextOrOptions = null) {
  const settings = await getSettingsDoc(contextOrOptions);
  return normalizeHubPublishSettings(settings && settings.hubPublish);
}

export async function getShortenerSettings(contextOrOptions = null) {
  const settings = await getSettingsDoc(contextOrOptions);
  return normalizeShortenerSettings(settings && settings.shortener);
}

export async function getWorkbookUiSettings(contextOrOptions = null) {
  const settings = await getSettingsDoc(contextOrOptions);
  return normalizeWorkbookUiSettings(settings && settings.workbookUi);
}

export async function getBillingSettings(contextOrOptions = null) {
  const settings = await getSettingsDoc(contextOrOptions);
  return normalizeBillingSettings(settings && settings.billing);
}

export async function getPublicWebhookBaseUrl(contextOrOptions = null) {
  const rawSettings = await getSettingsDoc(contextOrOptions);
  const settings = await getNormalizedSettingsDoc(rawSettings);
  return String(settings?.general?.publicBaseUrl || getPublicAppBaseUrl() || '').trim();
}

export function getJobSettingsSync() {
  return normalizeJobSettings(cachedJobSettings);
}

export function getEffectiveAIChatConcurrencySync() {
  const providerType = String(cachedActiveAIProviderType || '')
    .trim()
    .toLowerCase();
  if (
    providerType === AI_PROVIDER_TYPES.OPENAI ||
    providerType === AI_PROVIDER_TYPES.GEMINI
  ) {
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
    const doc = await getSettingsDoc(this);
    const normalized = redactOperatorManagedSettings(
      await getNormalizedSettingsDoc(doc, {
        publicSettingsPayload: true,
        includeDesktopLocalProviders: isDesktopRuntime(),
        includeLocalWebProviders: isLocalWebRuntime(),
      }),
    );
    const userId = getSettingsContextUserId(this);
    const user = userId ? await AppUsersForSettingsMigration.findOneAsync({ _id: userId }) : null;
    return {
      ...normalized,
      voiceCallsEnabled: isVoiceCallFeatureEnabled(),
      handoffPhone: buildHandoffPhonePublicState(user),
    };
  },

  async 'settings.resetLMStudioBaseUrl'() {
    return resetLMStudioBaseUrlInDb(this);
  },

  async 'settings.upsertAIProvider'(provider) {
    check(provider, Match.ObjectIncluding({
      id: String,
      name: String,
      type: String,
      baseUrl: String,
      model: Match.Maybe(String),
      apiKey: Match.Maybe(String),
      inferVideoParamsFromPrompt: Match.Maybe(Boolean),
      lastTestAt: Match.Maybe(Match.OneOf(String, Date, null)),
      lastTestConfigSignature: Match.Maybe(String),
      enabled: Boolean,
    }));

    const current = await getSettingsDoc(this);
    const availableProviders = await listAvailableAIProviders();
    const aiProviderModelCatalogs = normalizeProviderModelCatalogs(
      current && current.aiProviderModelCatalogs,
    );
    const nextProviders = normalizeProviders(
      current && current.aiProviders,
      availableProviders,
      aiProviderModelCatalogs,
    );
    const fallback = await findProviderInCatalog(provider.id, provider.type);
    const providerId = String(provider && provider.id ? provider.id : '').trim();
    const nextProvider = normalizeProvider(
      provider,
      fallback,
      aiProviderModelCatalogs[providerId] || null,
    );

    const index = nextProviders.findIndex(
      (item) => item && item.id === nextProvider.id,
    );
    if (index === -1) {
      nextProviders.push(nextProvider);
    } else {
      nextProviders[index] = nextProvider;
    }

    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          aiProviders: nextProviders,
          updatedAt: new Date(),
        },
      },
    );
    if (!getSettingsContextUserId(this)) {
      updateCachedActiveAIProviderType({
        ...(current || {}),
        aiProviders: nextProviders,
      });
    }
  },

  async 'settings.setActiveAIProvider'(providerId) {
    check(providerId, String);

    const current = await getSettingsDoc(this);
    const availableProviders = await listAvailableAIProviders();
    const providers = normalizeProviders(current && current.aiProviders, availableProviders);
    const exists = providers.some((item) => item && item.id === providerId);
    if (!exists) {
      throw new AppError('provider-not-found', 'AI provider not found');
    }

    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          activeAIProviderId: String(providerId),
          updatedAt: new Date(),
        },
      },
    );
    if (!getSettingsContextUserId(this)) {
      updateCachedActiveAIProviderType({
        ...(current || {}),
        activeAIProviderId: String(providerId),
        aiProviders: providers,
      });
    }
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

    const current = await getSettingsDoc(this);
    const nextJobSettings = normalizeJobSettings(jobSettings);

    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          jobSettings: nextJobSettings,
          updatedAt: new Date(),
        },
      },
    );

    if (!getSettingsContextUserId(this)) {
      updateCachedJobSettings(nextJobSettings);
    }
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
    });

    const current = await getSettingsDoc(this);
    const nextHubPublish = normalizeHubPublishSettings(hubPublish);
    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          hubPublish: nextHubPublish,
          updatedAt: new Date(),
        },
      },
    );
    return nextHubPublish;
  },

  async 'settings.updateShortenerSettings'(shortener) {
    check(shortener, {
      apiBaseUrl: Match.Maybe(String),
      token: Match.Maybe(String),
    });

    const current = await getSettingsDoc(this);
    const nextShortener = normalizeShortenerSettings(shortener);
    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          shortener: nextShortener,
          updatedAt: new Date(),
        },
      },
    );
    return nextShortener;
  },

  async 'settings.updateWorkbookUiSettings'(workbookUi) {
    check(workbookUi, {
      theme: String,
      showTechnicalNotifications: Match.Maybe(Boolean),
    });

    const current = await getSettingsDoc(this);
    const nextWorkbookUi = normalizeWorkbookUiSettings(workbookUi);
    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          workbookUi: nextWorkbookUi,
          updatedAt: new Date(),
        },
      },
    );
    return nextWorkbookUi;
  },

  async 'settings.updateBillingSettings'(billing) {
    check(billing, {
      autoTopUpEnabled: Match.Maybe(Boolean),
      autoTopUpThresholdCents: Number,
      autoTopUpAmountCents: Number,
    });

    const current = await getSettingsDoc(this);
    const nextBilling = normalizeBillingSettings(billing);
    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          billing: nextBilling,
          updatedAt: new Date(),
        },
      },
    );
    return nextBilling;
  },

  async 'settings.updateGeneralSettings'(general) {
    check(general, {
      publicBaseUrl: Match.Maybe(String),
    });

    const current = await getSettingsDoc(this);
    const nextGeneral = normalizeGeneralSettings(
      general,
      current && current.communicationChannels,
    );
    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          general: nextGeneral,
          updatedAt: new Date(),
        },
      },
    );
    return nextGeneral;
  },

  async 'settings.updateDefaultAIProviders'(defaultAIProviders) {
    check(defaultAIProviders, {
      text2text: {
        providerId: Match.Maybe(String),
        modelId: Match.Maybe(String),
      },
      image2text: {
        providerId: Match.Maybe(String),
        modelId: Match.Maybe(String),
      },
      imageGeneration: {
        providerId: Match.Maybe(String),
        modelId: Match.Maybe(String),
      },
      videoGeneration: {
        providerId: Match.Maybe(String),
        modelId: Match.Maybe(String),
      },
      audioGeneration: {
        providerId: Match.Maybe(String),
        modelId: Match.Maybe(String),
      },
      musicGeneration: {
        providerId: Match.Maybe(String),
        modelId: Match.Maybe(String),
      },
      contentCreation: {
        providerId: Match.Maybe(String),
        modelId: Match.Maybe(String),
      },
    });

    const current = await getSettingsDoc(this);
    const availableProviders = await listAvailableAIProviders({
      includeDesktopLocalProviders: isDesktopRuntime(),
      includeLocalWebProviders: isLocalWebRuntime(),
    });
    const aiProviderModelCatalogs = normalizeProviderModelCatalogs(
      current && current.aiProviderModelCatalogs,
    );
    const configuredProviders = normalizeProviders(
      current && current.aiProviders,
      availableProviders,
      aiProviderModelCatalogs,
    );
    const activeAIProviderId = String(
      (current && current.activeAIProviderId) ||
        DEFAULT_ACTIVE_AI_PROVIDER?.id ||
        DEFAULT_AI_PROVIDERS[0]?.id ||
        '',
    ).trim();
    const nextDefaultAIProviders = normalizeDefaultAIProviders(
      defaultAIProviders,
      configuredProviders,
      activeAIProviderId,
    );

    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          defaultAIProviders: nextDefaultAIProviders,
          updatedAt: new Date(),
        },
      },
    );

    return nextDefaultAIProviders;
  },

  async 'settings.refreshAIProviderModelCatalog'(providerId, providerType, baseUrl, apiKey) {
    check(providerId, String);
    check(providerType, String);
    check(baseUrl, String);
    check(apiKey, Match.Maybe(String));

    const current = await getSettingsDoc(this);
    const nextCatalogs = normalizeProviderModelCatalogs(
      current && current.aiProviderModelCatalogs,
    );
    const catalogApiKey =
      String(apiKey || '').trim() ||
      readProviderOperatorEnv(
        {
          id: providerId,
          type: providerType,
        },
        'API_KEY',
      );
    const catalogEntry = await fetchProviderModelCatalog(
      providerType,
      baseUrl,
      catalogApiKey,
    );
    nextCatalogs[String(providerId || '').trim()] = normalizeProviderModelCatalogEntry({
      ...catalogEntry,
      providerId: String(providerId || '').trim(),
      providerType: String(providerType || '').trim(),
      baseUrl: String(baseUrl || '').trim(),
    });

    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
      {
        $set: {
          aiProviderModelCatalogs: nextCatalogs,
          updatedAt: new Date(),
        },
      },
    );

    return redactOperatorManagedSettings(
      await getNormalizedSettingsDoc({
        ...(current || {}),
        aiProviderModelCatalogs: nextCatalogs,
      }),
    );
  },

  async 'settings.sendHandoffPhoneVerification'(phoneNumber) {
    check(phoneNumber, String);
    if (!isVoiceCallFeatureEnabled()) {
      throw new AppError('voice-calls-disabled', getVoiceCallFeatureDisabledMessage());
    }
    const userId = requireSettingsUserId(this);
    const normalizedPhone = normalizePhoneNumber(phoneNumber);
    if (!isValidE164(normalizedPhone)) {
      throw new AppError('handoff-phone-invalid', 'Phone number must be E.164, for example +358401234567');
    }
    const user = await AppUsersForSettingsMigration.findOneAsync({ _id: userId });
    if (!user) throw new AppError('user-not-found', 'User not found');
    const handoff = user.handoffPhone && typeof user.handoffPhone === 'object'
      ? user.handoffPhone
      : {};
    const verification = handoff.verification && typeof handoff.verification === 'object'
      ? handoff.verification
      : {};
    const sentAt = verification.sentAt ? new Date(verification.sentAt).getTime() : 0;
    if (
      normalizePhoneNumber(handoff.phoneNumber) === normalizedPhone &&
      Number.isFinite(sentAt) &&
      Date.now() - sentAt < HANDOFF_RESEND_COOLDOWN_MS
    ) {
      throw new AppError('handoff-phone-rate-limited', 'Wait before requesting another verification code');
    }

    const code = generateHandoffCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + HANDOFF_CODE_TTL_MS);
    const codeHash = buildHandoffCodeHash(userId, normalizedPhone, code);
    await callTelnyxMessagesApi({
      to: normalizedPhone,
      text: `MetaCells verification code: ${code}`,
    });
    const nextHandoff = {
      phoneNumber: normalizedPhone,
      verified: false,
      verifiedAt: '',
      verificationProvider: VOICE_PROVIDER_IDS.TELNYX,
      handoffEnabled: true,
      verification: {
        codeHash,
        sentAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        attempts: 0,
      },
      updatedAt: now,
    };
    await AppUsersForSettingsMigration.updateAsync(
      { _id: userId },
      {
        $set: {
          handoffPhone: nextHandoff,
          updatedAt: now,
        },
      },
    );
    await HandoffPhoneVerificationEvents.insertAsync({
      userId,
      phoneLast4: normalizedPhone.slice(-4),
      provider: VOICE_PROVIDER_IDS.TELNYX,
      event: 'handoff_phone.verification_sent',
      createdAt: now,
    });
    return buildHandoffPhonePublicState({ handoffPhone: nextHandoff });
  },

  async 'settings.verifyHandoffPhoneCode'(code) {
    check(code, String);
    if (!isVoiceCallFeatureEnabled()) {
      throw new AppError('voice-calls-disabled', getVoiceCallFeatureDisabledMessage());
    }
    const userId = requireSettingsUserId(this);
    const normalizedCode = String(code || '').trim();
    if (!/^\d{6}$/.test(normalizedCode)) {
      throw new AppError('handoff-code-invalid', 'Verification code must be 6 digits');
    }
    const user = await AppUsersForSettingsMigration.findOneAsync({ _id: userId });
    if (!user) throw new AppError('user-not-found', 'User not found');
    const handoff = user.handoffPhone && typeof user.handoffPhone === 'object'
      ? user.handoffPhone
      : {};
    const phoneNumber = normalizePhoneNumber(handoff.phoneNumber);
    const verification = handoff.verification && typeof handoff.verification === 'object'
      ? handoff.verification
      : {};
    if (!isValidE164(phoneNumber) || !verification.codeHash) {
      throw new AppError('handoff-code-missing', 'No handoff phone verification is pending');
    }
    const expiresAt = verification.expiresAt ? new Date(verification.expiresAt).getTime() : 0;
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
      throw new AppError('handoff-code-expired', 'Verification code expired');
    }
    const attempts = Math.max(0, Number(verification.attempts || 0));
    if (attempts >= 5) {
      throw new AppError('handoff-code-too-many-attempts', 'Too many verification attempts');
    }
    const expected = Buffer.from(String(verification.codeHash || ''), 'hex');
    const actual = Buffer.from(buildHandoffCodeHash(userId, phoneNumber, normalizedCode), 'hex');
    const matches = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    if (!matches) {
      await AppUsersForSettingsMigration.updateAsync(
        { _id: userId },
        {
          $set: {
            'handoffPhone.verification.attempts': attempts + 1,
            updatedAt: new Date(),
          },
        },
      );
      throw new AppError('handoff-code-wrong', 'Verification code is incorrect');
    }
    const now = new Date();
    const nextHandoff = {
      phoneNumber,
      verified: true,
      verifiedAt: now.toISOString(),
      verificationProvider: VOICE_PROVIDER_IDS.TELNYX,
      handoffEnabled: true,
      verification: null,
      updatedAt: now,
    };
    await AppUsersForSettingsMigration.updateAsync(
      { _id: userId },
      {
        $set: {
          handoffPhone: nextHandoff,
          updatedAt: now,
        },
      },
    );
    await HandoffPhoneVerificationEvents.insertAsync({
      userId,
      phoneLast4: phoneNumber.slice(-4),
      provider: VOICE_PROVIDER_IDS.TELNYX,
      event: 'handoff_phone.verified',
      createdAt: now,
    });
    return buildHandoffPhonePublicState({ handoffPhone: nextHandoff });
  },

  async 'settings.clearHandoffPhone'() {
    if (!isVoiceCallFeatureEnabled()) {
      throw new AppError('voice-calls-disabled', getVoiceCallFeatureDisabledMessage());
    }
    const userId = requireSettingsUserId(this);
    await AppUsersForSettingsMigration.updateAsync(
      { _id: userId },
      {
        $set: {
          handoffPhone: {
            phoneNumber: '',
            verified: false,
            verifiedAt: '',
            handoffEnabled: false,
            verification: null,
            updatedAt: new Date(),
          },
          updatedAt: new Date(),
        },
      },
    );
    return buildHandoffPhonePublicState(null);
  },

  async 'settings.addCommunicationChannel'(connectorId) {
    check(connectorId, String);

    const connector = getDefaultChannelConnectorById(connectorId);
    if (!connector) {
      throw new AppError(
        'channel-connector-not-found',
        'Communication channel connector not found',
      );
    }

    const current = await getSettingsDoc(this);
    const nextChannels = normalizeChannels(
      current && current.communicationChannels,
    );
    nextChannels.push(buildChannelInstanceRecord({}, connector, nextChannels));

    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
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

    const current = await getSettingsDoc(this);
    const nextChannels = normalizeChannels(current && current.communicationChannels);
    const packageTitle = String(
      (pkg && pkg.blueprint && pkg.blueprint.name) ||
        (pkg && pkg.manifest && pkg.manifest.title) ||
      connector.name,
    ).trim();
    const nextChannel = buildChannelInstanceRecord(
      {
        label: packageTitle || connector.name,
        packageId: normalizedPackageId,
        packageTitle,
      },
      connector,
      nextChannels,
    );
    nextChannels.push(nextChannel);

    await AppSettings.updateAsync(
      { _id: String((current && current._id) || DEFAULT_SETTINGS_ID) },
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
      channelId: nextChannel.id,
      packageTitle,
    };
  },
});
