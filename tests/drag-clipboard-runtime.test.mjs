import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyPastedText,
  clearCopiedRangeHighlight,
  copySelectedRangeToClipboard,
  fillSelectedRangeDown,
  fillSelectedRangeRight,
  pasteFromClipboard,
} from '../imports/ui/metacell/runtime/drag-clipboard-runtime.js';
import {
  finishFillDrag,
  highlightFillRange,
} from '../imports/ui/metacell/runtime/drag-selection-runtime.js';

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

function createClassList() {
  const classes = new Set();
  return {
    add(className) {
      classes.add(className);
    },
    remove(className) {
      classes.delete(className);
    },
    contains(className) {
      return classes.has(className);
    },
  };
}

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
    sourceCellIds: ['A1'],
  });
});

test('copySelectedRangeToClipboard highlights source cells until cleared', async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke() {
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
  const classList = createClassList();
  const input = {
    id: 'A1',
    parentElement: {
      classList,
    },
  };
  const app = {
    activeInput: input,
    inputById: { A1: input },
    getSelectionActiveCellId() {
      return 'A1';
    },
    getRawCellValue(cellId) {
      return cellId === 'A1' ? 'copied-value' : '';
    },
  };

  copySelectedRangeToClipboard(app);
  await Promise.resolve();

  assert.equal(classList.contains('copied-range'), true);
  assert.deepEqual(app.copiedRangeCellIds, ['A1']);
  assert.equal(clearCopiedRangeHighlight(app), true);
  assert.equal(classList.contains('copied-range'), false);
  assert.deepEqual(app.copiedRangeCellIds, []);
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
  let renderCalls = 0;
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
    renderCurrentSheetFromStorage() {
      renderCalls += 1;
    },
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
  assert.equal(renderCalls, 1);
  assert.equal(computeCalls.length, 1);
});

