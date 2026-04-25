import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import { createLocalArtifactBinaryStorage } from '../imports/api/artifacts/storage.js';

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
