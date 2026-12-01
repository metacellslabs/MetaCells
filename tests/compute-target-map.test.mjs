import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyPendingDependencyResult,
  collectAffectedCellKeysFromSignals,
} from '../imports/api/sheets/server/compute.js';
import { FormulaEngine } from '../imports/engine/formula-engine.js';

test('named-ref completion signal affects formulas that depend on that named ref', () => {
  const workbook = {
    dependencyGraph: {
      byCell: {
        'sheet-1:H1': {
          cells: [{ sheetId: 'sheet-1', cellId: 'B3' }],
          namedRefs: ['industry'],
          channelLabels: [],
          attachments: [],
        },
      },
      dependentsByCell: {
        'sheet-1:B3': [],
      },
      dependentsByNamedRef: {},
      meta: {
        authoritative: true,
      },
    },
  };

  const affected = collectAffectedCellKeysFromSignals(workbook, [
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B3' },
    { kind: 'named-ref', name: 'industry' },
  ]);

  assert.equal(affected['sheet-1:B3'], true);
  assert.equal(affected['sheet-1:H1'], true);
});

test('named-ref completion signal falls back to dependency signatures', () => {
  const workbook = {
    sheets: {
      'sheet-1': {
        cells: {
          H1: {
            source: '=ASK("@industry marketer")',
            value: 'Waiting for @industry to recompute',
            state: 'pending',
            dependencySignature: JSON.stringify({
              cells: [],
              namedRefs: [{ name: 'industry', target: '{"sheetId":"sheet-1","cellId":"B3"}' }],
              channelLabels: [],
              attachments: [],
            }),
          },
        },
      },
    },
    dependencyGraph: {
      byCell: {},
      dependentsByNamedRef: {},
      meta: {
        authoritative: true,
      },
    },
  };

  const affected = collectAffectedCellKeysFromSignals(workbook, [
    { kind: 'named-ref', name: 'industry' },
  ]);

  assert.equal(affected['sheet-1:H1'], true);
});

test('named-ref completion signal falls back to source mentions', () => {
  const workbook = {
    namedCells: {
      industry: {
        sheetId: 'sheet-1',
        cellId: 'B3',
      },
    },
    sheets: {
      'sheet-1': {
        cells: {
          H1: {
            source:
              '=person("YC founder with experience in the industry: @industry")',
            value: 'Waiting for @industry to recompute',
            state: 'pending',
            dependencySignature: JSON.stringify({
              cells: [],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            }),
          },
        },
      },
    },
    dependencyGraph: {
      byCell: {},
      dependentsByNamedRef: {},
      meta: {
        authoritative: true,
      },
    },
  };

  const affected = collectAffectedCellKeysFromSignals(workbook, [
    { kind: 'named-ref', name: 'industry' },
  ]);

  assert.equal(affected['sheet-1:H1'], true);
});

test('cell completion signal follows named refs that point at the changed cell', () => {
  const workbook = {
    namedCells: {
      industry: {
        sheetId: 'sheet-1',
        cellId: 'B3',
      },
    },
    sheets: {
      'sheet-1': {
        cells: {
          H1: {
            source:
              '=person("YC founder with experience in the industry: @industry")',
            value: 'Waiting for @industry to recompute',
            state: 'pending',
            dependencySignature: JSON.stringify({
              cells: [],
              namedRefs: [],
              channelLabels: [],
              attachments: [],
            }),
          },
        },
      },
    },
    dependencyGraph: {
      byCell: {},
      dependentsByNamedRef: {},
      meta: {
        authoritative: true,
      },
    },
  };

  const affected = collectAffectedCellKeysFromSignals(workbook, [
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B3' },
  ]);

  assert.equal(affected['sheet-1:B3'], true);
  assert.equal(affected['sheet-1:H1'], true);
});

