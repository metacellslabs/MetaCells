import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToPostgresTestDatabase } from './helpers/postgres-test-db.mjs';
import { invokeMethod } from '../lib/rpc.js';
import { Sheets } from '../imports/api/sheets/index.js';
import {
  decodeWorkbookDocument,
  encodeWorkbookForDocument,
} from '../imports/api/sheets/workbook-codec.js';
import {
  createEmptyWorkbook,
  WorkbookStorageAdapter,
} from '../imports/engine/server-workbook-storage-adapter.js';
import {
  WorkbookCacheEntries,
  externalizeWorkbookCacheEntriesAsync,
  getWorkbookCacheValueSync,
  hydrateWorkbookCacheEntriesAsync,
  isInvalidWorkbookCacheValue,
  parseWorkbookCacheRef,
  removeWorkbookCacheValueSync,
  setWorkbookCacheValueSync,
} from '../imports/api/workbook-cache/index.js';
import {
  resetWorkbookCacheBackend,
  setWorkbookCacheBackend,
} from '../imports/api/workbook-cache/backend.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

// The synchronous adapter contract is injectable; PostgreSQL persistence is async.
test.beforeEach((context) => {
  if (!context.name.startsWith('WorkbookStorageAdapter')) return;
  const entries = new Map();
  setWorkbookCacheBackend({
    readEntryByIdSync(id) { return entries.get(id) || null; },
    writeEntrySync(doc) { entries.set(doc._id, structuredClone(doc)); return true; },
    deleteEntryByIdSync(id) { return entries.delete(id); },
  });
});
test.afterEach(() => resetWorkbookCacheBackend());

