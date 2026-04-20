import test from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'nats';

import { getDefaultNatsUrl } from '../lib/service-defaults.js';

const RUN_NATS_TESTS = /^(1|true|yes|on)$/i.test(
  String(process.env.METACELLS_TEST_NATS || ''),
);

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForEvent(timeoutMs = 5_000) {
  let timer = null;
  let resolvePromise = null;
  let rejectPromise = null;
  const promise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
    timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for JetStream event after ${timeoutMs} ms`));
    }, timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
  return {
    promise,
    resolve: (value) => {
      if (timer) clearTimeout(timer);
      resolvePromise(value);
    },
    reject: (error) => {
      if (timer) clearTimeout(timer);
      rejectPromise(error);
    },
  };
}

async function cleanupStream(streamName) {
  const nc = await connect({
    servers: getDefaultNatsUrl(),
    name: 'metacells-runtime-events-test-cleanup',
  });
  try {
    const jsm = await nc.jetstreamManager();
    try {
      await jsm.streams.delete(streamName);
    } catch (_error) {}
  } finally {
    await nc.close();
  }
}

test('JetStream runtime events cross process-like module origins', {
  skip: RUN_NATS_TESTS ? false : 'set METACELLS_TEST_NATS=1 to run NATS integration tests',
}, async () => {
  const token = `runtime-events-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const streamName = `METACELLS_EVENTS_TEST_${token.replace(/[^A-Za-z0-9]/g, '_')}`;
  const previousStream = process.env.METACELLS_NATS_EVENTS_STREAM;
  const previousPrefix = process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX;
  let subscriberModule = null;
  let publisherModule = null;
  process.env.METACELLS_NATS_EVENTS_STREAM = streamName;
  process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX = `metacells.tests.${token.replace(/[^A-Za-z0-9]/g, '.')}`;

  try {
    subscriberModule = await import(
      `../imports/api/runtime-events/jetstream.js?subscriber=${token}`
    );
    publisherModule = await import(
      `../imports/api/runtime-events/jetstream.js?publisher=${token}`
    );

    const workbookWaiter = waitForEvent();
    const serverWaiter = waitForEvent();
    const unsubWorkbook = await subscriberModule.subscribeRuntimeEvents(
      'workbook',
      (event) => {
        if (event && event.testToken === token && event.sheetDocumentId === 'doc-live-test') {
          workbookWaiter.resolve(event);
        }
      },
    );
    const unsubServer = await subscriberModule.subscribeRuntimeEvents(
      'server',
      (event) => {
        if (event && event.testToken === token && event.scope === 'jobs') {
          serverWaiter.resolve(event);
        }
      },
    );

    await wait(500);
    await publisherModule.publishRuntimeEvent(
      'workbook',
      {
        type: 'workbook.runtime.updated',
        sheetDocumentId: 'doc-live-test',
        testToken: token,
      },
      { partitionKey: 'doc-live-test' },
    );
    await publisherModule.publishRuntimeEvent(
      'server',
      {
        type: 'jobs.state',
        scope: 'jobs',
        jobId: 'job-live-test',
        testToken: token,
      },
      { partitionKey: 'jobs' },
    );

    assert.equal((await workbookWaiter.promise).type, 'workbook.runtime.updated');
    assert.equal((await serverWaiter.promise).type, 'jobs.state');
    unsubWorkbook();
    unsubServer();
  } finally {
    if (subscriberModule && typeof subscriberModule.closeRuntimeEventsForTest === 'function') {
      await subscriberModule.closeRuntimeEventsForTest();
    }
    if (publisherModule && typeof publisherModule.closeRuntimeEventsForTest === 'function') {
      await publisherModule.closeRuntimeEventsForTest();
    }
    if (previousStream == null) {
      delete process.env.METACELLS_NATS_EVENTS_STREAM;
    } else {
      process.env.METACELLS_NATS_EVENTS_STREAM = previousStream;
    }
    if (previousPrefix == null) {
      delete process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX;
    } else {
      process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX = previousPrefix;
    }
    await cleanupStream(streamName);
  }
});

test('JetStream runtime events skip same-origin remote echo and fan out locally', {
  skip: RUN_NATS_TESTS ? false : 'set METACELLS_TEST_NATS=1 to run NATS integration tests',
}, async () => {
  const token = `runtime-events-fanout-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const streamName = `METACELLS_EVENTS_TEST_${token.replace(/[^A-Za-z0-9]/g, '_')}`;
  const previousStream = process.env.METACELLS_NATS_EVENTS_STREAM;
  const previousPrefix = process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX;
  let sameOriginModule = null;
  let subscriberModule = null;
  let publisherModule = null;
  process.env.METACELLS_NATS_EVENTS_STREAM = streamName;
  process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX = `metacells.tests.${token.replace(/[^A-Za-z0-9]/g, '.')}`;

  try {
    sameOriginModule = await import(
      `../imports/api/runtime-events/jetstream.js?same=${token}`
    );
    let sameOriginCount = 0;
    const unsubSame = await sameOriginModule.subscribeRuntimeEvents(
      'workbook',
      (event) => {
        if (event && event.testToken === token) sameOriginCount += 1;
      },
    );
    await wait(500);
    await sameOriginModule.publishRuntimeEvent(
      'workbook',
      {
        type: 'workbook.runtime.updated',
        sheetDocumentId: 'same-origin-doc',
        testToken: token,
      },
      { partitionKey: 'same-origin-doc' },
    );
    await wait(500);
    assert.equal(sameOriginCount, 0);
    unsubSame();

    subscriberModule = await import(
      `../imports/api/runtime-events/jetstream.js?fanoutSub=${token}`
    );
    publisherModule = await import(
      `../imports/api/runtime-events/jetstream.js?fanoutPub=${token}`
    );
    const first = waitForEvent();
    const second = waitForEvent();
    const unsubFirst = await subscriberModule.subscribeRuntimeEvents(
      'workbook',
      (event) => {
        if (event && event.testToken === `${token}:fanout`) first.resolve(event);
      },
    );
    const unsubSecond = await subscriberModule.subscribeRuntimeEvents(
      'workbook',
      (event) => {
        if (event && event.testToken === `${token}:fanout`) second.resolve(event);
      },
    );
    await wait(500);
    await publisherModule.publishRuntimeEvent(
      'workbook',
      {
        type: 'workbook.runtime.updated',
        sheetDocumentId: 'fanout-doc',
        testToken: `${token}:fanout`,
      },
      { partitionKey: 'fanout-doc' },
    );
    assert.equal((await first.promise).sheetDocumentId, 'fanout-doc');
    assert.equal((await second.promise).sheetDocumentId, 'fanout-doc');
    unsubFirst();
    unsubSecond();
  } finally {
    if (sameOriginModule && typeof sameOriginModule.closeRuntimeEventsForTest === 'function') {
      await sameOriginModule.closeRuntimeEventsForTest();
    }
    if (subscriberModule && typeof subscriberModule.closeRuntimeEventsForTest === 'function') {
      await subscriberModule.closeRuntimeEventsForTest();
    }
    if (publisherModule && typeof publisherModule.closeRuntimeEventsForTest === 'function') {
      await publisherModule.closeRuntimeEventsForTest();
    }
    if (previousStream == null) {
      delete process.env.METACELLS_NATS_EVENTS_STREAM;
    } else {
      process.env.METACELLS_NATS_EVENTS_STREAM = previousStream;
    }
    if (previousPrefix == null) {
      delete process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX;
    } else {
      process.env.METACELLS_NATS_EVENTS_SUBJECT_PREFIX = previousPrefix;
    }
    await cleanupStream(streamName);
  }
});
