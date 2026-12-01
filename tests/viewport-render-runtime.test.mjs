import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildViewportRowPlaceholder,
  getNavigationCellPreviewValue,
  getNavigationInputRenderTargets,
  getNavigationRowsToUnmount,
  getViewportColumnRange,
  getViewportInputRenderTargets,
  getViewportRowRange,
  shouldRenderViewportInput,
  syncNavigationActiveVisualState,
} from '../imports/ui/metacell/runtime/viewport-render-runtime.js';

function createRow(rowIndex, top, height = 24) {
  return {
    rowIndex,
    offsetTop: top,
    offsetHeight: height,
    cells: [],
    dataset: {},
  };
}

function createViewportApp() {
  const header = createRow(0, 0);
  header.cells = Array.from({ length: 9 }, (_, index) => ({
    cellIndex: index,
    offsetLeft: index * 100,
    offsetWidth: index === 0 ? 40 : 100,
  }));
  const rows = [header];
  for (let rowIndex = 1; rowIndex <= 20; rowIndex += 1) {
    rows.push(createRow(rowIndex, 24 + (rowIndex - 1) * 24));
  }
  return {
    tableWrap: {
      scrollTop: 96,
      clientHeight: 72,
      scrollLeft: 210,
      clientWidth: 220,
    },
    table: { rows },
    viewportRenderingEnabled: true,
    viewportRenderThreshold: 0,
    viewportOverscanRows: 1,
    viewportOverscanColumns: 1,
    parseCellId(cellId) {
      const match = /^([A-Z]+)(\d+)$/.exec(String(cellId || ''));
      if (!match) return null;
      let col = 0;
      for (const char of match[1]) {
        col = col * 26 + char.charCodeAt(0) - 64;
      }
      return { col, row: Number(match[2]) };
    },
  };
}

function createInput(id, rowIndex, columnIndex) {
  const row = { rowIndex };
  const cell = { cellIndex: columnIndex, parentElement: row };
  return { id, parentElement: cell };
}

test('viewport ranges include only the visible rows and columns plus overscan', () => {
  const app = createViewportApp();
  assert.deepEqual(getViewportRowRange(app), { startRow: 2, endRow: 8 });
  assert.deepEqual(getViewportColumnRange(app), { startCol: 1, endCol: 5 });
});

test('viewport render targets are windowed on both axes', () => {
  const app = createViewportApp();
  const inputs = [
    createInput('A1', 1, 1),
    createInput('B4', 4, 2),
    createInput('E8', 8, 5),
    createInput('F8', 8, 6),
    createInput('B9', 9, 2),
  ];

  assert.deepEqual(
    getViewportInputRenderTargets(app, inputs).map((input) => input.id),
    ['B4', 'E8'],
  );
});

test('viewport render targets stay empty when all mounted inputs are offscreen', () => {
  const app = createViewportApp();
  const inputs = [createInput('A1', 1, 1), createInput('H20', 20, 8)];

  assert.deepEqual(getViewportInputRenderTargets(app, inputs), []);
});

test('viewport windowing does not switch off after mounted input count shrinks', () => {
  const app = createViewportApp();
  app.viewportRenderThreshold = 1000;
  const inputs = [createInput('B4', 4, 2), createInput('H20', 20, 8)];

  assert.deepEqual(
    getViewportInputRenderTargets(app, inputs).map((input) => input.id),
    ['B4'],
  );
});

