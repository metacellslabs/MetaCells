import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { StorageService } from '../imports/engine/storage-service.js';
import {
  getRegisteredFormulaManifest,
  getRegisteredFormulas,
} from '../imports/engine/formulas/index.js';

function createEffectPolicyRuntime(cells) {
  const normalizedCells = {};
  const computedCells = {};
  const sourceVersions = {};
  const processedByCell = {};
  let namedCells = {};
  let saveCount = 0;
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
      return (
        computedCells[normalizeCellId(cellId)] ||
        normalizedCells[normalizeCellId(cellId)] ||
        ''
      );
    },
    getCellComputedValue(_sheetId, cellId) {
      return computedCells[normalizeCellId(cellId)] || '';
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
      return namedCells;
    },
    setNamedCells(nextNamedCells) {
      namedCells = { ...(nextNamedCells || {}) };
      saveCount += 1;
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
    getNamedCells() {
      return namedCells;
    },
    getProcessedEffects(cellId) {
      return processedByCell[normalizeCellId(cellId)] || {};
    },
    getSaveCount() {
      return saveCount;
    },
    setCellSource(cellId, value) {
      storageService.setCellValue('sheet-1', cellId, value);
    },
    setComputed(cellId, value) {
      computedCells[normalizeCellId(cellId)] = String(value == null ? '' : value);
    },
  };
}

