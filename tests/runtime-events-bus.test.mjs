import test from 'node:test';
import assert from 'node:assert/strict';

import {
  publishRuntimeEvent,
  subscribeRuntimeEvents,
} from '../imports/api/runtime-events/memory.js';
import {
  __testing as runtimeEventsJetStreamTesting,
} from '../imports/api/runtime-events/jetstream.js';

test('memory runtime event bus delivers synchronously in-process', () => {
  const events = [];
  const stream = `memory-test-${Date.now()}`;
  const unsubscribe = subscribeRuntimeEvents(stream, (event) => {
    events.push(event);
  });

  try {
    const event = { type: 'workbook.runtime.updated', sheetDocumentId: 'doc-1' };
    const returned = publishRuntimeEvent(stream, event);
    assert.equal(returned, event);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], event);
  } finally {
    unsubscribe();
  }
});

test('JetStream runtime event subject tokens are stable and safe', () => {
  const previousPrefix = process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX;
  process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX = 'metacells.events.test';
  try {
    assert.equal(
      runtimeEventsJetStreamTesting.buildSubject(
        'workbook',
        '363c4c64f658d3b9b20aa24e/sheet-1',
      ),
      'metacells.events.test.workbook.363c4c64f658d3b9b20aa24e_sheet-1',
    );
    assert.equal(
      runtimeEventsJetStreamTesting.buildFilterSubject('server'),
      'metacells.events.test.server.>',
    );
  } finally {
    if (previousPrefix == null) {
      delete process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX;
    } else {
      process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX = previousPrefix;
    }
  }
});
