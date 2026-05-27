const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const JSZip = require('jszip');
const { debugLog } = require('../imports/lib/debug-log.cjs');

const projectRoot = path.resolve(__dirname, '..');
const runtimeRoot = path.join(projectRoot, '.desktop-runtime');
const cacheRoot = path.join(projectRoot, '.desktop-cache');
const desktopToolsRoot = path.join(projectRoot, '.desktop-tools');
const backendRuntimeDependenciesPath = path.join(
  projectRoot,
  'scripts',
  'desktop-backend-runtime-dependencies.json',
);
const channelRuntimeDependenciesPath = path.join(
  projectRoot,
  'scripts',
  'desktop-channel-runtime-dependencies.json',
);
const stagedBackendRoot = path.join(runtimeRoot, 'backend');
const stagedNodeRoot = path.join(runtimeRoot, 'node');
const stagedPostgresRoot = path.join(runtimeRoot, 'postgres');
const hubArtifactsRoot = path.join(projectRoot, 'dist', 'hub-channel-runtime');
const targetPlatform = process.env.METACELLS_DESKTOP_TARGET_PLATFORM || process.platform;
const targetArch = process.env.METACELLS_DESKTOP_TARGET_ARCH || process.arch;
const desktopMode = String(process.env.METACELLS_DESKTOP_MODE || 'build').trim().toLowerCase();
const desktopDatabaseBackend = String(
  process.env.METACELLS_DESKTOP_DB_BACKEND ||
  process.env.METACELLS_DB_BACKEND ||
  'postgres',
).trim().toLowerCase();
const NODE_MODULES_PRUNE_DIR_NAMES = new Set([
  '.bin',
  'test',
  'tests',
  'docs',
  'doc',
  'example',
  'examples',
  '.github',
  '.husky',
  'benchmarks',
]);
const NODE_MODULES_PRUNE_FILE_PATTERNS = [
  /\.d\.ts$/i,
  /\.ts$/i,
  /\.map$/i,
  /\.md$/i,
  /\.markdown$/i,
  /\.pdf$/i,
  /(?:^|\/)[^/]*\.test\.[cm]?js$/i,
  /(?:^|\/)[^/]*test[^/]*\.js$/i,
  /(?:^|\/)tests\.js$/i,
  /(?:^|\/)\.ds_store$/i,
  /(?:^|\/)\.gitignore$/i,
  /(?:^|\/)\.npmignore$/i,
  /(?:^|\/)\.package-lock\.json$/i,
  /(?:^|\/)(?:bower|component)\.json$/i,
  /(?:^|\/)tsconfig(?:\.[^/]+)?$/i,
  /(?:^|\/)(?:readme|changelog|changes|history|contributing|security)(?:\.[^/]+)?$/i,
];
const BUNDLE_PRUNE_DIR_NAMES = new Set([
  'src',
  'test',
  'tests',
  'docs',
  'doc',
  'example',
  'examples',
  '.github',
]);
const BUNDLE_PRUNE_FILE_PATTERNS = [
  /\.d\.ts$/i,
  /\.ts$/i,
  /\.map$/i,
  /\.md$/i,
  /\.markdown$/i,
  /\.pdf$/i,
  /(?:^|\/)\.ds_store$/i,
  /(?:^|\/)\.gitignore$/i,
  /(?:^|\/)\.npmignore$/i,
  /(?:^|\/)tsconfig(?:\.[^/]+)?$/i,
  /(?:^|\/)\.package-lock\.json$/i,
  /(?:^|\/)package-lock\.json$/i,
  /(?:^|\/)(?:bower|component)\.json$/i,
  /(?:^|\/)(?:readme|changelog|changes|history|contributing|security)(?:\.[^/]+)?$/i,
];
const CHANNEL_RUNTIME_SOURCE_RELATIVE_PATHS = [
  'imports/api/channels',
  'imports/api/channel-packages',
];
const BASE_BUNDLE_CHANNEL_STRIP_RELATIVE_PATHS = [
  'imports/api/channels/connectors',
  'imports/api/channels/server/handlers',
  'imports/api/channel-packages',
];
const MAC_POSTGRES_FIXED_LIB_DIR = '/tmp/metacells-pg-lib-000000000';
const MAC_POSTGRES_FIXED_SHARE_DIR = '/tmp/metacells-pg-share-000000000';

