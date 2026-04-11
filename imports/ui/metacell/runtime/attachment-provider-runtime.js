import { getActiveSourceCellId } from './selection-source-runtime.js';
import { getAIResultMode, isAIFormula } from '../../../lib/ai-formula.js';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const FORMULA_CAPABILITY_MAP = {
  TEXT: {
    formulaName: 'TEXT',
    formulaKind: 'text',
    capabilityKey: 'text2text',
    label: 'Text',
  },
  IMAGE: {
    formulaName: 'IMAGE',
    formulaKind: 'image',
    capabilityKey: 'imageGeneration',
    label: 'Image',
  },
  VIDEO: {
    formulaName: 'VIDEO',
    formulaKind: 'video',
    capabilityKey: 'videoGeneration',
    label: 'Video',
  },
  AUDIO: {
    formulaName: 'AUDIO',
    formulaKind: 'audio',
    capabilityKey: 'audioGeneration',
    label: 'Audio',
  },
};

const CAPABILITY_ALIASES = {
  imageGeneration: ['imageGeneration', 'text2image'],
  videoGeneration: ['videoGeneration', 'text2video'],
  audioGeneration: ['audioGeneration', 'text2audio'],
};

function getCapabilityAliases(capabilityKey) {
  var normalized = String(capabilityKey || '').trim();
  return CAPABILITY_ALIASES[normalized] || [normalized];
}

function normalizeModelOptions(provider) {
  var results = [];
  var seen = Object.create(null);
  var source = provider && typeof provider === 'object' ? provider : {};
  var pushModel = function (modelId, label) {
    var normalizedId = String(modelId || '').trim();
    if (!normalizedId || seen[normalizedId]) return;
    seen[normalizedId] = true;
    results.push({
      id: normalizedId,
      label: String(label || normalizedId).trim() || normalizedId,
    });
  };
  (Array.isArray(source.availableModels) ? source.availableModels : []).forEach(function (item) {
    if (isPlainObject(item)) {
      pushModel(item.id || item.modelId, item.label || item.name || item.id);
      return;
    }
    pushModel(item, item);
  });
  var capabilities =
    source.capabilities && typeof source.capabilities === 'object'
      ? source.capabilities
      : {};
  Object.keys(capabilities).forEach(function (key) {
    var capability = capabilities[key];
    if (!capability || typeof capability !== 'object') return;
    pushModel(
      capability.defaultModelId || capability.model,
      capability.defaultModelId || capability.model,
    );
    (Array.isArray(capability.models) ? capability.models : []).forEach(function (item) {
      if (isPlainObject(item)) {
        pushModel(item.id || item.modelId, item.label || item.name || item.id);
        return;
      }
      pushModel(item, item);
    });
  });
  return results;
}

function detectAttachmentFormula(app, cellId, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return null;
  var activeCellId = String(cellId || getActiveSourceCellId(app) || '').toUpperCase();
  var meta =
    activeCellId && app && typeof app.getCellMeta === 'function'
      ? app.getCellMeta(activeCellId)
      : null;
  if (isAIFormula(raw, meta) || getAIResultMode(raw, meta)) {
    return FORMULA_CAPABILITY_MAP.TEXT;
  }
  if (!raw || raw.charAt(0) !== '=') return null;
  var match = /^=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(raw);
  if (!match || !match[1]) return null;
  var formulaName = String(match[1] || '').trim().toUpperCase();
  return FORMULA_CAPABILITY_MAP[formulaName] || null;
}

function providerSupportsCapability(provider, capabilityKey) {
  var capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  return getCapabilityAliases(capabilityKey).some(function (key) {
    var capability = capabilities[key];
    return !!(capability && typeof capability === 'object' && capability.enabled === true);
  });
}

function getCellAIOverrideMeta(app, cellId) {
  if (!app || typeof app.getCellMeta !== 'function') return null;
  var meta = app.getCellMeta(String(cellId || '').toUpperCase());
  var aiMeta = meta && isPlainObject(meta.ai) ? meta.ai : null;
  if (!aiMeta) return null;
  var providerId = String(aiMeta.providerId || '').trim();
  var modelId = String(aiMeta.modelId || '').trim();
  if (!providerId && !modelId) return null;
  return {
    providerId: providerId,
    modelId: modelId,
  };
}

