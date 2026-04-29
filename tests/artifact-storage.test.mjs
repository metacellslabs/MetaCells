import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { promises as fs } from 'node:fs';

import {
  createAzureBlobSasRequest,
  createGcsSignedRequest,
  createLocalArtifactBinaryStorage,
  createS3PresignedRequest,
  resolveArtifactStorageConfig,
} from '../imports/api/artifacts/storage.js';

test('local artifact binary storage falls back to the current baseDir when a persisted absolute storagePath is stale', async () => {
  const tempDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'metacells-artifact-storage-'),
  );

  try {
    const storage = createLocalArtifactBinaryStorage({ baseDir: tempDir });
    await storage.writeBinary({
      key: 'artifact-key',
      buffer: Buffer.from('hello storage'),
    });

    const buffer = await storage.readBinary({
      storageKey: 'artifact-key',
      storagePath: '/tmp/non-existent-old-metacells-path/artifact-key',
    });

    assert.equal(buffer.toString('utf8'), 'hello storage');
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('artifact storage driver resolves cloud aliases from env', () => {
  assert.deepEqual(
    resolveArtifactStorageConfig({
      METACELLS_ARTIFACT_STORAGE_DRIVER: 's3',
    }),
    { driver: 's3' },
  );
  assert.deepEqual(
    resolveArtifactStorageConfig({
      METACELLS_ARTIFACT_STORAGE_DRIVER: 'google-cloud-storage',
    }),
    { driver: 'gcs' },
  );
  assert.deepEqual(
    resolveArtifactStorageConfig({
      METACELLS_ARTIFACT_STORAGE_DRIVER: 'azure',
    }),
    { driver: 'azure-blob' },
  );
  assert.deepEqual(resolveArtifactStorageConfig({}), { driver: 'local-file' });
});

test('S3 presigned upload request is scoped to bucket, prefix, and expiration', () => {
  const request = createS3PresignedRequest(
    {
      bucket: 'metacells-test-bucket',
      region: 'eu-central-1',
      accessKeyId: 'AKIATESTKEY',
      secretAccessKey: 'test-secret',
      prefix: 'artifacts',
      presignExpiresSeconds: 120,
    },
    {
      method: 'PUT',
      storageKey: 'direct-uploads/upload-id/report.pdf',
      now: new Date('2026-04-25T12:00:00.000Z'),
    },
  );

  const url = new URL(request.url);
  assert.equal(request.method, 'PUT');
  assert.equal(request.storageKind, 's3');
  assert.equal(request.storageKey, 'artifacts/direct-uploads/upload-id/report.pdf');
  assert.equal(url.hostname, 'metacells-test-bucket.s3.eu-central-1.amazonaws.com');
  assert.equal(url.pathname, '/artifacts/direct-uploads/upload-id/report.pdf');
  assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '120');
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.ok(url.searchParams.get('X-Amz-Signature'));
  assert.equal(request.expiresAt, '2026-04-25T12:02:00.000Z');
});

test('GCS signed upload request is scoped to bucket, prefix, and expiration', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const request = createGcsSignedRequest(
    {
      bucket: 'metacells-gcs-test',
      clientEmail: 'metacells-artifacts@example-project.iam.gserviceaccount.com',
      privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      prefix: 'artifacts',
      presignExpiresSeconds: 180,
    },
    {
      method: 'PUT',
      storageKey: 'direct-uploads/upload-id/report.pdf',
      now: new Date('2026-04-25T12:00:00.000Z'),
    },
  );

  const url = new URL(request.url);
  assert.equal(request.method, 'PUT');
  assert.equal(request.storageKind, 'gcs');
  assert.equal(request.storageKey, 'artifacts/direct-uploads/upload-id/report.pdf');
  assert.equal(url.hostname, 'storage.googleapis.com');
  assert.equal(url.pathname, '/metacells-gcs-test/artifacts/direct-uploads/upload-id/report.pdf');
  assert.equal(url.searchParams.get('X-Goog-Algorithm'), 'GOOG4-RSA-SHA256');
  assert.equal(url.searchParams.get('X-Goog-Expires'), '180');
  assert.equal(url.searchParams.get('X-Goog-SignedHeaders'), 'host');
  assert.ok(url.searchParams.get('X-Goog-Signature'));
  assert.equal(request.expiresAt, '2026-04-25T12:03:00.000Z');
});

test('Azure Blob SAS upload request is scoped to container, prefix, and expiration', () => {
  const request = createAzureBlobSasRequest(
    {
      accountName: 'metacellstest',
      accountKey: Buffer.from('test-account-key').toString('base64'),
      container: 'artifacts',
      prefix: 'app',
      presignExpiresSeconds: 240,
    },
    {
      method: 'PUT',
      storageKey: 'direct-uploads/upload-id/report.pdf',
      now: new Date('2026-04-25T12:00:00.000Z'),
    },
  );

  const url = new URL(request.url);
  assert.equal(request.method, 'PUT');
  assert.equal(request.storageKind, 'azure-blob');
  assert.equal(request.storageKey, 'app/direct-uploads/upload-id/report.pdf');
  assert.equal(url.hostname, 'metacellstest.blob.core.windows.net');
  assert.equal(url.pathname, '/artifacts/app/direct-uploads/upload-id/report.pdf');
  assert.equal(url.searchParams.get('sv'), '2020-12-06');
  assert.equal(url.searchParams.get('sr'), 'b');
  assert.equal(url.searchParams.get('sp'), 'cw');
  assert.equal(url.searchParams.get('se'), '2026-04-25T12:04:00Z');
  assert.ok(url.searchParams.get('sig'));
  assert.equal(request.headers['x-ms-blob-type'], 'BlockBlob');
  assert.equal(request.expiresAt, '2026-04-25T12:04:00.000Z');
});