test('cell completion signal falls back to byCell dependencies when reverse index is stale', () => {
  const workbook = {
    dependencyGraph: {
      byCell: {
        'sheet-1:B3': {
          cells: [{ sheetId: 'sheet-1', cellId: 'B2' }],
          namedRefs: [],
          channelLabels: [],
          attachments: [],
        },
      },
      dependentsByCell: {
        'sheet-1:B2': [],
      },
      meta: {
        authoritative: true,
      },
    },
  };

  const affected = collectAffectedCellKeysFromSignals(workbook, [
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B2' },
  ]);

  assert.equal(affected['sheet-1:B2'], true);
  assert.equal(affected['sheet-1:B3'], true);
});

function createPendingDependencyHarness(b3State, b3Value) {
  const cells = {
    H1: {
      source:
        '=person("YC founder with experience in the industry: @industry")',
      value: '...',
      displayValue: 'Waiting for @industry to recompute',
      state: 'pending',
      dependencies: {},
    },
    B3: {
      source: 'industry prompt',
      value: b3Value,
      displayValue: b3Value,
      state: b3State,
      dependencies: {},
    },
  };
  const storageService = {
    getCellValue(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()]?.source || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()]?.value || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()]?.displayValue || '';
    },
    getCellState(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()]?.state || '';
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
    getCellDependencies(_sheetId, cellId) {
      return cells[String(cellId || '').toUpperCase()]?.dependencies || {};
    },
    getCellVersionInfo(_sheetId, cellId) {
      const normalized = String(cellId || '').toUpperCase();
      return {
        sourceVersion: normalized === 'B3' ? 3 : 2,
        computedVersion: normalized === 'B3' && b3State === 'resolved' ? 10 : 1,
        dependencyVersion: 1,
        dependencySignature: '',
      };
    },
    resolveNamedCell(name) {
      if (String(name || '').trim() === 'industry') {
        return { sheetId: 'sheet-1', cellId: 'B3' };
      }
      return null;
    },
    setComputedCellValue(sheetId, cellId, value, state, error, meta) {
      Object.assign(cells[String(cellId || '').toUpperCase()], {
        value,
        state,
        error,
        dependencySignature: meta?.dependencySignature || '',
        displayValue: meta?.displayValue || '',
      });
    },
    setCellRuntimeState() {},
    listGeneratedCellsBySource() {
      return [];
    },
  };
  const formulaEngine = new FormulaEngine(
    storageService,
    null,
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['H1', 'B3'],
  );
  return { cells, storageService, formulaEngine };
}

test('pending dependency check honors applied AI result overlay', () => {
  const { storageService, formulaEngine } = createPendingDependencyHarness(
    'pending',
    '...',
  );
  const valuesBySheet = {};
  const dependenciesBySheet = {};
  const processedEventIdsBySheet = {};

  const applied = applyPendingDependencyResult({
    storageService,
    formulaEngine,
    sheetId: 'sheet-1',
    cellId: 'H1',
    rawValue:
      '=person("YC founder with experience in the industry: @industry")',
    appliedAIResultsByCell: { 'sheet-1:B3': 'Water Treatment' },
    valuesBySheet,
    errorsBySheet: {},
    dependenciesBySheet,
    processedEventIdsBySheet,
    channelPayloads: {},
    dependencySignatureCache: new Map(),
    channelPayloadSignature: '',
  });

  assert.equal(applied, false);
});

test('pending dependency result stores fresh explicit mention dependencies', () => {
  const { storageService, formulaEngine } = createPendingDependencyHarness(
    'pending',
    '...',
  );
  const valuesBySheet = {};
  const dependenciesBySheet = {};
  const processedEventIdsBySheet = {};

  const applied = applyPendingDependencyResult({
    storageService,
    formulaEngine,
    sheetId: 'sheet-1',
    cellId: 'H1',
    rawValue:
      '=person("YC founder with experience in the industry: @industry")',
    valuesBySheet,
    errorsBySheet: {},
    dependenciesBySheet,
    processedEventIdsBySheet,
    channelPayloads: {},
    dependencySignatureCache: new Map(),
    channelPayloadSignature: '',
  });

  assert.equal(applied, true);
  assert.deepEqual(dependenciesBySheet['sheet-1'].H1.namedRefs, ['industry']);
  assert.deepEqual(dependenciesBySheet['sheet-1'].H1.cells, [
    { sheetId: 'sheet-1', cellId: 'B3' },
  ]);
});
