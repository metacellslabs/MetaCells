import assert from 'node:assert/strict';
import test from 'node:test';

import { FormulaEngine } from '../imports/engine/formula-engine.js';

test('system context @@ mentions are not treated as explicit dependency mentions', () => {
  const engine = new FormulaEngine({});
  const tokens = engine.collectExplicitMentionTokens(
    '@@marketer describe ICPs for @B2 in @industry',
  );
  assert.deepEqual(
    tokens.map((token) => token.displayToken),
    ['@B2', '@industry'],
  );
});

test('text mention expansion uses the shared parser contract', () => {
  const engine = new FormulaEngine({});
  engine.getMentionValue = (sheetId, cellId) => {
    assert.equal(sheetId, 'sheet-1');
    assert.equal(cellId, 'D7');
    return 'пыль в воздухе';
  };

  assert.equal(
    engine.expandResolvableMentionsInTextValue(
      'sheet-1',
      'editorial image of @D7',
      {},
      {},
    ),
    'editorial image of пыль в воздухе',
  );
});
