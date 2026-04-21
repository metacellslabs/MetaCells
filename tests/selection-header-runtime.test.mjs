import test from 'node:test';
import assert from 'node:assert/strict';

import { bindHeaderSelectionEvents } from '../imports/ui/metacell/runtime/selection-header-runtime.js';
import { getSelectionRangeState } from '../imports/ui/metacell/runtime/selection-range-facade.js';

function createClassList() {
  const values = new Set();
  return {
    add(name) {
      values.add(String(name || ''));
    },
    remove(name) {
      values.delete(String(name || ''));
    },
    contains(name) {
      return values.has(String(name || ''));
    },
  };
}

function createCell(rowIndex, cellIndex, rect) {
  return {
    rowIndex,
    cellIndex,
    dataset: {},
    style: {},
    children: [],
    classList: createClassList(),
    addEventListener() {},
    closest(selector) {
      return selector === 'td' ? this : null;
    },
    getBoundingClientRect() {
      return rect;
    },
  };
}

function createInput(id) {
  return {
    id,
    parentElement: {
      children: [],
    },
    focus() {},
  };
}

function createApp() {
  const corner = createCell(0, 0, { left: 0, right: 28, top: 0, bottom: 24 });
  const colA = createCell(0, 1, { left: 28, right: 108, top: 0, bottom: 24 });
  const row1 = createCell(1, 0, { left: 0, right: 28, top: 24, bottom: 48 });
  const a1 = createCell(1, 1, { left: 28, right: 108, top: 24, bottom: 48 });
  const row2 = createCell(2, 0, { left: 0, right: 28, top: 48, bottom: 72 });
  const a2 = createCell(2, 1, { left: 28, right: 108, top: 48, bottom: 72 });

  const rows = [
    { rowIndex: 0, cells: [corner, colA] },
    { rowIndex: 1, cells: [row1, a1] },
    { rowIndex: 2, cells: [row2, a2] },
  ];
  rows.forEach((row) => {
    row.cells.forEach((cell) => {
      cell.parentElement = row;
    });
  });

  const inputA1 = createInput('A1');
  inputA1.parentElement.children = [inputA1];

  const tableListeners = {};
  const table = {
    rows,
    dataset: {},
    addEventListener(type, handler) {
      if (!tableListeners[type]) tableListeners[type] = [];
      tableListeners[type].push(handler);
    },
    get listeners() {
      return tableListeners;
    },
  };

  return {
    table,
    grid: null,
    inputById: { A1: inputA1 },
    setSelectionAnchor(cellId) {
      this.selectionAnchorId = String(cellId || '').toUpperCase();
    },
    setActiveInput(input) {
      this.activeInput = input;
    },
    highlightSelectionRange() {},
    formatCellId(colIndex, rowIndex) {
      if (colIndex === 1 && rowIndex === 1) return 'A1';
      if (colIndex === 1 && rowIndex === 2) return 'A2';
      return '';
    },
  };
}

function createEvent(target, clientX, clientY) {
  return {
    button: 0,
    target:
      target ||
      {
        closest() {
          return null;
        },
      },
    clientX,
    clientY,
    preventDefault() {},
  };
}

test('column header click is ignored when pointer is below header bounds', () => {
  const app = createApp();
  bindHeaderSelectionEvents(app);

  const colHeader = app.table.rows[0].cells[1];
  app.table.listeners.click[0](createEvent(colHeader, 36, 40));

  assert.equal(app.selectionAnchorId, undefined);
  assert.equal(getSelectionRangeState(app), null);
});

test('column header click selects column when pointer is inside header bounds', () => {
  const app = createApp();
  bindHeaderSelectionEvents(app);

  const colHeader = app.table.rows[0].cells[1];
  app.table.listeners.click[0](createEvent(colHeader, 36, 12));

  assert.equal(app.selectionAnchorId, 'A1');
  assert.deepEqual(getSelectionRangeState(app), {
    startCol: 1,
    endCol: 1,
    startRow: 1,
    endRow: 2,
  });
});

test('row header click is ignored when pointer is outside row header bounds', () => {
  const app = createApp();
  bindHeaderSelectionEvents(app);

  const rowHeader = app.table.rows[1].cells[0];
  app.table.listeners.click[0](createEvent(rowHeader, 60, 32));

  assert.equal(app.selectionAnchorId, undefined);
  assert.equal(getSelectionRangeState(app), null);
});

test('column header click uses grid surface hit-test when cell rect is stale', () => {
  const app = createApp();
  const colHeader = app.table.rows[0].cells[1];
  app.grid = {
    resolveCellCoordsFromClientPoint() {
      return {
        rowIndex: 0,
        colIndex: 1,
        cell: colHeader,
        region: 'column-header',
      };
    },
  };
  bindHeaderSelectionEvents(app);

  app.table.listeners.click[0](createEvent(colHeader, 160, 12));

  assert.equal(app.selectionAnchorId, 'A1');
  assert.deepEqual(getSelectionRangeState(app), {
    startCol: 1,
    endCol: 1,
    startRow: 1,
    endRow: 2,
  });
});

test('header selection delegation is bound only once per table', () => {
  const app = createApp();

  bindHeaderSelectionEvents(app);
  bindHeaderSelectionEvents(app);

  assert.equal(app.table.listeners.mousedown.length, 1);
  assert.equal(app.table.listeners.click.length, 1);
});