test('applyPastedText clears copied source highlight after paste', () => {
  const sourceClassList = createClassList();
  const rawByCell = { A1: 'source', B2: '' };
  const computeCalls = [];
  let renderCalls = 0;
  const app = {
    activeSheetId: 'sheet-1',
    activeCellId: 'B2',
    activeInput: { id: 'B2' },
    copiedRangeCellIds: ['A1'],
    inputById: {
      A1: {
        id: 'A1',
        parentElement: {
          classList: sourceClassList,
        },
      },
      B2: { id: 'B2' },
    },
    internalClipboardState: {
      text: 'source',
      sourceStartCellId: 'A1',
      sourceCellIds: ['A1'],
    },
    getSelectionActiveCellId() {
      return 'B2';
    },
    parseCellId(cellId) {
      if (cellId === 'A1') return { col: 1, row: 1 };
      if (cellId === 'B2') return { col: 2, row: 2 };
      return null;
    },
    formatCellId(col, row) {
      if (col === 2 && row === 2) return 'B2';
      if (col === 1 && row === 1) return 'A1';
      return '';
    },
    getCellInput(cellId) {
      return this.inputById[cellId] || null;
    },
    captureHistorySnapshot() {},
    setRawCellValue(cellId, value) {
      rawByCell[cellId] = value;
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    syncActiveEditorValue() {},
    renderCurrentSheetFromStorage() {
      renderCalls += 1;
    },
    shiftFormulaReferences(raw) {
      return raw;
    },
    aiService: {
      notifyActiveCellChanged() {},
    },
    computeAll(options) {
      computeCalls.push(options);
    },
  };
  sourceClassList.add('copied-range');

  applyPastedText(app, 'source');

  assert.equal(rawByCell.B2, 'source');
  assert.equal(renderCalls, 1);
  assert.equal(sourceClassList.contains('copied-range'), false);
  assert.deepEqual(app.copiedRangeCellIds, []);
  assert.equal(computeCalls.length, 1);
});

test('applyPastedText shifts AI prompt mentions when pasting into a range', () => {
  const rawByCell = {
    B2: 'topic',
    C2: 'Write a summary of @B2',
    C3: '',
    C4: '',
    C5: '',
    C6: '',
  };
  const computeCalls = [];
  const app = {
    activeSheetId: 'sheet-1',
    activeCellId: 'C3',
    activeInput: { id: 'C3' },
    selectionRange: {
      startCol: 3,
      endCol: 3,
      startRow: 3,
      endRow: 6,
    },
    inputById: {
      C2: { id: 'C2' },
      C3: { id: 'C3' },
      C4: { id: 'C4' },
      C5: { id: 'C5' },
      C6: { id: 'C6' },
    },
    internalClipboardState: {
      text: 'Write a summary of @B2',
      sourceStartCellId: 'C2',
      sourceCellIds: ['C2'],
    },
    parseCellId(cellId) {
      const match = /^([A-Z]+)([0-9]+)$/.exec(String(cellId || ''));
      if (!match) return null;
      const col = match[1].split('').reduce((total, char) => {
        return total * 26 + char.charCodeAt(0) - 64;
      }, 0);
      return { col, row: Number(match[2]) };
    },
    formatCellId(col, row) {
      if (col !== 3 || row < 2 || row > 6) return '';
      return `C${row}`;
    },
    getCellInput(cellId) {
      return this.inputById[cellId] || null;
    },
    captureHistorySnapshot() {},
    setRawCellValue(cellId, value) {
      rawByCell[cellId] = value;
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    syncActiveEditorValue() {},
    renderCurrentSheetFromStorage() {},
    shiftFormulaReferences(raw, dRow) {
      return String(raw || '').replace(/@B([0-9]+)/g, (_, row) => {
        return `@B${Number(row) + dRow}`;
      });
    },
    aiService: {
      notifyActiveCellChanged() {},
    },
    computeAll(options) {
      computeCalls.push(options);
    },
  };

  applyPastedText(app, 'Write a summary of @B2');

  assert.equal(rawByCell.C3, 'Write a summary of @B3');
  assert.equal(rawByCell.C4, 'Write a summary of @B4');
  assert.equal(rawByCell.C5, 'Write a summary of @B5');
  assert.equal(rawByCell.C6, 'Write a summary of @B6');
  assert.deepEqual(
    computeCalls[0].targetCellIds.slice().sort(),
    ['C3', 'C4', 'C5', 'C6'],
  );
});

test('applyPastedText shifts each copied range cell from its own source', () => {
  const rawByCell = {
    C2: 'Write @B2',
    C3: 'Write @B3',
    C5: '',
    C6: '',
  };
  const app = {
    activeSheetId: 'sheet-1',
    activeCellId: 'C5',
    activeInput: { id: 'C5' },
    inputById: {
      C5: { id: 'C5' },
      C6: { id: 'C6' },
    },
    internalClipboardState: {
      text: 'Write @B2\nWrite @B3',
      sourceStartCellId: 'C2',
      sourceCellIds: ['C2', 'C3'],
    },
    parseCellId(cellId) {
      const match = /^([A-Z]+)([0-9]+)$/.exec(String(cellId || ''));
      if (!match) return null;
      return {
        col: match[1].charCodeAt(0) - 64,
        row: Number(match[2]),
      };
    },
    formatCellId(col, row) {
      if (col !== 3) return '';
      return `C${row}`;
    },
    getSelectionActiveCellId() {
      return 'C5';
    },
    getCellInput(cellId) {
      return this.inputById[cellId] || null;
    },
    captureHistorySnapshot() {},
    setRawCellValue(cellId, value) {
      rawByCell[cellId] = value;
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    syncActiveEditorValue() {},
    renderCurrentSheetFromStorage() {},
    shiftFormulaReferences(raw, dRow) {
      return String(raw || '').replace(/@B([0-9]+)/g, (_, row) => {
        return `@B${Number(row) + dRow}`;
      });
    },
    aiService: {
      notifyActiveCellChanged() {},
    },
    computeAll() {},
  };

  applyPastedText(app, 'Write @B2\nWrite @B3');

  assert.equal(rawByCell.C5, 'Write @B5');
  assert.equal(rawByCell.C6, 'Write @B6');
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

test('finishFillDrag repeats selected source range and shifts mention references', () => {
  const rawByCell = {
    B4: '@@brief @A4',
    C4: '=B4',
    D4: 'Write using @B4 and @@C4',
    E4: 'plain',
    F4: 'Draft for @A4 @B4 @D4 @E4',
    B5: '',
    C5: '',
    D5: '',
    E5: '',
    F5: '',
  };
  const metaByCell = {
    B4: { ai: { resultMode: 'value' } },
    C4: null,
    D4: { ai: { resultMode: 'value', providerId: 'openai', modelId: 'gpt-test' } },
    E4: null,
    F4: { ai: { resultMode: 'value' } },
    B5: null,
    C5: { ai: { resultMode: 'table' } },
    D5: null,
    E5: null,
    F5: null,
  };
  const computeCalls = [];
  const historyKeys = [];

  function columnToNumber(column) {
    return column.split('').reduce((total, char) => {
      return total * 26 + char.charCodeAt(0) - 64;
    }, 0);
  }

  function numberToColumn(number) {
    let remaining = number;
    let column = '';
    while (remaining > 0) {
      const index = (remaining - 1) % 26;
      column = String.fromCharCode(65 + index) + column;
      remaining = Math.floor((remaining - 1) / 26);
    }
    return column;
  }

  const app = {
    activeSheetId: 'sheet-1',
    fillDrag: {
      sourceId: 'F4',
      sourceRaw: rawByCell.F4,
      sourceRange: {
        startCol: 2,
        endCol: 6,
        startRow: 4,
        endRow: 4,
      },
      targetId: 'F5',
    },
    parseCellId(cellId) {
      const match = /^([A-Z]+)([0-9]+)$/.exec(String(cellId || ''));
      if (!match) return null;
      return { col: columnToNumber(match[1]), row: Number(match[2]) };
    },
    formatCellId(col, row) {
      return `${numberToColumn(col)}${row}`;
    },
    captureHistorySnapshot(key) {
      historyKeys.push(key);
    },
    setRawCellValue(cellId, value, meta) {
      rawByCell[cellId] = value;
      metaByCell[cellId] = meta || null;
    },
    getRawCellValue(cellId) {
      return rawByCell[cellId] || '';
    },
    getCellMeta(cellId) {
      return metaByCell[cellId] || null;
    },
    shiftFormulaReferences(raw, dRow, dCol) {
      return String(raw || '').replace(/(@@?)?([A-Z]+)([0-9]+)/g, (_match, marker, column, row) => {
        return `${marker || ''}${numberToColumn(columnToNumber(column) + dCol)}${Number(row) + dRow}`;
      });
    },
    aiService: {
      notifyActiveCellChanged() {},
    },
    computeAll(options) {
      computeCalls.push(options);
    },
  };

  finishFillDrag(app);

  assert.deepEqual(historyKeys, ['fill:sheet-1']);
  assert.equal(rawByCell.B5, '@@brief @A5');
  assert.equal(rawByCell.C5, '=B5');
  assert.equal(rawByCell.D5, 'Write using @B5 and @@C5');
  assert.equal(rawByCell.E5, 'plain');
  assert.equal(rawByCell.F5, 'Draft for @A5 @B5 @D5 @E5');
  assert.deepEqual(metaByCell.B5, {
    ai: {
      resultMode: 'value',
      search: '',
      sort: null,
      filters: null,
      providerId: '',
      modelId: '',
    },
  });
  assert.deepEqual(metaByCell.C5, { ai: null });
  assert.deepEqual(metaByCell.D5, {
    ai: {
      resultMode: 'value',
      search: '',
      sort: null,
      filters: null,
      providerId: 'openai',
      modelId: 'gpt-test',
    },
  });
  assert.deepEqual(metaByCell.E5, { ai: null });
  assert.deepEqual(
    computeCalls[0].targetCellIds.slice().sort(),
    ['B5', 'C5', 'D5', 'E5', 'F5'],
  );
});

test('highlightFillRange marks the dragged destination range for selected sources', () => {
  const classByCell = {};
  const inputs = [];

  function addInput(cellId) {
    const classList = createClassList();
    classByCell[cellId] = classList;
    inputs.push({
      id: cellId,
      parentElement: { classList },
    });
  }

  ['B4', 'C4', 'D4', 'E4', 'F4', 'B5', 'C5', 'D5', 'E5', 'F5'].forEach(addInput);

  const app = {
    activeSheetId: 'sheet-1',
    fillDrag: {
      sourceId: 'F4',
      sourceRange: {
        startCol: 2,
        endCol: 6,
        startRow: 4,
        endRow: 4,
      },
      targetId: 'F5',
    },
    inputs,
    parseCellId(cellId) {
      const match = /^([A-Z]+)([0-9]+)$/.exec(String(cellId || ''));
      if (!match) return null;
      return {
        col: match[1].charCodeAt(0) - 64,
        row: Number(match[2]),
      };
    },
    getRawCellValue(cellId) {
      return cellId === 'C5' ? 'existing' : '';
    },
    storage: {
      getCellDisplayValue() {
        return '';
      },
      getGeneratedCellSource() {
        return '';
      },
    },
  };

  highlightFillRange(app, 'F4', 'F5');

  assert.equal(classByCell.B4.contains('fill-range'), false);
  assert.equal(classByCell.F4.contains('fill-range'), false);
  assert.equal(classByCell.B5.contains('fill-range'), true);
  assert.equal(classByCell.C5.contains('fill-range'), true);
  assert.equal(classByCell.C5.contains('fill-range-overwrite'), true);
  assert.equal(classByCell.F5.contains('fill-range'), true);
});

test('fillSelectedRangeDown copies top row into selection and shifts formulas', () => {
  const rawByCell = {
    A1: '=B1',
    B1: 'static',
    C1: 'Prompt @A1',
    A2: '',
    B2: '',
    C2: '',
    A3: '',
    B3: '',
    C3: '',
  };
  const historyKeys = [];
  const computeCalls = [];
  const app = {
    activeSheetId: 'sheet-1',
    activeCellId: 'A1',
    selectionRange: {
      startCol: 1,
      endCol: 3,
      startRow: 1,
      endRow: 3,
    },
    inputById: {
      A1: { id: 'A1' },
      B1: { id: 'B1' },
      C1: { id: 'C1' },
      A2: { id: 'A2' },
      B2: { id: 'B2' },
      C2: { id: 'C2' },
      A3: { id: 'A3' },
      B3: { id: 'B3' },
      C3: { id: 'C3' },
    },
    formatCellId(col, row) {
      return { '1:1': 'A1', '2:1': 'B1', '3:1': 'C1', '1:2': 'A2', '2:2': 'B2', '3:2': 'C2', '1:3': 'A3', '2:3': 'B3', '3:3': 'C3' }[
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
  assert.equal(rawByCell.C2, 'Prompt @A1|1,0');
  assert.equal(rawByCell.C3, 'Prompt @A1|2,0');
  assert.deepEqual(
    computeCalls[0].targetCellIds.slice().sort(),
    ['A2', 'A3', 'B2', 'B3', 'C2', 'C3'],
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