function getSpawnEnv() {
  const env = { ...process.env };
  delete env.NO_COLOR;
  delete env.FORCE_COLOR;
  return env;
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      stdio: 'inherit',
      env: getSpawnEnv(),
      shell: process.platform === 'win32',
      ...options,
    });

    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} ${args.join(' ')} failed with exit code ${code}`));
    });
    child.on('error', reject);
  });
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function writeTextFile(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, String(content || ''));
}

function pruneNodeModulesJunk(nodeModulesRoot) {
  if (!fs.existsSync(nodeModulesRoot)) return;

  const stack = [nodeModulesRoot];
  while (stack.length) {
    const currentPath = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true });
    } catch (_error) {
      continue;
    }

    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry.name);
      if (entry.isFile()) {
        const relativePath = path.relative(nodeModulesRoot, entryPath).replaceAll(path.sep, '/');
        if (NODE_MODULES_PRUNE_FILE_PATTERNS.some((pattern) => pattern.test(relativePath))) {
          fs.rmSync(entryPath, { force: true });
        }
        continue;
      }
      if (!entry.isDirectory()) continue;
      if (NODE_MODULES_PRUNE_DIR_NAMES.has(entry.name)) {
        fs.rmSync(entryPath, { recursive: true, force: true });
        continue;
      }
      stack.push(entryPath);
    }
  }
}

function pruneBundleJunk(bundleRoot) {
  if (!fs.existsSync(bundleRoot)) return;

  const stack = [bundleRoot];
  while (stack.length) {
    const currentPath = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true });
    } catch (_error) {
      continue;
    }

    for (const entry of entries) {
      const entryPath = path.join(currentPath, entry.name);
      const relativePath = path.relative(bundleRoot, entryPath).replaceAll(path.sep, '/');
      if (entry.isFile()) {
        if (BUNDLE_PRUNE_FILE_PATTERNS.some((pattern) => pattern.test(relativePath))) {
          fs.rmSync(entryPath, { force: true });
        }
        continue;
      }
      if (!entry.isDirectory()) continue;
      if (entry.name === 'node_modules') {
        continue;
      }
      if (BUNDLE_PRUNE_DIR_NAMES.has(entry.name)) {
        fs.rmSync(entryPath, { recursive: true, force: true });
        continue;
      }
      stack.push(entryPath);
    }
  }
}

function removeBundleRuntimeJunk(bundleRoot) {
  fs.rmSync(path.join(bundleRoot, 'package-lock.json'), { force: true });
  pruneNodeModulesJunk(path.join(bundleRoot, 'node_modules'));
  pruneBundleJunk(bundleRoot);
}

function getBundledNodeFilename() {
  return targetPlatform === 'win32' ? 'node.exe' : 'node';
}

function getBundledNatsFilename() {
  return targetPlatform === 'win32' ? 'nats-server.exe' : 'nats-server';
}

function getDesktopToolsTargetSuffix() {
  return `${targetPlatform}-${targetArch}`;
}

function listDynamicLibraries(binaryPath) {
  if (process.platform !== 'darwin') return [];
  const output = execFileSync('otool', ['-L', binaryPath], {
    cwd: projectRoot,
    env: getSpawnEnv(),
    encoding: 'utf8',
  });
  return String(output)
    .split('\n')
    .slice(1)
    .map((line) => String(line || '').trim())
    .filter(Boolean)
    .map((line) => line.split(' (')[0].trim())
    .filter(Boolean);
}

function assertPortableMacNodeBinary(binaryPath) {
  if (targetPlatform !== 'darwin') return;
  const dylibs = listDynamicLibraries(binaryPath);
  const externalDeps = dylibs.filter((libPath) => {
    return !(
      libPath.startsWith('/System/') ||
      libPath.startsWith('/usr/lib/') ||
      libPath.startsWith('@executable_path/') ||
      libPath.startsWith('@loader_path/') ||
      libPath.startsWith('@rpath/')
    );
  });
  if (!externalDeps.length) return;
  throw new Error(
    [
      `Bundled Node binary is not portable: ${binaryPath}`,
      'It links against non-system dynamic libraries:',
      ...externalDeps.map((libPath) => `- ${libPath}`),
      'Use METACELLS_DESKTOP_NODE_BINARY with a standalone Node build that does not depend on Homebrew dylibs.',
    ].join('\n'),
  );
}

function isPortableMacNodeBinary(binaryPath) {
  try {
    assertPortableMacNodeBinary(binaryPath);
    return true;
  } catch (_error) {
    return false;
  }
}

function resolveManagedNodeBinarySource() {
  if (!fs.existsSync(desktopToolsRoot)) return '';

  const nodeFilename = getBundledNodeFilename();
  const targetSuffix = getDesktopToolsTargetSuffix();
  const candidates = fs
    .readdirSync(desktopToolsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.includes(targetSuffix))
    .flatMap((entry) => {
      const entryRoot = path.join(desktopToolsRoot, entry.name);
      const directCandidates = [
        path.join(entryRoot, nodeFilename),
        path.join(entryRoot, 'bin', nodeFilename),
      ];
      const nestedCandidates = fs
        .readdirSync(entryRoot, { withFileTypes: true })
        .filter((nestedEntry) => nestedEntry.isDirectory())
        .flatMap((nestedEntry) => [
          path.join(entryRoot, nestedEntry.name, nodeFilename),
          path.join(entryRoot, nestedEntry.name, 'bin', nodeFilename),
        ]);
      return [...directCandidates, ...nestedCandidates];
    })
    .filter((candidatePath) => fs.existsSync(candidatePath))
    .sort()
    .reverse();

  for (const candidatePath of candidates) {
    if (targetPlatform === 'darwin' && !isPortableMacNodeBinary(candidatePath)) {
      continue;
    }
    return candidatePath;
  }

  return '';
}

function resolveManagedNatsServerSource() {
  if (!fs.existsSync(desktopToolsRoot)) return '';

  const natsFilename = getBundledNatsFilename();
  const targetSuffix = getDesktopToolsTargetSuffix();
  const candidates = fs
    .readdirSync(desktopToolsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.includes(targetSuffix))
    .flatMap((entry) => [
      path.join(desktopToolsRoot, entry.name, natsFilename),
      path.join(desktopToolsRoot, entry.name, 'bin', natsFilename),
    ])
    .filter((candidatePath) => fs.existsSync(candidatePath))
    .sort()
    .reverse();

  return candidates[0] || '';
}

function resolveManagedPostgresRuntimeSource() {
  const explicitPath = String(process.env.METACELLS_DESKTOP_POSTGRES_ROOT || '').trim();
  if (explicitPath) {
    const resolved = path.resolve(projectRoot, explicitPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`METACELLS_DESKTOP_POSTGRES_ROOT does not exist: ${resolved}`);
    }
    return resolved;
  }

  if (!fs.existsSync(desktopToolsRoot)) return '';

  const targetSuffix = getDesktopToolsTargetSuffix();
  const candidates = fs
    .readdirSync(desktopToolsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const entryRoot = path.join(desktopToolsRoot, entry.name);
      const roots = [entryRoot, path.join(entryRoot, 'pgsql')];
      if (entry.name.includes(targetSuffix)) {
        return roots;
      }
      if (targetPlatform === 'win32' && entry.name.includes('win32-x64')) {
        return roots;
      }
      return [];
    })
    .filter((candidatePath) =>
      fs.existsSync(path.join(candidatePath, 'bin', targetPlatform === 'win32' ? 'postgres.exe' : 'postgres')) &&
      fs.existsSync(path.join(candidatePath, 'bin', targetPlatform === 'win32' ? 'initdb.exe' : 'initdb')) &&
      fs.existsSync(path.join(candidatePath, 'share')),
    )
    .sort()
    .reverse();

  return candidates[0] || '';
}

function resolveNodeBinarySource() {
  const explicitPath = String(process.env.METACELLS_DESKTOP_NODE_BINARY || '').trim();
  if (explicitPath) {
    const resolved = path.resolve(projectRoot, explicitPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(
        `METACELLS_DESKTOP_NODE_BINARY does not exist: ${resolved}`,
      );
    }
    return resolved;
  }

  const managedNodeBinary = resolveManagedNodeBinarySource();
  if (managedNodeBinary) {
    return managedNodeBinary;
  }

  if (targetPlatform === 'win32' && !isCrossTargetBuild()) {
    return process.execPath;
  }

  if (desktopMode === 'dev' && !isCrossTargetBuild()) {
    if (targetPlatform !== 'darwin' || isPortableMacNodeBinary(process.execPath)) {
      return process.execPath;
    }
    throw new Error(
      [
        `Bundled Node binary is not portable: ${process.execPath}`,
        'A managed standalone runtime was not found under .desktop-tools.',
        'Use METACELLS_DESKTOP_NODE_BINARY with a standalone Node build that does not depend on Homebrew dylibs.',
      ].join('\n'),
    );
  }

  throw new Error(
    [
      `No portable bundled Node runtime was found for ${targetPlatform}/${targetArch}.`,
      'Desktop build mode does not allow falling back to the builder machine Node binary.',
      'Provide METACELLS_DESKTOP_NODE_BINARY or stage a standalone runtime under .desktop-tools.',
    ].join('\n'),
  );
}

function resolveNatsServerBinarySource() {
  const explicitPath = String(process.env.METACELLS_DESKTOP_NATS_SERVER_BINARY || '').trim();
  if (explicitPath) {
    const resolved = path.resolve(projectRoot, explicitPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`METACELLS_DESKTOP_NATS_SERVER_BINARY does not exist: ${resolved}`);
    }
    return resolved;
  }

  const managedBinary = resolveManagedNatsServerSource();
  if (managedBinary) {
    return managedBinary;
  }

  throw new Error(
    [
      `No bundled NATS server runtime was found for ${targetPlatform}/${targetArch}.`,
      'Provide METACELLS_DESKTOP_NATS_SERVER_BINARY or stage a nats-server build under .desktop-tools.',
    ].join('\n'),
  );
}

function removeDirRobust(dirPath) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error && error.code === 'ENOTEMPTY' && attempt < 4) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        continue;
      }
      throw error;
    }
  }
}

function copyRootNodeModules(bundleRoot) {
  const rootNodeModules = path.join(projectRoot, 'node_modules');
  const bundleNodeModules = path.join(bundleRoot, 'node_modules');
  if (!fs.existsSync(rootNodeModules)) {
    throw new Error('Cannot stage runtime dependencies: root node_modules is missing');
  }
  fs.cpSync(rootNodeModules, bundleNodeModules, { recursive: true });
}

function isCrossTargetBuild() {
  return targetPlatform !== process.platform || targetArch !== process.arch;
}

function readProjectPackageJson() {
  const packageJsonPath = path.join(projectRoot, 'package.json');
  return JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
}

function readBackendRuntimeDependencies() {
  return readRuntimeDependencies(backendRuntimeDependenciesPath);
}

function readChannelRuntimeDependencies() {
  return readRuntimeDependencies(channelRuntimeDependenciesPath);
}

function readRuntimeDependencyDescriptors(filePath) {
  const source = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(source) || !source.length) {
    throw new Error(`Runtime dependency list is empty: ${filePath}`);
  }

  return source
    .map((entry) => {
      if (typeof entry === 'string') {
        const name = String(entry || '').trim();
        return name ? { name, version: '' } : null;
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
      }
      const name = String(entry.name || '').trim();
      const version = String(entry.version || '').trim();
      if (!name) return null;
      return { name, version };
    })
    .filter(Boolean);
}

function readRuntimeDependencies(filePath) {
  return readRuntimeDependencyDescriptors(filePath).map((item) => item.name);
}

function readInstalledPackageVersion(name) {
  const packageJsonPath = path.join(projectRoot, 'node_modules', name, 'package.json');
  if (!fs.existsSync(packageJsonPath)) return '';
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  return String(packageJson.version || '').trim();
}

function resolveRuntimeDependencyVersion(name, rootDependencies) {
  if (rootDependencies[name]) return rootDependencies[name];
  const installedVersion = readInstalledPackageVersion(name);
  if (installedVersion) return `^${installedVersion}`;
  throw new Error(`Missing runtime dependency "${name}" in package.json and node_modules`);
}

function buildRuntimePackageJson(options = {}) {
  const {
    dependencyFilePath = backendRuntimeDependenciesPath,
    packageNameSuffix = 'desktop-runtime',
    main = 'server.js',
  } = options;
  const rootPackageJson = readProjectPackageJson();
  const rootDependencies = rootPackageJson.dependencies || {};
  const runtimeDependencies = readRuntimeDependencyDescriptors(dependencyFilePath);
  const dependencies = {};

  runtimeDependencies.forEach(({ name, version }) => {
    dependencies[name] = version || resolveRuntimeDependencyVersion(name, rootDependencies);
  });

  return {
    name: `${rootPackageJson.name || 'metacells'}-${packageNameSuffix}`,
    private: true,
    type: 'module',
    version: rootPackageJson.version || '0.0.0',
    main,
    dependencies,
  };
}

function buildDesktopRuntimePackageJson() {
  return buildRuntimePackageJson({
    dependencyFilePath: backendRuntimeDependenciesPath,
    packageNameSuffix: 'desktop-runtime',
    main: 'server.js',
  });
}

function buildChannelRuntimePackageJson() {
  return buildRuntimePackageJson({
    dependencyFilePath: channelRuntimeDependenciesPath,
    packageNameSuffix: 'desktop-channel-runtime',
    main: 'imports/api/channels/connectors/index.js',
  });
}

function createChannelConnectorsStub() {
  return `const CONNECTORS = [];
