import test from 'node:test';
import assert from 'node:assert/strict';

import { getAdvanceJobTimeoutDecision } from '../imports/api/virtual-formulas/advance-reconcile.js';

test('advance reconcile does not timeout queued jobs that have not started', () => {
  const nowMs = Date.parse('2026-05-07T12:00:00.000Z');
  const decision = getAdvanceJobTimeoutDecision(
    {
      status: 'queued',
      createdAt: new Date(nowMs - 30_000),
      timeoutMs: 120_000,
    },
    { nowMs },
  );

  assert.equal(decision.timedOut, false);
});

test('advance reconcile times out running jobs from startedAt and configured timeout', () => {
  const nowMs = Date.parse('2026-05-07T12:00:00.000Z');
  const decision = getAdvanceJobTimeoutDecision(
    {
      status: 'running',
      createdAt: new Date(nowMs - 180_000),
      startedAt: new Date(nowMs - 130_001),
      timeoutMs: 120_000,
    },
    { nowMs, graceMs: 5_000 },
  );

  assert.equal(decision.timedOut, true);
  assert.equal(decision.timeoutMs, 120_000);
});

test('advance reconcile ignores running jobs without startedAt', () => {
  const nowMs = Date.parse('2026-05-07T12:00:00.000Z');
  const decision = getAdvanceJobTimeoutDecision(
    {
      status: 'running',
      createdAt: new Date(nowMs - 180_000),
      timeoutMs: 120_000,
    },
    { nowMs, graceMs: 5_000 },
  );

  assert.equal(decision.timedOut, false);
});
