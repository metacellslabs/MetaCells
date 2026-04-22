import test from 'node:test';
import assert from 'node:assert/strict';

function createFormulaEngine(cells) {
  return import('../imports/engine/formula-engine.js').then(({ FormulaEngine }) => {
    const storageService = {
      getCellValue(sheetId, cellId) {
        void sheetId;
        return cells[cellId] || '';
      },
      getCellMeta() {
        return null;
      },
      getCellState() {
        return 'resolved';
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
      {},
      () => [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
      Object.keys(cells),
    );
  });
}

function createRuntimeCellParser() {
  return function parseCellId(cellId) {
    const match = /^\$?([A-Za-z]+)\$?([0-9]+)$/.exec(String(cellId || ''));
    if (!match) return null;
    return {
      col: columnLabelToIndex(match[1].toUpperCase()),
      row: Number.parseInt(match[2], 10),
    };
  };
}

function columnLabelToIndex(label) {
  let result = 0;
  for (let index = 0; index < label.length; index += 1) {
    result = result * 26 + (label.charCodeAt(index) - 64);
  }
  return result;
}

function columnIndexToLabel(index) {
  let value = index;
  let label = '';
  while (value > 0) {
    const rem = (value - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    value = Math.floor((value - 1) / 26);
  }
  return label;
}

test('FormulaEngine collects dependencies for formulas with absolute cell references', async () => {
  const formulaEngine = await createFormulaEngine({
    A1: '=@C$7',
    A2: '=@$C7',
    A3: '=@$C$7',
    A4: '=SUM(B$2:B$3)',
    A5: "='Sheet 1'!$C$7",
    B2: '11',
    B3: '12',
    C7: '13',
  });

  const a1Deps = formulaEngine.collectCellDependencies('sheet-1', 'A1');
  const a2Deps = formulaEngine.collectCellDependencies('sheet-1', 'A2');
  const a3Deps = formulaEngine.collectCellDependencies('sheet-1', 'A3');
  const a4Deps = formulaEngine.collectCellDependencies('sheet-1', 'A4');
  const a5Deps = formulaEngine.collectCellDependencies('sheet-1', 'A5');

  for (const deps of [a1Deps, a2Deps, a3Deps, a5Deps]) {
    assert.ok(
      deps.some((item) => item.sheetId === 'sheet-1' && item.cellId === 'C7'),
    );
  }
  assert.ok(
    a4Deps.some((item) => item.sheetId === 'sheet-1' && item.cellId === 'B2'),
  );
  assert.ok(
    a4Deps.some((item) => item.sheetId === 'sheet-1' && item.cellId === 'B3'),
  );
});

test('dependency hint collection keeps absolute references normalized', async () => {
  const { collectDependencyHintsFromRaw } = await import(
    '../imports/ui/metacell/runtime/selection-dependency-runtime.js'
  );

  const app = {
    activeSheetId: 'sheet-1',
    findSheetIdByName(name) {
      if (name === 'Sheet 2') return 'sheet-2';
      return '';
    },
    parseCellId: createRuntimeCellParser(),
    columnIndexToLabel,
    formulaEngine: null,
  };

  const hints = collectDependencyHintsFromRaw(
    app,
    '=SUM(@$B$2:B$3, @C$7, @\'Sheet 2\'!$D$4)',
  );

  assert.deepStrictEqual(hints.cells, [
    { sheetId: 'sheet-1', cellId: 'B2' },
    { sheetId: 'sheet-1', cellId: 'B3' },
    { sheetId: 'sheet-2', cellId: 'D4' },
    { sheetId: 'sheet-1', cellId: 'C7' },
  ]);
  assert.deepStrictEqual(hints.namedRefs, []);
});

test('recalc target normalization accepts absolute references', async () => {
  const formulaEngine = await createFormulaEngine({
    A1: '1',
    C7: '2',
  });

  assert.equal(formulaEngine.normalizeRecalcTarget('A1', '$C$7'), 'C7');
  assert.deepStrictEqual(
    formulaEngine.normalizeUpdateTarget('sheet-1', 'A1', '@$C$7'),
    { sheetId: 'sheet-1', cellId: 'C7' },
  );
});

test('AI prompt dependencies normalize absolute references', async () => {
  const formulaEngine = await createFormulaEngine({
    A1: '=AI("summarize @C$7 and @$B$2:@B$3 and @\'Sheet 1\'!$D$4")',
    B2: '11',
    B3: '12',
    C7: '13',
    D4: '14',
  });

  const dependencies = formulaEngine.collectAIPromptDependencies(
    'sheet-1',
    'summarize @C$7 and @$B$2:B$3 and @\'Sheet 1\'!$D$4',
  );

  assert.ok(
    dependencies.some(
      (item) =>
        item.kind === 'cell' &&
        item.sheetId === 'sheet-1' &&
        item.cellId === 'C7',
    ),
  );
  assert.ok(
    dependencies.some(
      (item) =>
        item.kind === 'region' &&
        item.sheetId === 'sheet-1' &&
        item.startCellId === 'B2' &&
        item.endCellId === 'B3',
    ),
  );
  assert.ok(
    dependencies.some(
      (item) =>
        item.kind === 'cell' &&
        item.sheetId === 'sheet-1' &&
        item.cellId === 'D4',
    ),
  );
});

test('parser keeps absolute mention refs as cells instead of partial named refs', async () => {
  const formulaEngine = await createFormulaEngine({
    C7: '13',
    D4: '14',
  });

  assert.equal(formulaEngine.preprocessFormula('=@C$7', 'A1'), '=mentionRef("C7")');
  assert.equal(
    formulaEngine.interpolateMentionsInStringContent(
      "x @C$7 y @'Sheet 1'!$D$4 z",
    ),
    '("x "+String(mentionRef("C7"))+" y "+String(mentionSheetRef("Sheet 1","D4"))+" z")',
  );
});
