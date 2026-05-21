import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { Collection } from '../lib/collections.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('sqlite collection projection returns nested and object fields without full document shape', async () => {
  await connectTestDb();

  const jobsCollection = new Collection('jobs', { store: 'runtime' });
  const docId = `projection-job-${Date.now()}`;
  await jobsCollection.insertAsync({
    _id: docId,
    type: 'ai.request_chat',
    status: 'failed',
    payload: {
      queueMeta: {
        sheetDocumentId: 'wb-projection',
        activeSheetId: 'sheet-1',
        sourceCellId: 'A1',
      },
      giantText: 'x'.repeat(2 * 1024 * 1024),
    },
    snapshot: {
      rows: [{ value: 'ok' }],
    },
  });

  const row = await jobsCollection.findOneAsync(docId, {
    fields: {
      _id: 1,
      type: 1,
      status: 1,
      'payload.queueMeta.sheetDocumentId': 1,
      snapshot: 1,
    },
  });

  assert.deepEqual(row, {
    _id: docId,
    type: 'ai.request_chat',
    status: 'failed',
    payload: {
      queueMeta: {
        sheetDocumentId: 'wb-projection',
      },
    },
    snapshot: {
      rows: [{ value: 'ok' }],
    },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(row.payload, 'giantText'), false);
});

test('sqlite collection id mutations honor extra selector conditions', async () => {
  await connectTestDb();

  const collection = new Collection('collection_fast_path_checks', { store: 'runtime' });
  const id = `fast-path-${Date.now()}`;
  await collection.insertAsync({
    _id: id,
    status: 'queued',
    lockToken: 'token-1',
    value: 1,
  });

  const skipped = await collection.updateAsync(
    { _id: id, status: 'running' },
    { $set: { value: 2 } },
  );
  assert.equal(skipped, 0);

  const updated = await collection.updateAsync(
    { _id: id, status: 'queued' },
    { $set: { value: 3 } },
  );
  assert.equal(updated, 1);
  assert.equal((await collection.findOneAsync(id)).value, 3);

  const rawSkipped = await collection.rawCollection().findOneAndUpdate(
    { _id: id, lockToken: 'wrong-token' },
    { $set: { value: 4 } },
    { returnDocument: 'after' },
  );
  assert.equal(rawSkipped.value, null);

  const rawUpdated = await collection.rawCollection().findOneAndUpdate(
    { _id: id, lockToken: 'token-1' },
    { $set: { value: 5 } },
    { returnDocument: 'after' },
  );
  assert.equal(rawUpdated.value.value, 5);

  const removeSkipped = await collection.removeAsync({ _id: id, value: 4 });
  assert.equal(removeSkipped, 0);
  const removed = await collection.removeAsync({ _id: id, value: 5 });
  assert.equal(removed, 1);
  assert.equal(await collection.findOneAsync(id), null);
});

test('sqlite collection mutations support simple non-id selectors', async () => {
  await connectTestDb();

  const collection = new Collection('collection_simple_selector_checks', { store: 'runtime' });
  const prefix = `simple-${Date.now()}`;
  await collection.insertAsync({
    _id: `${prefix}-a`,
    groupId: prefix,
    status: 'queued',
    value: 1,
  });
  await collection.insertAsync({
    _id: `${prefix}-b`,
    groupId: prefix,
    status: 'queued',
    value: 2,
  });
  await collection.insertAsync({
    _id: `${prefix}-c`,
    groupId: `${prefix}-other`,
    status: 'queued',
    value: 3,
  });

  const updated = await collection.updateAsync(
    { groupId: prefix, status: 'queued' },
    { $set: { status: 'running' } },
    { multi: true },
  );
  assert.equal(updated, 2);
  assert.equal((await collection.findOneAsync(`${prefix}-a`)).status, 'running');
  assert.equal((await collection.findOneAsync(`${prefix}-b`)).status, 'running');
  assert.equal((await collection.findOneAsync(`${prefix}-c`)).status, 'queued');

  const removed = await collection.removeAsync({
    _id: { $in: [`${prefix}-a`, `${prefix}-b`] },
    status: 'running',
  });
  assert.equal(removed, 2);
  assert.equal(await collection.findOneAsync(`${prefix}-a`), null);
  assert.equal(await collection.findOneAsync(`${prefix}-b`), null);
  assert.equal((await collection.findOneAsync(`${prefix}-c`)).value, 3);
});

test('sqlite collection removes documents with starts-with selectors', async () => {
  await connectTestDb();

  const collection = new Collection('collection_prefix_selector_checks', { store: 'runtime' });
  const prefix = `prefix-${Date.now()}`;
  await collection.insertAsync({
    _id: `${prefix}-a`,
    ownerId: `${prefix}:job-a`,
  });
  await collection.insertAsync({
    _id: `${prefix}-b`,
    ownerId: `${prefix}:job-b`,
  });
  await collection.insertAsync({
    _id: `${prefix}-c`,
    ownerId: `${prefix}-other:job-c`,
  });

  const rows = await collection.find(
    { ownerId: { $startsWith: `${prefix}:` } },
    { sort: { ownerId: 1 }, fields: { _id: 1 } },
  ).fetchAsync();
  assert.deepEqual(rows, [{ _id: `${prefix}-a` }, { _id: `${prefix}-b` }]);

  const removed = await collection.removeAsync({ ownerId: { $startsWith: `${prefix}:` } });
  assert.equal(removed, 2);
  assert.equal(await collection.findOneAsync(`${prefix}-a`), null);
  assert.equal(await collection.findOneAsync(`${prefix}-b`), null);
  assert.equal((await collection.findOneAsync(`${prefix}-c`)).ownerId, `${prefix}-other:job-c`);
});

test('sqlite collection supports SQL-filtered top-level $or selectors', async () => {
  await connectTestDb();

  const collection = new Collection('collection_or_selector_checks', { store: 'runtime' });
  const prefix = `or-${Date.now()}`;
  await collection.insertAsync({
    _id: `${prefix}-a`,
    channelId: `${prefix}-channel`,
    label: 'alpha',
    status: 'queued',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  });
  await collection.insertAsync({
    _id: `${prefix}-b`,
    channelId: 'other-channel',
    label: `${prefix}-label`,
    status: 'queued',
    createdAt: new Date('2026-01-02T00:00:00.000Z'),
  });
  await collection.insertAsync({
    _id: `${prefix}-c`,
    channelId: 'other-channel',
    label: 'other-label',
    status: 'done',
    createdAt: new Date('2026-01-03T00:00:00.000Z'),
  });

  const rows = await collection.find(
    {
      status: 'queued',
      $or: [
        { channelId: `${prefix}-channel` },
        { label: `${prefix}-label` },
      ],
    },
    {
      sort: { createdAt: -1 },
      fields: { _id: 1, label: 1 },
    },
  ).fetchAsync();
  assert.deepEqual(rows, [
    { _id: `${prefix}-b`, label: `${prefix}-label` },
    { _id: `${prefix}-a`, label: 'alpha' },
  ]);
});
