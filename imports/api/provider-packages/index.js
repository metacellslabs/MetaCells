import { defineModel } from '../../../lib/orm.js';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { PROVIDER_RUNTIME_STATUSES } from '../../lib/cell-state.js';

export const ProviderPackageDefinitions = defineModel('provider_package_definitions');
export const ProviderRuntimeStates = defineModel('provider_runtime_states', {
  store: 'runtime',
});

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

function normalizeBoolean(value, fallback = false) {
  return value == null ? !!fallback : value === true;
}

function buildId(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeObjectMap(input) {
  const source = asPlainObject(input);
  const next = {};
  Object.keys(source).forEach((key) => {
    const normalizedKey = normalizeText(key);
    if (!normalizedKey) return;
    next[normalizedKey] = source[key];
  });
  return next;
}

function normalizeCapabilityMap(input) {
  const source = asPlainObject(input);
  const next = {};
  Object.keys(source).forEach((key) => {
    const capabilityId = normalizeText(key);
    if (!capabilityId) return;
    const value = source[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const normalized = asPlainObject(value);
      next[capabilityId] = {
        enabled: normalized.enabled !== false,
        apiStyle: normalizeText(normalized.apiStyle),
        model: normalizeText(normalized.model),
        defaultModelId: normalizeText(normalized.defaultModelId),
        models: (Array.isArray(normalized.models) ? normalized.models : [])
          .map((item) => {
            if (item && typeof item === 'object') {
              return normalizeText(item.id || item.modelId || item.label);
            }
            return normalizeText(item);
          })
          .filter(Boolean),
        mimeType: normalizeText(normalized.mimeType),
        fileExtension: normalizeText(normalized.fileExtension),
        size: normalizeText(normalized.size),
        pollIntervalMs: Number(normalized.pollIntervalMs || 0) || 0,
        aspectRatio: normalizeText(normalized.aspectRatio),
        options: normalizeObjectMap(normalized.options),
      };
      return;
    }
    next[capabilityId] = { enabled: value === true };
  });
  return next;
}

function normalizeModel(model) {
  const source = asPlainObject(model);
  const id = normalizeText(source.id || source.modelId);
  if (!id) return null;
  return {
    id,
    capabilityId: normalizeText(source.capabilityId || source.capability),
    name: normalizeText(source.name || source.label || id),
    providerModelId: normalizeText(source.providerModelId || source.remoteId || id),
    enabled: source.enabled !== false,
    metadata: normalizeObjectMap(source.metadata),
  };
}

function normalizeModels(values) {
  return (Array.isArray(values) ? values : [])
    .map((item) => normalizeModel(item))
    .filter(Boolean);
}

function normalizeProvider(input) {
  const source = asPlainObject(input);
  const id = normalizeText(source.id || source.providerId);
  if (!id) {
    throw new AppError('provider-package-invalid', 'Provider package is missing provider.id');
  }
  const baseUrlTemplate = normalizeText(source.baseUrlTemplate || source.baseUrl);
  const models = normalizeModels(source.models);
  const capabilityMap = normalizeCapabilityMap(source.capabilities);
  return {
    id,
    type: normalizeText(source.type || 'provider'),
    name: normalizeText(source.name || id),
    description: normalizeText(source.description),
    apiStyle: normalizeText(source.apiStyle),
    enabled: source.enabled !== false,
    defaultModelId: normalizeText(source.defaultModelId),
    baseUrl: normalizeText(source.baseUrl),
    baseUrlTemplate,
    capabilities: capabilityMap,
    models,
    config: normalizeObjectMap(source.config),
    auth: normalizeObjectMap(source.auth),
    metadata: normalizeObjectMap(source.metadata),
  };
}

function normalizeRuntimeCommand(input) {
  const source = asPlainObject(input);
  return {
    type: normalizeText(source.type || 'command'),
    command: normalizeText(source.command || source.cmd),
    args: normalizeStringArray(source.args),
    cwd: normalizeText(source.cwd),
    shell: normalizeBoolean(source.shell, false),
    env: normalizeObjectMap(source.env),
  };
}

function normalizeNetwork(input) {
  const source = asPlainObject(input);
  return {
    host: normalizeText(source.host || source.bind || '127.0.0.1') || '127.0.0.1',
    preferredPort: Number(source.preferredPort || source.port || 0) || 0,
    portRange: Array.isArray(source.portRange)
      ? source.portRange.map((value) => Number(value) || 0).slice(0, 2)
      : [],
    protocol: normalizeText(source.protocol || 'http') || 'http',
  };
}

function normalizeRuntime(input) {
  const source = asPlainObject(input);
  return {
    kind: normalizeText(source.kind || 'service'),
    transport: normalizeText(source.transport || 'http'),
    start: normalizeRuntimeCommand(source.start),
    stop: normalizeRuntimeCommand(source.stop),
    network: normalizeNetwork(source.network),
    health: {
      path: normalizeText(source.health && source.health.path) || '/health',
      method: normalizeText(source.health && source.health.method) || 'GET',
    },
    metadata: normalizeObjectMap(source.metadata),
  };
}

function normalizeDependency(input) {
  const source = asPlainObject(input);
  const id = normalizeText(source.id || source.name);
  if (!id) return null;
  return {
    id,
    kind: normalizeText(source.kind || source.type),
    group: normalizeText(source.group),
    command: normalizeText(source.command),
    python: normalizeText(source.python),
    packageManager: normalizeText(source.packageManager),
    packageName: normalizeText(source.packageName),
    version: normalizeText(source.version),
    path: normalizeText(source.path),
    requirementsFile: normalizeText(source.requirementsFile),
    optional: source.optional === true,
    install: normalizeObjectMap(source.install),
    metadata: normalizeObjectMap(source.metadata),
  };
}

function normalizeDependencies(input) {
  if (Array.isArray(input)) {
    return input.map((item) => normalizeDependency(item)).filter(Boolean);
  }
  const source = asPlainObject(input);
  return Object.keys(source).flatMap((groupKey) =>
    (Array.isArray(source[groupKey]) ? source[groupKey] : [])
      .map((item) => normalizeDependency({ ...asPlainObject(item), group: groupKey }))
      .filter(Boolean),
  );
}

function normalizeResource(input) {
  const source = asPlainObject(input);
  const id = normalizeText(source.id || source.name);
  if (!id) return null;
  const resourceSource = asPlainObject(source.source);
  return {
    id,
    kind: normalizeText(source.kind || source.type),
    path: normalizeText(source.path || source.targetPath),
    url: normalizeText(source.url || resourceSource.url),
    installMode: normalizeText(source.installMode || source.mode),
    checksum: normalizeText(source.checksum),
    required: source.required === true,
    source: {
      type: normalizeText(resourceSource.type),
      provider: normalizeText(resourceSource.provider),
      ref: normalizeText(resourceSource.ref),
    },
    metadata: normalizeObjectMap(source.metadata),
  };
}

function normalizeResources(input) {
  return (Array.isArray(input) ? input : [])
    .map((item) => normalizeResource(item))
    .filter(Boolean);
}

function normalizeArtifact(input) {
  const source = asPlainObject(input);
  const path = normalizeText(source.path);
  if (!path) return null;
  return {
    path,
    required: source.required === true,
    metadata: normalizeObjectMap(source.metadata),
  };
}

function normalizeArtifacts(input) {
  return (Array.isArray(input) ? input : [])
    .map((item) => normalizeArtifact(item))
    .filter(Boolean);
}

function applyTemplate(template, values) {
  const source = normalizeText(template);
  if (!source) return '';
  return source.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) => normalizeText(values[key]));
}

