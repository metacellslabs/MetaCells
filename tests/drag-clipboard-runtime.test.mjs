import test from 'node:test';
import assert from 'node:assert/strict';

import {
  copySelectedRangeToClipboard,
  pasteFromClipboard,
} from '../imports/ui/metacell/runtime/drag-clipboard-runtime.js';
import { finishFillDrag } from '../imports/ui/metacell/runtime/drag-selection-runtime.js';

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;

function restoreGlobals() {
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  }
  if (originalDocument === undefined) {
    delete globalThis.document;
  } else {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: originalDocument,
    });
  }
}

test.afterEach(() => {
  restoreGlobals();
});

test('copySelectedRangeToClipboard writes through the desktop clipboard bridge', async () => {
  const calls = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke(command, args) {
          calls.push({ command, args });
          return Promise.resolve();
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      activeElement: null,
    },
  });

  const app = {
    activeInput: { id: 'A1' },
    getSelectionActiveCellId() {
      return 'A1';
    },
    getRawCellValue(cellId) {
      return cellId === 'A1' ? 'copied-value' : '';
    },
  };

  copySelectedRangeToClipboard(app);
  await Promise.resolve();

  assert.deepEqual(calls, [
    {
      command: 'clipboard_write_text',
      args: { text: 'copied-value' },
    },
  ]);
  assert.deepEqual(app.internalClipboardState, {
    text: 'copied-value',
    sourceStartCellId: 'A1',
  });
});

test('pasteFromClipboard applies text from the desktop clipboard bridge', async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke(command) {
          assert.equal(command, 'clipboard_read_text');
          return Promise.resolve('pasted-value');
        },
      },
    },
  });

  const rawByCell = { A1: '' };
  const computeCalls = [];
  const app = {
    activeSheetId: 'sheet-1',
    activeInput: { id: 'A1' },
    getSelectionActiveCellId() {
      return 'A1';
    },
    parseCellId(cellId) {
      if (cellId === 'A1') return { col: 1, row: 1 };
      return null;
    },
    formatCellId(col, row) {
      if (col === 1 && row === 1) return 'A1';
      return '';
    },
    getCellInput(cellId) {
      return cellId === 'A1' ? this.activeInput : null;
    },
    captureHistorySnapshot() {},
    setRawCellValue(cellId, value) {
      rawByCell[cellId] = value;
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    syncActiveEditorValue() {},
    aiService: {
      notifyActiveCellChanged() {},
    },
    computeAll(options) {
      computeCalls.push(options);
    },
  };

  pasteFromClipboard(app);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(rawByCell.A1, 'pasted-value');
  assert.equal(computeCalls.length, 1);
});

test('finishFillDrag tracks changed cells for recompute without throwing', () => {
  const rawByCell = { A1: '=A1' };
  const computeCalls = [];
  const historyKeys = [];
  let activeCellChanged = false;
  const cellIds = {
    '1:1': 'A1',
    '2:1': 'B1',
    '1:2': 'A2',
    '2:2': 'B2',
  };

  const app = {
    activeSheetId: 'sheet-1',
    fillDrag: {
      sourceId: 'A1',
      sourceRaw: '=A1',
      targetId: 'B2',
    },
    parseCellId(cellId) {
      if (cellId === 'A1') return { col: 1, row: 1 };
      if (cellId === 'B1') return { col: 2, row: 1 };
      if (cellId === 'A2') return { col: 1, row: 2 };
      if (cellId === 'B2') return { col: 2, row: 2 };
      return null;
    },
    formatCellId(col, row) {
      return cellIds[`${col}:${row}`] || '';
    },
    captureHistorySnapshot(key) {
      historyKeys.push(key);
    },
    setRawCellValue(cellId, value) {
      rawByCell[cellId] = value;
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    shiftFormulaReferences(raw, dRow, dCol) {
      return `${raw}|${dRow},${dCol}`;
    },
    aiService: {
      notifyActiveCellChanged() {
        activeCellChanged = true;
      },
    },
    computeAll(options) {
      computeCalls.push(options);
    },
  };

  finishFillDrag(app);

  assert.deepEqual(historyKeys, ['fill:sheet-1']);
  assert.equal(app.fillDrag, null);
  assert.equal(activeCellChanged, true);
  assert.deepEqual(rawByCell, {
    A1: '=A1',
    B1: '=A1|0,1',
    A2: '=A1|1,0',
    B2: '=A1|1,1',
  });
  assert.equal(computeCalls.length, 1);
  assert.deepEqual(
    computeCalls[0].targetCellIds.slice().sort(),
    ['A2', 'B1', 'B2'],
  );
});
