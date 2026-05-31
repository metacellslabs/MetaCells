import test from 'node:test';
import assert from 'node:assert/strict';

import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';
import { FormulaEngine } from '../imports/engine/formula-engine.js';

function parseAttachment(value) {
  const attachment = parseAttachmentSourceValue(value);
  assert.ok(attachment);
  return attachment;
}

test('XLS creates an XLSX attachment from regions with cell presentation metadata', () => {
  const cells = {
    A1: 'Region',
    B1: 'Revenue',
    A2: 'North',
    B2: '12.5',
    D1: 'Notes',
    E1: '=XLS("regional-report", @A1:B2, @D1)',
  };
  const presentations = {
    A1: { format: 'text', bold: true, backgroundColor: '#EEEEEE' },
    B1: { format: 'text', bold: true, backgroundColor: '#EEEEEE' },
    B2: { format: 'currency_usd', decimalPlaces: 2 },
    D1: { format: 'text', italic: true },
  };
  const storageService = {
    getCellValue(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()] || '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellPresentation(_sheetId, cellId) {
      return presentations[String(cellId || '').toUpperCase()] || { format: 'text' };
    },
    getGeneratedCellSource() {
      return '';
    },
    resolveNamedCell() {
      return null;
    },
  };
  const formulaEngine = new FormulaEngine(
    storageService,
    {},
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(cells),
  );

  const attachment = parseAttachment(formulaEngine.evaluateCell('sheet-1', 'E1', {}));
  assert.equal(attachment.name, 'regional-report.xlsx');
  assert.equal(attachment.generatedAs, 'XLSX');
  assert.equal(
    attachment.type,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  const payload = JSON.parse(attachment.content);
  assert.equal(payload.blocks.length, 2);
  assert.deepEqual(
    payload.blocks[0].rows.map((row) => row.map((cell) => cell.value)),
    [
      ['Region', 'Revenue'],
      ['North', 12.5],
    ],
  );
  assert.equal(payload.blocks[0].rows[0][0].presentation.bold, true);
  assert.equal(payload.blocks[0].rows[1][1].presentation.format, 'currency_usd');
  assert.equal(payload.blocks[1].rows[0][0].value, 'Notes');
  assert.equal(payload.blocks[1].rows[0][0].presentation.italic, true);
});

test('XLS expands a single AI table source cell to its generated spill cells', () => {
  const cells = {
    A1: "'products table",
    B2: 'Product',
    C2: 'Price',
    B3: 'Pro',
    C3: '19',
    E1: '=XLS("ai-table.xlsx", @A1)',
  };
  const presentations = {
    B2: { format: 'text', bold: true },
    C3: { format: 'currency_usd', decimalPlaces: 0 },
  };
  const storageService = {
    getCellValue(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()] || '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellPresentation(_sheetId, cellId) {
      return presentations[String(cellId || '').toUpperCase()] || { format: 'text' };
    },
    listGeneratedCellsBySource(_sheetId, cellId) {
      return String(cellId || '').toUpperCase() === 'A1'
        ? ['B2', 'C2', 'B3', 'C3']
        : [];
    },
    getGeneratedCellSource() {
      return '';
    },
    resolveNamedCell() {
      return null;
    },
  };
  const formulaEngine = new FormulaEngine(
    storageService,
    {},
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(cells),
  );

  const attachment = parseAttachment(formulaEngine.evaluateCell('sheet-1', 'E1', {}));
  const payload = JSON.parse(attachment.content);
  assert.deepEqual(
    payload.blocks[0].rows.map((row) => row.map((cell) => cell.value)),
    [
      ['Product', 'Price'],
      ['Pro', 19],
    ],
  );
  assert.equal(payload.blocks[0].rows[0][0].presentation.bold, true);
  assert.equal(payload.blocks[0].rows[1][1].presentation.format, 'currency_usd');
});

test('XLS keeps XSL as a backwards-compatible alias', () => {
  const cells = {
    A1: '1',
    A2: '2',
    E1: '=XSL("legacy", @A1:A2)',
  };
  const formulaEngine = new FormulaEngine(
    {
      getCellValue(_sheetId, cellId) {
        return cells[String(cellId || '').toUpperCase()] || '';
      },
      getCellState() {
        return 'resolved';
      },
      getCellPresentation() {
        return { format: 'text' };
      },
      getGeneratedCellSource() {
        return '';
      },
      resolveNamedCell() {
        return null;
      },
    },
    {},
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(cells),
  );

  const attachment = parseAttachment(formulaEngine.evaluateCell('sheet-1', 'E1', {}));
  assert.equal(attachment.name, 'legacy.xlsx');
});
