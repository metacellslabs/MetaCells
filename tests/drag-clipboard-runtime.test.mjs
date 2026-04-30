import test from 'node:test';
import assert from 'node:assert/strict';

import {
  copySelectedRangeToClipboard,
  fillSelectedRangeDown,
  fillSelectedRangeRight,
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

test('fillSelectedRangeDown copies top row into selection and shifts formulas', () => {
  const rawByCell = {
    A1: '=B1',
    B1: 'static',
    A2: '',
    B2: '',
    A3: '',
    B3: '',
  };
  const historyKeys = [];
  const computeCalls = [];
  const app = {
    activeSheetId: 'sheet-1',
    activeCellId: 'A1',
    selectionRange: {
      startCol: 1,
      endCol: 2,
      startRow: 1,
      endRow: 3,
    },
    inputById: {
      A1: { id: 'A1' },
      B1: { id: 'B1' },
      A2: { id: 'A2' },
      B2: { id: 'B2' },
      A3: { id: 'A3' },
      B3: { id: 'B3' },
    },
    formatCellId(col, row) {
      return { '1:1': 'A1', '2:1': 'B1', '1:2': 'A2', '2:2': 'B2', '1:3': 'A3', '2:3': 'B3' }[
        `${col}:${row}`
      ];
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    setRawCellValue(cellId, value) {
      rawByCell[cellId] = value;
    },
    getCellInput(cellId) {
      return this.inputById[cellId] || null;
    },
    shiftFormulaReferences(raw, dRow, dCol) {
      return `${raw}|${dRow},${dCol}`;
    },
    captureHistorySnapshot(key) {
      historyKeys.push(key);
    },
    syncActiveEditorValue() {},
    renderCurrentSheetFromStorage() {},
    aiService: {
      notifyActiveCellChanged() {},
    },
    computeAll(options) {
      computeCalls.push(options);
    },
  };

  assert.equal(fillSelectedRangeDown(app), true);
  assert.deepEqual(historyKeys, ['fill-down:sheet-1']);
  assert.equal(rawByCell.A2, '=B1|1,0');
  assert.equal(rawByCell.A3, '=B1|2,0');
  assert.equal(rawByCell.B2, 'static');
  assert.equal(rawByCell.B3, 'static');
  assert.deepEqual(
    computeCalls[0].targetCellIds.slice().sort(),
    ['A2', 'A3', 'B2', 'B3'],
  );
});

test('fillSelectedRangeRight copies left column into selection and shifts formulas', () => {
  const rawByCell = {
    A1: '=A2',
    B1: '',
    C1: '',
    A2: 'plain',
    B2: '',
    C2: '',
  };
  const computeCalls = [];
  const app = {
    activeSheetId: 'sheet-1',
    activeCellId: 'A1',
    selectionRange: {
      startCol: 1,
      endCol: 3,
      startRow: 1,
      endRow: 2,
    },
    inputById: {
      A1: { id: 'A1' },
      B1: { id: 'B1' },
      C1: { id: 'C1' },
      A2: { id: 'A2' },
      B2: { id: 'B2' },
      C2: { id: 'C2' },
    },
    formatCellId(col, row) {
      return { '1:1': 'A1', '2:1': 'B1', '3:1': 'C1', '1:2': 'A2', '2:2': 'B2', '3:2': 'C2' }[
        `${col}:${row}`
      ];
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    setRawCellValue(cellId, value) {
      rawByCell[cellId] = value;
    },
    getCellInput(cellId) {
      return this.inputById[cellId] || null;
    },
    shiftFormulaReferences(raw, dRow, dCol) {
      return `${raw}|${dRow},${dCol}`;
    },
    captureHistorySnapshot() {},
    syncActiveEditorValue() {},
    renderCurrentSheetFromStorage() {},
    aiService: {
      notifyActiveCellChanged() {},
    },
    computeAll(options) {
      computeCalls.push(options);
    },
  };

  assert.equal(fillSelectedRangeRight(app), true);
  assert.equal(rawByCell.B1, '=A2|0,1');
  assert.equal(rawByCell.C1, '=A2|0,2');
  assert.equal(rawByCell.B2, 'plain');
  assert.equal(rawByCell.C2, 'plain');
  assert.deepEqual(
    computeCalls[0].targetCellIds.slice().sort(),
    ['B1', 'B2', 'C1', 'C2'],
  );
});
