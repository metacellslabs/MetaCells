import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCellRuntimePatch,
  buildFailedFormulaResult,
  buildResolvedFormulaResult,
} from '../imports/lib/runtime-results.js';

test('buildCellRuntimePatch serializes status codes to cell state names', () => {
  assert.deepEqual(
    buildCellRuntimePatch({
      value: '42',
      displayValue: 'Answer',
      sourceVersion: 7,
    }),
    {
      state: 'resolved',
      value: '42',
      displayValue: 'Answer',
      error: '',
      sourceVersion: 7,
    },
  );
});

test('buildCellRuntimePatch treats errors as failed cells', () => {
  assert.deepEqual(
    buildCellRuntimePatch({
      value: 'stale value',
      displayValue: 'stale display',
      error: 'Provider failed',
    }),
    {
      state: 'error',
      value: '#ERROR',
      displayValue: '#ERROR',
      error: 'Provider failed',
    },
  );
});

test('buildCellRuntimePatch keeps explicit existing state when patch has no error', () => {
  assert.deepEqual(
    buildCellRuntimePatch({
      state: 'stale',
      displayValue: 'Waiting',
    }),
    {
      state: 'stale',
      value: '',
      displayValue: 'Waiting',
      error: '',
    },
  );
});

test('formula result factories keep result value separate from cell state', () => {
  assert.deepEqual(
    buildResolvedFormulaResult({
      computedValue: 'post-123',
      displayValue: 'Published post',
      record: { postId: 'post-123' },
    }),
    {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: 'post-123',
      displayValue: 'Published post',
      record: { postId: 'post-123' },
    },
  );

  assert.equal(
    buildFailedFormulaResult({ error: 'Missing token' }).state,
    'error',
  );
  assert.equal(
    buildFailedFormulaResult({ error: 'Missing token' }).computedValue,
    '#ERROR',
  );
});

test('formula result factories preserve structured computed values', () => {
  const attachment = { type: 'application/pdf', downloadUrl: 'https://example.test/file.pdf' };
  assert.deepEqual(
    buildResolvedFormulaResult({
      computedValue: attachment,
      displayValue: 'file.pdf',
    }),
    {
      pending: false,
      state: 'resolved',
      error: '',
      computedValue: attachment,
      displayValue: 'file.pdf',
    },
  );
});
