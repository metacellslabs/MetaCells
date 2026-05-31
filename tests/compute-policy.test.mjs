import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeComputePolicy } from '../imports/lib/compute-policy.js';

test('normalizeComputePolicy derives changed closure for raw edit mutations', () => {
  assert.deepEqual(
    normalizeComputePolicy({
      reason: 'raw-edit',
      localMutation: true,
      hasExplicitTargets: true,
    }),
    {
      reason: 'raw-edit',
      mutationKind: 'source-edit',
      allowAsyncStart: true,
      forceRefreshAI: false,
      manualTriggerAI: false,
      waitForAsync: false,
      expectedRevisionPolicy: 'latest',
      targetPolicy: 'changed-closure',
      authorityMode: 'workbookGraph',
    },
  );
});

test('normalizeComputePolicy accepts explicit CalcGraph authority mode', () => {
  const policy = normalizeComputePolicy({
    reason: 'manual-update',
    hasExplicitTargets: true,
    authorityMode: 'calcGraphAuthoritative',
    targetPolicy: 'changed-closure',
    manualTriggerAI: true,
  });

  assert.equal(policy.authorityMode, 'calcGraphAuthoritative');
  assert.equal(policy.targetPolicy, 'changed-closure');
  assert.equal(policy.forceRefreshAI, true);
  assert.equal(policy.manualTriggerAI, true);
});

test('normalizeComputePolicy scopes manual AI runs to explicit targets', () => {
  const policy = normalizeComputePolicy({
    reason: 'manual-ai',
    localMutation: true,
    hasExplicitTargets: true,
    manualTriggerAI: true,
  });

  assert.equal(policy.targetPolicy, 'explicit-targets');
  assert.equal(policy.forceRefreshAI, true);
  assert.equal(policy.manualTriggerAI, true);
});

test('normalizeComputePolicy falls back for invalid policy fields', () => {
  const policy = normalizeComputePolicy({
    reason: 'startup',
    targetPolicy: 'not-real',
    authorityMode: 'not-real',
  });

  assert.equal(policy.targetPolicy, 'active-sheet');
  assert.equal(policy.authorityMode, 'workbookGraph');
});
