import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';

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
      return { sourceVersion: 7 };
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

test('BRAINSTORM normalizes range materials and participants into a bounded prompt', () => {
  let capturedPrompt = '';
  let capturedOptions = null;
  const engine = createFormulaEngine(
    {
      A1: 'Cost reviewer',
      A2: 'Product reviewer',
      B1: 'Launch in May',
      B2: 'Budget cap is 1000 EUR',
      C1: '=BRAINSTORM("Pick launch plan", B1:B2, A1:A2, "rounds=2; outcome=decision memo")',
    },
    {
      getMode() {
        return 'auto';
      },
      ask(prompt, options) {
        capturedPrompt = prompt;
        capturedOptions = options;
        return 'Use the May launch with the budget cap.';
      },
    },
  );

  assert.equal(
    engine.evaluateCell('sheet-1', 'C1', {}),
    'Use the May launch with the budget cap.',
  );
  assert.match(capturedPrompt, /Goal:\nPick launch plan/);
  assert.match(capturedPrompt, /Participants:\n1\. A1: Cost reviewer\n2\. A2: Product reviewer/);
  assert.match(capturedPrompt, /Materials:\n1\. B1: Launch in May\n2\. B2: Budget cap is 1000 EUR/);
  assert.match(capturedPrompt, /bounded 2-cycle coordinator-guided brainstorm/);
  assert.equal(capturedOptions.queueMeta.formulaKind, 'brainstorm');
  assert.equal(capturedOptions.queueMeta.outputFormat, 'text');
  assert.equal(capturedOptions.queueMeta.sourceCellId, 'C1');
  assert.equal(capturedOptions.queueMeta.sourceVersion, 7);
  assert.equal(capturedOptions.queueMeta.brainstorm.goal, 'Pick launch plan');
  assert.equal(capturedOptions.queueMeta.brainstorm.materialCount, 2);
  assert.equal(capturedOptions.queueMeta.brainstorm.participantCount, 2);
  assert.equal(capturedOptions.queueMeta.brainstorm.rounds, 2);
  assert.equal(capturedOptions.queueMeta.brainstorm.guidanceScale, 2);
  assert.deepEqual(
    capturedOptions.queueMeta.brainstorm.participants.map((item) => item.label),
    ['A1', 'A2'],
  );
  assert.deepEqual(
    capturedOptions.queueMeta.brainstorm.materials.map((item) => item.label),
    ['B1', 'B2'],
  );
  assert.deepEqual(capturedOptions.queueMeta.dependencies, [
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B1' },
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'B2' },
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'A1' },
    { kind: 'cell', sheetId: 'sheet-1', cellId: 'A2' },
  ]);
});

test('BRAINSTORM supports omitted materials by treating the second argument as participants', () => {
  let capturedPrompt = '';
  const engine = createFormulaEngine(
    {
      A1: 'Skeptic',
      A2: 'Optimist',
      C1: '=BRAINSTORM("Should we ship?", A1:A2)',
    },
    {
      getMode() {
        return 'auto';
      },
      ask(prompt) {
        capturedPrompt = prompt;
        return 'Ship after one blocker is resolved.';
      },
    },
  );

  assert.equal(
    engine.evaluateCell('sheet-1', 'C1', {}),
    'Ship after one blocker is resolved.',
  );
  assert.match(capturedPrompt, /Participants:\n1\. A1: Skeptic\n2\. A2: Optimist/);
  assert.match(capturedPrompt, /Materials:\n- none/);
});

test('BRAINSTORM supports omitted materials while keeping config as third argument', () => {
  let capturedPrompt = '';
  let capturedOptions = null;
  const engine = createFormulaEngine(
    {
      A1: 'Skeptic',
      A2: 'Optimist',
      C1: '=BRAINSTORM("Should we ship?", A1:A2, "rounds=3; guidanceScale=4")',
    },
    {
      getMode() {
        return 'auto';
      },
      ask(prompt, options) {
        capturedPrompt = prompt;
        capturedOptions = options;
        return 'Ship after one blocker is resolved.';
      },
    },
  );

  assert.equal(
    engine.evaluateCell('sheet-1', 'C1', {}),
    'Ship after one blocker is resolved.',
  );
  assert.match(capturedPrompt, /Participants:\n1\. A1: Skeptic\n2\. A2: Optimist/);
  assert.match(capturedPrompt, /Materials:\n- none/);
  assert.match(capturedPrompt, /bounded 3-cycle coordinator-guided brainstorm/);
  assert.equal(capturedOptions.queueMeta.brainstorm.materialCount, 0);
  assert.equal(capturedOptions.queueMeta.brainstorm.participantCount, 2);
  assert.equal(capturedOptions.queueMeta.brainstorm.rounds, 3);
  assert.equal(capturedOptions.queueMeta.brainstorm.guidanceScale, 4);
});

test('BRAINSTORM rejects empty participant lists', () => {
  const engine = createFormulaEngine(
    {
      A1: '',
      C1: '=BRAINSTORM("Should we ship?", A1:A1)',
    },
    {
      getMode() {
        return 'auto';
      },
      ask() {
        return 'not called';
      },
    },
  );

  assert.throws(
    () => engine.evaluateCell('sheet-1', 'C1', {}),
    /BRAINSTORM: participants argument must include at least one value/,
  );
});
