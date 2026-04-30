import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';
import { getRegisteredFormulaManifest } from '../imports/engine/formulas/index.js';

function createFormulaEngine(cells, aiService) {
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
    getCellVersionInfo() {
      return { sourceVersion: 11 };
    },
    resolveNamedCell() {
      return null;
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

test('PERSON is registered as an available built-in formula', () => {
  const manifest = getRegisteredFormulaManifest();
  assert.ok(manifest.some((entry) => entry.name === 'PERSON'));
});
