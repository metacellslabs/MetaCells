import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import {
  closeDatabase,
  connectToDatabase,
  decodeFromStorage,
  encodeForStorage,
  getDatabaseBackendContract,
  getDatabaseBackendKind,
  resolveDatabaseBackendKind,
} from '../lib/db.js';

test('storage date envelopes do not produce invalid Date instances', () => {
  assert.equal(
    decodeFromStorage({ __metacellsDate: '2026-05-14THH24:19:36.087Z' }),
    '2026-05-14THH24:19:36.087Z',
  );
  assert.equal(encodeForStorage(new Date('not-a-date')), '');
});

test('database backend defaults to sqlite and exposes the document-store contract', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metacells-db-backend-'));
  const dbPath = path.join(tempDir, 'test.db');
  const originalEnv = process.env.METACELLS_DB_BACKEND;

  try {
    delete process.env.METACELLS_DB_BACKEND;
    assert.equal(resolveDatabaseBackendKind(), 'sqlite');

    const connection = await connectToDatabase(dbPath);
    assert.equal(connection.backend, 'sqlite');
    assert.equal(getDatabaseBackendKind(), 'sqlite');
    assert.deepEqual(getDatabaseBackendContract(), {
      kind: 'sqlite',
      documentStore: true,
      nativeSqliteHandles: true,
      stores: ['state', 'runtime'],
      defaultStore: 'state',
      runtimeStore: 'runtime',
    });
  } finally {
    if (originalEnv === undefined) {
      delete process.env.METACELLS_DB_BACKEND;
    } else {
      process.env.METACELLS_DB_BACKEND = originalEnv;
    }
    await closeDatabase();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('postgres backend selection requires an explicit managed database url', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metacells-db-postgres-'));
  const dbPath = path.join(tempDir, 'test.db');

  try {
    assert.equal(resolveDatabaseBackendKind({ backend: 'postgresql' }), 'postgres');
    await assert.rejects(
      () => connectToDatabase({ backend: 'postgres', statePath: dbPath }),
      /DATABASE_URL is required when METACELLS_DB_BACKEND=postgres/u,
    );
  } finally {
    await closeDatabase();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
