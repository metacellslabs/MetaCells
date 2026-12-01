import test from 'node:test';
import assert from 'node:assert/strict';

import { WorkbookStorageAdapter } from '../imports/engine/workbook-storage-adapter.js';
import { StorageService } from '../imports/engine/storage-service.js';
import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { AIService } from '../imports/ui/metacell/runtime/ai-service.js';
import { resolveAISpillSourceCellDisplay } from '../imports/ui/metacell/runtime/ai-spill-controls-runtime.js';
import { CELL_STATUSES, getCellStatusName } from '../imports/lib/cell-state.js';
import { clearGeneratedCellsForPendingAISpillSource } from '../imports/api/sheets/server/compute.js';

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

test('AI list applied async result rebuilds runtime spill matrix without a new request', () => {
  const storage = new StorageService(new WorkbookStorageAdapter(createListWorkbook()));
  const aiService = new AIService(storage, () => {
    throw new Error('AI request should not be enqueued for an applied result');
  }, {});
  aiService.setMode('auto');
  const engine = new FormulaEngine(
    storage,
    aiService,
    () => storage.readTabs(),
    ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9'],
  );
  const runtimeMeta = {};

  const value = engine.evaluateCell('sheet-1', 'A3', {}, {
    runtimeMeta,
    appliedAIResultsByCell: {
      'sheet-1:A3': 'one\ntwo\nthree\nfour\nfive',
    },
  });

  assert.equal(value, 'one\ntwo\nthree\nfour\nfive');
  assert.deepEqual(runtimeMeta.spillMatrix, [
    ['one'],
    ['two'],
    ['three'],
    ['four'],
    ['five'],
  ]);
});

test('AI prompt with pending context placeholder does not enqueue a request', () => {
  const workbook = {
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    namedCells: {
      marketer: { sheetId: 'sheet-1', cellId: 'H1' },
    },
    sheets: {
      'sheet-1': {
        cells: {
          H1: {
            source: '=ASK("profile")',
            sourceType: 'formula',
            meta: { ai: { resultMode: 'value' } },
            value: '...',
            displayValue: '...',
            state: 'pending',
            sourceVersion: 1,
            computedVersion: 1,
            dependencyVersion: 1,
          },
          B6: {
            source: 'Write outreach as @@marketer',
            meta: { ai: { resultMode: 'value' } },
          },
        },
      },
    },
  };
  const storage = new StorageService(new WorkbookStorageAdapter(workbook));
  let requestCount = 0;
  const aiService = new AIService(storage, () => {
    requestCount += 1;
  }, {});
  aiService.setMode('auto');
  const engine = new FormulaEngine(
    storage,
    aiService,
    () => storage.readTabs(),
    ['H1', 'B6'],
  );

  const value = engine.evaluateCell('sheet-1', 'B6', {}, {});

  assert.equal(value, '...');
  assert.equal(requestCount, 0);
});

test('prepared AI context line with pending placeholder is blocked', () => {
  const storage = new StorageService(new WorkbookStorageAdapter(createListWorkbook()));
  const aiService = new AIService(storage, () => {}, {});
  const engine = new FormulaEngine(
    storage,
    aiService,
    () => storage.readTabs(),
    ['A1', 'A3'],
  );

  assert.equal(
    engine.preparedAIPromptHasPendingDependency({
      userPrompt: 'describe an ICP',
      systemPrompt: 'Spreadsheet context:\n- marketer: ...',
      userContent: [],
    }),
    true,
  );
});

test('AI list parser treats pipe-separated provider output as rows', () => {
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
    aiService.parseListOptions(
      'Office ergonomics solutions | Posture-correcting wearables | Smart home office setups | Physical therapy apps | Wellness coaching platforms',
      5,
    ),
    [
      'Office ergonomics solutions',
      'Posture-correcting wearables',
      'Smart home office setups',
      'Physical therapy apps',
      'Wellness coaching platforms',
    ],
  );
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

test('AI list source cell display keeps resolved result over prompt', () => {
  assert.equal(
    resolveAISpillSourceCellDisplay({
      raw: 'top 5 countries in @S4',
      visiblePrompt: 'top 5 countries in asia',
      storedDisplay: 'China\nIndia\nIndonesia\nPakistan\nBangladesh',
      storedComputed: 'China\nIndia\nIndonesia\nPakistan\nBangladesh',
      cellState: getCellStatusName(CELL_STATUSES.RESOLVED),
    }),
    'China\nIndia\nIndonesia\nPakistan\nBangladesh',
  );
});

test('AI list source cell display accepts numeric resolved state code', () => {
  assert.equal(
    resolveAISpillSourceCellDisplay({
      raw: 'top 5 countries in @S4',
      visiblePrompt: 'top 5 countries in asia',
      storedDisplay: 'China\nIndia',
      storedComputed: 'China\nIndia',
      cellState: CELL_STATUSES.RESOLVED,
    }),
    'China\nIndia',
  );
});

test('AI list source cell display keeps prompt for numeric pending state code', () => {
  assert.equal(
    resolveAISpillSourceCellDisplay({
      raw: 'top 5 countries in @S4',
      visiblePrompt: 'top 5 countries in asia',
      storedDisplay: 'China\nIndia',
      storedComputed: 'China\nIndia',
      cellState: CELL_STATUSES.PENDING,
    }),
    'top 5 countries in asia',
  );
});

test('AI list source cell display uses prompt until result exists', () => {
  assert.equal(
    resolveAISpillSourceCellDisplay({
      raw: 'top 5 countries in @S4',
      visiblePrompt: 'top 5 countries in asia',
      storedDisplay: '',
      storedComputed: '',
      cellState: getCellStatusName(CELL_STATUSES.PENDING),
    }),
    'top 5 countries in asia',
  );
});

test('AI list spill reports the first protected target without overwriting it', () => {
  const workbook = {
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {
          B3: {
            source: 'List target users',
          },
          B5: {
            source: 'existing user value',
          },
        },
      },
    },
  };
  const storage = new StorageService(new WorkbookStorageAdapter(workbook));
  const engine = new FormulaEngine(
    storage,
    { getMode: () => 'auto' },
    () => storage.readTabs(),
    ['B3', 'B4', 'B5', 'B6'],
  );

  const result = engine.spillMatrixToSheet(
    'sheet-1',
    'B3',
    [['persona 1'], ['persona 2'], ['persona 3']],
    { preserveSourceCell: true },
  );

  assert.deepEqual(result.writtenCellIds, ['B4']);
  assert.equal(result.blockedAtCellId, 'B5');
  assert.equal(storage.getCellValue('sheet-1', 'B4'), 'persona 1');
  assert.equal(storage.getGeneratedCellSource('sheet-1', 'B4'), 'B3');
  assert.equal(storage.getCellValue('sheet-1', 'B5'), 'existing user value');
  assert.equal(storage.getCellValue('sheet-1', 'B6'), '');
});

