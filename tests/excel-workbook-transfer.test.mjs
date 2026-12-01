import assert from 'node:assert/strict';
import test from 'node:test';
import XLSX from 'xlsx';
import {
  exportWorkbookToXlsx,
  importExcelArrayBuffer,
  workbookFileName,
} from '../imports/lib/excel-workbook-transfer.js';

function buildExcelFixture(bookType) {
  const workbook = XLSX.utils.book_new();
  const data = XLSX.utils.aoa_to_sheet([
    ['Item', 'Amount'],
    ['Alpha', 42],
    ['Total', null],
  ]);
  data.B3 = { t: 'n', f: 'SUM(B2,1)', v: 43, z: '0.00' };
  data['!ref'] = 'A1:B3';
  data['!merges'] = [XLSX.utils.decode_range('A1:B1')];
  const dates = XLSX.utils.aoa_to_sheet([[new Date('2026-08-13T00:00:00.000Z')]]);
  dates.A1.z = 'yyyy-mm-dd';
  XLSX.utils.book_append_sheet(workbook, data, 'Sales');
  XLSX.utils.book_append_sheet(workbook, dates, 'Dates');
  return XLSX.write(workbook, { type: 'array', bookType, cellDates: true });
}

for (const bookType of ['xls', 'xlsx']) {
  test(`imports ${bookType} worksheets, values, cached formulas, and formats`, async () => {
    const result = await importExcelArrayBuffer(buildExcelFixture(bookType), {
      fileName: `quarterly.${bookType}`,
    });

    assert.equal(result.name, 'quarterly');
    assert.equal(result.summary.sheetCount, 2);
    assert.equal(result.summary.cellCount, 7);
    assert.equal(result.summary.mergedRangeCount, 1);
    assert.deepEqual(
      result.workbook.tabs.map((tab) => tab.name),
      ['Sales', 'Dates'],
    );
    assert.equal(result.workbook.sheets['sheet-1'].cells.B2.source, '42');
    assert.equal(
      result.workbook.sheets['sheet-1'].cells.B3.source,
      bookType === 'xlsx' ? '=SUM(B2,1)' : '43',
    );
    assert.equal(result.workbook.sheets['sheet-1'].cells.B3.value, '43');
    assert.equal(result.workbook.sheets['sheet-1'].cells.B3.format, 'number_2');
    assert.equal(result.workbook.sheets['sheet-2'].cells.A1.format, 'date');
  });
}

test('exports the current MetaCells snapshot as a readable xlsx workbook', async () => {
  const imported = await importExcelArrayBuffer(buildExcelFixture('xlsx'), {
    fileName: 'Quarterly Results.xlsx',
  });
  const exported = await exportWorkbookToXlsx(imported.workbook, {
    fileName: imported.name,
  });
  const parsed = XLSX.read(exported.buffer, {
    type: 'array',
    cellDates: true,
    cellFormula: true,
    cellNF: true,
  });

  assert.equal(exported.fileName, 'Quarterly Results.xlsx');
  assert.deepEqual(parsed.SheetNames, ['Sales', 'Dates']);
  assert.equal(parsed.Sheets.Sales.A2.v, 'Alpha');
  assert.equal(parsed.Sheets.Sales.B2.v, 42);
  assert.equal(parsed.Sheets.Sales.B3.f, 'SUM(B2,1)');
  assert.equal(parsed.Sheets.Sales.B3.v, 43);
});

test('normalizes safe xlsx file names', () => {
  assert.equal(workbookFileName('Q3 / Results.xls'), 'Q3 Results.xlsx');
  assert.equal(workbookFileName(''), 'Imported workbook.xlsx');
});
