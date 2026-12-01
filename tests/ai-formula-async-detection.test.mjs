import test from 'node:test';
import assert from 'node:assert/strict';

import { isExplicitAsyncAIFormula } from '../imports/lib/ai-formula.js';

test('attachment AI formulas are treated as explicit async formulas', () => {
  assert.equal(isExplicitAsyncAIFormula('=IMAGE(@D4)', null), true);
  assert.equal(isExplicitAsyncAIFormula('=VIDEO(@D4)', null), true);
  assert.equal(isExplicitAsyncAIFormula('=AUDIO(@D4)', null), true);
  assert.equal(isExplicitAsyncAIFormula('=MUSIC(@D4)', null), true);
  assert.equal(isExplicitAsyncAIFormula('=SAY(@D4)', null), true);
  assert.equal(isExplicitAsyncAIFormula('=PERSON(@D4)', null), true);
  assert.equal(isExplicitAsyncAIFormula('=CREATE_CONTENT(@D4)', null), true);
});

test('non-async formulas are not treated as explicit async formulas', () => {
  assert.equal(isExplicitAsyncAIFormula('=CONFIRM("x")', null), false);
  assert.equal(isExplicitAsyncAIFormula('=SUM(A1:A3)', null), false);
});
