import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { invokeMethod } from '../lib/rpc.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { decodeWorkbookDocument } from '../imports/api/sheets/workbook-codec.js';
import { createEmptyWorkbook, WorkbookStorageAdapter } from '../imports/engine/server-workbook-storage-adapter.js';
import {
  getWorkbookCacheValueSync,
  parseWorkbookCacheRef,
  removeWorkbookCacheValueSync,
  setWorkbookCacheValueSync,
} from '../imports/api/workbook-cache/index.js';
import {
  resetWorkbookCacheBackend,
  setWorkbookCacheBackend,
} from '../imports/api/workbook-cache/backend.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('WorkbookStorageAdapter stores cache values out of workbook and resolves them via refs', async () => {
  await connectTestDb();

  const adapter = new WorkbookStorageAdapter(createEmptyWorkbook(), {
    sheetDocumentId: 'cache-adapter-test',
    cacheOwnerId: 'cache-adapter-test',
  });
  const cacheValue = 'cache-payload-'.repeat(400);
  adapter.setCacheValue('AI_CACHE_TEST', cacheValue);

  const snapshot = adapter.snapshot();
  const storedRef = snapshot?.caches?.AI_CACHE_TEST || '';
  const parsedRef = parseWorkbookCacheRef(storedRef);

  assert.ok(parsedRef);
  assert.equal(String(storedRef || '').includes('cache-payload-'), false);
  assert.equal(adapter.getCacheValue('AI_CACHE_TEST'), cacheValue);
  assert.equal(
    getWorkbookCacheValueSync('AI_CACHE_TEST', {
      ownerId: 'cache-adapter-test',
    }),
    cacheValue,
  );
});

test('sheets.saveWorkbook externalizes workbook caches into cache refs', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod('sheets.create', 'Workbook cache externalization');
  try {
    const workbook = createEmptyWorkbook();
    workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
    workbook.activeTabId = 'sheet-1';
    workbook.sheets = {
      'sheet-1': {
        name: 'Sheet 1',
        cells: {},
      },
    };
    workbook.caches = {
      AI_CACHE_TEST: 'cached-value-'.repeat(500),
    };

    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

    const rawSheetDocument = await Sheets.findOneAsync({ _id: sheetDocumentId });
    const decodedWorkbook = decodeWorkbookDocument(rawSheetDocument?.workbook || {});
    const rawCacheRef = decodedWorkbook?.caches?.AI_CACHE_TEST || '';
    const parsedRef = parseWorkbookCacheRef(rawCacheRef);
    assert.ok(parsedRef);
    assert.equal(String(rawCacheRef || '').includes('cached-value-'), false);

    const saved = await invokeMethod('sheets.one', sheetDocumentId, {
      hydrateCaches: true,
    });
    const adapter = new WorkbookStorageAdapter(
      decodeWorkbookDocument(saved?.workbook || {}),
    );
    assert.equal(adapter.getCacheValue('AI_CACHE_TEST'), 'cached-value-'.repeat(500));
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('workbook cache storage can swap to a custom backend contract', () => {
  const memory = new Map();
  setWorkbookCacheBackend({
    kind: 'memory-test',
    readEntryByIdSync(entryId) {
      return memory.get(String(entryId || '')) || null;
    },
    writeEntrySync(doc) {
      memory.set(String(doc && doc._id ? doc._id : ''), { ...doc });
      return true;
    },
    deleteEntryByIdSync(entryId) {
      return memory.delete(String(entryId || ''));
    },
  });

  try {
    const ref = setWorkbookCacheValueSync('MEMORY_CACHE', 'hello', {
      ownerId: 'memory-owner',
    });
    assert.ok(parseWorkbookCacheRef(ref));
    assert.equal(
      getWorkbookCacheValueSync('MEMORY_CACHE', {
        ownerId: 'memory-owner',
      }),
      'hello',
    );
    assert.equal(
      removeWorkbookCacheValueSync('MEMORY_CACHE', {
        ownerId: 'memory-owner',
      }),
      true,
    );
    assert.equal(
      getWorkbookCacheValueSync('MEMORY_CACHE', {
        ownerId: 'memory-owner',
      }),
      undefined,
    );
  } finally {
    resetWorkbookCacheBackend();
  }
});