const CONNECTOR_MANIFEST = [];

export function getRegisteredChannelConnectors() {
  return CONNECTORS.slice();
}

export function getRegisteredChannelConnectorManifest() {
  return CONNECTOR_MANIFEST.slice();
}

export function getDiscoveredChannelConnectorManifest() {
  return CONNECTOR_MANIFEST.slice();
}

export function getRegisteredChannelConnectorById(_connectorId) {
  return null;
}

export function buildChannelHelpSection() {
  return {
    title: 'Channels',
    items: [
      'This desktop build does not bundle channel executables.',
      'Download and install the channel runtime pack from Hub to enable channels.',
    ],
  };
}
`;
}

function createChannelHandlersStub() {
  return `const CHANNEL_HANDLERS = [];

export function getRegisteredChannelHandlers() {
  return CHANNEL_HANDLERS.slice();
}

export function getRegisteredChannelHandlerById(_connectorId) {
  return null;
}
`;
}

function createChannelPackagesStub() {
  return `import { defineModel } from '../../../lib/orm.js';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';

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

function normalizeChannelPackage(input) {
  const source = asPlainObject(input);
  const manifest = asPlainObject(source.manifest);
  const blueprint = asPlainObject(source.blueprint);
  const connector = sanitizeConnector(source.connector);
  const handler = sanitizeHandler(source.handler);
  const packageId = normalizeText(
    manifest.id || blueprint.id || source.id || (connector && connector.id) || (handler && handler.id),
  )
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (!packageId) {
    throw new AppError('channel-package-invalid', 'Channel package is missing an id');
  }

  const title = normalizeText(
    manifest.title || blueprint.name || (connector && connector.name) || (handler && handler.name) || packageId,
  );
  const connectorId = normalizeText(
    manifest.connectorId || blueprint.connectorId || (connector && connector.id) || (handler && handler.id),
  );
  const providerTemplate = normalizeText(
    manifest.providerTemplate || blueprint.providerTemplate || (connector && connector.providerTemplate) || (handler && handler.providerTemplate) || 'channel',
  );

  return {
    manifest: {
      format: 'metacells-hub-package',
      kind: 'channel',
      id: packageId,
      packageVersion: Number(manifest.packageVersion || manifest.version) || 1,
      title,
      description: normalizeText(manifest.description || blueprint.summary),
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
      status: normalizeText(blueprint.status || 'published'),
      maturity: normalizeText(blueprint.maturity || blueprint.status || 'published'),
      docs: normalizeStringArray(blueprint.docs),
      summary: normalizeText(blueprint.summary || manifest.description),
      popularMethods: normalizeStringArray(blueprint.popularMethods),
      entities: normalizeStringArray(blueprint.entities),
      features: normalizeFeatureFlags(blueprint.features),
      notes: normalizeStringArray(blueprint.notes),
    },
    connector,
    handler,
    metadata: {
      executableBuiltIn: false,
      activationConnectorId:
        normalizeText(source.metadata && source.metadata.activationConnectorId) || connectorId,
    },
  };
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
    throw new AppError(
      'channel-package-not-built-in',
      'This desktop build does not bundle channel executables. Download channel packages from Hub.',
    );
  },

  async 'channelPackages.previewImportPackage'(pkg) {
    check(pkg, Object);
    const normalized = normalizeChannelPackage(pkg);
    return {
      package: normalized,
      installable: false,
      mode: 'metadata-only',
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
      installable: false,
      mode: 'metadata-only',
    };
  },

  async 'channelPackages.listLocalPackages'() {
    return ChannelPackageDefinitions.find({}, { sort: { updatedAt: -1, _id: -1 } }).fetchAsync();
  },

  async 'channelPackages.listAvailableBlueprints'() {
    return [];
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
`;
}

function stripBundledChannelRuntime(bundleRoot) {
  BASE_BUNDLE_CHANNEL_STRIP_RELATIVE_PATHS.forEach((relativePath) => {
    fs.rmSync(path.join(bundleRoot, relativePath), { recursive: true, force: true });
  });

  writeTextFile(
    path.join(bundleRoot, 'imports', 'api', 'channels', 'connectors', 'index.js'),
    createChannelConnectorsStub(),
  );
  writeTextFile(
    path.join(bundleRoot, 'imports', 'api', 'channels', 'server', 'handlers', 'index.js'),
    createChannelHandlersStub(),
  );
  writeTextFile(
    path.join(bundleRoot, 'imports', 'api', 'channel-packages', 'index.js'),
    createChannelPackagesStub(),
  );
}

async function installRuntimeDependencies(packageRoot, packageJson) {
  fs.writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify(packageJson, null, 2),
  );

  const npmCacheDir = path.join(cacheRoot, 'npm-cache');
  ensureDir(npmCacheDir);
  const installArgs = ['install', '--omit=dev', '--cache', npmCacheDir];
  if (isCrossTargetBuild()) {
    installArgs.push('--ignore-scripts');
  }
  await run('npm', installArgs, { cwd: packageRoot });
  removeBundleRuntimeJunk(packageRoot);
}

function collectRelativeFileEntries(rootDir) {
  const results = [];
  const stack = [''];

  while (stack.length) {
    const relativeDir = stack.pop();
    const absoluteDir = path.join(rootDir, relativeDir);
    const entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    entries.forEach((entry) => {
      const relativePath = path.join(relativeDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(relativePath);
        return;
      }
      if (entry.isFile()) {
        results.push(relativePath.replaceAll(path.sep, '/'));
      }
    });
  }

  return results.sort();
}

async function zipDirectory(rootDir, zipPath) {
  const zip = new JSZip();
  const files = collectRelativeFileEntries(rootDir);
  files.forEach((relativePath) => {
    zip.file(relativePath, fs.readFileSync(path.join(rootDir, relativePath)));
  });
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.writeFileSync(zipPath, buffer);
  return buffer;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function buildConnectorPackageDescriptor(sourceRoot, connectorId) {
  const connectorPath = path.join(
    sourceRoot,
    'imports',
    'api',
    'channels',
    'connectors',
    `${connectorId}.js`,
  );
  if (!fs.existsSync(connectorPath)) return null;
  const source = fs.readFileSync(connectorPath, 'utf8');
  const idMatch = source.match(/id:\s*'([^']+)'/);
  const nameMatch = source.match(/name:\s*'([^']+)'/);
  const typeMatch = source.match(/type:\s*'([^']+)'/);
  const descriptionMatch = source.match(/description:\s*'([^']+)'/);
  const packageNameMatch = source.match(/packageName:\s*'([^']+)'/);
  const providerTemplateMatch = source.match(/providerTemplate:\s*'([^']+)'/);
  const normalizedId = String((idMatch && idMatch[1]) || '').trim();
  if (!normalizedId) return null;
  const title = String((nameMatch && nameMatch[1]) || normalizedId).trim() || normalizedId;
  const packageId = normalizedId.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    manifest: {
      format: 'metacells-hub-package',
      kind: 'channel',
      id: packageId,
      packageVersion: 1,
      title,
      description: String((descriptionMatch && descriptionMatch[1]) || `${title} channel package`).trim(),
      tags: ['channel', normalizedId],
      connectorId: normalizedId,
      providerKey: normalizedId,
      providerTemplate: String((providerTemplateMatch && providerTemplateMatch[1]) || 'channel').trim() || 'channel',
      exportedAt: new Date().toISOString(),
    },
    blueprint: {
      id: packageId,
      connectorId: normalizedId,
      providerKey: normalizedId,
      name: title,
      provider: title,
      providerTemplate: String((providerTemplateMatch && providerTemplateMatch[1]) || 'channel').trim() || 'channel',
      status: 'published',
      maturity: 'published',
      docs: [],
      summary: String((descriptionMatch && descriptionMatch[1]) || `${title} channel package`).trim(),
      popularMethods: [],
      entities: [],
      features: {},
      notes: [
        'Executable runtime is distributed separately as the desktop channels runtime pack.',
      ],
    },
    connector: {
      id: normalizedId,
      type: String((typeMatch && typeMatch[1]) || normalizedId).trim(),
      name: title,
      description: String((descriptionMatch && descriptionMatch[1]) || '').trim(),
      packageName: String((packageNameMatch && packageNameMatch[1]) || 'Hub channel package').trim(),
      providerTemplate: String((providerTemplateMatch && providerTemplateMatch[1]) || 'channel').trim() || 'channel',
      providerFeatures: {},
      capabilities: {},
      settingsFields: [],
      mentioningFormulas: [],
      help: [],
    },
    handler: {
      id: normalizedId,
      name: title,
      summary: String((descriptionMatch && descriptionMatch[1]) || `${title} channel package`).trim(),
      docs: [],
      providerTemplate: String((providerTemplateMatch && providerTemplateMatch[1]) || 'channel').trim() || 'channel',
      providerFeatures: {},
      capabilities: {},
      popularMethods: [],
    },
    metadata: {
      executableBuiltIn: false,
      activationConnectorId: normalizedId,
      runtimePackId: `desktop-channels-runtime-${targetPlatform}-${targetArch}`,
    },
  };
}

async function stageChannelRuntimePack() {
  removeDirRobust(hubArtifactsRoot);
  ensureDir(hubArtifactsRoot);

  const packId = `desktop-channels-runtime-${targetPlatform}-${targetArch}`;
  const packRoot = path.join(hubArtifactsRoot, packId);
  const payloadRoot = path.join(packRoot, 'payload');
  ensureDir(payloadRoot);

  CHANNEL_RUNTIME_SOURCE_RELATIVE_PATHS.forEach((relativePath) => {
    const sourcePath = path.join(projectRoot, relativePath);
    if (!fs.existsSync(sourcePath)) return;
    fs.cpSync(sourcePath, path.join(payloadRoot, relativePath), { recursive: true });
  });

  await installRuntimeDependencies(payloadRoot, buildChannelRuntimePackageJson());

  const connectorDescriptors = fs
    .readdirSync(path.join(projectRoot, 'imports', 'api', 'channels', 'connectors'))
    .filter((fileName) => /\.js$/i.test(fileName))
    .filter((fileName) => !/^(?:index|definition)\.js$/i.test(fileName))
    .map((fileName) => buildConnectorPackageDescriptor(projectRoot, path.basename(fileName, '.js')))
    .filter(Boolean)
    .sort((left, right) => {
      const leftId = String(left && left.manifest && left.manifest.connectorId ? left.manifest.connectorId : '');
      const rightId = String(right && right.manifest && right.manifest.connectorId ? right.manifest.connectorId : '');
      return leftId.localeCompare(rightId);
    });

  const connectorIds = connectorDescriptors
    .map((item) => String(item.manifest.connectorId || '').trim())
    .filter(Boolean)
    .sort();

  const runtimeManifest = {
    format: 'metacells-desktop-runtime-pack',
    kind: 'channels',
    id: packId,
    version: 1,
    targetPlatform,
    targetArch,
    overlayTarget: 'backend/bundle',
    exportedAt: new Date().toISOString(),
    connectors: connectorIds,
    dependencyNames: readChannelRuntimeDependencies(),
  };
  writeTextFile(path.join(packRoot, 'manifest.json'), JSON.stringify(runtimeManifest, null, 2));
  writeTextFile(path.join(payloadRoot, 'runtime.pack.json'), JSON.stringify(runtimeManifest, null, 2));

  const metadataRoot = path.join(packRoot, 'channel-packages');
  ensureDir(metadataRoot);
  for (const descriptor of connectorDescriptors) {
    const zip = new JSZip();
    zip.file(
      'manifest.json',
      JSON.stringify(
        {
          format: 'metacells-hub-package',
          kind: 'channel',
          version: 1,
          title: descriptor.manifest.title,
          description: descriptor.manifest.description,
          tags: descriptor.manifest.tags,
          exportedAt: new Date().toISOString(),
          packageId: descriptor.manifest.id,
          packageVersion: descriptor.manifest.packageVersion,
          connectorId: descriptor.manifest.connectorId,
          providerTemplate: descriptor.manifest.providerTemplate,
        },
        null,
        2,
      ),
    );
    zip.file('channel.package.json', JSON.stringify(descriptor, null, 2));
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    fs.writeFileSync(path.join(metadataRoot, `${descriptor.manifest.id}.zip`), buffer);
  }

  const zipPath = path.join(hubArtifactsRoot, `${packId}.zip`);
  const zipBuffer = await zipDirectory(payloadRoot, zipPath);
  writeTextFile(
    path.join(hubArtifactsRoot, `${packId}.json`),
    JSON.stringify(
      {
        ...runtimeManifest,
        zipFile: path.basename(zipPath),
        zipSize: zipBuffer.length,
        sha256: sha256Hex(zipBuffer),
      },
      null,
      2,
    ),
  );

  return {
    packId,
    packRoot,
    zipPath,
    zipSize: zipBuffer.length,
  };
}

async function stageServerBundle() {
  ensureDir(stagedBackendRoot);
  const bundleRoot = path.join(stagedBackendRoot, 'bundle');
  removeDirRobust(bundleRoot);
  ensureDir(bundleRoot);

  const filesToCopy = ['server.js', 'worker.js'];
  for (const file of filesToCopy) {
    const src = path.join(projectRoot, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(bundleRoot, file));
    }
  }

  const runtimePackageJson = buildDesktopRuntimePackageJson();
  fs.writeFileSync(
    path.join(bundleRoot, 'package.json'),
    JSON.stringify(runtimePackageJson, null, 2),
  );

  const directoriesToCopy = ['server', 'lib'];
  for (const directory of directoriesToCopy) {
    const sourceDir = path.join(projectRoot, directory);
    if (fs.existsSync(sourceDir)) {
      fs.cpSync(sourceDir, path.join(bundleRoot, directory), { recursive: true });
    }
  }

  const importsRoot = path.join(projectRoot, 'imports');
  const stagedImportsRoot = path.join(bundleRoot, 'imports');
  ensureDir(stagedImportsRoot);
  const importSubtreesToCopy = ['api', 'engine', 'lib', 'startup/server'];
  for (const relativePath of importSubtreesToCopy) {
    const sourceDir = path.join(importsRoot, relativePath);
    if (fs.existsSync(sourceDir)) {
      fs.cpSync(sourceDir, path.join(stagedImportsRoot, relativePath), {
        recursive: true,
      });
    }
  }
  const importFilesToCopy = [
    'ui/metacell/runtime/ai-service.js',
    'ui/metacell/runtime/ai-prompts.js',
    'ui/metacell/runtime/constants.js',
  ];
  for (const relativePath of importFilesToCopy) {
    const sourceFile = path.join(importsRoot, relativePath);
    if (!fs.existsSync(sourceFile)) continue;
    const targetFile = path.join(stagedImportsRoot, relativePath);
    ensureDir(path.dirname(targetFile));
    fs.copyFileSync(sourceFile, targetFile);
  }

  const clientDistSrc = path.join(projectRoot, 'dist', 'client');
  if (!fs.existsSync(clientDistSrc)) {
    await run('npm', ['run', 'build:frontend'], { cwd: projectRoot });
  }
  if (!fs.existsSync(clientDistSrc)) {
    throw new Error('Missing dist/client after build; cannot stage desktop frontend');
  }
  fs.cpSync(clientDistSrc, path.join(bundleRoot, 'dist', 'client'), { recursive: true });

  const npmCacheDir = path.join(cacheRoot, 'npm-cache');
  ensureDir(npmCacheDir);
  const installArgs = ['install', '--omit=dev', '--cache', npmCacheDir];
  if (isCrossTargetBuild()) {
    installArgs.push('--ignore-scripts');
  }

  try {
    await run('npm', installArgs, { cwd: bundleRoot });
  } catch (error) {
    if (desktopMode === 'dev' && !isCrossTargetBuild()) {
      console.warn('[desktop:prepare] npm install failed, falling back to copied workspace node_modules');
      console.warn(error.message);
      copyRootNodeModules(bundleRoot);
      removeBundleRuntimeJunk(bundleRoot);
      stripBundledChannelRuntime(bundleRoot);
      return;
    }
    throw new Error(
      [
        `Desktop dependency staging failed for ${targetPlatform}/${targetArch}: ${error.message}`,
        'Build mode does not allow falling back to workspace node_modules.',
      ].join('\n'),
    );
  }

  removeBundleRuntimeJunk(bundleRoot);
  stripBundledChannelRuntime(bundleRoot);
}

function stageNodeBinary() {
  ensureDir(stagedNodeRoot);
  const sourceBinary = resolveNodeBinarySource();
  assertPortableMacNodeBinary(sourceBinary);
  const targetBinary = path.join(stagedNodeRoot, getBundledNodeFilename());
  fs.copyFileSync(sourceBinary, targetBinary);
  if (targetPlatform !== 'win32') {
    fs.chmodSync(targetBinary, 0o755);
  }
  return {
    sourceBinary,
    targetBinary,
  };
}

function stageNatsServerBinary() {
  const stagedNatsRoot = path.join(runtimeRoot, 'nats');
  ensureDir(stagedNatsRoot);
  const sourceBinary = resolveNatsServerBinarySource();
  const targetBinary = path.join(stagedNatsRoot, getBundledNatsFilename());
  fs.copyFileSync(sourceBinary, targetBinary);
  if (targetPlatform !== 'win32') {
    fs.chmodSync(targetBinary, 0o755);
  }
  return {
    sourceBinary,
    targetBinary,
  };
}

function shouldBundlePostgres() {
  return desktopDatabaseBackend === 'postgres' || desktopDatabaseBackend === 'postgresql';
}

function assertSupportedDesktopDatabaseBackend() {
  if (shouldBundlePostgres()) return;
  throw new Error(
    `Unsupported desktop database backend "${desktopDatabaseBackend}". Expected postgres.`,
  );
}

function resolvePgConfigValue(flag) {
  const output = execFileSync('pg_config', [flag], {
    cwd: projectRoot,
    env: process.env,
    encoding: 'utf8',
  });
  const value = String(output || '').trim();
  if (!value) {
    throw new Error(`pg_config ${flag} returned an empty path`);
  }
  return value;
}

function copyFilePlain(sourcePath, targetPath) {
  ensureDir(path.dirname(targetPath));
  fs.writeFileSync(targetPath, fs.readFileSync(sourcePath));
  try {
    const sourceMode = fs.statSync(sourcePath).mode;
    fs.chmodSync(targetPath, sourceMode & 0o777);
  } catch (_error) {
    fs.chmodSync(targetPath, 0o644);
  }
}

function copyDirectoryPlain(sourcePath, targetPath) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Postgres runtime path is missing: ${sourcePath}`);
  }
  ensureDir(targetPath);
  for (const entry of fs.readdirSync(sourcePath)) {
    const sourceEntry = path.join(sourcePath, entry);
    const targetEntry = path.join(targetPath, entry);
    const stat = fs.lstatSync(sourceEntry);
    if (stat.isDirectory()) {
      copyDirectoryPlain(sourceEntry, targetEntry);
      continue;
    }
    if (stat.isSymbolicLink()) {
      copyFilePlain(fs.realpathSync(sourceEntry), targetEntry);
      continue;
    }
    copyFilePlain(sourceEntry, targetEntry);
  }
}

