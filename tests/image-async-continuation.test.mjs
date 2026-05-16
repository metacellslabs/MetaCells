import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { invokeMethod } from '../lib/rpc.js';
import { ASYNC_CONTINUATION_KIND, continueAsyncContinuationSuccess } from '../imports/api/async-continuations/index.js';
import { buildAttachmentSourceValue, parseAttachmentSourceValue } from '../imports/api/artifacts/index.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';

await import('../imports/api/ai/index.js');
await import('../imports/api/sheets/index.js');

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('AI attachment continuation keeps IMAGE cell resolved after recompute', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod('sheets.create', 'AI attachment continuation');
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        D4: {
          source: 'Five frogs',
          value: 'Five frogs',
          displayValue: 'Five frogs',
          state: 'resolved',
        },
        D7: {
          source: '=IMAGE(@D4)',
          value: '',
          displayValue: '',
          state: 'stale',
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

  const resultContent = buildAttachmentSourceValue({
    name: 'd7.png',
    type: 'image/png',
    content: 'Five frogs',
    generated: true,
  });
  const cacheKey = 'AI_IMAGE_CACHE:\n---\nFive frogs';

  await continueAsyncContinuationSuccess(
    ASYNC_CONTINUATION_KIND.WORKBOOK_CELL,
    {
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      sourceCellId: 'D7',
    },
    {
      continuationKind: 'ai',
      result: {
        cacheKey,
        cacheKind: 'ask',
        content: resultContent,
      },
    },
  );

  const saved = await invokeMethod('sheets.one', sheetDocumentId);
  const d7 = saved?.workbook?.sheets?.['sheet-1']?.cells?.D7 || null;

  assert.ok(d7);
  assert.equal(d7.state, 'resolved');
  assert.match(String(d7.value || ''), /^__ATTACHMENT__:/);
  assert.equal(String(d7.value || '').includes('"pending":true'), false);
  assert.equal(d7.displayValue, 'd7.png');
  const compactAttachment = parseAttachmentSourceValue(d7.value || '');
  assert.ok(compactAttachment);
  assert.equal(String(compactAttachment.content || ''), '');
});

test('empty ASK continuation records an error instead of resolved empty content', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Empty ASK continuation',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        A1: {
          source: '=ASK("demo")',
          value: '',
          displayValue: '',
          state: 'pending',
          sourceVersion: 1,
          computedVersion: 0,
          dependencyVersion: 0,
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

  await continueAsyncContinuationSuccess(
    ASYNC_CONTINUATION_KIND.WORKBOOK_CELL,
    {
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      sourceCellId: 'A1',
      sourceVersion: 1,
    },
    {
      continuationKind: 'ai',
      result: {
        cacheKey: 'AI_CACHE:test-empty-ask',
        cacheKind: 'ask',
        content: '',
      },
    },
  );

  const saved = await invokeMethod('sheets.one', sheetDocumentId);
  const a1 = saved?.workbook?.sheets?.['sheet-1']?.cells?.A1 || null;

  assert.ok(a1);
  assert.equal(a1.state, 'error');
  assert.equal(a1.value, '');
  assert.equal(a1.error, 'AI provider returned an empty response');
});

test('virtual-formula AI attachment continuation persists final attachment without recompute drift', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod('sheets.create', 'VF AI attachment continuation');
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        D4: {
          source: 'Опишите картинку',
          value: 'Опишите картинку',
          displayValue: 'Опишите картинку',
          state: 'resolved',
        },
        D7: {
          source: '=IMAGE(@D4)',
          value: '__ATTACHMENT__:{"name":"d7.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image..."}',
          displayValue: 'd7.png',
          state: 'resolved',
        },
      },
    },
  };

  await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);

  const resultContent = buildAttachmentSourceValue({
    name: 'd7.png',
    type: 'image/png',
    content: 'Five frogs',
    generated: true,
  });

  await continueAsyncContinuationSuccess(
    ASYNC_CONTINUATION_KIND.WORKBOOK_CELL,
    {
      sheetDocumentId,
      activeSheetId: 'sheet-1',
      sourceCellId: 'D7',
      virtualFormula: {
        definitionId: 'post5',
      },
    },
    {
      continuationKind: 'ai',
      result: {
        cacheKey: 'AI_IMAGE_CACHE:\n---\nFive frogs',
        cacheKind: 'ask',
        content: resultContent,
      },
    },
  );

  const saved = await invokeMethod('sheets.one', sheetDocumentId);
  const d7 = saved?.workbook?.sheets?.['sheet-1']?.cells?.D7 || null;

  assert.ok(d7);
  assert.equal(d7.state, 'resolved');
  assert.match(String(d7.value || ''), /^__ATTACHMENT__:/);
  assert.equal(String(d7.value || '').includes('"pending":true'), false);
  assert.equal(d7.displayValue, 'd7.png');
  const compactAttachment = parseAttachmentSourceValue(d7.value || '');
  assert.ok(compactAttachment);
  assert.equal(String(compactAttachment.content || ''), '');
  assert.match(
    String(compactAttachment.contentArtifactId || ''),
    /^[0-9a-f-]{36}$/i,
  );
});
