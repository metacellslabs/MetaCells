import test from 'node:test';
import assert from 'node:assert/strict';

import { __testing as wsTesting } from '../server/ws.js';

test('websocket workbook envelopes use monotonic delivery sequence per document', () => {
  wsTesting.resetWorkbookDeliverySequences();

  const first = JSON.parse(
    wsTesting.buildEnvelope({
      type: 'workbook.runtime.updated',
      sheetDocumentId: 'doc-1',
      sequence: 20,
    }),
  );
  const second = JSON.parse(
    wsTesting.buildEnvelope({
      type: 'workbook.ai.completed',
      sheetDocumentId: 'doc-1',
      sequence: 1,
    }),
  );
  const otherDocument = JSON.parse(
    wsTesting.buildEnvelope({
      type: 'workbook.runtime.updated',
      sheetDocumentId: 'doc-2',
      sequence: 100,
    }),
  );

  assert.equal(first.sequence, 1);
  assert.equal(first.event.sequence, 1);
  assert.equal(first.event.publisherSequence, 20);
  assert.equal(second.sequence, 2);
  assert.equal(second.event.sequence, 2);
  assert.equal(second.event.publisherSequence, 1);
  assert.equal(otherDocument.sequence, 1);
  assert.equal(otherDocument.event.sequence, 1);
  assert.equal(otherDocument.event.publisherSequence, 100);
});