function isSystemMacLibrary(libraryPath) {
  return libraryPath.startsWith('/System/') || libraryPath.startsWith('/usr/lib/');
}

function isExternalMacLibrary(libraryPath) {
  return path.isAbsolute(libraryPath) && !isSystemMacLibrary(libraryPath);
}

function resolveLoaderPathReference(referencePath, loaderPath) {
  if (!referencePath.startsWith('@loader_path/')) return '';
  return path.resolve(path.dirname(loaderPath), referencePath.slice('@loader_path/'.length));
}

function copyPostgresMachO(sourcePath, targetPath, executable = false) {
  ensureDir(path.dirname(targetPath));
  fs.copyFileSync(fs.realpathSync(sourcePath), targetPath);
  fs.chmodSync(targetPath, executable ? 0o755 : 0o644);
  return targetPath;
}

function maskPostgresMachO(filePath) {
  const buffer = fs.readFileSync(filePath);
  for (let index = 0; index < buffer.length; index += 1) {
    buffer[index] ^= 0xff;
  }
  const maskedPath = `${filePath}.masked`;
  fs.writeFileSync(maskedPath, buffer);
  fs.chmodSync(maskedPath, 0o644);
  fs.rmSync(filePath, { force: true });
  return maskedPath;
}

function collectPostgresMacLibraries(entryPaths) {
  const queue = entryPaths.slice();
  const libraries = new Map();
  const seen = new Set();

  while (queue.length) {
    const loaderPath = fs.realpathSync(queue.shift());
    if (seen.has(loaderPath)) continue;
    seen.add(loaderPath);

    for (const installName of listDynamicLibraries(loaderPath)) {
      let dependencyPath = '';
      if (isExternalMacLibrary(installName)) {
        dependencyPath = installName;
      } else if (installName.startsWith('@loader_path/')) {
        dependencyPath = resolveLoaderPathReference(installName, loaderPath);
      } else {
        continue;
      }
      if (!dependencyPath || !fs.existsSync(dependencyPath)) continue;

      const realDependencyPath = fs.realpathSync(dependencyPath);
      const basename = path.basename(installName);
      if (!basename || basename === path.basename(loaderPath)) continue;

      const previousPath = libraries.get(basename);
      if (previousPath && previousPath !== realDependencyPath) {
        throw new Error(
          `Postgres dylib basename collision for ${basename}: ${previousPath} and ${realDependencyPath}`,
        );
      }
      if (!previousPath) {
        libraries.set(basename, realDependencyPath);
        queue.push(realDependencyPath);
      }
    }
  }

  return libraries;
}