async function connectTestDb() {
  await connectToPostgresTestDatabase();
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

test('WorkbookStorageAdapter resolves cache values by key when workbook snapshot has no caches', async () => {
  await connectTestDb();

  setWorkbookCacheValueSync('AI_CACHE_TEST', 'fallback-value', {
    ownerId: 'cache-fallback-test',
    sheetDocumentId: 'cache-fallback-test',
  });

  const adapter = new WorkbookStorageAdapter(createEmptyWorkbook(), {
    sheetDocumentId: 'cache-fallback-test',
    cacheOwnerId: 'cache-fallback-test',
  });

  assert.equal(adapter.getCacheValue('AI_CACHE_TEST'), 'fallback-value');
});

test('workbook cache rejects technical object-string values', async () => {
  await connectTestDb();

  assert.equal(isInvalidWorkbookCacheValue('[object Object]'), true);
  assert.equal(isInvalidWorkbookCacheValue({ text: 'not cache text' }), true);
  assert.equal(isInvalidWorkbookCacheValue('provider answer'), false);

  const syncRef = setWorkbookCacheValueSync(
    'AI_CACHE_BAD_SYNC',
    '[object Object]',
    {
      ownerId: 'bad-cache-test',
      sheetDocumentId: 'bad-cache-test',
    },
  );
  assert.equal(syncRef, '');
  assert.equal(
    getWorkbookCacheValueSync('AI_CACHE_BAD_SYNC', {
      ownerId: 'bad-cache-test',
    }),
    undefined,
  );

  const compactedWorkbook = await externalizeWorkbookCacheEntriesAsync(
    {
      ...createEmptyWorkbook(),
      caches: {
        AI_CACHE_BAD_ASYNC: '[object Object]',
        AI_CACHE_GOOD_ASYNC: 'provider answer',
      },
    },
    {
      sheetDocumentId: 'bad-cache-test',
    },
  );

  assert.equal(
    Object.prototype.hasOwnProperty.call(
      compactedWorkbook.caches,
      'AI_CACHE_BAD_ASYNC',
    ),
    false,
  );
  assert.ok(parseWorkbookCacheRef(compactedWorkbook.caches.AI_CACHE_GOOD_ASYNC));
});

test('async workbook cache externalization does not depend on the sync cache backend', async () => {
  await connectTestDb();

  const cacheKey = 'AI_CACHE:\n---\nhello';
  setWorkbookCacheBackend({
    readEntryByIdSync() {
      return null;
    },
    writeEntrySync() {
      return false;
    },
    deleteEntryByIdSync() {
      return false;
    },
  });

  try {
    const compactedWorkbook = await externalizeWorkbookCacheEntriesAsync(
      {
        ...createEmptyWorkbook(),
        caches: {
          [cacheKey]: 'cached-value',
        },
      },
      {
        sheetDocumentId: 'async-cache-externalization-test',
      },
    );

    const cacheRef = compactedWorkbook.caches[cacheKey] || '';
    const parsedRef = parseWorkbookCacheRef(cacheRef);
    assert.ok(parsedRef);
    assert.equal(cacheRef.includes('cached-value'), false);

    const storedEntry = await WorkbookCacheEntries.findByIdAsync(parsedRef.entryId);
    assert.equal(storedEntry?.value, 'cached-value');
  } finally {
    resetWorkbookCacheBackend();
    removeWorkbookCacheValueSync(cacheKey, {
      ownerId: 'async-cache-externalization-test',
      sheetDocumentId: 'async-cache-externalization-test',
    });
  }
});

test('async workbook cache hydration does not depend on the sync cache backend', async () => {
  await connectTestDb();

  const cacheKey = 'AI_CACHE_HYDRATE_TEST';
  const cacheRef = await (async () => {
    const compactedWorkbook = await externalizeWorkbookCacheEntriesAsync(
      {
        ...createEmptyWorkbook(),
        caches: {
          [cacheKey]: 'hydrated-cache-value',
        },
      },
      {
        sheetDocumentId: 'async-cache-hydration-test',
      },
    );
    return compactedWorkbook.caches[cacheKey] || '';
  })();

  setWorkbookCacheBackend({
    readEntryByIdSync() {
      return null;
    },
    writeEntrySync() {
      return false;
    },
    deleteEntryByIdSync() {
      return false;
    },
  });

  try {
    const hydratedWorkbook = await hydrateWorkbookCacheEntriesAsync({
      ...createEmptyWorkbook(),
      caches: {
        [cacheKey]: cacheRef,
      },
    });
    assert.equal(hydratedWorkbook.caches[cacheKey], 'hydrated-cache-value');
  } finally {
    resetWorkbookCacheBackend();
    removeWorkbookCacheValueSync(cacheKey, {
      ownerId: 'async-cache-hydration-test',
      sheetDocumentId: 'async-cache-hydration-test',
    });
  }
});

test('sheets.saveWorkbook ignores client-provided workbook caches and sheets.one hides persisted caches', async () => {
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
    const decodedRuntimeWorkbook = decodeWorkbookDocument(
      rawSheetDocument?.runtimeWorkbook || {},
    );
    assert.deepStrictEqual(decodedWorkbook?.caches || {}, {});
    assert.deepStrictEqual(decodedRuntimeWorkbook?.caches || {}, {});

    const saved = await invokeMethod('sheets.one', sheetDocumentId, {
      hydrateCaches: true,
    });
    const responseWorkbook = decodeWorkbookDocument(saved?.workbook || {});
    assert.equal(
      Object.prototype.hasOwnProperty.call(saved || {}, 'runtimeWorkbook'),
      false,
    );
    assert.deepStrictEqual(responseWorkbook.caches || {}, {});
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('sheets.one omits persisted workbook and runtime caches from client responses', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod('sheets.create', 'Workbook cache client omission');
  try {
    const cacheRef = setWorkbookCacheValueSync(
      'AI_CACHE_TEST',
      'cached-value-'.repeat(200),
      {
        ownerId: sheetDocumentId,
        sheetDocumentId,
      },
    );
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
      AI_CACHE_TEST: cacheRef,
    };

    await Sheets.updateAsync(
      { _id: sheetDocumentId },
      {
        $set: {
          workbook: encodeWorkbookForDocument(workbook),
          runtimeWorkbook: encodeWorkbookForDocument(workbook),
          updatedAt: new Date(),
          runtimeUpdatedAt: new Date(),
        },
      },
    );

    const saved = await invokeMethod('sheets.one', sheetDocumentId, {
      hydrateCaches: true,
    });
    const responseWorkbook = decodeWorkbookDocument(saved?.workbook || {});
    assert.equal(
      Object.prototype.hasOwnProperty.call(saved || {}, 'runtimeWorkbook'),
      false,
    );

    assert.deepStrictEqual(responseWorkbook.caches || {}, {});
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('sheets.one compacts duplicated runtime cell fields in client responses', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod('sheets.create', 'Workbook response compaction');
  try {
    const workbook = createEmptyWorkbook();
    workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
    workbook.activeTabId = 'sheet-1';
    workbook.sheets = {
      'sheet-1': {
        name: 'Sheet 1',
        cells: {
          G12: {
            source: '=@A8',
            sourceType: 'formula',
            sourceVersion: 1,
            version: 1,
          },
        },
      },
    };

    const runtimeWorkbook = createEmptyWorkbook();
    runtimeWorkbook.tabs = workbook.tabs;
    runtimeWorkbook.activeTabId = workbook.activeTabId;
    runtimeWorkbook.sheets = {
      'sheet-1': {
        name: 'Sheet 1',
        cells: {
          G12: {
            value: '',
            displayValue: '',
            state: 'resolved',
            computedVersion: 1,
            dependencyVersion: 1,
            generatedBy: '',
            lastProcessedChannelEventIds: {},
            channelFeedMeta: null,
            dependencySignature: '',
            displayShort: '',
            displayTruncated: false,
            sourceVersion: 1,
          },
        },
      },
    };

    await Sheets.updateAsync(
      { _id: sheetDocumentId },
      {
        $set: {
          workbook: encodeWorkbookForDocument(workbook),
          runtimeWorkbook: encodeWorkbookForDocument(runtimeWorkbook),
          updatedAt: new Date(),
          runtimeUpdatedAt: new Date(),
        },
      },
    );

    const saved = await invokeMethod('sheets.one', sheetDocumentId);
    const cell = saved?.workbook?.sheets?.['sheet-1']?.cells?.G12 || null;
    const rawWorkbook = saved?.workbook || {};
    const rawSheet = rawWorkbook?.sheets?.['sheet-1'] || null;

    assert.ok(cell);
    assert.equal(cell.source, '=@A8');
    assert.equal(cell.value, '');
    assert.equal(cell.displayValue, '');
    assert.equal(cell.state, 'resolved');
    assert.equal(cell.computedVersion, 1);
    assert.equal(cell.dependencyVersion, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'runtime'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'meta'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'channelBinding'), false);
    assert.equal(
      Object.prototype.hasOwnProperty.call(cell, 'lastProcessedChannelEventIds'),
      false,
    );
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'channelFeedMeta'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'generatedBy'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'dependencySignature'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'displayShort'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cell, 'displayTruncated'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawSheet || {}, 'columnWidths'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawSheet || {}, 'rowHeights'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawSheet || {}, 'reportContent'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawWorkbook, 'namedCells'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawWorkbook, 'caches'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawWorkbook, 'globals'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rawWorkbook, 'dependencyGraph'), false);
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
