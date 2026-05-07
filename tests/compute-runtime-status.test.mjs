import test from 'node:test';
import assert from 'node:assert/strict';

import {
  deriveCellComputeRuntimeStatus,
  isFormulaLikeSource,
} from '../imports/lib/compute-runtime-status.js';

test('deriveCellComputeRuntimeStatus marks newer source versions stale', () => {
  const status = deriveCellComputeRuntimeStatus({
    rawValue: '=A1',
    persistedState: 'resolved',
    sourceVersion: 3,
    computedVersion: 2,
    dependencyVersion: 3,
  });

  assert.equal(status.status, 'stale');
  assert.equal(status.reason, 'source-version-newer-than-computed');
});

test('deriveCellComputeRuntimeStatus treats dependency signature mismatch as stale', () => {
  const status = deriveCellComputeRuntimeStatus({
    rawValue: '=A1',
    persistedState: 'resolved',
    sourceVersion: 3,
    computedVersion: 3,
    dependencyVersion: 3,
    dependencySignature: 'old',
    expectedDependencySignature: 'new',
  });

  assert.equal(status.status, 'stale');
  assert.equal(status.reason, 'dependency-signature-mismatch');
});

test('deriveCellComputeRuntimeStatus keeps pending and error authoritative while shadowing', () => {
  assert.equal(
    deriveCellComputeRuntimeStatus({
      rawValue: '=A1',
      persistedState: 'pending',
      sourceVersion: 1,
      computedVersion: 1,
      dependencyVersion: 1,
    }).status,
    'pending',
  );
  assert.equal(
    deriveCellComputeRuntimeStatus({
      rawValue: '=A1',
      persistedState: 'resolved',
      error: '#ERROR',
      sourceVersion: 1,
      computedVersion: 1,
      dependencyVersion: 1,
    }).status,
    'error',
  );
});

test('isFormulaLikeSource recognizes AI meta formulas without relying on display text', () => {
  assert.equal(isFormulaLikeSource('summarize @A1', { ai: { resultMode: 'value' } }), true);
  assert.equal(isFormulaLikeSource('...', null), false);
});
