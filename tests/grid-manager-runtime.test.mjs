import test from 'node:test';
import assert from 'node:assert/strict';

import { GridManager } from '../imports/ui/metacell/runtime/grid-manager.js';
import {
  ensureGridCapacityForCellIds,
  getStorageGridBounds,
} from '../imports/ui/metacell/runtime/grid-capacity-runtime.js';

function createCell(width, height) {
  return {
    offsetWidth: width,
    offsetHeight: height,
    getBoundingClientRect() {
      return {
        left: 0,
        right: width,
        top: 0,
        bottom: height,
        width,
        height,
      };
    },
  };
}

function createRow(rowIndex, cellSizes, height) {
  const row = {
    rowIndex,
    offsetHeight: height,
    cells: cellSizes.map(([width, cellHeight], cellIndex) => {
      const cell = createCell(width, cellHeight);
      cell.cellIndex = cellIndex;
      return cell;
    }),
  };
  row.cells.forEach((cell) => {
    cell.parentElement = row;
  });
  return row;
}

function createGridLike({ columnWidths, rowHeights, wrapScrollLeft = 0, wrapScrollTop = 0 }) {
  const rows = [
    createRow(0, columnWidths.map((width) => [width, rowHeights[0]]), rowHeights[0]),
    createRow(1, columnWidths.map((width) => [width, rowHeights[1]]), rowHeights[1]),
    createRow(2, columnWidths.map((width) => [width, rowHeights[2]]), rowHeights[2]),
  ];
  const wrap = {
    clientLeft: 1,
    clientTop: 1,
    clientWidth: 220,
    clientHeight: 120,
    scrollLeft: wrapScrollLeft,
    scrollTop: wrapScrollTop,
    getBoundingClientRect() {
      return { left: 100, top: 50 };
    },
  };
  const table = {
    rows,
    parentElement: wrap,
  };
  const grid = Object.create(GridManager.prototype);
  grid.table = table;
  grid.pointerMetrics = null;
  grid.pointerMetricsDirty = true;
  return { grid, wrap, table };
}

test('grid surface coordinates stay stable relative to the table viewport', () => {
  const { grid } = createGridLike({
    columnWidths: [28, 80, 90],
    rowHeights: [24, 24, 24],
    wrapScrollLeft: 80,
    wrapScrollTop: 24,
  });

  const columnHeader = grid.resolveCellCoordsFromClientPoint(151, 61);
  const rowHeader = grid.resolveCellCoordsFromClientPoint(111, 91);
  const bodyCell = grid.resolveCellCoordsFromClientPoint(151, 91, {
    bodyOnly: true,
  });

  assert.deepEqual(
    {
      rowIndex: columnHeader && columnHeader.rowIndex,
      colIndex: columnHeader && columnHeader.colIndex,
      region: columnHeader && columnHeader.region,
    },
    { rowIndex: 0, colIndex: 2, region: 'column-header' },
  );
  assert.deepEqual(
    {
      rowIndex: rowHeader && rowHeader.rowIndex,
      colIndex: rowHeader && rowHeader.colIndex,
      region: rowHeader && rowHeader.region,
    },
    { rowIndex: 2, colIndex: 0, region: 'row-header' },
  );
  assert.deepEqual(
    {
      rowIndex: bodyCell && bodyCell.rowIndex,
      colIndex: bodyCell && bodyCell.colIndex,
      region: bodyCell && bodyCell.region,
    },
    { rowIndex: 2, colIndex: 2, region: 'body' },
  );
});

test('grid surface coordinates are recomputed after column size changes', () => {
  const { grid } = createGridLike({
    columnWidths: [28, 80, 90],
    rowHeights: [24, 24, 24],
    wrapScrollLeft: 80,
    wrapScrollTop: 24,
  });

  const beforeResize = grid.resolveCellCoordsFromClientPoint(151, 91, {
    bodyOnly: true,
  });
  grid.table.rows[0].cells[1].offsetWidth = 140;
  grid.table.rows[1].cells[1].offsetWidth = 140;
  grid.table.rows[2].cells[1].offsetWidth = 140;
  grid.invalidatePointerMetrics();
  const afterResize = grid.resolveCellCoordsFromClientPoint(151, 91, {
    bodyOnly: true,
  });

  assert.equal(beforeResize && beforeResize.colIndex, 2);
  assert.equal(afterResize && afterResize.colIndex, 1);
});

test('grid capacity can expand during bootstrap before editor bindings are installed', () => {
  const app = {
    gridRows: 1,
    gridCols: 1,
    activeCellId: 'A1',
    inputs: [],
    table: { rows: [] },
    grid: {
      rows: 1,
      cols: 1,
      appendColumns() {},
      appendRows() {},
      fitRowHeaderColumnWidth() {},
      stabilizeHeaderMetrics() {},
    },
    formulaEngine: {
      columnLabelToIndex(label) {
        return label === 'B' ? 2 : 1;
      },
    },
    setupColumnSort() {},
    setupGridResizing() {},
    applyActiveSheetLayout() {},
    updateSortIcons() {},
    getFirstAvailableInput() {
      return null;
    },
    setActiveInput() {},
    renderCurrentSheetFromStorage() {},
  };

  assert.doesNotThrow(() => ensureGridCapacityForCellIds(app, ['B2']));
  assert.equal(app.gridRows, 2);
  assert.equal(app.gridCols, 2);
});

test('storage grid bounds ignore sparse distant cells without explicit sheet size', () => {
  const app = {
    gridRows: 100,
    gridCols: 26,
    formulaEngine: {
      columnLabelToIndex(label) {
        return label === 'ZZ' ? 702 : 1;
      },
    },
  };

  assert.deepEqual(
    getStorageGridBounds(app, {
      sheets: {
        'sheet-1': {
          cells: {
            ZZ99: { source: 'far sparse cell' },
          },
        },
      },
    }),
    { maxRow: 100, maxCol: 26 },
  );
  assert.deepEqual(
    getStorageGridBounds(app, {
      sheets: {
        'sheet-1': {
          rows: { count: 120 },
          cols: { count: 40 },
          cells: {
            ZZ99: { source: 'far sparse cell' },
          },
        },
      },
    }),
    { maxRow: 120, maxCol: 40 },
  );
});
