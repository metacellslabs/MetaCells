import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';

function createFormulaEngine(cells, cellIds = Object.keys(cells || {})) {
  const normalizedCells = cells && typeof cells === 'object' ? cells : {};
  const storageService = {
    getCellValue(_sheetId, cellId) {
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

test('FormulaEngine reports unknown function names as formula syntax errors', () => {
  const formulaEngine = createFormulaEngine({
    A1: '=INTERAC("storm over the harbor")',
  });

  assert.throws(
    () => formulaEngine.evaluateCell('sheet-1', 'A1', {}),
    /Formula syntax error: Unknown function "INTERAC"/,
  );
});

test('INTERACT preview evaluation reuses normalized formula errors for nested formulas', () => {
  const formulaEngine = createFormulaEngine(
    {
      A1: '=INTERACT(INTERAC("storm over the harbor"))',
    },
    ['A1'],
  );

  assert.throws(
    () => formulaEngine.evaluateCell('sheet-1', 'A1', {}, { runtimeMeta: {} }),
    /Formula syntax error: Unknown function "INTERAC"/,
  );
});
