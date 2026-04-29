import path from 'node:path';
import crypto from 'node:crypto';

let artifactBinaryStorage = null;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function getDefaultBinaryDir() {
  const appRootRaw = normalizeText(process.env.PWD || process.cwd());
  const appRoot = appRootRaw.replace(/\/+$/g, '');
  return `${appRoot}/.data/artifacts/binary`;
}

function normalizeStorageDriver(value) {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized || normalized === 'file') return 'local-file';
  if (normalized === 'local') return 'local-file';
  if (normalized === 's3' || normalized === 'aws-s3') return 's3';
  if (normalized === 'gcs' || normalized === 'google-cloud-storage') return 'gcs';
  if (
    normalized === 'azure' ||
    normalized === 'azure-blob' ||
    normalized === 'azure-blob-storage'
  ) {
    return 'azure-blob';
  }
  return normalized;
}

function parsePositiveInt(value, fallback) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeS3Prefix(value) {
  return normalizeText(value)
    .replace(/^\/+/g, '')
    .replace(/\/+$/g, '');
}

function normalizeObjectPrefix(value) {
  return normalizeS3Prefix(value);
}

function encodeS3PathSegment(value) {
  return encodeURIComponent(String(value || '')).replace(/%2F/gi, '/');
}

function normalizeObjectStorageKey(key, prefix = '') {
  const normalizedKey = normalizeText(key).replace(/^\/+/g, '');
  if (!normalizedKey) {
    throw new Error('Artifact storage key is required');
  }
  const normalizedPrefix = normalizeObjectPrefix(prefix);
  if (normalizedPrefix && normalizedKey.indexOf(`${normalizedPrefix}/`) === 0) {
    return normalizedKey;
  }
  return normalizedPrefix ? `${normalizedPrefix}/${normalizedKey}` : normalizedKey;
}

function normalizeS3StorageKey(key, prefix = '') {
  return normalizeObjectStorageKey(key, prefix);
}

function hmac(key, value, encoding) {
  return crypto.createHmac('sha256', key).update(value).digest(encoding);
}

