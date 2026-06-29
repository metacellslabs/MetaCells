import test from 'node:test';
import assert from 'node:assert/strict';

import { __testing } from '../imports/api/operation-runtime/index.js';

test('operation timeline owner resolution stays source-agnostic', () => {
  assert.equal(
    __testing.resolveOperationTimelineOwnerType({
      ownerType: 'mobile-run',
      runId: 'run-1',
    }),
    'virtual-formula-run',
  );
  assert.equal(
    __testing.resolveOperationTimelineOwnerType({
      runId: 'run-2',
    }),
    'virtual-formula-run',
  );
  assert.equal(
    __testing.resolveOperationTimelineOwnerType({
      sheetDocumentId: 'doc-1',
      sheetId: 'sheet-1',
      cellId: 'a1',
    }),
    'workbook-cell',
  );
  assert.equal(__testing.resolveOperationTimelineOwnerType({}), '');
});

test('operation timeline normalizes virtual formula rows', () => {
  const completedAt = new Date('2026-06-20T12:00:00.000Z');
  const row = __testing.normalizeVirtualFormulaOperation({
    _id: 'row-1',
    operationId: 'vfop:abc',
    runId: 'run-1',
    stepId: 'step-2',
    sequence: 2,
    operationKind: 'eval-cell',
    dependsOn: ['step-1', '', null],
    status: 'COMPLETED',
    attemptCount: 3,
    completedAt,
  });

  assert.equal(row.ownerType, 'virtual-formula-run');
  assert.equal(row.ownerId, 'run-1');
  assert.equal(row.operationId, 'vfop:abc');
  assert.deepEqual(row.dependsOn, ['step-1']);
  assert.equal(row.status, 'completed');
  assert.equal(row.attemptCount, 3);
  assert.equal(row.completedAt, completedAt.toISOString());
});

test('operation timeline normalizes workbook cell rows without raw payload', () => {
  const row = __testing.normalizeWorkbookCellOperation({
    _id: 'row-2',
    operationId: 'wbop:def',
    ownerId: 'doc-1:sheet-1:A1',
    sheetDocumentId: 'doc-1',
    sheetId: 'sheet-1',
    cellId: 'a1',
    operationKind: 'workbook-formula-effect',
    sourceOperationId: 'cellop:123',
    operationName: 'set-name',
    sourceCellId: 'a1',
    targetCellId: 'c4',
    payloadHash: 'payload-hash',
    idempotencyStrategy: 'source-version-payload',
    status: 'CLAIMED',
    payload: 'raw value',
  });

  assert.equal(row.ownerType, 'workbook-cell');
  assert.equal(row.ownerId, 'doc-1:sheet-1:A1');
  assert.equal(row.cellId, 'A1');
  assert.equal(row.sourceCellId, 'A1');
  assert.equal(row.targetCellId, 'C4');
  assert.equal(row.status, 'claimed');
  assert.equal(row.payload, undefined);
});

test('operation timeline limit is bounded', () => {
  assert.equal(__testing.clampLimit(0), 100);
  assert.equal(__testing.clampLimit(7), 7);
  assert.equal(__testing.clampLimit(1000), 500);
});
