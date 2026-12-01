import test from 'node:test';
import assert from 'node:assert/strict';

import {
  collectCanonicalFormulaDependencies,
  collectExplicitMentionTokens,
  collectLocalFormulaCellReferences,
  expandCanonicalCellRange,
} from '../imports/lib/formula-dependency-parser.js';

test('shared formula dependency parser keeps canonical mention tokens', () => {
  const tokens = collectExplicitMentionTokens(
    "=@A1 + _@B2 + @C3:C4 + @'Input Data'!D5 + @Customer",
  );

  assert.deepEqual(
    tokens.map((token) => ({
      kind: token.kind,
      displayToken: token.displayToken,
      rawMode: token.rawMode,
    })),
    [
      { kind: 'plain', displayToken: '@A1', rawMode: false },
      { kind: 'plain', displayToken: '@B2', rawMode: true },
      { kind: 'region', displayToken: '@C3:C4', rawMode: false },
      {
        kind: 'sheet-cell',
        displayToken: "@'Input Data'!D5",
        rawMode: false,
      },
      { kind: 'plain', displayToken: '@Customer', rawMode: false },
    ],
  );
});

test('shared formula dependency parser ignores cell-looking text inside strings', () => {
  assert.deepEqual(
    collectLocalFormulaCellReferences('A1 + "B2 is a label" + $C$3 + @D4'),
    ['A1', 'C3'],
  );
});

test('shared formula dependency parser expands canonical mention ranges', () => {
  assert.deepEqual(expandCanonicalCellRange('B2', 'C3'), [
    'B2',
    'C2',
    'B3',
    'C3',
  ]);

  const dependencies = collectCanonicalFormulaDependencies(
    '=@A1 + @B2:B3 + @Customer',
    { currentSheetId: 'main' },
  );
  assert.deepEqual(
    dependencies.map((dependency) =>
      dependency.kind === 'cell'
        ? `${dependency.sheetId}:${dependency.cellId}`
        : `${dependency.kind}:${dependency.name}`,
    ),
    ['main:A1', 'main:B2', 'main:B3', 'named-ref:Customer'],
  );
});
