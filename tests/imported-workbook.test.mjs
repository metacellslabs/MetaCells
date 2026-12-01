import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeImportedWorkbook } from '../imports/api/sheets/imported-workbook.js';

test('server-normalizes imported workbook authoring and discards untrusted runtime fields', () => {
  const result = normalizeImportedWorkbook('Unsafe / Name.xlsx', {
    tabs: [{ id: 'external-sheet', name: 'Data', type: 'report' }],
    activeTabId: 'external-sheet',
    sheets: {
      'external-sheet': {
        cells: {
          A1: {
            source: '=SUM(B1,1)',
            value: '2',
            displayValue: '2.00',
            runtime: { value: '2', secret: 'discard-me' },
            meta: { locked: true, ai: { providerId: 'discard-me' } },
            presentation: { format: 'number_2', bold: true },
          },
        },
        rows: { count: 5000 },
        cols: { count: 5000 },
      },
    },
  });

  assert.equal(result.name, 'Unsafe Name');
  assert.deepEqual(result.workbook.tabs, [
    { id: 'sheet-1', name: 'Data', type: 'sheet' },
  ]);
  const cell = result.workbook.sheets['sheet-1'].cells.A1;
  assert.equal(cell.source, '=SUM(B1,1)');
  assert.equal(cell.value, '2');
  assert.equal(cell.format, 'number_2');
  assert.equal(cell.bold, true);
  assert.equal(cell.meta, null);
  assert.equal(cell.runtime.secret, undefined);
  assert.deepEqual(result.workbook.sheets['sheet-1'].rows, { count: 500 });
  assert.deepEqual(result.workbook.sheets['sheet-1'].cols, { count: 100 });
});

test('server rejects imports beyond the worksheet limit', () => {
  const tabs = Array.from({ length: 101 }, (_, index) => ({
    id: `source-${index}`,
    name: `Sheet ${index + 1}`,
  }));
  assert.throws(
    () => normalizeImportedWorkbook('Too many', { tabs, sheets: {} }),
    /between 1 and 100 worksheets/,
  );
});

test('server rejects excessive cell text', () => {
  assert.throws(
    () => normalizeImportedWorkbook('Too much text', {
      tabs: [{ id: 'source', name: 'Data' }],
      sheets: {
        source: {
          cells: {
            A1: { source: 'x'.repeat(1_000_001) },
          },
        },
      },
    }),
    /1 MB text limit/,
  );
});