function resolvePackageBaseUrl(pkg, runtimeState = {}) {
  const provider = asPlainObject(pkg && pkg.provider);
  const runtime = asPlainObject(pkg && pkg.runtime);
  const network = asPlainObject(runtime.network);
  const state = asPlainObject(runtimeState);
  const host = normalizeText(state.host || network.host || '127.0.0.1') || '127.0.0.1';
  const port = Number(state.port || network.preferredPort || 0) || 0;
  if (normalizeText(state.baseUrl)) {
    return normalizeText(state.baseUrl);
  }
  const template = normalizeText(provider.baseUrlTemplate || provider.baseUrl);
  if (template) {
    return applyTemplate(template, { host, port });
  }
  if (!port) return '';
  const protocol = normalizeText(network.protocol || 'http') || 'http';
  return `${protocol}://${host}:${port}`;
}

export function normalizeProviderPackage(input) {
  const source = asPlainObject(input);
  const manifest = asPlainObject(source.manifest);
  const provider = normalizeProvider(source.provider);
  const packageId = buildId(
    manifest.id || source.id || provider.id,
  );
  if (!packageId) {
    throw new AppError('provider-package-invalid', 'Provider package is missing an id');
  }
  const title = normalizeText(manifest.title || provider.name || packageId);
  const runtime = normalizeRuntime(source.runtime);
  return {
    manifest: {
      format: normalizeText(manifest.format || 'metacells-provider-package'),
      kind: 'provider',
      id: packageId,
      packageVersion: Number(manifest.packageVersion || manifest.version) || 1,
      title,
      description: normalizeText(manifest.description || provider.description),
      tags: normalizeStringArray(manifest.tags),
      providerId: provider.id,
      exportedAt: normalizeText(manifest.exportedAt) || new Date().toISOString(),
    },
    provider,
    runtime,
    dependencies: normalizeDependencies(source.dependencies),
    resources: normalizeResources(source.resources),
    artifacts: normalizeArtifacts(source.artifacts),
    metadata: {
      hasRuntime: !!normalizeText(runtime.start.command),
      baseUrl: resolvePackageBaseUrl({ provider, runtime }),
    },
  };
}

