import { rpc } from '../../../../lib/rpc-client.js';

const SETTINGS_TTL_MS = 15000;
const VIRTUAL_FORMULAS_TTL_MS = 15000;

let settingsCache = {
  data: null,
  promise: null,
  expiresAt: 0,
};

let virtualFormulasCache = {
  data: null,
  promise: null,
  expiresAt: 0,
};

function hasFreshCache(entry) {
  return !!entry && entry.data && entry.expiresAt > Date.now();
}

export function invalidateSettingsCache() {
  settingsCache = {
    data: null,
    promise: null,
    expiresAt: 0,
  };
}

export function invalidateVirtualFormulasCache() {
  virtualFormulasCache = {
    data: null,
    promise: null,
    expiresAt: 0,
  };
}

export function fetchSettingsCached(options = {}) {
  const force = !!(options && options.force);
  if (!force && hasFreshCache(settingsCache)) {
    return Promise.resolve(settingsCache.data);
  }
  if (!force && settingsCache.promise) {
    return settingsCache.promise;
  }
  const request = rpc('settings.get')
    .then((data) => {
      settingsCache = {
        data,
        promise: null,
        expiresAt: Date.now() + SETTINGS_TTL_MS,
      };
      return data;
    })
    .catch((error) => {
      settingsCache.promise = null;
      throw error;
    });
  settingsCache.promise = request;
  return request;
}

export function fetchVirtualFormulasCached(options = {}) {
  const force = !!(options && options.force);
  if (!force && hasFreshCache(virtualFormulasCache)) {
    return Promise.resolve(virtualFormulasCache.data);
  }
  if (!force && virtualFormulasCache.promise) {
    return virtualFormulasCache.promise;
  }
  const request = Promise.all([
    rpc('virtualFormulas.listDefinitions'),
    rpc('virtualFormulas.listInstallations', 'local-runtime'),
  ])
    .then(([definitions, installations]) => {
      const bundle = {
        definitions: Array.isArray(definitions) ? definitions : [],
        installations: Array.isArray(installations) ? installations : [],
      };
      virtualFormulasCache = {
        data: bundle,
        promise: null,
        expiresAt: Date.now() + VIRTUAL_FORMULAS_TTL_MS,
      };
      return bundle;
    })
    .catch((error) => {
      virtualFormulasCache.promise = null;
      throw error;
    });
  virtualFormulasCache.promise = request;
  return request;
}

export function buildVirtualFormulaDefinitionMap(definitions) {
  const definitionById = {};
  (Array.isArray(definitions) ? definitions : []).forEach((record) => {
    const definition =
      record && record.definition && typeof record.definition === 'object'
        ? record.definition
        : null;
    const definitionId = String(definition && definition.id ? definition.id : '').trim();
    if (!definitionId) return;
    definitionById[definitionId] = record;
  });
  return definitionById;
}

export function buildInstalledFormulaRecords(bundle) {
  const definitionRecordsById = buildVirtualFormulaDefinitionMap(
    bundle && bundle.definitions,
  );
  return (Array.isArray(bundle && bundle.installations) ? bundle.installations : []).map(
    (installation) => {
      const item = installation && typeof installation === 'object' ? installation : {};
      const definitionId = String(item.definitionId || '').trim();
      const record = definitionRecordsById[definitionId] || null;
      const definition =
        record && record.definition && typeof record.definition === 'object'
          ? record.definition
          : null;
      const inputs =
        definition && Array.isArray(definition.inputs) ? definition.inputs : [];
      const outputs =
        definition && Array.isArray(definition.outputs) ? definition.outputs : [];
      const outputKind =
        definition &&
        definition.defaults &&
        definition.defaults.runtimeOutput &&
        typeof definition.defaults.runtimeOutput === 'object'
          ? String(definition.defaults.runtimeOutput.kind || '').trim().toLowerCase()
          : outputs[0] && outputs[0].type
            ? String(outputs[0].type || '').trim().toLowerCase()
            : '';
      const signature = `${String(
        definition && definition.name ? definition.name : definitionId,
      ).trim()}(${inputs
        .map((entry, index) =>
          String((entry && (entry.name || entry.id)) || `arg${index + 1}`).trim(),
        )
        .filter(Boolean)
        .join(', ')})`;
      return {
        installationId: String(item._id || '').trim(),
        definitionId,
        ownerId: String(item.ownerId || '').trim(),
        active: item.active !== false,
        updatedAt: item.updatedAt || item.createdAt || null,
        name: String(definition && definition.name ? definition.name : definitionId).trim(),
        description: String(
          definition && definition.description ? definition.description : '',
        ).trim(),
        tags: [],
        inputCount: inputs.length,
        outputCount: outputs.length,
        outputKind: outputKind || 'cell',
        signature,
      };
    },
  );
}
