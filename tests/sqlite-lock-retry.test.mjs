import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

import { Collection } from '../lib/collections.js';
import { closeDatabase, connectToDatabase, getDb } from '../lib/db.js';

test('Collection.updateAsync retries SQLite lock failures from BEGIN IMMEDIATE', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'metacells-sqlite-lock-'));
  const dbPath = path.join(tempDir, 'test.db');

  try {
    await connectToDatabase(dbPath);
    const items = new Collection('lock_retry_items');
    const itemId = await items.insertAsync({
      _id: 'item-1',
      value: 'before',
    });

    const db = getDb();
    const originalExec = db.exec.bind(db);
    let busyFailuresRemaining = 2;
    let beginAttempts = 0;

    db.exec = function patchedExec(sql) {
      const source = String(sql || '').trim().toUpperCase();
      if (source === 'BEGIN IMMEDIATE') {
        beginAttempts += 1;
        if (busyFailuresRemaining > 0) {
          busyFailuresRemaining -= 1;
          const error = new Error('database is locked');
          error.code = 'ERR_SQLITE_ERROR';
          error.errstr = 'database is locked';
          throw error;
        }
      }
      return originalExec(sql);
    };

    try {
      const updatedCount = await items.updateAsync(
        { _id: itemId },
        { $set: { value: 'after' } },
      );
      assert.equal(updatedCount, 1);
    } finally {
      db.exec = originalExec;
    }

    const saved = await items.findOneAsync(itemId);
    assert.equal(saved.value, 'after');
    assert.equal(beginAttempts, 3);
  } finally {
    await closeDatabase();
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
