import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyWorkbookEventRuntimePatch,
  mergeWorkbookEventRenderCellIds,
  shouldTreatSocketStatusAsReconnect,
  shouldSkipWorkbookRuntimeEvent,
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

test('empty runtime update without patch or changed cells is skipped', () => {
  assert.equal(
    shouldSkipWorkbookRuntimeEvent('workbook.runtime.updated', {}, [], []),
    true,
  );
});

test('empty runtime update is skipped when revision is already known locally', () => {
  const app = {
    storage: {
      storage: {
        getDocumentRevision() {
          return '2026-04-22T18:49:20.054Z';
        },
      },
    },
  };

  assert.equal(
    shouldSkipWorkbookRuntimeEvent('workbook.runtime.updated', {}, [], [], {
      app,
      eventRevision: '2026-04-22T18:49:20.054Z',
    }),
    true,
  );
});

test('empty runtime update is not skipped when revision is newer than local state', () => {
  const app = {
    storage: {
      storage: {
        getDocumentRevision() {
          return '2026-04-22T18:49:10.000Z';
        },
      },
    },
  };

  assert.equal(
    shouldSkipWorkbookRuntimeEvent('workbook.runtime.updated', {}, [], [], {
      app,
      eventRevision: '2026-04-22T18:49:20.054Z',
    }),
    false,
  );
});

test('runtime update with visible targets is not skipped', () => {
  assert.equal(
    shouldSkipWorkbookRuntimeEvent(
      'workbook.runtime.updated',
      { 'sheet-1': { D4: { value: '1', displayValue: '1', state: 'resolved' } } },
      ['D4'],
      ['D4'],
    ),
    false,
  );
});

test('initial socket connect is not treated as reconnect', () => {
  assert.equal(
    shouldTreatSocketStatusAsReconnect(false, false, true),
    false,
  );
});

test('socket connect after a disconnect is treated as reconnect', () => {
  assert.equal(
    shouldTreatSocketStatusAsReconnect(true, false, true),
    true,
  );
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

test('runtime patch accepts attachment lifecycle transition for the same cell', () => {
  const currentSource =
    '__ATTACHMENT__:{"name":"IMG_9658.png","type":"image/png","content":"","statusText":"Converting file...","startedAt":"2026-04-22T15:49:44.529Z","sheetDocumentId":"doc-1","sheetId":"sheet-1","cellId":"F17","attachmentRequestId":"req-1","pending":true,"converting":true}';
  const patchSource =
    '__ATTACHMENT__:{"name":"IMG_9658.png","type":"image/png","content":"","statusText":"","error":"File conversion timed out or worker stopped before completion","startedAt":"2026-04-22T15:49:44.529Z","sheetDocumentId":"doc-1","sheetId":"sheet-1","cellId":"F17","attachmentRequestId":"","pending":false,"converting":false}';
  const appliedPatches = [];
  const app = {
    storage: {
      storage: {
        getCellSource() {
          return currentSource;
        },
      },
      getCellVersionInfo() {
        return { sourceVersion: 1 };
      },
      applyServerCellPatch(_sheetId, _cellId, patch) {
        appliedPatches.push(patch);
        return true;
      },
    },
  };

  const result = applyWorkbookEventRuntimePatch(
    app,
    'sheet-1',
    {
      F17: {
        source: patchSource,
        value: patchSource,
        displayValue: 'IMG_9658.png',
        state: 'resolved',
        sourceVersion: 1,
      },
    },
    { sequence: 4105, eventType: 'workbook.runtime.updated' },
  );

  assert.deepStrictEqual(result, {
    applied: true,
    requiresSnapshotFallback: false,
  });
  assert.equal(appliedPatches.length, 1);
  assert.equal(appliedPatches[0].source, patchSource);
});

test('runtime patch still rejects attachment source mismatch for a different lifecycle run', () => {
  const currentSource =
    '__ATTACHMENT__:{"name":"IMG_9658.png","type":"image/png","content":"","statusText":"Converting file...","startedAt":"2026-04-22T15:49:44.529Z","sheetDocumentId":"doc-1","sheetId":"sheet-1","cellId":"F17","attachmentRequestId":"req-1","pending":true,"converting":true}';
  const patchSource =
    '__ATTACHMENT__:{"name":"IMG_9658.png","type":"image/png","content":"","statusText":"","error":"File conversion timed out or worker stopped before completion","startedAt":"2026-04-22T16:00:00.000Z","sheetDocumentId":"doc-1","sheetId":"sheet-1","cellId":"F17","attachmentRequestId":"","pending":false,"converting":false}';
  const app = {
    storage: {
      storage: {
        getCellSource() {
          return currentSource;
        },
      },
      getCellVersionInfo() {
        return { sourceVersion: 1 };
      },
      applyServerCellPatch() {
        return true;
      },
    },
  };

  const result = applyWorkbookEventRuntimePatch(
    app,
    'sheet-1',
    {
      F17: {
        source: patchSource,
        value: patchSource,
        displayValue: 'IMG_9658.png',
        state: 'resolved',
        sourceVersion: 1,
      },
    },
    { sequence: 4105, eventType: 'workbook.runtime.updated' },
  );

  assert.deepStrictEqual(result, {
    applied: false,
    requiresSnapshotFallback: true,
  });
});
