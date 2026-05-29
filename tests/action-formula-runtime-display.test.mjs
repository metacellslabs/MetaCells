import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveActionFormulaInvocation } from '../imports/api/actions/formula-runtime.js';

test('resolved CONFIRM requests display stable archive labels', async () => {
  const confirmed = await resolveActionFormulaInvocation({
    kind: 'confirm',
    statusText: 'Approve launch',
    ensureRequest() {
      return {
        kind: 'confirm',
        status: 'confirmed',
        payload: { title: 'Approve launch' },
        result: { booleanValue: true },
      };
    },
  });
  const rejected = await resolveActionFormulaInvocation({
    kind: 'confirm',
    statusText: 'Approve launch',
    ensureRequest() {
      return {
        kind: 'confirm',
        status: 'cancelled',
        payload: { title: 'Approve launch' },
        result: { booleanValue: false },
      };
    },
  });

  assert.equal(confirmed.displayValue, 'Confirmed');
  assert.equal(rejected.displayValue, 'Rejected');
  assert.equal(confirmed.computedValue, true);
  assert.equal(rejected.computedValue, false);
});

test('pending CONFIRM requests display action title when present', async () => {
  const result = await resolveActionFormulaInvocation({
    kind: 'confirm',
    title: 'Approve launch',
    statusText: 'Waiting for confirmation',
    ensureRequest() {
      return {
        kind: 'confirm',
        status: 'pending',
        statusText: 'Waiting for confirmation',
        payload: { title: 'Approve launch' },
      };
    },
  });

  assert.equal(result.pending, true);
  assert.equal(result.displayValue, 'Approve launch');
});
