import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { getRegisteredFormulaManifest } from '../imports/engine/formulas/index.js';

function createFormulaEngine(cells, aiService, options = {}) {
  const normalizedCells = {};
  Object.keys(cells || {}).forEach((cellId) => {
    normalizedCells[String(cellId || '').toUpperCase()] = cells[cellId];
  });
  const namedCells =
    options && options.namedCells && typeof options.namedCells === 'object'
      ? options.namedCells
      : {};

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
    getCellVersionInfo() {
      return { sourceVersion: 11 };
    },
    resolveNamedCell(name) {
      return namedCells[String(name || '').trim()] || null;
    },
  };

  return new FormulaEngine(
    storageService,
    aiService,
    () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    Object.keys(normalizedCells),
  );
}

test('PERSON creates a queued reusable profile prompt from range materials', () => {
  let capturedPrompt = '';
  let capturedOptions = null;
  const engine = createFormulaEngine(
    {
      A1: 'Pricing strategist for SaaS launch planning',
      B1: 'Target customers are budget-sensitive small teams.',
      B2: 'Avoid annual contracts in the first month.',
      C1: '=PERSON(@A1, B1:B2)',
    },
    {
      getMode() {
        return 'auto';
      },
      ask(prompt, options) {
        capturedPrompt = prompt;
        capturedOptions = options;
        return 'You are a pricing strategist...';
      },
    },
  );

  assert.equal(
    engine.evaluateCell('sheet-1', 'C1', {}),
    'You are a pricing strategist...',
  );
  assert.match(
    capturedPrompt,
    /Create a reusable AI assistant profile\/system prompt/,
  );
  assert.match(
    capturedPrompt,
    /User description\/instructions:\nPricing strategist for SaaS launch planning/,
  );
  assert.match(
    capturedPrompt,
    /1\. B1 \(cell\): Target customers are budget-sensitive small teams\./,
  );
  assert.match(
    capturedPrompt,
    /2\. B2 \(cell\): Avoid annual contracts in the first month\./,
  );
  assert.match(
    capturedOptions.systemPrompt,
    /You create reusable system prompts for MetaCells AI formulas/,
  );
  assert.equal(capturedOptions.queueMeta.formulaKind, 'person');
  assert.equal(capturedOptions.queueMeta.outputFormat, 'text');
  assert.equal(capturedOptions.queueMeta.sourceCellId, 'C1');
  assert.equal(capturedOptions.queueMeta.sourceVersion, 11);
  assert.equal(
    capturedOptions.queueMeta.personProfile.description,
    'Pricing strategist for SaaS launch planning',
  );
  assert.equal(capturedOptions.queueMeta.personProfile.materialCount, 2);
  assert.deepEqual(capturedOptions.queueMeta.dependencies, [
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B1' },
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B2' },
  ]);
});

test('PERSON expands and records named refs inside string descriptions', () => {
  let capturedPrompt = '';
  let capturedOptions = null;
  const dependencyCollector = {
    cells: [],
    namedRefs: [],
    addCell(sheetId, cellId) {
      this.cells.push({ sheetId, cellId });
    },
    addNamedRef(name) {
      this.namedRefs.push(name);
    },
    snapshot() {
      return {
        cells: this.cells.slice(),
        namedRefs: this.namedRefs.slice(),
      };
    },
  };
  const engine = createFormulaEngine(
    {
      B3: 'Industrial Water Treatment',
      H1: '=PERSON("YC founder with experience in the industry: @industry")',
    },
    {
      getMode() {
        return 'auto';
      },
      ask(prompt, options) {
        capturedPrompt = prompt;
        capturedOptions = options;
        return 'You are an industrial water strategist...';
      },
    },
    {
      namedCells: {
        industry: {
          sheetId: 'sheet-1',
          cellId: 'B3',
        },
      },
    },
  );

  assert.equal(
    engine.evaluateCell('sheet-1', 'H1', {}, { dependencyCollector }),
    'You are an industrial water strategist...',
  );
  assert.match(capturedPrompt, /industry: Industrial Water Treatment/);
  assert.equal(
    capturedOptions.queueMeta.personProfile.description,
    'YC founder with experience in the industry: Industrial Water Treatment',
  );
  assert.deepEqual(capturedOptions.queueMeta.dependencies, [
    { kind: 'named-ref', name: 'industry' },
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B3' },
  ]);
});

test('PERSON accepts a single referenced material cell as one material item', () => {
  let capturedPrompt = '';
  const engine = createFormulaEngine(
    {
      A1: 'Research analyst',
      B1: 'Use short answers and flag weak evidence.',
      C1: '=PERSON(@A1, @B1)',
    },
    {
      getMode() {
        return 'auto';
      },
      ask(prompt) {
        capturedPrompt = prompt;
        return 'You are a research analyst...';
      },
    },
  );

  assert.equal(
    engine.evaluateCell('sheet-1', 'C1', {}),
    'You are a research analyst...',
  );
  assert.match(
    capturedPrompt,
    /1\. Material 1 \(literal\): Use short answers and flag weak evidence\./,
  );
});

test('effectful PERSON retries cached pending placeholders', () => {
  const engine = createFormulaEngine(
    {
      A1: 'Research analyst',
      C1: '=PERSON(@A1)',
    },
    {
      getMode() {
        return 'auto';
      },
      ask() {
        return '...';
      },
    },
  );

  assert.equal(
    engine.shouldRetryEffectfulFormulaCachedResult('sheet-1', 'C1', '...'),
    true,
  );
  assert.equal(
    engine.shouldRetryEffectfulFormulaCachedResult(
      'sheet-1',
      'C1',
      'Waiting for @A1 to recompute',
    ),
    true,
  );
  assert.equal(
    engine.shouldRetryEffectfulFormulaCachedResult(
      'sheet-1',
      'C1',
      'You are a research analyst.',
    ),
    false,
  );
});

test('effectful PERSON claim ignores processed token when cached value is pending', () => {
  const processed = {};
  const cells = {
    A1: 'Research analyst',
    C1: '=PERSON(@A1)',
  };
  const engine = createFormulaEngine(cells, {
    getMode() {
      return 'auto';
    },
    ask() {
      return '...';
    },
  });
  engine.storageService.getCellComputedValue = (_sheetId, cellId) =>
    String(cellId || '').toUpperCase() === 'C1' ? '...' : '';
  engine.storageService.getCellDisplayValue = (_sheetId, cellId) =>
    String(cellId || '').toUpperCase() === 'C1' ? '...' : '';
  engine.storageService.getCellEffectVersionToken = () => 'version-token';
  engine.storageService.getCellProcessedChannelEventIds = () => processed;
  engine.storageService.setCellRuntimeState = (_sheetId, _cellId, patch) => {
    Object.assign(processed, patch.lastProcessedChannelEventIds || {});
  };

  const first = engine.claimEffectfulFormulaOperation(
    'sheet-1',
    'C1',
    'ai:person',
    { sheetId: 'sheet-1', cellId: 'C1' },
    'payload-hash',
  );
  assert.equal(first.claimed, true);
  const second = engine.claimEffectfulFormulaOperation(
    'sheet-1',
    'C1',
    'ai:person',
    { sheetId: 'sheet-1', cellId: 'C1' },
    'payload-hash',
  );
  assert.equal(second.claimed, true);
});

test('PERSON is registered as an available built-in formula', () => {
  const manifest = getRegisteredFormulaManifest();
  assert.ok(manifest.some((entry) => entry.name === 'PERSON'));
});
