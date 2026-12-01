import test from 'node:test';
import assert from 'node:assert/strict';

import {
  deleteWorkbookCellRecord,
  setWorkbookCellRecord,
} from '../imports/api/sheets/cell-snapshot-facade.js';

test('cell snapshot mutations reuse the owned sheet cell map', () => {
  const cells = { A1: { source: 'one' } };
  const sheet = { cells, columnWidths: {}, rowHeights: {} };
  const workbook = { sheets: { main: sheet } };

  setWorkbookCellRecord(workbook, 'main', 'b1', { source: 'two' });
  assert.strictEqual(workbook.sheets.main, sheet);
  assert.strictEqual(workbook.sheets.main.cells, cells);
  assert.deepEqual(workbook.sheets.main.cells.B1, { source: 'two' });

  assert.equal(deleteWorkbookCellRecord(workbook, 'main', 'A1'), true);
  assert.strictEqual(workbook.sheets.main.cells, cells);
  assert.equal(workbook.sheets.main.cells.A1, undefined);
});

test('cell snapshot mutation creates a missing sheet once', () => {
  const workbook = { sheets: {} };
  setWorkbookCellRecord(
    workbook,
    'main',
    'a1',
    { source: 'one' },
    { reportContent: 'report' },
  );
  const createdSheet = workbook.sheets.main;
  setWorkbookCellRecord(workbook, 'main', 'b1', { source: 'two' });

  assert.strictEqual(workbook.sheets.main, createdSheet);
  assert.equal(createdSheet.reportContent, 'report');
  assert.deepEqual(Object.keys(createdSheet.cells), ['A1', 'B1']);
});
