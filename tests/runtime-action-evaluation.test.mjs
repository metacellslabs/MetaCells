import test from 'node:test';
import assert from 'node:assert/strict';

import { resolvePendingRuntimeActionInvocation } from '../imports/api/sheets/runtime-action-evaluation.js';

test('resolvePendingRuntimeActionInvocation bridges pending INTERACT runtime metadata into an action request', async () => {
  const runtimeMeta = {
    displayValue: 'Waiting for @B7 to recompute',
    actionFormulaInvocation: {
      pending: true,
      kind: 'interact',
      formulaName: 'INTERACT',
      statusText: 'Waiting for review',
      interactionSpec: {
        preview: {
          kind: 'text',
          value: 'Draft preview',
          rawValue: 'Draft preview',
          displayValue: 'Draft preview',
          pending: false,
        },
      },
    },
  };

  let capturedInput = null;
  const result = await resolvePendingRuntimeActionInvocation(runtimeMeta, {
    runId: 'run-1',
    stepId: 'await-external',
    sheetDocumentId: 'sheet-doc-1',
    sheetId: 'sheet-1',
    cellId: 'b7',
    ensureRequest: async (input) => {
      capturedInput = input;
      return {
        _id: 'request-1',
        kind: 'interact',
        requestKey: 'request-key-1',
        inputFingerprint: 'fingerprint-1',
        status: 'pending',
        statusText: 'Waiting for review',
        payload: {
          interaction: {
            preview: {
              kind: 'text',
              value: 'Draft preview',
              rawValue: 'Draft preview',
              displayValue: 'Draft preview',
              pending: false,
            },
          },
        },
      };
    },
  });

  assert.equal(capturedInput.sheetDocumentId, 'sheet-doc-1');
  assert.equal(capturedInput.sheetId, 'sheet-1');
  assert.equal(capturedInput.cellId, 'B7');
  assert.equal(capturedInput.runId, 'run-1');
  assert.equal(capturedInput.stepId, 'await-external');
  assert.equal(result.pending, true);
  assert.equal(result.request._id, 'request-1');
  assert.equal(runtimeMeta.displayValue, 'Waiting for review');
  assert.equal(runtimeMeta.actionFormulaInvocation.pending, true);
  assert.equal(runtimeMeta.actionFormulaInvocation.actionRequestId, 'request-1');
  assert.equal(runtimeMeta.actionFormulaInvocation.requestKey, 'request-key-1');
  assert.equal(runtimeMeta.actionFormulaInvocation.inputFingerprint, 'fingerprint-1');
  assert.equal(runtimeMeta.actionFormulaInvocation.statusText, 'Waiting for review');
  assert.deepStrictEqual(runtimeMeta.actionFormulaInvocation.interactionSpec.preview, {
    kind: 'text',
    value: 'Draft preview',
    rawValue: 'Draft preview',
    displayValue: 'Draft preview',
    pending: false,
  });
});

test('resolvePendingRuntimeActionInvocation leaves runtime metadata untouched when there is no pending action', async () => {
  const runtimeMeta = {
    displayValue: 'ok',
  };

  const result = await resolvePendingRuntimeActionInvocation(runtimeMeta, {
    ensureRequest: async () => {
      throw new Error('ensureRequest should not be called');
    },
  });

  assert.equal(result, null);
  assert.deepStrictEqual(runtimeMeta, {
    displayValue: 'ok',
  });
});