function buildProviderList(app, capabilityKey) {
  var providers = Array.isArray(app && app.availableAIProviders)
    ? app.availableAIProviders
    : [];
  return providers
    .filter(function (provider) {
      return (
        provider &&
        provider.enabled !== false &&
        providerSupportsCapability(provider, capabilityKey)
      );
    })
    .map(function (provider) {
      return {
        id: String(provider.id || ''),
        name: String(provider.name || provider.id || '').trim(),
        model: String(provider.model || provider.defaultModelId || '').trim(),
        models: normalizeModelOptions(provider),
      };
    });
}

function getProviderById(providerOptions, providerId) {
  var target = String(providerId || '').trim();
  return (
    (Array.isArray(providerOptions) ? providerOptions : []).find(function (item) {
      return item && String(item.id || '').trim() === target;
    }) || null
  );
}

export function collectAttachmentProviderUi(app, activeCellId, rawValue, locked) {
  var cellId = String(activeCellId || '').toUpperCase();
  var formula = detectAttachmentFormula(app, cellId, rawValue);
  if (!formula || !cellId) {
    return {
      visible: false,
      disabled: true,
      formulaKind: '',
      capabilityKey: '',
      providerOptions: [],
      currentProviderId: '',
      currentProviderName: '',
      currentModelId: '',
      modelOptions: [],
    };
  }
  var providerOptions = buildProviderList(app, formula.capabilityKey);
  var override = getCellAIOverrideMeta(app, cellId);
  var activeProviderId = String(app && app.activeAIProviderId ? app.activeAIProviderId : '').trim();
  var selectedProvider =
    getProviderById(providerOptions, override && override.providerId) ||
    getProviderById(providerOptions, activeProviderId) ||
    providerOptions[0] ||
    null;
  var selectedModelId =
    String((override && override.modelId) || (selectedProvider && selectedProvider.model) || '').trim();
  return {
    visible: true,
    disabled: locked === true || !providerOptions.length,
    formulaKind: String(formula.formulaKind || ''),
    capabilityKey: String(formula.capabilityKey || ''),
    label: String(formula.label || ''),
    providerOptions: providerOptions,
    currentProviderId: String(selectedProvider && selectedProvider.id ? selectedProvider.id : ''),
    currentProviderName: String(selectedProvider && selectedProvider.name ? selectedProvider.name : ''),
    currentModelId: selectedModelId,
    modelOptions: selectedProvider ? selectedProvider.models : [],
    overrideProviderId: String((override && override.providerId) || ''),
    overrideModelId: String((override && override.modelId) || ''),
  };
}

export function setAvailableAIProviders(app, providers, activeProviderId) {
  app.availableAIProviders = Array.isArray(providers)
    ? providers
        .map(function (provider) {
          return provider && typeof provider === 'object' ? { ...provider } : null;
        })
        .filter(Boolean)
    : [];
  app.activeAIProviderId = String(activeProviderId || '').trim();
  if (typeof app.publishUiState === 'function') app.publishUiState();
}

export function applyAttachmentProviderSelection(app, providerId) {
  if (!app || typeof app.setCellMeta !== 'function') return;
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  if (!activeCellId) return;
  var normalizedProviderId = String(providerId || '').trim();
  var providerOptionsUi = collectAttachmentProviderUi(
    app,
    activeCellId,
    app.getRawCellValue ? app.getRawCellValue(activeCellId) : '',
    false,
  );
  var selectedProvider = getProviderById(
    providerOptionsUi.providerOptions,
    normalizedProviderId,
  );
  app.setCellMeta(activeCellId, {
    ai: {
      providerId: normalizedProviderId,
      modelId: selectedProvider && selectedProvider.model ? selectedProvider.model : '',
    },
  });
  if (typeof app.publishUiState === 'function') app.publishUiState();
}

export function applyAttachmentModelSelection(app, modelId) {
  if (!app || typeof app.setCellMeta !== 'function') return;
  var activeCellId = String(getActiveSourceCellId(app) || '').toUpperCase();
  if (!activeCellId) return;
  var currentOverride = getCellAIOverrideMeta(app, activeCellId) || {};
  var providerUi = collectAttachmentProviderUi(
    app,
    activeCellId,
    app.getRawCellValue ? app.getRawCellValue(activeCellId) : '',
    false,
  );
  var providerId =
    String(currentOverride.providerId || providerUi.currentProviderId || '').trim();
  app.setCellMeta(activeCellId, {
    ai: {
      providerId: providerId,
      modelId: String(modelId || '').trim(),
    },
  });
  if (typeof app.publishUiState === 'function') app.publishUiState();
}
