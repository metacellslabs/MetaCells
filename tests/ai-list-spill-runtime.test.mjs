import test from 'node:test';
import assert from 'node:assert/strict';

import { WorkbookStorageAdapter } from '../imports/engine/workbook-storage-adapter.js';
import { StorageService } from '../imports/engine/storage-service.js';
import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { AIService } from '../imports/ui/metacell/runtime/ai-service.js';

function createListWorkbook() {
  return {
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {
          A1: {
            source: 'web shop for kids',
          },
          A3: {
            source: '5 target audiences for: @A1',
            meta: { ai: { resultMode: 'list' } },
          },
        },
      },
    },
  };
}

test('AI list cache hit keeps data rows in runtime spill matrix', () => {
  const storage = new StorageService(new WorkbookStorageAdapter(createListWorkbook()));
  const aiService = new AIService(storage, () => {}, {});
  aiService.setMode('auto');
  storage.setCacheValue(
    'AI_LIST_CACHE:5:\n---\n5 target audiences for: web shop for kids',
    JSON.stringify(['one', 'two', 'three', 'four', 'five']),
  );
  const engine = new FormulaEngine(
    storage,
    aiService,
    () => storage.readTabs(),
    ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9'],
  );
  const runtimeMeta = {};

  const value = engine.evaluateCell('sheet-1', 'A3', {}, { runtimeMeta });

  assert.equal(value, 'one\ntwo\nthree\nfour\nfive');
  assert.deepEqual(runtimeMeta.spillMatrix, [
    ['one'],
    ['two'],
    ['three'],
    ['four'],
    ['five'],
  ]);
});

test('AI table parser preserves commas inside plain text cells', () => {
  const storage = {
    getAIMode() {
      return 'auto';
    },
    getCacheValue() {
      return undefined;
    },
    setCacheValue() {},
  };
  const aiService = new AIService(storage, () => {}, {});

  assert.deepEqual(
    aiService.parseTableResponse('Alpha, beta, and gamma are one answer.', 3, 5),
    [['Alpha, beta, and gamma are one answer.']],
  );
  assert.deepEqual(aiService.parseTableResponse('Name,Value\nAlpha,1', 3, 5), [
    ['Name', 'Value'],
    ['Alpha', '1'],
  ]);
});