test('server source patch for generated spill row preserves raw runtime value', () => {
  const adapter = new WorkbookStorageAdapter({
    tabs: [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {
      'sheet-1': {
        cells: {},
      },
    },
  });

  adapter.applyServerCellPatch('sheet-1', 'B19', {
    source: 'Aetna',
    sourceType: 'raw',
    generatedBy: 'B18',
    sourceVersion: 1,
  });

  const cell = adapter.snapshot().sheets['sheet-1'].cells.B19;
  assert.equal(cell.source, 'Aetna');
  assert.equal(cell.value, 'Aetna');
  assert.equal(cell.displayValue, 'Aetna');
  assert.equal(cell.state, 'resolved');
  assert.equal(cell.generatedBy, 'B18');
});

test('computed runtime stores structured spill block metadata', () => {
  const adapter = new WorkbookStorageAdapter(createListWorkbook());
  const storage = new StorageService(adapter);

  storage.setComputedCellValue('sheet-1', 'A3', 'one', 'resolved', '', {
    dependencySignature: 'sig',
    displayValue: 'one',
    spillBlocked: {
      cellId: 'A5',
      rowIndex: 1,
      colIndex: 0,
    },
  });

  const cell = adapter.snapshot().sheets['sheet-1'].cells.A3;
  assert.deepEqual(cell.runtime.spillBlocked, {
    cellId: 'A5',
    rowIndex: 1,
    colIndex: 0,
  });

  storage.setComputedCellValue('sheet-1', 'A3', 'one', 'resolved', '', {
    dependencySignature: 'sig',
    displayValue: 'one',
    spillBlocked: null,
  });

  const clearedCell = adapter.snapshot().sheets['sheet-1'].cells.A3;
  assert.equal(clearedCell.runtime.spillBlocked, null);
});

test('pending AI list source clears previous generated spill rows', () => {
  const workbook = createListWorkbook();
  workbook.sheets['sheet-1'].cells.A4 = {
    source: 'old audience',
    value: 'old audience',
    displayValue: 'old audience',
    state: 'resolved',
    generatedBy: 'A3',
  };
  workbook.sheets['sheet-1'].cells.A5 = {
    source: 'old nested row',
    value: 'old nested row',
    displayValue: 'old nested row',
    state: 'resolved',
    generatedBy: 'A4',
  };
  const storage = new StorageService(new WorkbookStorageAdapter(workbook));

  const cleared = clearGeneratedCellsForPendingAISpillSource(
    storage,
    'sheet-1',
    'A3',
    '5 target audiences for: @A1',
  );

  assert.equal(cleared, 2);
  assert.equal(storage.getCellValue('sheet-1', 'A4'), '');
  assert.equal(storage.getGeneratedCellSource('sheet-1', 'A4'), '');
  assert.equal(storage.getCellValue('sheet-1', 'A5'), '');
  assert.equal(storage.getGeneratedCellSource('sheet-1', 'A5'), '');
});

test('pending plain formula does not clear generated spill rows', () => {
  const workbook = createListWorkbook();
  workbook.sheets['sheet-1'].cells.A3.meta = null;
  workbook.sheets['sheet-1'].cells.A4 = {
    source: 'old audience',
    value: 'old audience',
    displayValue: 'old audience',
    state: 'resolved',
    generatedBy: 'A3',
  };
  const storage = new StorageService(new WorkbookStorageAdapter(workbook));

  const cleared = clearGeneratedCellsForPendingAISpillSource(
    storage,
    'sheet-1',
    'A3',
    '=A1',
  );

  assert.equal(cleared, 0);
  assert.equal(storage.getCellValue('sheet-1', 'A4'), 'old audience');
  assert.equal(storage.getGeneratedCellSource('sheet-1', 'A4'), 'A3');
});
