import test from 'node:test';
import assert from 'node:assert/strict';

import { FormulaEngine } from '../imports/engine/formula-engine.js';

function createFormulaEngine(
  cells,
  cellIds = Object.keys(cells || {}),
  { namedCells = {}, aiService = null, displayValues = {} } = {},
) {
  const normalizedCells = cells && typeof cells === 'object' ? cells : {};
  const normalizedNamedCells =
    namedCells && typeof namedCells === 'object' ? namedCells : {};
  const normalizedDisplayValues =
    displayValues && typeof displayValues === 'object' ? displayValues : {};
  const storageService = {
    getCellValue(_sheetId, cellId) {
      return normalizedCells[String(cellId || '').toUpperCase()] || '';
    },
    getCellDisplayValue(_sheetId, cellId) {
      const normalizedCellId = String(cellId || '').toUpperCase();
      return Object.prototype.hasOwnProperty.call(
        normalizedDisplayValues,
        normalizedCellId,
      )
        ? normalizedDisplayValues[normalizedCellId]
        : normalizedCells[normalizedCellId] || '';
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
    resolveNamedCell(name) {
      return normalizedNamedCells[String(name || '').trim()] || null;
    },
  };
  return new FormulaEngine(
    storageService,
    aiService || {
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

test('FormulaEngine reports dotted reference chains as formula syntax errors', () => {
  const formulaEngine = createFormulaEngine(
    {
      B3: 'Director',
      B4: 'Producer',
      B5: 'Editor',
      D3: 'Festival short film brief',
      E1: '=BRAINSTORM("Prepare a short film shoot", @D3.@B3:B5)',
    },
    ['B3', 'B4', 'B5', 'D3', 'E1'],
    {
      aiService: {
        getMode() {
          return 'auto';
        },
        ask() {
          return 'not called';
        },
      },
    },
  );

  assert.throws(
    () => formulaEngine.evaluateCell('sheet-1', 'E1', {}),
    /Formula syntax error: Use commas to separate formula arguments or array items; "\." cannot join references\./,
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

test('plain text cells expand resolvable mentions before VIDEO consumes @A1', () => {
  let capturedPrompt = '';
  const formulaEngine = createFormulaEngine(
    {
      A1: 'my name is @name',
      B1: '=VIDEO(@A1)',
      C1: 'Ada',
    },
    ['A1', 'B1', 'C1'],
    {
      namedCells: {
        name: {
          sheetId: 'sheet-1',
          cellId: 'C1',
        },
      },
      aiService: {
        getMode() {
          return 'auto';
        },
        generateVideoAttachment(prompt) {
          capturedPrompt = prompt;
          return '__ATTACHMENT__:{"name":"b1.mp4","type":"video/mp4","pending":true}';
        },
      },
    },
  );

  const result = formulaEngine.evaluateCell('sheet-1', 'B1', {});

  assert.strictEqual(
    result,
    '__ATTACHMENT__:{"name":"b1.mp4","type":"video/mp4","pending":true}',
  );
  assert.strictEqual(capturedPrompt, 'my name is Ada');
});

test('plain text cells keep unknown mentions as literal text', () => {
  const formulaEngine = createFormulaEngine(
    {
      A1: 'my name is @unknown',
    },
    ['A1'],
  );

  assert.strictEqual(
    formulaEngine.evaluateCell('sheet-1', 'A1', {}),
    'my name is @unknown',
  );
});

test('plain text mention expansion flows into IMAGE and SPEAK formulas', () => {
  let imagePrompt = '';
  const formulaEngine = createFormulaEngine(
    {
      A1: 'portrait of @name',
      B1: '=IMAGE(@A1)',
      B2: '=SPEAK(@A1)',
      C1: 'Ada',
    },
    ['A1', 'B1', 'B2', 'C1'],
    {
      namedCells: {
        name: {
          sheetId: 'sheet-1',
          cellId: 'C1',
        },
      },
      aiService: {
        getMode() {
          return 'auto';
        },
        generateImageAttachment(prompt) {
          imagePrompt = prompt;
          return '__ATTACHMENT__:{"name":"b1.png","type":"image/png","pending":true}';
        },
      },
    },
  );

  assert.strictEqual(
    formulaEngine.evaluateCell('sheet-1', 'B1', {}),
    '__ATTACHMENT__:{"name":"b1.png","type":"image/png","pending":true}',
  );
  assert.strictEqual(imagePrompt, 'portrait of Ada');
  assert.strictEqual(
    formulaEngine.evaluateCell('sheet-1', 'B2', {}),
    'portrait of Ada',
  );
});

test('generated attachment filenames do not become IMAGE prompts', () => {
  let imagePrompt = 'not-called';
  const generatedAttachment =
    '__ATTACHMENT__:{"name":"f8.png","type":"image/png","content":"","contentArtifactId":"prompt-artifact","generated":true}';
  const formulaEngine = createFormulaEngine(
    {
      F8: generatedAttachment,
      G8: '=IMAGE(@F8)',
    },
    ['F8', 'G8'],
    {
      displayValues: {
        F8: 'f8.png',
      },
      aiService: {
        getMode() {
          return 'auto';
        },
        generateImageAttachment(prompt) {
          imagePrompt = prompt;
          return '__ATTACHMENT__:{"name":"g8.png","type":"image/png","pending":true}';
        },
      },
    },
  );

  assert.strictEqual(formulaEngine.evaluateCell('sheet-1', 'G8', {}), '');
  assert.strictEqual(imagePrompt, 'not-called');
});

test('plain text mention expansion flows into PDF and DOCX content refs', () => {
  const formulaEngine = createFormulaEngine(
    {
      A1: 'my name is @name',
      B1: '=PDF("profile.pdf", A1)',
      B2: '=DOCX("profile.docx", A1)',
      C1: 'Ada',
    },
    ['A1', 'B1', 'B2', 'C1'],
    {
      namedCells: {
        name: {
          sheetId: 'sheet-1',
          cellId: 'C1',
        },
      },
    },
  );

  assert.match(
    formulaEngine.evaluateCell('sheet-1', 'B1', {}),
    /"content":"my name is Ada"/,
  );
  assert.match(
    formulaEngine.evaluateCell('sheet-1', 'B2', {}),
    /"content":"my name is Ada"/,
  );
});
