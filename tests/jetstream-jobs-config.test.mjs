import test from 'node:test';
import assert from 'node:assert/strict';

import {
  __testing as jetStreamJobsTesting,
} from '../imports/api/jobs/backend/jetstream.js';

test('JetStream jobs consumer config uses handler concurrency as global ack cap', () => {
  const config = jetStreamJobsTesting.buildConsumerConfig('ai.request_chat', {
    concurrency: 3,
    ackWaitMs: 60_000,
    maxDeliver: 2,
    maxWaiting: 12,
  });

  assert.equal(config.durable_name, 'metacells_jobs_worker_ai_request_chat');
  assert.equal(config.filter_subject, 'metacells.jobs.execute.ai.request_chat');
  assert.equal(config.max_ack_pending, 3);
  assert.equal(config.max_deliver, 2);
  assert.equal(config.max_waiting, 12);
});

test('JetStream jobs consumer config mismatch detects global concurrency drift', () => {
  const expected = jetStreamJobsTesting.buildConsumerConfig('ai.request_chat', {
    concurrency: 4,
    ackWaitMs: 60_000,
    maxWaiting: 16,
  });
  const current = {
    ...expected,
    max_ack_pending: 12,
  };
  const mismatches = jetStreamJobsTesting.getConsumerConfigMismatches(
    current,
    expected,
  );

  assert.deepEqual(mismatches, [
    {
      field: 'max_ack_pending',
      current: 12,
      expected: 4,
    },
  ]);
});

test('JetStream jobs consumer config treats filter drift as recreate-only', () => {
  const expected = jetStreamJobsTesting.buildConsumerConfig('ai.request_chat', {
    concurrency: 4,
  });
  const current = {
    ...expected,
    filter_subject: 'metacells.jobs.execute.ai.generate_image',
  };
  const mismatches = jetStreamJobsTesting.getConsumerConfigMismatches(
    current,
    expected,
  );

  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].field, 'filter_subject');
  assert.equal(jetStreamJobsTesting.hasRecreateOnlyConsumerMismatch(mismatches), true);
});
