import test from 'node:test';
import assert from 'node:assert/strict';

import {
  mergeWorkbookEventRenderCellIds,
  shouldLogWorkbookEventDiagnostics,
} from '../imports/ui/metacell/runtime/sheet-events-runtime.js';

const originalWindow = globalThis.window;
const originalNodeEnv = process.env.NODE_ENV;

function restoreWindow() {
  if (originalWindow === undefined) {
    delete globalThis.window;
    return;
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: originalWindow,
  });
}

test.afterEach(() => {
  restoreWindow();
  process.env.NODE_ENV = originalNodeEnv;
});

test('workbook event render targets include visible patch cells', () => {
  const renderCellIds = mergeWorkbookEventRenderCellIds(
    {
      type: 'workbook.ai.completed',
      sourceCellId: 'F13',
      changedCellIds: ['C3'],
      cellPatchBySheet: {
        'sheet-1': {
          F13: {
            value: '109',
            displayValue: '109',
            state: 'resolved',
          },
        },
      },
    },
    'sheet-1',
    ['C3'],
  );

  assert.deepStrictEqual(renderCellIds, ['C3', 'F13']);
});

test('workbook event render targets ignore patches for hidden sheets', () => {
  const renderCellIds = mergeWorkbookEventRenderCellIds(
    {
      type: 'workbook.runtime.updated',
      cellPatchBySheet: {
        'sheet-2': {
          F13: {
            value: '109',
            displayValue: '109',
            state: 'resolved',
          },
        },
      },
    },
    'sheet-1',
    ['C3'],
  );

  assert.deepStrictEqual(renderCellIds, ['C3']);
});

test('AI terminal event render targets include source cell without a patch', () => {
  const renderCellIds = mergeWorkbookEventRenderCellIds(
    {
      type: 'workbook.ai.completed',
      sourceCellId: 'F13',
      changedCellIds: [],
    },
    'sheet-1',
    [],
  );

  assert.deepStrictEqual(renderCellIds, ['F13']);
});

test('workbook event diagnostics are disabled by default in production', () => {
  process.env.NODE_ENV = 'production';
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {},
  });

  assert.equal(shouldLogWorkbookEventDiagnostics(), false);
});

test('workbook event diagnostics can be explicitly re-enabled in production', () => {
  process.env.NODE_ENV = 'production';
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __METACELLS_DEBUG_WS__: true,
    },
  });

  assert.equal(shouldLogWorkbookEventDiagnostics(), true);
});
