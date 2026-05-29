import test from 'node:test';
import assert from 'node:assert/strict';

import { buildActionFormulaInvocationCacheKey } from '../imports/api/sheets/server/compute.js';

test('buildActionFormulaInvocationCacheKey is stable for equivalent action invocations', () => {
  const keyA = buildActionFormulaInvocationCacheKey({
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'b2',
    invocation: {
      pending: true,
      kind: 'confirm',
      formulaName: 'CONFIRM',
      actorId: 'user-1',
      statusText: 'Waiting for confirmation',
      originLabel: 'sheet-1!B2',
      message: 'Publish this post?',
      media: {
        contentArtifactId: 'artifact-1',
        type: 'image/png',
      },
      deferredAction: {
        formulaName: 'INSTAGRAM_POST',
        source: '=INSTAGRAM_POST(@B1)',
      },
    },
  });
  const keyB = buildActionFormulaInvocationCacheKey({
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'B2',
    invocation: {
      formulaName: 'CONFIRM',
      kind: 'confirm',
      actorId: 'user-1',
      originLabel: 'sheet-1!B2',
      statusText: 'Waiting for confirmation',
      pending: true,
      message: 'Publish this post?',
      deferredAction: {
        source: '=INSTAGRAM_POST(@B1)',
        formulaName: 'INSTAGRAM_POST',
      },
      media: {
        type: 'image/png',
        contentArtifactId: 'artifact-1',
      },
    },
  });

  assert.equal(keyA, keyB);
});

test('buildActionFormulaInvocationCacheKey changes when action cell changes', () => {
  const keyA = buildActionFormulaInvocationCacheKey({
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'B2',
    invocation: {
      kind: 'confirm',
      formulaName: 'CONFIRM',
      message: 'Publish this post?',
    },
  });
  const keyB = buildActionFormulaInvocationCacheKey({
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'B3',
    invocation: {
      kind: 'confirm',
      formulaName: 'CONFIRM',
      message: 'Publish this post?',
    },
  });

  assert.notEqual(keyA, keyB);
});

test('buildActionFormulaInvocationCacheKey changes when action title changes', () => {
  const keyA = buildActionFormulaInvocationCacheKey({
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'B2',
    invocation: {
      kind: 'confirm',
      formulaName: 'CONFIRM',
      message: 'Publish this post?',
      title: 'Approve post',
    },
  });
  const keyB = buildActionFormulaInvocationCacheKey({
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'B2',
    invocation: {
      kind: 'confirm',
      formulaName: 'CONFIRM',
      message: 'Publish this post?',
      title: 'Publish now',
    },
  });

  assert.notEqual(keyA, keyB);
});