function createImageEffectRuntime(cachedValue = '') {
  const normalizedCells = {
    A1: '=IMAGE("make a logo for pet shop for kids")',
  };
  const computedCells = {
    A1: String(cachedValue || ''),
  };
  const processedByCell = {};
  let imageRequestCount = 0;
  const storageService = new StorageService({
    getCellSource(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      return computedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellComputedValue(_sheetId, cellId) {
      return computedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellState() {
      return 'pending';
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
    getCellVersionInfo() {
      return {
        sourceVersion: 1,
        computedVersion: 1,
        dependencyVersion: 1,
        dependencySignature: '',
      };
    },
    getCellProcessedChannelEventIds(_sheetId, cellId) {
      return processedByCell[String(cellId || '').toUpperCase()] || {};
    },
    setCellRuntimeState(_sheetId, cellId, updates) {
      if (updates && updates.lastProcessedChannelEventIds) {
        processedByCell[String(cellId || '').toUpperCase()] = {
          ...updates.lastProcessedChannelEventIds,
        };
      }
    },
  });
  const engine = new FormulaEngine(
    storageService,
    {
      generateImageAttachment() {
        imageRequestCount += 1;
        return '__ATTACHMENT__:{"name":"make-a-logo-for-pet-shop-for.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image...","startedAt":"2026-05-20T00:00:00.000Z"}';
      },
    },
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    ['A1'],
  );
  return {
    engine,
    getImageRequestCount() {
      return imageRequestCount;
    },
    resetImageRequestCount() {
      imageRequestCount = 0;
    },
    setComputed(cellId, value) {
      computedCells[String(cellId || '').toUpperCase()] = String(
        value == null ? '' : value,
      );
    },
    getProcessedEffects() {
      return processedByCell.A1 || {};
    },
  };
}

test('effectPolicy runs SET_NAME once for the same source version and inputs', () => {
  const runtime = createEffectPolicyRuntime({
    A1: '=SET_NAME(@C4, @B1)',
    B1: 'customer_total',
    C4: '42',
  });

  const first = runtime.engine.evaluateCell('sheet-1', 'A1', {});
  const firstOperations = runtime.engine.consumeEffectfulFormulaOperations();
  runtime.setComputed('A1', first);
  const second = runtime.engine.evaluateCell('sheet-1', 'A1', {});
  const secondOperations = runtime.engine.consumeEffectfulFormulaOperations();

  assert.equal(first, 'customer_total');
  assert.equal(second, 'customer_total');
  assert.equal(firstOperations.length, 1);
  assert.equal(firstOperations[0].operationName, 'set-name');
  assert.equal(firstOperations[0].sourceCellId, 'A1');
  assert.equal(firstOperations[0].targetCellId, 'A1');
  assert.equal(firstOperations[0].status, 'claimed');
  assert.equal(Object.prototype.hasOwnProperty.call(firstOperations[0], 'payload'), false);
  assert.equal(secondOperations.length, 1);
  assert.equal(secondOperations[0].operationId, firstOperations[0].operationId);
  assert.equal(secondOperations[0].status, 'cached');
  assert.deepEqual(runtime.engine.consumeEffectfulFormulaOperations(), []);
  assert.deepEqual(runtime.getNamedCells(), {
    customer_total: { sheetId: 'sheet-1', cellId: 'C4' },
  });
  assert.equal(runtime.getSaveCount(), 1);
  const processedEffects = Object.keys(runtime.getProcessedEffects('A1'));
  assert.equal(processedEffects.length, 1);
  assert.match(processedEffects[0], /^__formulaEffect:[0-9a-f]{8}$/);
});

test('effectPolicy reruns when evaluated inputs change without source formula edits', () => {
  const runtime = createEffectPolicyRuntime({
    A1: '=SET_NAME(@C4, @B1)',
    B1: 'customer_total',
    C4: '42',
  });

  const first = runtime.engine.evaluateCell('sheet-1', 'A1', {});
  runtime.setComputed('A1', first);
  assert.equal(runtime.getSaveCount(), 1);

  runtime.setCellSource('B1', 'customer_total_2');
  const second = runtime.engine.evaluateCell('sheet-1', 'A1', {});
  runtime.setComputed('A1', second);

  assert.equal(second, 'customer_total_2');
  assert.deepEqual(runtime.getNamedCells(), {
    customer_total_2: { sheetId: 'sheet-1', cellId: 'C4' },
  });
  assert.equal(runtime.getSaveCount(), 2);
  assert.equal(Object.keys(runtime.getProcessedEffects('A1')).length, 2);
});

test('effectPolicy rolls back a claim when the formula throws', () => {
  const runtime = createEffectPolicyRuntime({
    A1: '=SET_NAME(@C4, "bad name")',
    C4: '42',
  });

  assert.throws(
    () => runtime.engine.evaluateCell('sheet-1', 'A1', {}),
    /SET_NAME: Name must start with a letter or _/,
  );
  const operations = runtime.engine.consumeEffectfulFormulaOperations();
  assert.equal(operations.length, 2);
  assert.equal(operations[0].status, 'claimed');
  assert.equal(operations[1].status, 'released');
  assert.equal(operations[1].operationId, operations[0].operationId);
  assert.equal(Object.keys(runtime.getProcessedEffects('A1')).length, 0);
});

test('content attachment formulas are gated once per input', () => {
  const runtime = createEffectPolicyRuntime({
    A1: '=PDF("report.pdf", @B1)',
    B1: 'First draft',
  });

  const first = runtime.engine.evaluateCell('sheet-1', 'A1', {});
  runtime.setComputed('A1', first);
  const second = runtime.engine.evaluateCell('sheet-1', 'A1', {});

  assert.equal(second, first);
  assert.match(first, /^__ATTACHMENT__:/);
  assert.equal(Object.keys(runtime.getProcessedEffects('A1')).length, 1);

  runtime.setCellSource('B1', 'Second draft');
  const third = runtime.engine.evaluateCell('sheet-1', 'A1', {});

  assert.notEqual(third, first);
  assert.match(third, /Second draft/);
  assert.equal(Object.keys(runtime.getProcessedEffects('A1')).length, 2);
});

test('effectPolicy retries orphan pending generated image attachments', () => {
  const orphanPending =
    '__ATTACHMENT__:{"name":"make-a-logo-for-pet-shop-for.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image..."}';
  const runtime = createImageEffectRuntime(orphanPending);

  runtime.engine.evaluateCell('sheet-1', 'A1', {});
  assert.equal(Object.keys(runtime.getProcessedEffects()).length, 1);
  assert.equal(
    runtime.engine.shouldRetryEffectfulFormulaCachedResult(
      'sheet-1',
      'A1',
      orphanPending,
    ),
    true,
  );
  runtime.resetImageRequestCount();
  runtime.setComputed('A1', orphanPending);
  runtime.engine.evaluateCell('sheet-1', 'A1', {});

  assert.equal(runtime.getImageRequestCount(), 1);
  assert.equal(Object.keys(runtime.getProcessedEffects()).length, 1);
});

test('effectPolicy keeps started generated image placeholders gated', () => {
  const startedPending =
    '__ATTACHMENT__:{"name":"make-a-logo-for-pet-shop-for.png","type":"image/png","content":"","generated":true,"pending":true,"statusText":"Generating image...","startedAt":"2026-05-20T00:00:00.000Z"}';
  const runtime = createImageEffectRuntime(startedPending);

  runtime.engine.evaluateCell('sheet-1', 'A1', {});
  runtime.resetImageRequestCount();
  runtime.setComputed('A1', startedPending);
  runtime.engine.evaluateCell('sheet-1', 'A1', {});

  assert.equal(runtime.getImageRequestCount(), 0);
  assert.equal(Object.keys(runtime.getProcessedEffects()).length, 1);
});

test('registered side-effect formulas declare effectPolicy metadata', () => {
  const formulasByName = new Map(
    getRegisteredFormulas().map((formula) => [formula.name, formula]),
  );
  [
    'SET_NAME',
    'RUN_AT',
    'RUN_ON',
    'CONFIRM',
    'INTERACT',
    'SHORT',
    'SHORT_STATS',
    'PDF',
    'DOCX',
    'XLS',
    'FILE',
    'IMAGE',
    'VIDEO',
    'AUDIO',
    'BRAINSTORM',
    'PERSON',
    'SMS',
    'CALL',
    'INSTAGRAM_POST',
    'INSTAGRAM_COMMENTS',
    'INSTAGRAM_COMMENT',
    'LINKEDIN_POST',
    'PLACES',
    'DRIVE_FILE',
    'CARD',
    'REVOLUT_FREEZE_CARD',
    'WISE_CREATE_CARD_ORDER',
  ].forEach((name) => {
    assert.equal(
      formulasByName.get(name) &&
        formulasByName.get(name).effectPolicy &&
        formulasByName.get(name).effectPolicy.oncePerInput,
      true,
      `${name} should be gated by effectPolicy`,
    );
  });
});

test('all channel formulas are gated by effectPolicy metadata', () => {
  const formulas = getRegisteredFormulas();
  const manifest = getRegisteredFormulaManifest();
  formulas.forEach((formula, index) => {
    const file = String((manifest[index] && manifest[index].file) || '');
    if (!file.startsWith('channel/')) return;
    assert.equal(
      formula.effectPolicy && formula.effectPolicy.oncePerInput,
      true,
      `${formula.name} from ${file} should be gated by effectPolicy`,
    );
  });
});

test('built-in formulas without effectPolicy are explicitly pure, volatile, or domain-cached', () => {
  const allowedUngatedBuiltIns = new Set([
    'ABS',
    'AND',
    'AVERAGE',
    'COUNT',
    'COUNTA',
    'COUNTIF',
    'DATE',
    'DATEDIF',
    'DATEVALUE',
    'DAY',
    'EDATE',
    'EOMONTH',
    'FILTER',
    'HOUR',
    'IF',
    'IFERROR',
    'INDEX',
    'LEFT',
    'LEN',
    'LOWER',
    'MATCH',
    'MAX',
    'MIN',
    'MINUTE',
    'MONTH',
    'NEWFORMULA',
    'NOW',
    'OR',
    'RIGHT',
    'ROUND',
    'SECOND',
    'SELECT',
    'SPEAK',
    'SUM',
    'SUMIF',
    'TIME',
    'TIMEVALUE',
    'TODAY',
    'TRIM',
    'UPPER',
    'VECLOOKUPS',
    'VECSEARCH',
    'VLOOKUP',
    'WEEKDAY',
    'WEEKNUM',
    'XLOOKUP',
    'YEAR',
  ]);
  const formulas = getRegisteredFormulas();
  const manifest = getRegisteredFormulaManifest();
  formulas.forEach((formula, index) => {
    const file = String((manifest[index] && manifest[index].file) || '');
    if (file.startsWith('channel/')) return;
    if (formula.effectPolicy && formula.effectPolicy.oncePerInput) return;
    assert.equal(
      allowedUngatedBuiltIns.has(formula.name),
      true,
      `${formula.name} should either declare effectPolicy or be added to the explicit ungated inventory`,
    );
  });
});