async function upsertRuntimeState(pkg) {
  const packageId = normalizeText(pkg && pkg.manifest && pkg.manifest.id);
  if (!packageId) return null;
  const existing = await ProviderRuntimeStates.findOneAsync({ packageId });
  const payload = {
    packageId,
    providerId: normalizeText(pkg && pkg.provider && pkg.provider.id),
    status: normalizeText(existing && existing.status) || 'installed',
    host:
      normalizeText(existing && existing.host) ||
      normalizeText(pkg && pkg.runtime && pkg.runtime.network && pkg.runtime.network.host) ||
      '127.0.0.1',
    port:
      Number(existing && existing.port) ||
      Number(pkg && pkg.runtime && pkg.runtime.network && pkg.runtime.network.preferredPort) ||
      0,
    baseUrl: resolvePackageBaseUrl(pkg, existing || {}),
    lastHealthStatus: normalizeText(existing && existing.lastHealthStatus),
    lastHealthAt: existing && existing.lastHealthAt ? existing.lastHealthAt : null,
    lastHealthError: normalizeText(existing && existing.lastHealthError),
  };
  if (existing && existing._id) {
    await ProviderRuntimeStates.updateAsync(existing._id, { $set: payload });
    return ProviderRuntimeStates.findByIdAsync(existing._id);
  }
  return ProviderRuntimeStates.createAsync(payload);
}

async function upsertProviderPackageDefinition(normalizedPackage, publishState = 'installed') {
  const pkg = normalizeProviderPackage(normalizedPackage);
  const existing = await ProviderPackageDefinitions.findOneAsync({
    'manifest.id': pkg.manifest.id,
  });
  const payload = {
    manifest: pkg.manifest,
    provider: pkg.provider,
    runtime: pkg.runtime,
    dependencies: pkg.dependencies,
    resources: pkg.resources,
    artifacts: pkg.artifacts,
    metadata: pkg.metadata,
    publishState: normalizeText(publishState || 'installed').toLowerCase() || 'installed',
  };
  let definition = null;
  if (existing && existing._id) {
    await ProviderPackageDefinitions.updateAsync(existing._id, { $set: payload });
    definition = await ProviderPackageDefinitions.findByIdAsync(existing._id);
  } else {
    definition = await ProviderPackageDefinitions.createAsync(payload);
  }
  const runtimeState = await upsertRuntimeState(pkg);
  return { definition, runtimeState, package: pkg };
}

async function getProviderPackageDefinition(packageId) {
  const normalizedPackageId = normalizeText(packageId);
  if (!normalizedPackageId) {
    throw new AppError('provider-package-invalid', 'Package id is required');
  }
  const pkg = await ProviderPackageDefinitions.findOneAsync({ 'manifest.id': normalizedPackageId });
  if (!pkg) {
    throw new AppError('provider-package-not-found', 'Installed provider package not found');
  }
  return pkg;
}

