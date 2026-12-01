import test from 'node:test';
import assert from 'node:assert/strict';

import {
  appendGridRows,
  buildGridSurface,
} from '../imports/ui/metacell/runtime/grid-surface-runtime.js';
import { refreshGridReferences } from '../imports/ui/metacell/runtime/grid-capacity-runtime.js';

function createCell() {
  return {
    className: '',
    colSpan: 1,
    dataset: {},
    style: {},
    setAttribute() {},
  };
}

function createRow(rowIndex) {
  return {
    rowIndex,
    cells: [],
    className: '',
    dataset: {},
    style: {},
    insertCell() {
      const cell = createCell();
      cell.cellIndex = this.cells.length;
      this.cells.push(cell);
      return cell;
    },
    querySelectorAll() {
      return [];
    },
  };
}

function createTable() {
  return {
    rows: [],
    insertRow() {
      const row = createRow(this.rows.length);
      this.rows.push(row);
      return row;
    },
  };
}

test('large grids initially materialize only the first viewport-sized row block', () => {
  const table = createTable();
  buildGridSurface({
    table,
    rows: 500,
    cols: 26,
    defaultRowHeight: 24,
  });

  assert.equal(table.rows.length, 501);
  assert.equal(table.rows[48].cells.length, 27);
  assert.equal(table.rows[49].dataset.rowPlaceholder, 'true');
  assert.equal(table.rows[49].cells.length, 1);
  assert.equal(table.rows[49].cells[0].colSpan, 27);
  assert.equal(table.rows[500].cells.length, 1);
});

test('rows appended for stored workbook capacity stay virtualized', () => {
  const table = createTable();
  const grid = {
    table,
    rows: 100,
    cols: 26,
    defaultRowHeight: 24,
  };
  buildGridSurface(grid);
  appendGridRows(grid, 101, 500);

  assert.equal(table.rows.length, 501);
  assert.equal(table.rows[100].dataset.rowPlaceholder, 'true');
  assert.equal(table.rows[500].dataset.rowPlaceholder, 'true');
  assert.equal(table.rows[500].cells.length, 1);
});

test('grid references preserve logical cell ids without materializing placeholders', () => {
  const table = createTable();
  const mountedInput = { id: 'A1' };
  const mountedRow = createRow(1);
  mountedRow.querySelectorAll = () => [mountedInput];
  const placeholder = createRow(2);
  placeholder.dataset.rowPlaceholder = 'true';
  table.rows = [createRow(0), mountedRow, placeholder];
  const app = {
    table,
    gridRows: 2,
    gridCols: 3,
    formulaEngine: {},
  };

  refreshGridReferences(app);

  assert.deepEqual(app.inputs, [mountedInput]);
  assert.deepEqual(app.cellIds, ['A1', 'B1', 'C1', 'A2', 'B2', 'C2']);
  assert.deepEqual(app.formulaEngine.cellIds, app.cellIds);
  assert.equal(table.rows[2].dataset.rowPlaceholder, 'true');
});

test('viewport-only grid refresh preserves the logical cell id registry', () => {
  const table = createTable();
  const mountedInput = { id: 'B2' };
  const mountedRow = createRow(1);
  mountedRow.querySelectorAll = () => [mountedInput];
  table.rows = [createRow(0), mountedRow];
  const logicalCellIds = ['A1', 'B1', 'A2', 'B2'];
  const app = {
    table,
    gridRows: 2,
    gridCols: 2,
    cellIds: logicalCellIds,
    formulaEngine: { cellIds: logicalCellIds },
  };

  refreshGridReferences(app, { rebuildLogicalCellIds: false });

  assert.deepEqual(app.inputs, [mountedInput]);
  assert.equal(app.cellIds, logicalCellIds);
  assert.equal(app.formulaEngine.cellIds, logicalCellIds);
});