function rewritePostgresMacInstallNames(binaryPaths, libraryPaths, modulePaths = []) {
  const knownLibraryNames = new Set(libraryPaths.map((libraryPath) => path.basename(libraryPath)));
  const rewriteFile = (filePath, isLibrary, isExecutable) => {
    if (isLibrary) {
      execFileSync('install_name_tool', ['-id', `@loader_path/${path.basename(filePath)}`, filePath], {
        cwd: projectRoot,
        env: process.env,
      });
    }

    for (const installName of listDynamicLibraries(filePath)) {
      if (!isExternalMacLibrary(installName)) continue;
      const basename = path.basename(installName);
      if (!knownLibraryNames.has(basename)) continue;
      const replacement = isExecutable ? `@loader_path/../lib/${basename}` : `@loader_path/${basename}`;
      execFileSync('install_name_tool', ['-change', installName, replacement, filePath], {
        cwd: projectRoot,
        env: process.env,
      });
    }
  };

  for (const libraryPath of libraryPaths) {
    rewriteFile(libraryPath, true, false);
  }
  for (const modulePath of modulePaths) {
    rewriteFile(modulePath, false, false);
  }
  for (const binaryPath of binaryPaths) {
    rewriteFile(binaryPath, false, true);
  }
}

function assertPostgresMacRuntimePortable(binaryPaths, libraryPaths, modulePaths = []) {
  const offenders = [];
  for (const filePath of [...binaryPaths, ...libraryPaths, ...modulePaths]) {
    for (const installName of listDynamicLibraries(filePath)) {
      if (isExternalMacLibrary(installName)) {
        offenders.push(`${filePath}: ${installName}`);
      }
    }
  }
  if (!offenders.length) return;
  throw new Error(
    [
      'Bundled Postgres runtime still links against non-system dynamic libraries:',
      ...offenders.map((entry) => `- ${entry}`),
    ].join('\n'),
  );
}