async function refreshRuntimeHealth(packageId) {
  const definition = await getProviderPackageDefinition(packageId);
  const runtimeState =
    (await ProviderRuntimeStates.findOneAsync({ packageId: definition.manifest.id })) || {};
  const baseUrl = resolvePackageBaseUrl(definition, runtimeState);
  const healthPath = normalizeText(definition.runtime && definition.runtime.health && definition.runtime.health.path) || '/health';
  const healthUrl = /^https?:\/\//i.test(healthPath)
    ? healthPath
    : `${baseUrl}${healthPath.startsWith('/') ? '' : '/'}${healthPath}`;
  if (!baseUrl && !/^https?:\/\//i.test(healthPath)) {
    const pendingPayload = {
      status: PROVIDER_RUNTIME_STATUSES.INSTALLED,
      baseUrl: '',
      lastHealthStatus: 'unknown',
      lastHealthError: 'Provider runtime URL is not resolved yet',
      lastHealthAt: new Date(),
    };
    await ProviderRuntimeStates.upsertAsync(
      { packageId: definition.manifest.id },
      { $set: { packageId: definition.manifest.id, providerId: definition.provider.id, ...pendingPayload } },
    );
    return ProviderRuntimeStates.findOneAsync({ packageId: definition.manifest.id });
  }
  try {
    const response = await fetch(healthUrl, { method: 'GET' });
    const payload = {
      status: response.ok
        ? PROVIDER_RUNTIME_STATUSES.REACHABLE
        : PROVIDER_RUNTIME_STATUSES.ERROR,
      host: normalizeText(runtimeState.host || definition.runtime.network.host || '127.0.0.1') || '127.0.0.1',
      port: Number(runtimeState.port || definition.runtime.network.preferredPort || 0) || 0,
      baseUrl,
      lastHealthStatus: response.ok ? 'ok' : `http-${response.status}`,
      lastHealthError: response.ok ? '' : `Health request failed with status ${response.status}`,
      lastHealthAt: new Date(),
    };
    await ProviderRuntimeStates.upsertAsync(
      { packageId: definition.manifest.id },
      { $set: { packageId: definition.manifest.id, providerId: definition.provider.id, ...payload } },
    );
  } catch (error) {
    await ProviderRuntimeStates.upsertAsync(
      { packageId: definition.manifest.id },
      {
        $set: {
          packageId: definition.manifest.id,
          providerId: definition.provider.id,
          status: PROVIDER_RUNTIME_STATUSES.OFFLINE,
          host: normalizeText(runtimeState.host || definition.runtime.network.host || '127.0.0.1') || '127.0.0.1',
          port: Number(runtimeState.port || definition.runtime.network.preferredPort || 0) || 0,
          baseUrl,
          lastHealthStatus: 'offline',
          lastHealthError: normalizeText(error && error.message),
          lastHealthAt: new Date(),
        },
      },
    );
  }
  return ProviderRuntimeStates.findOneAsync({ packageId: definition.manifest.id });
}

registerMethods({
  async 'providerPackages.previewImportPackage'(pkg) {
    check(pkg, Object);
    const normalized = normalizeProviderPackage(pkg);
    return {
      package: normalized,
      runtime: {
        hasRuntime: normalized.metadata.hasRuntime,
        baseUrl: normalized.metadata.baseUrl,
      },
    };
  },

  async 'providerPackages.importPackage'(input) {
    check(input, {
      package: Object,
      publishState: Match.Maybe(String),
    });
    const result = await upsertProviderPackageDefinition(
      input.package || {},
      normalizeText(input.publishState || 'installed'),
    );
    return result;
  },

  async 'providerPackages.listLocalPackages'() {
    const definitions = await ProviderPackageDefinitions.find(
      {},
      { sort: { updatedAt: -1, _id: -1 } },
    ).fetchAsync();
    const runtimeStates = await ProviderRuntimeStates.find({}).fetchAsync();
    const runtimeByPackageId = new Map(
      runtimeStates.map((item) => [normalizeText(item && item.packageId), item]),
    );
    return definitions.map((item) => ({
      ...item,
      runtimeState: runtimeByPackageId.get(normalizeText(item && item.manifest && item.manifest.id)) || null,
    }));
  },

  async 'providerPackages.getRuntimeStatus'(packageId) {
    check(packageId, String);
    const definition = await getProviderPackageDefinition(packageId);
    const runtimeState =
      (await ProviderRuntimeStates.findOneAsync({ packageId: definition.manifest.id })) || null;
    return {
      definition,
      runtimeState,
      resolvedBaseUrl: resolvePackageBaseUrl(definition, runtimeState || {}),
    };
  },

  async 'providerPackages.checkRuntimeHealth'(packageId) {
    check(packageId, String);
    const runtimeState = await refreshRuntimeHealth(packageId);
    const definition = await getProviderPackageDefinition(packageId);
    return {
      definition,
      runtimeState,
      resolvedBaseUrl: resolvePackageBaseUrl(definition, runtimeState || {}),
    };
  },

  async 'providerPackages.removePackage'(packageId) {
    check(packageId, String);
    const definition = await getProviderPackageDefinition(packageId);
    await ProviderPackageDefinitions.removeAsync({ _id: definition._id });
    await ProviderRuntimeStates.removeAsync({ packageId: definition.manifest.id });
    return {
      ok: true,
      packageId: definition.manifest.id,
    };
  },
});
