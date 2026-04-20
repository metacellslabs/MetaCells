import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import { invokeMethod } from '../lib/rpc.js';
import { Sheets } from '../imports/api/sheets/index.js';
import { createEmptyWorkbook } from '../imports/engine/workbook-storage-adapter.js';
import {
  mergeComputeResultRenderCellIds,
  startUncomputedMonitor,
} from '../imports/ui/metacell/runtime/compute-runtime.js';
import {
  repairSkippedEditingProgressInput,
} from '../imports/ui/metacell/runtime/compute-render-runtime.js';
import {
  buildCellRenderModel,
} from '../imports/ui/metacell/runtime/cell-render-model.js';
import {
  shouldReplaceEditingProgressInput,
} from '../imports/ui/metacell/runtime/grid-manager.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('computeGrid returns runtime patch for explicit target cells even when unchanged', async () => {
  await connectTestDb();

  const sheetDocumentId = await invokeMethod(
    'sheets.create',
    'Target runtime patch computeGrid',
  );
  const workbook = createEmptyWorkbook();
  workbook.tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }];
  workbook.activeTabId = 'sheet-1';
  workbook.sheets = {
    'sheet-1': {
      name: 'Sheet 1',
      cells: {
        B2: {
          source: 'hello',
          sourceType: 'raw',
          value: 'hello',
          displayValue: 'hello',
          displayShort: 'hello',
          state: 'resolved',
        },
      },
    },
  };

  try {
    await invokeMethod('sheets.saveWorkbook', sheetDocumentId, workbook);
    const result = await invokeMethod(
      'sheets.computeGrid',
      sheetDocumentId,
      'sheet-1',
      { targetCellIds: ['B2'] },
    );

    assert.deepStrictEqual(result.changedCellIds, []);
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.displayValue, 'hello');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.state, 'resolved');
    assert.equal(result.runtimePatchBySheet?.['sheet-1']?.B2?.sourceVersion, 1);
  } finally {
    await Sheets.removeAsync({ _id: sheetDocumentId });
  }
});

test('compute refresh render targets include patch keys and hinted targets', () => {
  assert.deepStrictEqual(
    mergeComputeResultRenderCellIds(['C3'], { F22: { value: '132' } }, ['F22']),
    ['C3', 'F22'],
  );
  assert.deepStrictEqual(
    mergeComputeResultRenderCellIds([], null, ['F22']),
    ['F22'],
  );
});

test('uncomputed monitor reschedules while a local edit is active', () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback) {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: true,
    bulkRecomputeActive: false,
    serverPushEventsEnabled: true,
    isReportActive() {
      return false;
    },
    hasActiveEditSession() {
      return true;
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    timers.shift()();
    assert.equal(timers.length, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('uncomputed monitor keeps polling until background compute is enabled', () => {
  const previousWindow = globalThis.window;
  const timers = [];
  globalThis.window = {
    setTimeout(callback) {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {},
  };

  const app = {
    uncomputedMonitorMs: 250,
    uncomputedMonitorId: null,
    backgroundComputeEnabled: false,
    bulkRecomputeActive: false,
    isReportActive() {
      return false;
    },
  };

  try {
    startUncomputedMonitor(app);
    assert.equal(timers.length, 1);
    timers.shift()();
    assert.equal(timers.length, 1);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('editing render may replace stale progress placeholder with resolved value', () => {
  assert.equal(shouldReplaceEditingProgressInput('...asking', '782'), true);
  assert.equal(shouldReplaceEditingProgressInput('...asking ai', 'done'), true);
  assert.equal(shouldReplaceEditingProgressInput('user typing', '782'), false);
  assert.equal(shouldReplaceEditingProgressInput('...asking', '...waiting'), false);
});

test('render signature skip still repairs editing progress input', () => {
  const input = { value: '...asking' };
  assert.equal(
    repairSkippedEditingProgressInput(input, {
      isEditing: true,
      displayValue: '782',
    }),
    true,
  );
  assert.equal(input.value, '782');
  assert.equal(
    repairSkippedEditingProgressInput(
      { value: 'user typing' },
      { isEditing: true, displayValue: '782' },
    ),
    false,
  );
});

test('AI render model prefers stored result over stale asking placeholder', () => {
  const app = {
    displayMode: 'values',
    getCellMeta() {
      return { ai: { resultMode: 'value' } };
    },
    storage: {
      getCellValue() {
        return '777+5';
      },
      getCellDisplayValue() {
        return '782';
      },
      getCellComputedValue() {
        return '782';
      },
      getCellState() {
        return 'stale';
      },
      getCellError() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
      getCellSchedule() {
        return null;
      },
      getCellPresentation() {
        return {};
      },
      getCellFormat() {
        return 'text';
      },
    },
    aiService: {
      getMode() {
        return 'auto';
      },
    },
  };
  const model = buildCellRenderModel(app, 'sheet-1', 'C2', {});
  assert.equal(model.displayValue, '782');
  assert.equal(model.showAISkeleton, false);
});
