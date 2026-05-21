import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { formulaHelpers } from '../imports/engine/formulas/helpers.js';

function createFormulaEngine(cells, cellIds = Object.keys(cells || {})) {
  const normalizedCells = {};
  Object.keys(cells || {}).forEach((cellId) => {
    normalizedCells[String(cellId || '').toUpperCase()] = cells[cellId];
  });

  const storageService = {
    getCellValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellMeta() {
      return null;
    },
    getCellFormat() {
      return 'text';
    },
    getGeneratedCellSource() {
      return '';
    },
    resolveNamedCell() {
      return null;
    },
  };

  return new FormulaEngine(
    storageService,
    {
      getMode() {
        return 'auto';
      },
    },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    cellIds,
  );
}

test('range references keep legacy formula behavior while exposing multi-value metadata', () => {
  const engine = createFormulaEngine({
    A1: '1',
    B1: '2',
    A2: '3',
    B2: '4',
    C1: '=SUM(A1:B2)',
    C2: '=A1:B2',
    C3: '=COUNTIF(A1:B2, ">2")',
    C4: '=INDEX(A1:B2, 2, 1)',
    C5: '=FILTER(A1:B2, A1:A2, ">1")',
    C6: '=SUM(@A1:@B2)',
  });

  assert.equal(engine.evaluateCell('sheet-1', 'C1', {}), 10);
  assert.equal(engine.evaluateCell('sheet-1', 'C2', {}), '1,2\n3,4');
  assert.equal(engine.evaluateCell('sheet-1', 'C3', {}), 2);
  assert.equal(engine.evaluateCell('sheet-1', 'C4', {}), 3);
  assert.equal(engine.evaluateCell('sheet-1', 'C5', {}), '3,4');
  assert.equal(engine.evaluateCell('sheet-1', 'C6', {}), 10);

  const context = engine.createContext('sheet-1', 'C3', {}, {});
  const multi = formulaHelpers.normalizeMultiValueArg(
    context.regionRef('A1', 'B2'),
  );

  assert.equal(multi.kind, 'multi-value');
  assert.deepEqual(
    multi.items.map((item) => item.ref),
    ['A1', 'B1', 'A2', 'B2'],
  );
  assert.deepEqual(
    multi.items.map((item) => formulaHelpers.unwrapFormulaValue(item)),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    formulaHelpers.toMatrix(multi).map((row) =>
      row.map((value) => Number(value)),
    ),
    [
      [1, 2],
      [3, 4],
    ],
  );
});

test('multi-value normalization preserves mixed array order and can ignore blanks', () => {
  const engine = createFormulaEngine({
    A1: 'alpha',
    A2: '',
    A3: 'gamma',
  });
  const context = engine.createContext('sheet-1', 'B1', {}, {});
  const mixed = formulaHelpers.normalizeMultiValueArg([
    context.regionRef('A1', 'A3'),
    'literal',
  ]);

  assert.deepEqual(
    mixed.items.map((item) => String(formulaHelpers.unwrapFormulaValue(item))),
    ['alpha', '', 'gamma', 'literal'],
  );
  assert.deepEqual(
    mixed.items.map((item) => item.itemKind),
    ['cell', 'cell', 'cell', 'literal'],
  );

  const withoutBlanks = formulaHelpers.normalizeMultiValueArg(mixed, {
    empty: 'ignore',
  });
  assert.deepEqual(
    withoutBlanks.items.map((item) =>
      String(formulaHelpers.unwrapFormulaValue(item)),
    ),
    ['alpha', 'gamma', 'literal'],
  );
});
