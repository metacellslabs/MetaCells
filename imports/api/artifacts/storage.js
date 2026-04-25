import path from 'node:path';

let artifactBinaryStorage = null;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function getDefaultBinaryDir() {
  const appRootRaw = normalizeText(process.env.PWD || process.cwd());
  const appRoot = appRootRaw.replace(/\/+$/g, '');
  return `${appRoot}/.data/artifacts/binary`;
}

export function createLocalArtifactBinaryStorage(options = {}) {
  const baseDir = path.resolve(
    normalizeText(options.baseDir) || getDefaultBinaryDir(),
  );
  const buildFallbackStoragePath = (storageKey) =>
    path.join(baseDir, normalizeText(storageKey));

  return {
    kind: 'local-file',
    async writeBinary({ key, buffer }) {
      const { promises: fs } = await import('node:fs');
      const normalizedKey = normalizeText(key);
      if (!normalizedKey) {
        throw new Error('Artifact storage key is required');
      }
      await fs.mkdir(baseDir, { recursive: true });
      const storagePath = path.join(baseDir, normalizedKey);
      await fs.writeFile(storagePath, buffer);
      return {
        storageKind: 'local-file',
        storageKey: normalizedKey,
        storagePath,
      };
    },
    async readBinary(location) {
      const { promises: fs } = await import('node:fs');
      const source = location && typeof location === 'object' ? location : {};
      const storagePath = normalizeText(source.storagePath);
      const storageKey = normalizeText(source.storageKey);
      const fallbackStoragePath = storageKey
        ? buildFallbackStoragePath(storageKey)
        : '';
      const resolvedStoragePath = storagePath || fallbackStoragePath;
      const canUseFallback =
        !!fallbackStoragePath && fallbackStoragePath !== resolvedStoragePath;
      if (!resolvedStoragePath) {
        throw new Error('Artifact storage path is required');
      }
      try {
        return await fs.readFile(resolvedStoragePath);
      } catch (error) {
        if (!canUseFallback || error?.code !== 'ENOENT') {
          throw error;
        }
        return fs.readFile(fallbackStoragePath);
      }
    },
  };
}

export function getArtifactBinaryStorage() {
  if (!artifactBinaryStorage) {
    artifactBinaryStorage = createLocalArtifactBinaryStorage();
  }
  return artifactBinaryStorage;
}

export function setArtifactBinaryStorage(storage) {
  if (!storage || typeof storage.writeBinary !== 'function' || typeof storage.readBinary !== 'function') {
    throw new Error('Artifact binary storage must implement writeBinary() and readBinary()');
  }
  artifactBinaryStorage = storage;
}

export function resetArtifactBinaryStorage() {
  artifactBinaryStorage = null;
}
