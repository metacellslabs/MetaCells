import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { connectToDatabase } from '../lib/db.js';
import {
  buildJobPayloadSummary,
  externalizeJobPayloadValue,
  externalizeJobResultValue,
  hydrateJobPayloadValue,
  hydrateJobRecordPayload,
  parseJobPayloadRef,
} from '../imports/api/jobs/payload-store.js';

const appRoot = path.resolve(new URL('..', import.meta.url).pathname);

async function connectTestDb() {
  await connectToDatabase({
    statePath: path.join(appRoot, '.data/sqlite/metacells-state.db'),
    runtimePath: path.join(appRoot, '.data/sqlite/metacells-runtime.db'),
    legacyPath: path.join(appRoot, '.data/sqlite/metacells.db'),
  });
}

test('job payload store externalizes large payloads and keeps queryable summary inline', async () => {
  await connectTestDb();

  const payload = {
    queueMeta: {
      sheetDocumentId: 'workbook-1',
      activeSheetId: 'sheet-1',
      sourceCellId: 'C7',
      sourceVersion: 4,
      formulaKind: 'ask',
      queueIdentity: 'workbook-1:sheet-1:C7:ask',
      ignoredLargeValue: 'x'.repeat(2048),
    },
    runId: 'run-1',
    scheduleId: 'schedule-1',
    binaryArtifactId: 'artifact-1',
    messages: Array.from({ length: 8 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `message-${index}-` + 'x'.repeat(512),
    })),
  };

  const compact = await externalizeJobPayloadValue(payload, {
    ownerType: 'job',
    ownerId: 'job-payload-test-1',
    fieldKey: 'payload',
  });

  const ref = parseJobPayloadRef(compact);
  assert.ok(ref);
  assert.equal(ref.ownerType, 'job');
  assert.equal(ref.ownerId, 'job-payload-test-1');
  assert.equal(ref.fieldKey, 'payload');
  assert.equal(compact.queueMeta.sheetDocumentId, 'workbook-1');
  assert.equal(compact.queueMeta.activeSheetId, 'sheet-1');
  assert.equal(compact.queueMeta.sourceCellId, 'C7');
  assert.equal(compact.queueMeta.sourceVersion, 4);
  assert.equal(compact.queueMeta.ignoredLargeValue, undefined);
  assert.equal(compact.runId, 'run-1');
  assert.equal(compact.scheduleId, 'schedule-1');
  assert.equal(compact.binaryArtifactId, 'artifact-1');
  assert.equal(Object.prototype.hasOwnProperty.call(compact, 'messages'), false);

  const hydratedPayload = await hydrateJobPayloadValue(compact);
  assert.deepEqual(hydratedPayload, payload);

  const hydratedJob = await hydrateJobRecordPayload({
    _id: 'job-payload-test-1',
    payload: compact,
  });
  assert.deepEqual(hydratedJob.payload, payload);
});

test('job payload summary preserves only small query fields', () => {
  const summary = buildJobPayloadSummary({
    queueMeta: {
      sheetDocumentId: 'workbook-2',
      activeSheetId: 'sheet-2',
      sourceCellId: 'B12',
      sourceVersion: 9,
      queueIdentity: 'qid',
      nested: { value: true },
    },
    cacheKey: 'cache-1',
    prompt: 'large prompt should not be indexed inline',
    messages: [{ role: 'user', content: 'large' }],
  });

  assert.deepEqual(summary, {
    queueMeta: {
      sheetDocumentId: 'workbook-2',
      activeSheetId: 'sheet-2',
      sourceCellId: 'B12',
      sourceVersion: 9,
      queueIdentity: 'qid',
    },
    cacheKey: 'cache-1',
  });
});

test('job payload store keeps small payloads inline', async () => {
  await connectTestDb();

  const payload = {
    queueMeta: {
      sheetDocumentId: 'workbook-small',
      activeSheetId: 'sheet-small',
      sourceCellId: 'A1',
    },
    ok: true,
  };
  const compact = await externalizeJobPayloadValue(payload, {
    ownerType: 'job',
    ownerId: 'job-payload-test-small',
    fieldKey: 'payload',
  });

  assert.equal(parseJobPayloadRef(compact), null);
  assert.deepEqual(compact, payload);
});

test('job payload store externalizes large job results without inline summary', async () => {
  await connectTestDb();

  const result = {
    markdown: 'result-body-'.repeat(512),
    rows: Array.from({ length: 12 }, (_, index) => ({
      index,
      content: `row-${index}-` + 'x'.repeat(256),
    })),
  };

  const compactResult = await externalizeJobResultValue(result, {
    ownerType: 'job',
    ownerId: 'job-result-test-1',
  });

  const ref = parseJobPayloadRef(compactResult);
  assert.ok(ref);
  assert.equal(ref.fieldKey, 'result');
  assert.deepEqual(Object.keys(compactResult), ['__jobPayloadRef']);

  const hydratedJob = await hydrateJobRecordPayload({
    _id: 'job-result-test-1',
    result: compactResult,
  });
  assert.deepEqual(hydratedJob.result, result);
});
