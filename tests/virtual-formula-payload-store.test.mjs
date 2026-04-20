import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  externalizeVirtualFormulaCheckpointPayloadValue,
  externalizeVirtualFormulaPayloadValue,
  externalizeVirtualFormulaStepOutputValue,
  hydrateVirtualFormulaRunCheckpointRecord,
  hydrateVirtualFormulaRunRecord,
  hydrateVirtualFormulaRunStepRecord,
  parseVirtualFormulaPayloadRef,
} from '../imports/api/virtual-formulas/payload-store.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('virtual formula runtime payload store externalizes and hydrates large terminal payloads', async () => {
  await connectTestDb();

  const largePayload = {
    text: 'payload-body-'.repeat(256),
    nested: {
      items: Array.from({ length: 6 }, (_, index) => ({
        index,
        value: `item-${index}-` + 'x'.repeat(240),
      })),
    },
  };

  const compactResultPatch = await externalizeVirtualFormulaPayloadValue(
    largePayload,
    {
      ownerType: 'virtual-formula-run',
      ownerId: 'test-run-1',
      fieldKey: 'resultPatch',
    },
  );
  const ref = parseVirtualFormulaPayloadRef(compactResultPatch);
  assert.ok(ref);
  assert.equal(ref.ownerType, 'virtual-formula-run');
  assert.equal(ref.ownerId, 'test-run-1');
  assert.equal(ref.fieldKey, 'resultPatch');

  const hydratedRun = await hydrateVirtualFormulaRunRecord({
    _id: 'test-run-1',
    resultPatch: compactResultPatch,
  });
  assert.deepEqual(hydratedRun.resultPatch, largePayload);

  const compactOutput = await externalizeVirtualFormulaPayloadValue(largePayload, {
    ownerType: 'virtual-formula-step',
    ownerId: 'test-step-1',
    fieldKey: 'output',
  });
  const hydratedStep = await hydrateVirtualFormulaRunStepRecord({
    _id: 'test-step-1',
    output: compactOutput,
  });
  assert.deepEqual(hydratedStep.output, largePayload);

  const compactCheckpointPayload = await externalizeVirtualFormulaPayloadValue(
    largePayload,
    {
      ownerType: 'virtual-formula-checkpoint',
      ownerId: 'test-checkpoint-1',
      fieldKey: 'payload',
    },
  );
  const hydratedCheckpoint = await hydrateVirtualFormulaRunCheckpointRecord({
    _id: 'test-checkpoint-1',
    payload: compactCheckpointPayload,
  });
  assert.deepEqual(hydratedCheckpoint.payload, largePayload);
});

test('virtual formula runtime payload store keeps small payloads inline', async () => {
  await connectTestDb();

  const smallPayload = { ok: true, text: 'short' };
  const compactPayload = await externalizeVirtualFormulaPayloadValue(smallPayload, {
    ownerType: 'virtual-formula-run',
    ownerId: 'test-run-small',
    fieldKey: 'resultPatch',
  });

  assert.equal(parseVirtualFormulaPayloadRef(compactPayload), null);
  assert.deepEqual(compactPayload, smallPayload);
});

test('virtual formula runtime payload store normalizes previousOutputs refs', async () => {
  await connectTestDb();

  const previousOutput = {
    invocationArgs: ['large-input-'.repeat(300)],
    snapshot: {
      cells: Array.from({ length: 20 }, (_, index) => ({
        cellId: `A${index + 1}`,
        value: 'cell-value-'.repeat(64),
      })),
    },
  };
  const stepOutput = {
    materialized: true,
    previousOutputs: {
      'capture-inputs': previousOutput,
    },
  };

  const compactStepOutput = await externalizeVirtualFormulaStepOutputValue(
    stepOutput,
    {
      runId: 'test-run-previous-outputs',
      stepId: 'materialize-output',
      stepRecordId: 'test-step-previous-outputs',
    },
  );
  assert.ok(
    parseVirtualFormulaPayloadRef(
      compactStepOutput.previousOutputs['capture-inputs'],
    ),
  );

  const hydratedStep = await hydrateVirtualFormulaRunStepRecord({
    _id: 'test-step-previous-outputs',
    output: compactStepOutput,
  });
  assert.deepEqual(
    hydratedStep.output.previousOutputs['capture-inputs'],
    previousOutput,
  );

  const compactCheckpointPayload =
    await externalizeVirtualFormulaCheckpointPayloadValue(
      {
        stepStatus: 'completed',
        output: stepOutput,
      },
      {
        runId: 'test-run-previous-outputs',
        checkpointId: 'test-checkpoint-previous-outputs',
        stepId: 'materialize-output',
      },
    );
  assert.ok(
    parseVirtualFormulaPayloadRef(
      compactCheckpointPayload.output.previousOutputs['capture-inputs'],
    ) || parseVirtualFormulaPayloadRef(compactCheckpointPayload),
  );

  const hydratedCheckpoint = await hydrateVirtualFormulaRunCheckpointRecord({
    _id: 'test-checkpoint-previous-outputs',
    payload: compactCheckpointPayload,
  });
  assert.deepEqual(
    hydratedCheckpoint.payload.output.previousOutputs['capture-inputs'],
    previousOutput,
  );
});
