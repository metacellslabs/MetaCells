import { getActiveSourceCellId } from './selection-source-runtime.js';
import { getAIResultMode, isAIFormula } from '../../../lib/ai-formula.js';

let attachmentUploadRuntimePromise = null;

function loadAttachmentUploadRuntime() {
  if (!attachmentUploadRuntimePromise) {
    attachmentUploadRuntimePromise = import('./attachment-upload-runtime.js');
  }
  return attachmentUploadRuntimePromise;
}

function refreshImageAttachmentDescriptionLazy(app, options) {
  return loadAttachmentUploadRuntime().then((module) =>
    module.refreshImageAttachmentDescription(app, options),
  );
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const FORMULA_KIND_TEXT = 'text';
const FORMULA_KIND_IMAGE = 'image';
const FORMULA_KIND_VIDEO = 'video';
const FORMULA_KIND_AUDIO = 'audio';
const FORMULA_KIND_CONTENT = 'content';
const FORMULA_KIND_ATTACHMENT_IMAGE = 'attachment-image';

const FORMULA_CAPABILITY_MAP = {
  TEXT: {
    formulaName: 'TEXT',
    formulaKind: FORMULA_KIND_TEXT,
    capabilityKey: 'text2text',
    label: 'Text',
  },
  IMAGE: {
    formulaName: 'IMAGE',
    formulaKind: FORMULA_KIND_IMAGE,
    capabilityKey: 'imageGeneration',
    label: 'Image',
  },
  VIDEO: {
    formulaName: 'VIDEO',
    formulaKind: FORMULA_KIND_VIDEO,
    capabilityKey: 'videoGeneration',
    label: 'Video',
  },
  AUDIO: {
    formulaName: 'AUDIO',
    formulaKind: FORMULA_KIND_AUDIO,
    capabilityKey: 'audioGeneration',
    label: 'Audio',
  },
  SAY: {
    formulaName: 'SAY',
    formulaKind: FORMULA_KIND_AUDIO,
    capabilityKey: 'audioGeneration',
    label: 'Speech',
  },
  MUSIC: {
    formulaName: 'MUSIC',
    formulaKind: FORMULA_KIND_AUDIO,
    capabilityKey: 'musicGeneration',
    label: 'Music',
  },
  CREATE_CONTENT: {
    formulaName: 'CREATE_CONTENT',
    formulaKind: FORMULA_KIND_CONTENT,
    capabilityKey: 'contentCreation',
    label: 'Content',
  },
  ATTACHMENT_IMAGE: {
    formulaName: 'ATTACHMENT_IMAGE',
    formulaKind: FORMULA_KIND_ATTACHMENT_IMAGE,
    capabilityKey: 'image2text',
    label: 'Describe image',
  },
};

const CAPABILITY_ALIASES = {
  text2text: ['text2text', 'chat', 'textGeneration'],
  image2text: ['image2text', 'vision', 'imageUnderstanding'],
  imageGeneration: ['imageGeneration', 'text2image'],
  videoGeneration: ['videoGeneration', 'text2video'],
  audioGeneration: ['audioGeneration', 'text2audio'],
  musicGeneration: ['musicGeneration', 'text2music'],
  contentCreation: ['contentCreation'],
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
  pushModel(source.defaultModelId || source.model, source.defaultModelId || source.model);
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

function getLiveModelCatalog(provider) {
  return provider && provider.liveModelCatalog && typeof provider.liveModelCatalog === 'object'
    ? provider.liveModelCatalog
    : null;
}

function getLiveModelsForCapability(provider, capabilityKey) {
  var catalog = getLiveModelCatalog(provider);
  var models = Array.isArray(catalog && catalog.models) ? catalog.models : [];
  var aliases = getCapabilityAliases(capabilityKey);
  return models.filter(function (model) {
    if (
      String(capabilityKey || '').trim() === 'image2text' &&
      modelSupportsImageInput(provider, model && model.id)
    ) {
      return true;
    }
    return aliases.some(function (alias) {
      return !!(model && model.capabilities && model.capabilities[alias] === true);
    });
  });
}

function modelSupportsImageInput(provider, modelId) {
  var providerType = String((provider && provider.type) || '').trim().toLowerCase();
  var modelName = String(modelId || '').trim().toLowerCase();
  if (!providerType || !modelName) return false;
  if (providerType === 'deepseek') {
    return modelName.indexOf('vl') >= 0 || modelName.indexOf('vision') >= 0;
  }
  if (providerType === 'openai') {
    return modelName.indexOf('gpt-4o') >= 0 || modelName.indexOf('gpt-4.1') >= 0;
  }
  if (providerType === 'vertex' || providerType === 'bedrock' || providerType === 'corporate') {
    return (
      modelName.indexOf('vision') >= 0 ||
      modelName.indexOf('image') >= 0 ||
      modelName.indexOf('gemini') >= 0 ||
      modelName.indexOf('claude') >= 0
    );
  }
  if (providerType === 'gemini') {
    return modelName.indexOf('gemini') >= 0;
  }
  if (providerType === 'lm_studio') {
    return (
      modelName.indexOf('vision') >= 0 ||
      modelName.indexOf('vl') >= 0 ||
      modelName.indexOf('vlm') >= 0 ||
      modelName.indexOf('llava') >= 0 ||
      /glm.*\d+v/.test(modelName)
    );
  }
  return false;
}

function detectAttachmentFormula(app, cellId, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return null;
  var attachment =
    app && typeof app.parseAttachmentSource === 'function'
      ? app.parseAttachmentSource(raw)
      : null;
  if (
    attachment &&
    String(attachment.type || '').toLowerCase().indexOf('image/') === 0
  ) {
    return FORMULA_CAPABILITY_MAP.ATTACHMENT_IMAGE;
  }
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
  var liveModels = getLiveModelsForCapability(provider, capabilityKey);
  if (liveModels.length) return true;
  if (getLiveModelCatalog(provider) && String(capabilityKey || '').trim() !== 'text2text') {
    return false;
  }
  var capabilities =
    provider && provider.capabilities && typeof provider.capabilities === 'object'
      ? provider.capabilities
      : {};
  if (String(capabilityKey || '').trim() === 'image2text') {
    var models = normalizeModelOptions(provider);
    if (
      modelSupportsImageInput(
        provider,
        String((provider && (provider.model || provider.defaultModelId)) || '').trim(),
      )
    ) {
      return true;
    }
    return models.some(function (model) {
      return modelSupportsImageInput(provider, model && model.id);
    });
  }
  if (String(capabilityKey || '').trim() === 'text2text') {
    var providerType = String((provider && provider.type) || '').trim().toLowerCase();
    return providerType !== 'image_generator' && providerType !== 'local_search';
  }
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

function getDefaultProviderSelection(app, capabilityKey) {
  var defaults =
    app && app.defaultAIProviders && typeof app.defaultAIProviders === 'object'
      ? app.defaultAIProviders
      : null;
  if (!defaults) return null;
  var aliases = getCapabilityAliases(capabilityKey);
  for (var i = 0; i < aliases.length; i++) {
    var key = aliases[i];
    var selection =
      defaults[key] && typeof defaults[key] === 'object' ? defaults[key] : null;
    if (!selection) continue;
    var providerId = String(selection.providerId || '').trim();
    var modelId = String(selection.modelId || '').trim();
    if (!providerId && !modelId) continue;
    return {
      providerId: providerId,
      modelId: modelId,
    };
  }
  return null;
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
      var liveModels = getLiveModelsForCapability(provider, capabilityKey).map(function (model) {
        return {
          id: String((model && model.id) || '').trim(),
          label: String((model && (model.name || model.id)) || '').trim(),
        };
      }).filter(function (model) {
        return !!model.id;
      });
      var allModels = liveModels.length ? liveModels : normalizeModelOptions(provider);
      var filteredModels =
        String(capabilityKey || '').trim() === 'image2text'
          ? allModels.filter(function (model) {
              return modelSupportsImageInput(provider, model && model.id);
            })
          : allModels;
      var defaultModel = String(provider.model || provider.defaultModelId || '').trim();
      if (
        String(capabilityKey || '').trim() === 'image2text' &&
        !modelSupportsImageInput(provider, defaultModel)
      ) {
        defaultModel = String((filteredModels[0] && filteredModels[0].id) || '').trim();
      }
      return {
        id: String(provider.id || ''),
        name: String(provider.name || provider.id || '').trim(),
        model: defaultModel,
        models: filteredModels,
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
      formulaKind: String(),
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
  var defaultSelection = getDefaultProviderSelection(app, formula.capabilityKey);
  var activeProviderId = String(app && app.activeAIProviderId ? app.activeAIProviderId : '').trim();
  var selectedProvider =
    getProviderById(providerOptions, override && override.providerId) ||
    getProviderById(providerOptions, defaultSelection && defaultSelection.providerId) ||
    getProviderById(providerOptions, activeProviderId) ||
    providerOptions[0] ||
    null;
  var preferredModelId = String((override && override.modelId) || '').trim();
  if (
    !preferredModelId &&
    selectedProvider &&
    String((defaultSelection && defaultSelection.providerId) || '').trim() ===
      String(selectedProvider.id || '').trim()
  ) {
    preferredModelId = String((defaultSelection && defaultSelection.modelId) || '').trim();
  }
  var selectedModelId =
    String(preferredModelId || (selectedProvider && selectedProvider.model) || '').trim();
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

export function setAvailableAIProviders(
  app,
  providers,
  activeProviderId,
  defaultAIProviders,
) {
  app.availableAIProviders = Array.isArray(providers)
    ? providers
        .map(function (provider) {
          return provider && typeof provider === 'object' ? { ...provider } : null;
        })
        .filter(Boolean)
    : [];
  app.activeAIProviderId = String(activeProviderId || '').trim();
  app.defaultAIProviders =
    defaultAIProviders && typeof defaultAIProviders === 'object'
      ? JSON.parse(JSON.stringify(defaultAIProviders))
      : {};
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
  void refreshImageAttachmentDescriptionLazy(app, {
    sheetId:
      typeof app.getVisibleSheetId === 'function'
        ? String(app.getVisibleSheetId() || '')
        : String(app.activeSheetId || ''),
    cellId: activeCellId,
  }).catch(function () {});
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
  void refreshImageAttachmentDescriptionLazy(app, {
    sheetId:
      typeof app.getVisibleSheetId === 'function'
        ? String(app.getVisibleSheetId() || '')
        : String(app.activeSheetId || ''),
    cellId: activeCellId,
  }).catch(function () {});
}
