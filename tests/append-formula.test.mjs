import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { StorageService } from '../imports/engine/storage-service.js';

function createMutableFormulaEngine(cells) {
  const normalizedCells = {};
  const sourceVersions = {};
  const processedByCell = {};
  const normalizeCellId = (cellId) => String(cellId || '').toUpperCase();
  Object.keys(cells || {}).forEach((cellId) => {
    const normalizedCellId = normalizeCellId(cellId);
    normalizedCells[normalizedCellId] = String(cells[cellId]);
    sourceVersions[normalizedCellId] = 1;
  });

  const storageService = new StorageService({
    getCellSource(_sheetId, cellId) {
      return normalizedCells[normalizeCellId(cellId)] || '';
    },
    setCellSource(_sheetId, cellId, value) {
      const normalizedCellId = normalizeCellId(cellId);
      const nextValue = String(value == null ? '' : value);
      if (normalizedCells[normalizedCellId] !== nextValue) {
        sourceVersions[normalizedCellId] =
          Number(sourceVersions[normalizedCellId] || 0) + 1;
      }
      normalizedCells[normalizedCellId] = nextValue;
    },
    getCellDisplayValue(_sheetId, cellId) {
      return normalizedCells[normalizeCellId(cellId)] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return normalizedCells[normalizeCellId(cellId)] || '';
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
      return {};
    },
    getCellVersionInfo(_sheetId, cellId) {
      const sourceVersion = Number(sourceVersions[normalizeCellId(cellId)] || 0);
      return {
        sourceVersion,
        computedVersion: sourceVersion,
        dependencyVersion: sourceVersion,
        dependencySignature: '',
      };
    },
    getCellProcessedChannelEventIds(_sheetId, cellId) {
      return processedByCell[normalizeCellId(cellId)] || {};
    },
    setCellRuntimeState(_sheetId, cellId, updates) {
      const normalizedCellId = normalizeCellId(cellId);
      if (updates && updates.lastProcessedChannelEventIds) {
        processedByCell[normalizedCellId] = {
          ...updates.lastProcessedChannelEventIds,
        };
      }
    },
  });

  return {
    cells: normalizedCells,
    setCellSource(cellId, value) {
      storageService.setCellValue('sheet-1', cellId, value);
    },
    getProcessedEffects(cellId) {
      return processedByCell[normalizeCellId(cellId)] || {};
    },
    engine: new FormulaEngine(
      storageService,
      {
        getMode() {
          return 'auto';
        },
      },
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(normalizedCells),
    ),
  };
}

test('APPEND remains executable from formula runtime', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=APPEND(@B1, " world")',
    B1: 'Hello',
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), true);
  assert.equal(runtime.cells.B1, 'Hello world');
});

test('APPEND runs once for the same source formula version', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=APPEND(@B1, "x")',
    B1: 'Hello',
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), true);
  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), true);
  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), true);

  assert.equal(runtime.cells.B1, 'Hellox');
  const processedEffects = Object.keys(runtime.getProcessedEffects('A1'));
  assert.equal(processedEffects.length, 1);
  assert.match(processedEffects[0], /^__formulaEffect:[0-9a-f]{8}$/);
});

test('APPEND can run again after the source formula changes', () => {
  const runtime = createMutableFormulaEngine({
    A1: '=APPEND(@B1, "x")',
    B1: 'Hello',
  });

  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), true);
  assert.equal(runtime.cells.B1, 'Hellox');

  runtime.setCellSource('A1', '=APPEND(@B1, "y")');
  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), true);
  assert.equal(runtime.engine.evaluateCell('sheet-1', 'A1', {}), true);

  assert.equal(runtime.cells.B1, 'Helloxy');
  assert.equal(Object.keys(runtime.getProcessedEffects('A1')).length, 2);
});