function replaceBytesInFile(filePath, sourceValue, replacementValue) {
  if (sourceValue.length !== replacementValue.length) {
    throw new Error(`Replacement must keep byte length for ${sourceValue}`);
  }
  const source = Buffer.from(sourceValue);
  const replacement = Buffer.from(replacementValue);
  const buffer = fs.readFileSync(filePath);
  let offset = 0;
  let replaced = false;
  while (offset < buffer.length) {
    const index = buffer.indexOf(source, offset);
    if (index === -1) break;
    replacement.copy(buffer, index);
    offset = index + replacement.length;
    replaced = true;
  }
  if (replaced) {
    fs.writeFileSync(filePath, buffer);
  }
}

function patchPostgresMacCompiledPaths(filePaths, sourceLibDir, sourceShareDir) {
  if (targetPlatform !== 'darwin') return;
  for (const filePath of filePaths) {
    replaceBytesInFile(filePath, sourceLibDir, MAC_POSTGRES_FIXED_LIB_DIR);
    replaceBytesInFile(filePath, sourceShareDir, MAC_POSTGRES_FIXED_SHARE_DIR);
  }
}

function listPostgresLoadableModuleSources(pkglibDir) {
  if (!fs.existsSync(pkglibDir)) return [];
  const moduleExtension = targetPlatform === 'win32' ? '.dll' : '.so';
  return fs
    .readdirSync(pkglibDir)
    .filter((entry) => entry.toLowerCase().endsWith(moduleExtension))
    .map((entry) => path.join(pkglibDir, entry))
    .filter((entryPath) => fs.existsSync(entryPath))
    .sort();
}

