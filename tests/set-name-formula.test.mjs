import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { StorageService } from '../imports/engine/storage-service.js';

function createMutableFormulaEngine(
  cells,
  {
    namedCells = {},
    aiService = null,
    tabs = [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
  } = {},
) {
  const normalizedCells = {};
  Object.keys(cells || {}).forEach((cellId) => {
    normalizedCells[String(cellId || '').toUpperCase()] = String(cells[cellId]);
  });
  let currentNamedCells = { ...(namedCells || {}) };
  let saveCount = 0;

  const storage = {
    getCellSource(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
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
    getNamedCells() {
      return currentNamedCells;
    },
    setNamedCells(nextNamedCells) {
      currentNamedCells = { ...(nextNamedCells || {}) };
      saveCount += 1;
    },
  };

  const storageService = new StorageService(storage);
  const engine = new FormulaEngine(
    storageService,
    aiService || {
      getMode() {
        return 'auto';
      },
      ask(prompt) {
        return String(prompt || '');
      },
    },
    () => tabs,
    Object.keys(normalizedCells),
  );

  return {
    engine,
    getNamedCells() {
      return currentNamedCells;
    },
    getSaveCount() {
      return saveCount;
    },
  };
}

test('SET_NAME assigns a static name to a cell reference and is idempotent', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=SET_NAME(@C4, "customer_total")',
    C4: '42',
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), 'customer_total');
  assert.deepEqual(runtime.getNamedCells(), {
    customer_total: { sheetId: 'sheet-1', cellId: 'C4' },
  });
  assert.equal(runtime.getSaveCount(), 1);

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), 'customer_total');
  assert.deepEqual(runtime.getNamedCells(), {
    customer_total: { sheetId: 'sheet-1', cellId: 'C4' },
  });
  assert.equal(runtime.getSaveCount(), 1);
});

test('SET_NAME resolves the name from another cell', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=SET_NAME(@C4, @B1)',
    B1: 'forecast_total',
    C4: '42',
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), 'forecast_total');
  assert.deepEqual(runtime.getNamedCells(), {
    forecast_total: { sheetId: 'sheet-1', cellId: 'C4' },
  });
});

test('SET_NAME can use an AI response to resolve the name', () => {
  let capturedPrompt = '';
  const runtime = createMutableFormulaEngine(
    {
      A1: '=SET_NAME(@C4, @B1)',
      B1: '=askAI("return a valid snake_case name for revenue")',
      C4: '42',
    },
    {
      aiService: {
        getMode() {
          return 'auto';
        },
        ask(prompt) {
          capturedPrompt = prompt;
          return 'ai_revenue_total';
        },
      },
    },
  );

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), 'ai_revenue_total');
  assert.ok(capturedPrompt.includes('valid snake_case name for revenue'));
  assert.deepEqual(runtime.getNamedCells(), {
    ai_revenue_total: { sheetId: 'sheet-1', cellId: 'C4' },
  });
});

test('SET_NAME rejects assigning the same name to different cells', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=SET_NAME(@C4, "shared_name")',
    A2: '=SET_NAME(@D4, "shared_name")',
    C4: '42',
    D4: '84',
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), 'shared_name');
  assert.throws(
    () => runtime.engine.evaluateCell('sheet-1', 'A2', {}),
    /SET_NAME: Name already used by another cell/,
  );
  assert.deepEqual(runtime.getNamedCells(), {
    shared_name: { sheetId: 'sheet-1', cellId: 'C4' },
  });
});

test('SET_NAME detects competing formulas targeting one cell with different names', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=SET_NAME(@C4, "first_name")',
    A2: '=SET_NAME(@C4, "second_name")',
    C4: '42',
  });
  const setNameFormulaClaims = {};

  assert.equal(
    runtime.engine.evaluateCell('sheet-1', 'A1', {}, { setNameFormulaClaims }),
    'first_name',
  );
  assert.throws(
    () =>
      runtime.engine.evaluateCell('sheet-1', 'A2', {}, { setNameFormulaClaims }),
    /SET_NAME: Another SET_NAME formula already targets this cell/,
  );
  assert.deepEqual(runtime.getNamedCells(), {
    first_name: { sheetId: 'sheet-1', cellId: 'C4' },
  });
});

test('SET_NAME allows repeated formulas when the target and name match', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=SET_NAME(@C4, "same_name")',
    A2: '=SET_NAME(@C4, "same_name")',
    C4: '42',
  });
  const setNameFormulaClaims = {};

  assert.equal(
    runtime.engine.evaluateCell('sheet-1', 'A1', {}, { setNameFormulaClaims }),
    'same_name',
  );
  assert.equal(
    runtime.engine.evaluateCell('sheet-1', 'A2', {}, { setNameFormulaClaims }),
    'same_name',
  );
  assert.deepEqual(runtime.getNamedCells(), {
    same_name: { sheetId: 'sheet-1', cellId: 'C4' },
  });
});

test('SET_NAME assigns and clears a range name', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=SET_NAME(@B2:D8, "forecast_inputs")',
    A2: '=SET_NAME(@B2:D8, "")',
    B2: '1',
    D8: '9',
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), 'forecast_inputs');
  assert.deepEqual(runtime.getNamedCells(), {
    forecast_inputs: {
      sheetId: 'sheet-1',
      startCellId: 'B2',
      endCellId: 'D8',
    },
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A2', {}), '');
  assert.deepEqual(runtime.getNamedCells(), {});
});

test('SET_NAME rejects invalid generated names without mutating existing names', () => {
  const runtime = createMutableFormulaEngine(
    {
      A1: '=SET_NAME(@C4, @B1)',
      B1: 'not valid',
      C4: '42',
    },
    {
      namedCells: {
        existing_name: { sheetId: 'sheet-1', cellId: 'C4' },
      },
    },
  );

  assert.throws(
    () => runtime.engine.evaluateCell('sheet-1', 'A1', {}),
    /SET_NAME: Name must start with a letter or _/,
  );
  assert.deepEqual(runtime.getNamedCells(), {
    existing_name: { sheetId: 'sheet-1', cellId: 'C4' },
  });
});