function hmacBase64(key, value) {
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest('base64');
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function rsaSha256Hex(privateKey, value) {
  return crypto.createSign('RSA-SHA256').update(value).sign(privateKey, 'hex');
}

function getSigningKey(secretAccessKey, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

function buildS3BaseUrl({ bucket, region, endpoint }) {
  const normalizedEndpoint = normalizeText(endpoint).replace(/\/+$/g, '');
  if (normalizedEndpoint) {
    return `${normalizedEndpoint}/${encodeURIComponent(bucket)}`;
  }
  return `https://${bucket}.s3.${region}.amazonaws.com`;
}

function buildCanonicalQuery(params) {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join('&');
}

function buildObjectStoreFetchWithTimeout(timeoutMs) {
  const requestTimeoutMs = parsePositiveInt(timeoutMs, 30000);
  return async function fetchWithTimeout(url, fetchOptions = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    try {
      return await fetch(url, {
        ...fetchOptions,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };
}

async function headObjectWithSignedRequest({
  fetchWithTimeout,
  request,
  providerLabel,
}) {
  const response = await fetchWithTimeout(request.url, {
    method: 'HEAD',
    headers: request.headers || {},
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`${providerLabel} artifact metadata lookup failed with HTTP ${response.status}`);
  }
  return {
    size: parseInt(response.headers.get('content-length') || '0', 10) || 0,
    mimeType: normalizeText(response.headers.get('content-type')),
    etag: normalizeText(response.headers.get('etag')).replace(/^"|"$/g, ''),
  };
}

function resolveS3Config(options = {}) {
  const bucket = normalizeText(options.bucket || process.env.METACELLS_ARTIFACT_S3_BUCKET);
  const region = normalizeText(options.region || process.env.METACELLS_ARTIFACT_S3_REGION || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION);
  const accessKeyId = normalizeText(options.accessKeyId || process.env.METACELLS_ARTIFACT_S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID);
  const secretAccessKey = normalizeText(options.secretAccessKey || process.env.METACELLS_ARTIFACT_S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY);
  const sessionToken = normalizeText(options.sessionToken || process.env.METACELLS_ARTIFACT_S3_SESSION_TOKEN || process.env.AWS_SESSION_TOKEN);
  const endpoint = normalizeText(options.endpoint || process.env.METACELLS_ARTIFACT_S3_ENDPOINT);
  const prefix = normalizeS3Prefix(options.prefix || process.env.METACELLS_ARTIFACT_S3_PREFIX || 'artifacts');
  const expiresSeconds = parsePositiveInt(
    options.presignExpiresSeconds || process.env.METACELLS_ARTIFACT_S3_PRESIGN_EXPIRES_SECONDS,
    900,
  );
  if (!bucket) throw new Error('METACELLS_ARTIFACT_S3_BUCKET is required for S3 artifact storage');
  if (!region) throw new Error('METACELLS_ARTIFACT_S3_REGION or AWS_REGION is required for S3 artifact storage');
  if (!accessKeyId) throw new Error('AWS_ACCESS_KEY_ID is required for S3 artifact storage');
  if (!secretAccessKey) throw new Error('AWS_SECRET_ACCESS_KEY is required for S3 artifact storage');
  return {
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    sessionToken,
    endpoint,
    prefix,
    expiresSeconds: Math.min(Math.max(expiresSeconds, 60), 604800),
  };
}

export function resolveArtifactStorageConfig(env = process.env) {
  return {
    driver: normalizeStorageDriver(
      env.METACELLS_ARTIFACT_STORAGE_DRIVER ||
        env.METACELLS_ARTIFACT_BINARY_STORAGE ||
        'local-file',
    ),
  };
}

export function createS3PresignedRequest(config, input = {}) {
  const cfg = resolveS3Config(config || {});
  const method = normalizeText(input.method || 'GET').toUpperCase();
  const storageKey = normalizeS3StorageKey(input.key || input.storageKey, cfg.prefix);
  const expiresSeconds = Math.min(
    Math.max(parsePositiveInt(input.expiresSeconds, cfg.expiresSeconds), 60),
    604800,
  );
  const now = input.now instanceof Date ? input.now : new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const service = 's3';
  const algorithm = 'AWS4-HMAC-SHA256';
  const credentialScope = `${dateStamp}/${cfg.region}/${service}/aws4_request`;
  const credential = `${cfg.accessKeyId}/${credentialScope}`;
  const signedHeaders = 'host';
  const baseUrl = buildS3BaseUrl(cfg);
  const url = new URL(`${baseUrl}/${encodeS3PathSegment(storageKey)}`);
  const host = url.host;
  const queryParams = {
    'X-Amz-Algorithm': algorithm,
    'X-Amz-Credential': credential,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': signedHeaders,
  };
  if (cfg.sessionToken) {
    queryParams['X-Amz-Security-Token'] = cfg.sessionToken;
  }
  const canonicalQuery = buildCanonicalQuery(queryParams);
  const canonicalUri = url.pathname;
  const canonicalHeaders = `host:${host}\n`;
  const payloadHash = 'UNSIGNED-PAYLOAD';
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const stringToSign = [
    algorithm,
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');
  const signingKey = getSigningKey(
    cfg.secretAccessKey,
    dateStamp,
    cfg.region,
    service,
  );
  const signature = hmac(signingKey, stringToSign, 'hex');
  url.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
  return {
    method,
    url: url.toString(),
    storageKind: 's3',
    storageKey,
    expiresAt: new Date(now.getTime() + expiresSeconds * 1000).toISOString(),
    headers: {},
  };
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

export function createS3ArtifactBinaryStorage(options = {}) {
  const config = resolveS3Config(options);
  const fetchWithTimeout = buildObjectStoreFetchWithTimeout(
    options.requestTimeoutMs || process.env.METACELLS_ARTIFACT_S3_REQUEST_TIMEOUT_MS,
  );

  return {
    kind: 's3',
    async writeBinary({ key, buffer, mimeType }) {
      const normalizedKey = normalizeS3StorageKey(key, config.prefix);
      const body = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
      const request = createS3PresignedRequest(config, {
        method: 'PUT',
        storageKey: normalizedKey,
      });
      const response = await fetchWithTimeout(request.url, {
        method: 'PUT',
        headers: {
          'Content-Type': normalizeText(mimeType) || 'application/octet-stream',
        },
        body,
      });
      if (!response.ok) {
        throw new Error(`S3 artifact upload failed with HTTP ${response.status}`);
      }
      return {
        storageKind: 's3',
        storageKey: normalizedKey,
        storagePath: '',
      };
    },
    async readBinary(location) {
      const source = location && typeof location === 'object' ? location : {};
      const storageKey = normalizeText(source.storageKey);
      if (!storageKey) {
        throw new Error('Artifact storage key is required');
      }
      const request = createS3PresignedRequest(config, {
        method: 'GET',
        storageKey,
      });
      const response = await fetchWithTimeout(request.url, { method: 'GET' });
      if (!response.ok) {
        throw new Error(`S3 artifact download failed with HTTP ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async headBinary(location) {
      const source = location && typeof location === 'object' ? location : {};
      const storageKey = normalizeText(source.storageKey);
      if (!storageKey) {
        throw new Error('Artifact storage key is required');
      }
      const request = createS3PresignedRequest(config, {
        method: 'HEAD',
        storageKey,
      });
      return headObjectWithSignedRequest({
        fetchWithTimeout,
        request,
        providerLabel: 'S3',
      });
    },
    createPresignedUpload({ key, mimeType, expiresSeconds } = {}) {
      const normalizedKey = normalizeS3StorageKey(key, config.prefix);
      const request = createS3PresignedRequest(config, {
        method: 'PUT',
        storageKey: normalizedKey,
        expiresSeconds,
      });
      return {
        ...request,
        headers: normalizeText(mimeType)
          ? { 'Content-Type': normalizeText(mimeType) }
          : {},
      };
    },
  };
}

function normalizePrivateKey(value) {
  return normalizeText(value).replace(/\\n/g, '\n');
}

function resolveGcsConfig(options = {}) {
  const bucket = normalizeText(options.bucket || process.env.METACELLS_ARTIFACT_GCS_BUCKET);
  const clientEmail = normalizeText(options.clientEmail || process.env.METACELLS_ARTIFACT_GCS_CLIENT_EMAIL || process.env.GOOGLE_CLOUD_CLIENT_EMAIL);
  const privateKey = normalizePrivateKey(options.privateKey || process.env.METACELLS_ARTIFACT_GCS_PRIVATE_KEY || process.env.GOOGLE_CLOUD_PRIVATE_KEY);
  const endpoint = normalizeText(options.endpoint || process.env.METACELLS_ARTIFACT_GCS_ENDPOINT || 'https://storage.googleapis.com').replace(/\/+$/g, '');
  const prefix = normalizeObjectPrefix(options.prefix || process.env.METACELLS_ARTIFACT_GCS_PREFIX || 'artifacts');
  const expiresSeconds = parsePositiveInt(
    options.presignExpiresSeconds || process.env.METACELLS_ARTIFACT_GCS_PRESIGN_EXPIRES_SECONDS,
    900,
  );
  if (!bucket) throw new Error('METACELLS_ARTIFACT_GCS_BUCKET is required for GCS artifact storage');
  if (!clientEmail) throw new Error('METACELLS_ARTIFACT_GCS_CLIENT_EMAIL is required for GCS artifact storage');
  if (!privateKey) throw new Error('METACELLS_ARTIFACT_GCS_PRIVATE_KEY is required for GCS artifact storage');
  return {
    bucket,
    clientEmail,
    privateKey,
    endpoint,
    prefix,
    expiresSeconds: Math.min(Math.max(expiresSeconds, 60), 604800),
  };
}

export function createGcsSignedRequest(config, input = {}) {
  const cfg = resolveGcsConfig(config || {});
  const method = normalizeText(input.method || 'GET').toUpperCase();
  const storageKey = normalizeObjectStorageKey(input.key || input.storageKey, cfg.prefix);
  const expiresSeconds = Math.min(
    Math.max(parsePositiveInt(input.expiresSeconds, cfg.expiresSeconds), 60),
    604800,
  );
  const now = input.now instanceof Date ? input.now : new Date();
  const googDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = googDate.slice(0, 8);
  const credentialScope = `${dateStamp}/auto/storage/goog4_request`;
  const credential = `${cfg.clientEmail}/${credentialScope}`;
  const signedHeaders = 'host';
  const url = new URL(
    `${cfg.endpoint}/${encodeURIComponent(cfg.bucket)}/${encodeS3PathSegment(storageKey)}`,
  );
  const queryParams = {
    'X-Goog-Algorithm': 'GOOG4-RSA-SHA256',
    'X-Goog-Credential': credential,
    'X-Goog-Date': googDate,
    'X-Goog-Expires': String(expiresSeconds),
    'X-Goog-SignedHeaders': signedHeaders,
  };
  const canonicalQuery = buildCanonicalQuery(queryParams);
  const canonicalRequest = [
    method,
    url.pathname,
    canonicalQuery,
    `host:${url.host}\n`,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = [
    'GOOG4-RSA-SHA256',
    googDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');
  const signature = rsaSha256Hex(cfg.privateKey, stringToSign);
  url.search = `${canonicalQuery}&X-Goog-Signature=${signature}`;
  return {
    method,
    url: url.toString(),
    storageKind: 'gcs',
    storageKey,
    expiresAt: new Date(now.getTime() + expiresSeconds * 1000).toISOString(),
    headers: {},
  };
}

export function createGcsArtifactBinaryStorage(options = {}) {
  const config = resolveGcsConfig(options);
  const fetchWithTimeout = buildObjectStoreFetchWithTimeout(
    options.requestTimeoutMs || process.env.METACELLS_ARTIFACT_GCS_REQUEST_TIMEOUT_MS,
  );

  return {
    kind: 'gcs',
    async writeBinary({ key, buffer, mimeType }) {
      const normalizedKey = normalizeObjectStorageKey(key, config.prefix);
      const request = createGcsSignedRequest(config, {
        method: 'PUT',
        storageKey: normalizedKey,
      });
      const response = await fetchWithTimeout(request.url, {
        method: 'PUT',
        headers: {
          'Content-Type': normalizeText(mimeType) || 'application/octet-stream',
        },
        body: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []),
      });
      if (!response.ok) {
        throw new Error(`GCS artifact upload failed with HTTP ${response.status}`);
      }
      return {
        storageKind: 'gcs',
        storageKey: normalizedKey,
        storagePath: '',
      };
    },
    async readBinary(location) {
      const source = location && typeof location === 'object' ? location : {};
      const storageKey = normalizeText(source.storageKey);
      if (!storageKey) throw new Error('Artifact storage key is required');
      const request = createGcsSignedRequest(config, {
        method: 'GET',
        storageKey,
      });
      const response = await fetchWithTimeout(request.url, { method: 'GET' });
      if (!response.ok) {
        throw new Error(`GCS artifact download failed with HTTP ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async headBinary(location) {
      const source = location && typeof location === 'object' ? location : {};
      const storageKey = normalizeText(source.storageKey);
      if (!storageKey) throw new Error('Artifact storage key is required');
      const request = createGcsSignedRequest(config, {
        method: 'HEAD',
        storageKey,
      });
      return headObjectWithSignedRequest({
        fetchWithTimeout,
        request,
        providerLabel: 'GCS',
      });
    },
    createPresignedUpload({ key, mimeType, expiresSeconds } = {}) {
      const normalizedKey = normalizeObjectStorageKey(key, config.prefix);
      const request = createGcsSignedRequest(config, {
        method: 'PUT',
        storageKey: normalizedKey,
        expiresSeconds,
      });
      return {
        ...request,
        headers: normalizeText(mimeType)
          ? { 'Content-Type': normalizeText(mimeType) }
          : {},
      };
    },
  };
}

function resolveAzureBlobConfig(options = {}) {
  const accountName = normalizeText(options.accountName || process.env.METACELLS_ARTIFACT_AZURE_ACCOUNT_NAME || process.env.AZURE_STORAGE_ACCOUNT);
  const accountKey = normalizeText(options.accountKey || process.env.METACELLS_ARTIFACT_AZURE_ACCOUNT_KEY || process.env.AZURE_STORAGE_KEY);
  const container = normalizeText(options.container || process.env.METACELLS_ARTIFACT_AZURE_CONTAINER);
  const endpoint = normalizeText(options.endpoint || process.env.METACELLS_ARTIFACT_AZURE_ENDPOINT).replace(/\/+$/g, '');
  const prefix = normalizeObjectPrefix(options.prefix || process.env.METACELLS_ARTIFACT_AZURE_PREFIX || 'artifacts');
  const expiresSeconds = parsePositiveInt(
    options.presignExpiresSeconds || process.env.METACELLS_ARTIFACT_AZURE_SAS_EXPIRES_SECONDS,
    900,
  );
  if (!accountName) throw new Error('METACELLS_ARTIFACT_AZURE_ACCOUNT_NAME is required for Azure Blob artifact storage');
  if (!accountKey) throw new Error('METACELLS_ARTIFACT_AZURE_ACCOUNT_KEY is required for Azure Blob artifact storage');
  if (!container) throw new Error('METACELLS_ARTIFACT_AZURE_CONTAINER is required for Azure Blob artifact storage');
  return {
    accountName,
    accountKey,
    container,
    endpoint,
    prefix,
    expiresSeconds: Math.min(Math.max(expiresSeconds, 60), 604800),
  };
}

function azurePermissionForMethod(method) {
  const normalized = normalizeText(method).toUpperCase();
  if (normalized === 'PUT') return 'cw';
  return 'r';
}

function formatAzureSasTime(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function createAzureSasSignature(config, input) {
  const permissions = azurePermissionForMethod(input.method);
  const now = input.now instanceof Date ? input.now : new Date();
  const expiresSeconds = Math.min(
    Math.max(parsePositiveInt(input.expiresSeconds, config.expiresSeconds), 60),
    604800,
  );
  const startsOn = new Date(now.getTime() - 5 * 60 * 1000);
  const expiresOn = new Date(now.getTime() + expiresSeconds * 1000);
  const version = '2020-12-06';
  const canonicalizedResource = `/blob/${config.accountName}/${config.container}/${input.storageKey}`;
  const stringToSign = [
    permissions,
    formatAzureSasTime(startsOn),
    formatAzureSasTime(expiresOn),
    canonicalizedResource,
    '',
    '',
    'https',
    version,
    'b',
    '',
    '',
    '',
    '',
    '',
    '',
  ].join('\n');
  const signature = hmacBase64(Buffer.from(config.accountKey, 'base64'), stringToSign);
  return {
    permissions,
    startsOn,
    expiresOn,
    version,
    signature,
  };
}

export function createAzureBlobSasRequest(config, input = {}) {
  const cfg = resolveAzureBlobConfig(config || {});
  const method = normalizeText(input.method || 'GET').toUpperCase();
  const storageKey = normalizeObjectStorageKey(input.key || input.storageKey, cfg.prefix);
  const endpoint =
    cfg.endpoint ||
    `https://${cfg.accountName}.blob.core.windows.net`;
  const url = new URL(
    `${endpoint}/${encodeURIComponent(cfg.container)}/${encodeS3PathSegment(storageKey)}`,
  );
  const sas = createAzureSasSignature(cfg, {
    method,
    storageKey,
    now: input.now,
    expiresSeconds: input.expiresSeconds,
  });
  url.searchParams.set('sv', sas.version);
  url.searchParams.set('spr', 'https');
  url.searchParams.set('st', formatAzureSasTime(sas.startsOn));
  url.searchParams.set('se', formatAzureSasTime(sas.expiresOn));
  url.searchParams.set('sr', 'b');
  url.searchParams.set('sp', sas.permissions);
  url.searchParams.set('sig', sas.signature);
  return {
    method,
    url: url.toString(),
    storageKind: 'azure-blob',
    storageKey,
    expiresAt: sas.expiresOn.toISOString(),
    headers: method === 'PUT' ? { 'x-ms-blob-type': 'BlockBlob' } : {},
  };
}

export function createAzureBlobArtifactBinaryStorage(options = {}) {
  const config = resolveAzureBlobConfig(options);
  const fetchWithTimeout = buildObjectStoreFetchWithTimeout(
    options.requestTimeoutMs || process.env.METACELLS_ARTIFACT_AZURE_REQUEST_TIMEOUT_MS,
  );

  return {
    kind: 'azure-blob',
    async writeBinary({ key, buffer, mimeType }) {
      const normalizedKey = normalizeObjectStorageKey(key, config.prefix);
      const request = createAzureBlobSasRequest(config, {
        method: 'PUT',
        storageKey: normalizedKey,
      });
      const response = await fetchWithTimeout(request.url, {
        method: 'PUT',
        headers: {
          ...request.headers,
          'Content-Type': normalizeText(mimeType) || 'application/octet-stream',
        },
        body: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []),
      });
      if (!response.ok) {
        throw new Error(`Azure Blob artifact upload failed with HTTP ${response.status}`);
      }
      return {
        storageKind: 'azure-blob',
        storageKey: normalizedKey,
        storagePath: '',
      };
    },
    async readBinary(location) {
      const source = location && typeof location === 'object' ? location : {};
      const storageKey = normalizeText(source.storageKey);
      if (!storageKey) throw new Error('Artifact storage key is required');
      const request = createAzureBlobSasRequest(config, {
        method: 'GET',
        storageKey,
      });
      const response = await fetchWithTimeout(request.url, {
        method: 'GET',
        headers: request.headers,
      });
      if (!response.ok) {
        throw new Error(`Azure Blob artifact download failed with HTTP ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async headBinary(location) {
      const source = location && typeof location === 'object' ? location : {};
      const storageKey = normalizeText(source.storageKey);
      if (!storageKey) throw new Error('Artifact storage key is required');
      const request = createAzureBlobSasRequest(config, {
        method: 'HEAD',
        storageKey,
      });
      return headObjectWithSignedRequest({
        fetchWithTimeout,
        request,
        providerLabel: 'Azure Blob',
      });
    },
    createPresignedUpload({ key, mimeType, expiresSeconds } = {}) {
      const normalizedKey = normalizeObjectStorageKey(key, config.prefix);
      const request = createAzureBlobSasRequest(config, {
        method: 'PUT',
        storageKey: normalizedKey,
        expiresSeconds,
      });
      return {
        ...request,
        headers: {
          ...request.headers,
          ...(normalizeText(mimeType)
            ? { 'Content-Type': normalizeText(mimeType) }
            : {}),
        },
      };
    },
  };
}

export function getArtifactBinaryStorage() {
  if (!artifactBinaryStorage) {
    const config = resolveArtifactStorageConfig();
    if (config.driver === 's3') {
      artifactBinaryStorage = createS3ArtifactBinaryStorage();
    } else if (config.driver === 'gcs') {
      artifactBinaryStorage = createGcsArtifactBinaryStorage();
    } else if (config.driver === 'azure-blob') {
      artifactBinaryStorage = createAzureBlobArtifactBinaryStorage();
    } else if (config.driver === 'local-file') {
      artifactBinaryStorage = createLocalArtifactBinaryStorage();
    } else {
      throw new Error(`Unsupported artifact storage driver: ${config.driver}`);
    }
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