function createPostgresWindowsLoadableModuleAliases(pkglibDir) {
  if (targetPlatform !== 'win32' || !fs.existsSync(pkglibDir)) return;
  for (const sourcePath of listPostgresLoadableModuleSources(pkglibDir)) {
    const aliasPath = path.join(pkglibDir, path.basename(sourcePath, '.dll'));
    if (fs.existsSync(aliasPath)) continue;
    fs.copyFileSync(sourcePath, aliasPath);
  }
}

function pruneManagedPostgresWindowsRuntime(postgresRoot) {
  if (targetPlatform !== 'win32') return;
  for (const relativePath of [
    'pgAdmin 4',
    'StackBuilder',
    'doc',
    'include',
    'lib/pgxs',
    'share/locale',
  ]) {
    removeDirRobust(path.join(postgresRoot, relativePath));
  }
  for (const entry of fs.readdirSync(postgresRoot)) {
    if (/^(?:pgAdmin|StackBuilder|commandlinetools)_.*\.txt$/i.test(entry)) {
      fs.rmSync(path.join(postgresRoot, entry), { force: true });
    }
  }
  const binDir = path.join(postgresRoot, 'bin');
  if (fs.existsSync(binDir)) {
    const executableAllowlist = new Set(['postgres.exe', 'initdb.exe', 'pg_ctl.exe']);
    for (const entry of fs.readdirSync(binDir)) {
      const lowerEntry = entry.toLowerCase();
      const entryPath = path.join(binDir, entry);
      if (lowerEntry.endsWith('.exe') && !executableAllowlist.has(lowerEntry)) {
        fs.rmSync(entryPath, { force: true });
        continue;
      }
      if (/^wx.*\.dll$/i.test(entry) || lowerEntry === 'testplug.dll' || lowerEntry.endsWith('.lib')) {
        fs.rmSync(entryPath, { force: true });
      }
    }
  }
  const libDir = path.join(postgresRoot, 'lib');
  if (fs.existsSync(libDir)) {
    for (const entry of fs.readdirSync(libDir)) {
      if (/\.(?:a|lib)$/i.test(entry)) {
        fs.rmSync(path.join(libDir, entry), { force: true });
      }
    }
  }
}