test('detached rows use one colspan placeholder instead of one cell per column', () => {
  const originalDocument = globalThis.document;
  globalThis.document = {
    createElement(tagName) {
      return {
        tagName,
        children: [],
        className: '',
        classList: { add() {} },
        dataset: {},
        style: {},
        appendChild(child) {
          this.children.push(child);
        },
        setAttribute() {},
      };
    },
  };

  try {
    const sourceRow = createRow(4, 96);
    sourceRow.cells = Array.from({ length: 27 }, () => ({}));
    const placeholder = buildViewportRowPlaceholder(
      { grid: { defaultRowHeight: 24 } },
      4,
      sourceRow,
    );

    assert.equal(placeholder.children.length, 1);
    assert.equal(placeholder.children[0].colSpan, 27);
    assert.equal(placeholder.dataset.rowPlaceholder, 'true');
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('viewport scrolling renders only newly materialized or restored cells', () => {
  const stableInput = createInput('B4', 4, 2);
  stableInput.parentElement.dataset = { renderSignature: 'stable' };
  const restoredInput = createInput('C4', 4, 3);
  restoredInput.parentElement.dataset = {
    renderSignature: 'old',
    viewportPruned: 'true',
  };
  const newInput = createInput('D4', 4, 4);
  newInput.parentElement.dataset = {};

  assert.equal(shouldRenderViewportInput(stableInput), false);
  assert.equal(shouldRenderViewportInput(restoredInput), true);
  assert.equal(shouldRenderViewportInput(newInput), true);
});

test('vertical navigation restores the visible horizontal slice of the target row', () => {
  const app = createViewportApp();
  const row = createRow(9, 216);
  row.cells = Array.from({ length: 9 }, (_, columnIndex) => {
    const input = createInput(`${String.fromCharCode(64 + columnIndex)}9`, 9, columnIndex);
    input.parentElement.parentElement = row;
    return {
      cellIndex: columnIndex,
      children: [
        {
          ...input,
          classList: {
            contains(className) {
              return className === 'cell-anchor-input';
            },
          },
        },
      ],
    };
  });
  const activeInput = row.cells[2].children[0];

  assert.deepEqual(
    getNavigationInputRenderTargets(app, activeInput, 'ArrowDown').map(
      input => input.id,
    ),
    ['B9', 'C9', 'D9'],
  );
  assert.deepEqual(
    getNavigationInputRenderTargets(app, activeInput, 'ArrowRight').map(
      input => input.id,
    ),
    ['B9'],
  );
});

test('navigation preview reads literals and computed formula values without full rendering', () => {
  const values = {
    A9: 'literal',
    B9: '=A9',
  };
  const app = {
    activeSheetId: 'sheet-1',
    displayMode: 'values',
    storage: {
      getCellValue(_sheetId, cellId) {
        return values[cellId] || '';
      },
      getCellDisplayValue(_sheetId, cellId) {
        return cellId === 'B9' ? 'computed display' : '';
      },
      getCellComputedValue() {
        return 'computed fallback';
      },
    },
  };

  assert.equal(
    getNavigationCellPreviewValue(app, createInput('A9', 9, 1)),
    'literal',
  );
  assert.equal(
    getNavigationCellPreviewValue(app, createInput('B9', 9, 2)),
    'computed display',
  );
  app.displayMode = 'formulas';
  assert.equal(
    getNavigationCellPreviewValue(app, createInput('B9', 9, 2)),
    '=A9',
  );
});

test('navigation trimming keeps the nearest bounded row window', () => {
  const mountedRows = {};
  for (let rowIndex = 1; rowIndex <= 35; rowIndex += 1) {
    mountedRows[rowIndex] = true;
  }

  assert.deepEqual(
    getNavigationRowsToUnmount(mountedRows, 35, 34),
    [1],
  );
  assert.deepEqual(
    getNavigationRowsToUnmount(mountedRows, 1, 34),
    [35],
  );
});

test('navigation synchronously moves the active cell and selection overlay', () => {
  const createClassList = (initial = []) => {
    const classes = new Set(initial);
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
  };
  const previousCell = { classList: createClassList(['active-cell']) };
  const nextCell = {
    classList: createClassList(),
    getBoundingClientRect() {
      return { left: 140, top: 250, width: 100, height: 24 };
    },
  };
  const activeOverlay = { dataset: {}, style: {} };
  const fillHandle = { style: {} };
  const previousInput = { id: 'B8', parentElement: previousCell };
  const nextInput = { id: 'B9', parentElement: nextCell };
  const app = {
    activeInput: previousInput,
    table: {
      getBoundingClientRect() {
        return { left: 40, top: 58 };
      },
    },
    tableWrap: {
      querySelector(selector) {
        if (selector === '.selection-overlay-active') return activeOverlay;
        if (selector === '.selection-overlay-fill-handle') return fillHandle;
        return null;
      },
    },
    setSelectionActiveCellId(cellId) {
      this.activeCellId = cellId;
    },
  };

  assert.equal(syncNavigationActiveVisualState(app, nextInput), nextInput);
  assert.equal(app.activeInput, nextInput);
  assert.equal(app.activeCellId, 'B9');
  assert.equal(previousCell.classList.contains('active-cell'), false);
  assert.equal(nextCell.classList.contains('active-cell'), true);
  assert.equal(activeOverlay.dataset.activeCellId, 'B9');
  assert.deepEqual(activeOverlay.style, {
    left: '98.5px',
    top: '191.5px',
    width: '101px',
    height: '25px',
  });
  assert.deepEqual(fillHandle.style, {
    left: '192.5px',
    top: '209.5px',
  });
});
