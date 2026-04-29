import test from 'node:test';
import assert from 'node:assert/strict';

import {
  closeDatabase,
  connectToDatabase,
} from '../lib/db.js';
import { defineModel } from '../lib/orm.js';

const databaseUrl = String(process.env.METACELLS_POSTGRES_TEST_DATABASE_URL || '').trim();

test('postgres document storage supports collection CRUD and numeric query parity', {
  skip: databaseUrl ? false : 'METACELLS_POSTGRES_TEST_DATABASE_URL is not set',
}, async () => {
  const previousBackend = process.env.METACELLS_DB_BACKEND;
  const previousDatabaseUrl = process.env.DATABASE_URL;

  process.env.METACELLS_DB_BACKEND = 'postgres';
  process.env.DATABASE_URL = databaseUrl;

  try {
    await connectToDatabase({ backend: 'postgres', databaseUrl });

    const SmokeDocs = defineModel('__codex_postgres_storage_smoke', {
      timestamps: false,
    });
    await SmokeDocs.removeAsync({});

    const alphaId = await SmokeDocs.insertAsync({
      name: 'alpha',
      score: 2,
      nested: { value: 'x' },
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    const betaId = await SmokeDocs.insertAsync({
      name: 'beta',
      score: 10,
      nested: { value: 'y' },
      createdAt: new Date('2026-01-02T00:00:00Z'),
    });

    const alpha = await SmokeDocs.findOneAsync(alphaId);
    assert.equal(alpha.name, 'alpha');
    assert.equal(alpha.createdAt.toISOString(), '2026-01-01T00:00:00.000Z');

    const projected = await SmokeDocs.findOneAsync(betaId, {
      fields: { name: 1, _id: 0 },
    });
    assert.deepEqual(projected, { name: 'beta' });

    const found = await SmokeDocs.find(
      {
        score: { $gte: 2 },
        name: { $in: ['alpha', 'beta'] },
      },
      {
        sort: { score: -1 },
        fields: { name: 1, score: 1 },
      },
    ).fetchAsync();
    assert.deepEqual(
      found.map((doc) => ({ name: doc.name, score: doc.score })),
      [
        { name: 'beta', score: 10 },
        { name: 'alpha', score: 2 },
      ],
    );

    const updatedCount = await SmokeDocs.updateAsync(
      { _id: alphaId, name: 'alpha' },
      {
        $inc: { score: 3 },
        $set: { 'nested.value': 'z' },
      },
    );
    assert.equal(updatedCount, 1);

    const updated = await SmokeDocs.findOneAsync(alphaId);
    assert.equal(updated.score, 5);
    assert.equal(updated.nested.value, 'z');

    const upserted = await SmokeDocs.rawCollection().findOneAndUpdate(
      { name: 'gamma' },
      { $set: { score: 7 } },
      { upsert: true, returnDocument: 'after' },
    );
    assert.equal(upserted.value.name, 'gamma');

    assert.equal(await SmokeDocs.find({ score: { $gte: 5 } }).countAsync(), 3);

    await SmokeDocs.removeAsync({});
  } finally {
    await closeDatabase();
    if (previousBackend === undefined) {
      delete process.env.METACELLS_DB_BACKEND;
    } else {
      process.env.METACELLS_DB_BACKEND = previousBackend;
    }
    if (previousDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
  }
});