function normalizePostgresRuntimePermissions(rootPath) {
  const stack = [rootPath];
  while (stack.length) {
    const current = stack.pop();
    const stat = fs.lstatSync(current);
    if (stat.isDirectory()) {
      fs.chmodSync(current, 0o755);
      for (const entry of fs.readdirSync(current)) {
        stack.push(path.join(current, entry));
      }
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    fs.chmodSync(current, 0o644);
  }
  if (targetPlatform === 'darwin') {
    try {
      execFileSync('xattr', ['-cr', rootPath], { cwd: projectRoot, env: process.env });
    } catch (error) {
      console.warn('[desktop:prepare] failed to clear Postgres runtime xattrs');
      console.warn(error.message);
    }
  }
}

function stagePostgresRuntime() {
  if (!shouldBundlePostgres()) return null;
  const managedPostgresRoot = resolveManagedPostgresRuntimeSource();
  if (managedPostgresRoot && targetPlatform === 'win32') {
    removeDirRobust(stagedPostgresRoot);
    copyDirectoryPlain(managedPostgresRoot, stagedPostgresRoot);
    pruneManagedPostgresWindowsRuntime(stagedPostgresRoot);
    const stagedPkglibDir = path.join(stagedPostgresRoot, 'lib');
    createPostgresWindowsLoadableModuleAliases(stagedPkglibDir);
    normalizePostgresRuntimePermissions(stagedPostgresRoot);
    return {
      sourceRoot: managedPostgresRoot,
      binary: path.join(stagedPostgresRoot, 'bin', 'postgres.exe'),
      initdb: path.join(stagedPostgresRoot, 'bin', 'initdb.exe'),
      pgCtl: path.join(stagedPostgresRoot, 'bin', 'pg_ctl.exe'),
      libDir: stagedPkglibDir,
      pkglibDir: stagedPkglibDir,
      masked: false,
    };
  }
  if (targetPlatform !== process.platform || targetArch !== process.arch) {
    throw new Error('Bundled Postgres desktop builds require a native host build for this experiment.');
  }

  removeDirRobust(stagedPostgresRoot);
  ensureDir(stagedPostgresRoot);

  const binDir = resolvePgConfigValue('--bindir');
  const shareDir = resolvePgConfigValue('--sharedir');
  const pkglibDir = resolvePgConfigValue('--pkglibdir');
  const postgresBinaryName = process.platform === 'win32' ? 'postgres.exe' : 'postgres';
  const initdbBinaryName = process.platform === 'win32' ? 'initdb.exe' : 'initdb';
  const pgCtlBinaryName = process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl';

  const binaryPaths = [
    copyPostgresMachO(
      path.join(binDir, postgresBinaryName),
      path.join(stagedPostgresRoot, 'bin', postgresBinaryName),
      true,
    ),
    copyPostgresMachO(
      path.join(binDir, initdbBinaryName),
      path.join(stagedPostgresRoot, 'bin', initdbBinaryName),
      true,
    ),
    copyPostgresMachO(
      path.join(binDir, pgCtlBinaryName),
      path.join(stagedPostgresRoot, 'bin', pgCtlBinaryName),
      true,
    ),
  ];

  let libraryPaths = [];
  let modulePaths = [];
  if (targetPlatform === 'darwin') {
    const moduleSources = listPostgresLoadableModuleSources(pkglibDir);
    const libraryMap = collectPostgresMacLibraries([...binaryPaths, ...moduleSources]);
    const stagedLibraryRoot = path.join(stagedPostgresRoot, 'lib');
    ensureDir(stagedLibraryRoot);
    libraryPaths = Array.from(libraryMap.entries())
      .sort(([leftName], [rightName]) => leftName.localeCompare(rightName))
      .map(([basename, sourcePath]) =>
        copyPostgresMachO(sourcePath, path.join(stagedLibraryRoot, basename), false),
      );
    modulePaths = moduleSources.map((sourcePath) =>
      copyPostgresMachO(sourcePath, path.join(stagedLibraryRoot, path.basename(sourcePath)), false),
    );
    rewritePostgresMacInstallNames(binaryPaths, libraryPaths, modulePaths);
    patchPostgresMacCompiledPaths([...binaryPaths, ...libraryPaths, ...modulePaths], pkglibDir, shareDir);
    assertPostgresMacRuntimePortable(binaryPaths, libraryPaths, modulePaths);
  }

  copyDirectoryPlain(shareDir, path.join(stagedPostgresRoot, 'share'));
  [...binaryPaths, ...libraryPaths, ...modulePaths].forEach((filePath) => maskPostgresMachO(filePath));
  normalizePostgresRuntimePermissions(stagedPostgresRoot);

  return {
    sourceBinDir: binDir,
    binary: path.join(stagedPostgresRoot, 'bin', `${postgresBinaryName}.masked`),
    initdb: path.join(stagedPostgresRoot, 'bin', `${initdbBinaryName}.masked`),
    pgCtl: path.join(stagedPostgresRoot, 'bin', `${pgCtlBinaryName}.masked`),
    libDir: path.join(stagedPostgresRoot, 'lib'),
    pkglibDir: path.join(stagedPostgresRoot, 'lib'),
    masked: true,
  };
}

function runtimeRelativePath(filePath) {
  return path.relative(runtimeRoot, filePath).split(path.sep).join('/');
}

function writeManifest(nodeInfo, natsInfo, postgresInfo) {
  const manifestPath = path.join(runtimeRoot, 'manifest.json');
  const manifest = {
    createdAt: new Date().toISOString(),
    backend: {
      main: 'backend/bundle/server.js',
    },
    worker: {
      main: 'backend/bundle/worker.js',
    },
    node: {
      binary: `node/${path.basename(nodeInfo.targetBinary)}`,
      targetPlatform,
      targetArch,
    },
    broker: {
      natsServer: `nats/${path.basename(natsInfo.targetBinary)}`,
    },
    database: {
      backend: 'postgres',
      postgres: postgresInfo ? runtimeRelativePath(postgresInfo.binary) : '',
      initdb: postgresInfo ? runtimeRelativePath(postgresInfo.initdb) : '',
      pgCtl: postgresInfo ? runtimeRelativePath(postgresInfo.pgCtl) : '',
      libDir: postgresInfo && postgresInfo.libDir ? runtimeRelativePath(postgresInfo.libDir) : '',
      pkglibDir: postgresInfo && postgresInfo.pkglibDir ? runtimeRelativePath(postgresInfo.pkglibDir) : '',
      masked: Boolean(postgresInfo && postgresInfo.masked),
    },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

async function main() {
  assertSupportedDesktopDatabaseBackend();
  removeDirRobust(runtimeRoot);
  ensureDir(runtimeRoot);

  await stageServerBundle();
  const channelRuntimePack = shouldBundlePostgres() ? null : await stageChannelRuntimePack();
  const nodeInfo = stageNodeBinary();
  const natsInfo = stageNatsServerBinary();
  const postgresInfo = stagePostgresRuntime();
  writeManifest(nodeInfo, natsInfo, postgresInfo);
  debugLog('desktopPrepare', '[desktop:prepare] ready', {
    runtimeRoot,
    targetPlatform,
    targetArch,
    nodeBinary: nodeInfo.targetBinary,
    natsServerBinary: natsInfo.targetBinary,
    postgresBinary: postgresInfo ? postgresInfo.binary : '',
    channelRuntimePack,
  });
}

main().catch((error) => {
  console.error('[desktop:prepare] failed');
  console.error(error);
  process.exit(1);
});
