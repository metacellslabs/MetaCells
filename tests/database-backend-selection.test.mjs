import test from 'node:test';
import assert from 'node:assert/strict';

import {
  closeDatabase,
  connectToDatabase,
  decodeFromStorage,
  encodeForStorage,
  getDatabaseBackendContract,
  getDatabaseBackendKind,
  resolveDatabaseBackendKind,
} from '../lib/db.js';
import { POSTGRES_TEST_DATABASE_URL } from './helpers/postgres-test-db.mjs';

test('storage date envelopes do not produce invalid Date instances', () => {
  assert.equal(
    decodeFromStorage({ __metacellsDate: '2026-05-14THH24:19:36.087Z' }),
    '2026-05-14THH24:19:36.087Z',
  );
  assert.equal(encodeForStorage(new Date('not-a-date')), '');
});

test('database backend defaults to postgres and exposes the document-store contract', async () => {
  const originalEnv = process.env.METACELLS_DB_BACKEND;
  const originalDatabaseUrl = process.env.DATABASE_URL;

  try {
    delete process.env.METACELLS_DB_BACKEND;
    process.env.DATABASE_URL = POSTGRES_TEST_DATABASE_URL;
    assert.equal(resolveDatabaseBackendKind(), 'postgres');

    const connection = await connectToDatabase();
    assert.equal(connection.backend, 'postgres');
    assert.equal(getDatabaseBackendKind(), 'postgres');
    assert.deepEqual(getDatabaseBackendContract(), {
      kind: 'postgres',
      documentStore: true,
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
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    await closeDatabase();
  }
});

test('postgres backend selection requires an explicit managed database url', async () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  try {
    delete process.env.DATABASE_URL;
    assert.equal(resolveDatabaseBackendKind({ backend: 'postgresql' }), 'postgres');
    await assert.rejects(
      () => connectToDatabase({ backend: 'postgres' }),
      /DATABASE_URL is required for the Postgres database backend/u,
    );
  } finally {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    await closeDatabase();
  }
});
