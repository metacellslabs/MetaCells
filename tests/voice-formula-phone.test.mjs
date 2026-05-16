import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { StorageService } from '../imports/engine/storage-service.js';

function createFormulaEngine(cells) {
  const normalizedCells = {};
  const computedByCell = {};
  const displayByCell = {};
  const processedByCell = {};
  const normalizeCellId = (cellId) => String(cellId || '').toUpperCase();

  Object.keys(cells || {}).forEach((cellId) => {
    const value = cells[cellId];
    const normalizedCellId = normalizeCellId(cellId);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      normalizedCells[normalizedCellId] = String(value.source || '');
      computedByCell[normalizedCellId] = String(value.computedValue || '');
      displayByCell[normalizedCellId] = String(value.displayValue || '');
      return;
    }
    normalizedCells[normalizedCellId] = String(value);
  });

  const storageService = new StorageService({
    getCellSource(_sheetId, cellId) {
      return normalizedCells[normalizeCellId(cellId)] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      const normalizedCellId = normalizeCellId(cellId);
      return displayByCell[normalizedCellId] || normalizedCells[normalizedCellId] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return computedByCell[normalizeCellId(cellId)] || '';
    },
    getCellState() {
      return 'resolved';
    },
    getCellMeta() {
      return null;
    },
    getGeneratedCellSource() {
      return '';
    },
    resolveNamedCell() {
      return null;
    },
    getCellProcessedChannelEventIds(_sheetId, cellId) {
      return processedByCell[normalizeCellId(cellId)] || {};
    },
    setCellRuntimeState(_sheetId, cellId, updates) {
      if (updates && updates.lastProcessedChannelEventIds) {
        processedByCell[normalizeCellId(cellId)] = {
          ...updates.lastProcessedChannelEventIds,
        };
      }
    },
  });

  return new FormulaEngine(
    storageService,
    {
      getMode() {
        return 'auto';
      },
    },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(normalizedCells),
  );
}

test('SMS formula preserves a leading plus from a referenced phone cell', () => {
  const engine = createFormulaEngine({
    A5: '+358406214516',
    B1: '=sms(@A5, "text")',
  });

  const runtimeMeta = {};
  const result = engine.evaluateCell('sheet-1', 'B1', {}, { runtimeMeta });

  assert.equal(result, '...');
  assert.equal(runtimeMeta.channelFormulaInvocation.kind, 'sms');
  assert.equal(runtimeMeta.channelFormulaInvocation.phone, '+358406214516');
});

test('mentioning a completed CALL cell returns cached result without redialing', () => {
  const engine = createFormulaEngine({
    A1: {
      source: '=CALL("+358406214516", "Say hello")',
      computedValue: 'Completed call summary',
      displayValue: 'Completed call summary',
    },
    B1: '=@A1',
    C1: '=A1',
  });

  const mentionRuntimeMeta = {};
  const mentionResult = engine.evaluateCell('sheet-1', 'B1', {}, {
    runtimeMeta: mentionRuntimeMeta,
  });
  assert.equal(mentionResult, 'Completed call summary');
  assert.equal(mentionRuntimeMeta.channelFormulaInvocation, undefined);

  const directRuntimeMeta = {};
  const directResult = engine.evaluateCell('sheet-1', 'C1', {}, {
    runtimeMeta: directRuntimeMeta,
  });
  assert.equal(directResult, 'Completed call summary');
  assert.equal(directRuntimeMeta.channelFormulaInvocation, undefined);
});
