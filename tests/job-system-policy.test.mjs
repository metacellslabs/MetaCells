import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applySystemJobSettings,
  getSystemJobPolicyEnvKeys,
  resolveSystemJobPolicyValue,
} from '../imports/api/jobs/system-policy.js';
import {
  getHandlerConcurrency,
  getHandlerHeartbeatIntervalMs,
  getHandlerLeaseTimeoutMs,
  getHandlerRetryPolicy,
  getHandlerTimeoutMs,
  registerJobHandler,
} from '../imports/api/jobs/registry.js';

function withEnv(values, fn) {
  const previous = {};
  Object.keys(values).forEach((key) => {
    previous[key] = Object.prototype.hasOwnProperty.call(process.env, key)
      ? process.env[key]
      : undefined;
    if (values[key] == null) {
      delete process.env[key];
    } else {
      process.env[key] = String(values[key]);
    }
  });
  try {
    return fn();
  } finally {
    Object.keys(values).forEach((key) => {
      if (typeof previous[key] === 'undefined') {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    });
  }
}

test('system job policy env keys support type, group, and global overrides', () => {
  assert.deepEqual(
    getSystemJobPolicyEnvKeys('ai.generate_video', 'retryDelayMs'),
    [
      'METACELLS_JOBS_AI_GENERATE_VIDEO_RETRY_DELAY_MS',
      'METACELLS_AI_JOBS_RETRY_DELAY_MS',
      'METACELLS_JOBS_RETRY_DELAY_MS',
    ],
  );

  withEnv(
    {
      METACELLS_JOBS_RETRY_DELAY_MS: '900',
      METACELLS_AI_JOBS_RETRY_DELAY_MS: '800',
      METACELLS_JOBS_AI_GENERATE_VIDEO_RETRY_DELAY_MS: '700',
    },
    () => {
      assert.equal(
        resolveSystemJobPolicyValue('ai.generate_video', 'retryDelayMs', 1000),
        700,
      );
      assert.equal(
        resolveSystemJobPolicyValue('ai.request_chat', 'retryDelayMs', 1000),
        800,
      );
      assert.equal(
        resolveSystemJobPolicyValue('email.send', 'retryDelayMs', 1000),
        900,
      );
    },
  );
});

test('registered job metadata applies system env policy overrides', () => {
  const jobType = `test.policy.${Date.now()}`;
  registerJobHandler(jobType, {
    description: 'policy test',
    concurrency: 1,
    retryPolicy: {
      maxAttempts: 2,
      retryDelayMs: 1000,
      maxRetryDelayMs: 5000,
      backoffMultiplier: 1.5,
    },
    timeoutMs: 10000,
    leaseTimeoutMs: 8000,
    heartbeatIntervalMs: 2000,
    payloadSchema: {},
    payloadSchemaDescription: 'empty',
    idempotencyStrategy: 'test only',
    run: async () => null,
  });

  const typePrefix = `METACELLS_JOBS_${jobType
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')}`;

  withEnv(
    {
      [`${typePrefix}_MAX_ATTEMPTS`]: '4',
      [`${typePrefix}_RETRY_DELAY_MS`]: '3000',
      [`${typePrefix}_MAX_RETRY_DELAY_MS`]: '12000',
      [`${typePrefix}_BACKOFF_MULTIPLIER`]: '2',
      [`${typePrefix}_TIMEOUT_MS`]: '20000',
      [`${typePrefix}_LEASE_TIMEOUT_MS`]: '16000',
      [`${typePrefix}_HEARTBEAT_INTERVAL_MS`]: '6000',
      [`${typePrefix}_CONCURRENCY`]: '3',
    },
    () => {
      assert.equal(getHandlerConcurrency(jobType), 3);
      assert.equal(getHandlerTimeoutMs(jobType), 20000);
      assert.equal(getHandlerLeaseTimeoutMs(jobType), 16000);
      assert.equal(getHandlerHeartbeatIntervalMs(jobType), 6000);
      assert.deepEqual(getHandlerRetryPolicy(jobType), {
        maxAttempts: 4,
        retryDelayMs: 3000,
        backoffMultiplier: 2,
        maxRetryDelayMs: 12000,
      });
    },
  );
});

test('AI job settings apply system-level AI env overrides', () => {
  withEnv(
    {
      METACELLS_AI_JOBS_CONCURRENCY: '7',
      METACELLS_AI_JOBS_MAX_ATTEMPTS: '5',
      METACELLS_AI_JOBS_RETRY_DELAY_MS: '2500',
      METACELLS_AI_JOBS_TIMEOUT_MS: '240000',
      METACELLS_AI_JOBS_LEASE_TIMEOUT_MS: '90000',
      METACELLS_AI_JOBS_HEARTBEAT_INTERVAL_MS: '20000',
    },
    () => {
      assert.deepEqual(
        applySystemJobSettings({
          aiChatConcurrency: 3,
          aiChatMaxAttempts: 3,
          aiChatRetryDelayMs: 750,
          aiChatTimeoutMs: 180000,
          aiChatLeaseTimeoutMs: 60000,
          aiChatHeartbeatIntervalMs: 15000,
        }),
        {
          aiChatConcurrency: 7,
          aiChatMaxAttempts: 5,
          aiChatRetryDelayMs: 2500,
          aiChatTimeoutMs: 240000,
          aiChatLeaseTimeoutMs: 90000,
          aiChatHeartbeatIntervalMs: 20000,
        },
      );
    },
  );
});
