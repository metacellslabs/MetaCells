import crypto from 'node:crypto';

import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { debugLog } from '../../lib/debug-log.js';
import {
  buildJobCancellationUpdate,
  enqueueJobToExecutionBackend,
  ensureJobsExecutionBackendType,
  getActiveJobsSelector,
  getJobsBackendCapabilities,
  getJobsBackendKind,
} from './backend.js';
import {
  ensureHandler as ensureRegisteredHandler,
  getHandlerConcurrency as getRegisteredHandlerConcurrency,
  getHandlerHeartbeatIntervalMs as getRegisteredHandlerHeartbeatIntervalMs,
  getHandlerLeaseTimeoutMs as getRegisteredHandlerLeaseTimeoutMs,
  getHandlerMaxAttempts as getRegisteredHandlerMaxAttempts,
} from './registry.js';
import {
  getHandlerRetryDelayMs as getRegisteredHandlerRetryDelayMs,
  getHandlerRetryPolicy as getRegisteredHandlerRetryPolicy,
  getHandlerTimeoutMs as getRegisteredHandlerTimeoutMs,
  getJobHandlerMetadata as getRegisteredJobHandlerMetadata,
  getRegisteredJobHandlerTypes as listRegisteredJobHandlerTypes,
  registerJobHandler as registerHandlerDefinition,
} from './registry.js';
import { executeJetStreamDeliveredJob as runJetStreamDeliveredJob } from './runtime/jetstream-executor.js';
import { createLocalJobsExecutor } from './runtime/local-executor.js';
import { registerLatestCellJobToken } from './runtime/stale-check.js';
import {
  startJetStreamWorkerRuntime,
  startLocalWorkerRuntime,
} from './runtime/worker-start.js';
import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_WAIT_TIMEOUT_MS,
  JOB_STATUS,
} from './constants.js';
import {
  appendJobLog,
  DeadLetterJobs,
  externalizeJobPayloadValue,
  hydrateJobPayloadValue,
  hydrateJobRecordPayload,
  JobLogs,
  Jobs,
  publishJobEvent,
  toLiveJobView,
  waitForJobStateChange,
} from './store.js';

export {
  Jobs,
  JobLogs,
  DeadLetterJobs,
  JOB_STATUS,
  hydrateJobPayloadValue,
  hydrateJobRecordPayload,
};

const jobPayloadMatch = Match.Where(
  (value) => !!value && typeof value === 'object' && !Array.isArray(value),
);

let jobsWorkerStarted = false;
let isWorkerEnabledHook = null;
const jobQueryCache = new Map();

function log(event, payload) {
  debugLog('jobs', `[jobs] ${event}`, payload);
}

function buildAIJobTraceId(job) {
  const source = job && typeof job === 'object' ? job : {};
  const payload = source.payload && typeof source.payload === 'object' ? source.payload : {};
  const queueMeta =
    payload.queueMeta && typeof payload.queueMeta === 'object'
      ? payload.queueMeta
      : {};
  if (String(source.type || '') !== 'ai.request_chat') return '';
  return [
    'ai',
    String(source._id || '').trim(),
    String(queueMeta.activeSheetId || '').trim(),
    String(queueMeta.sourceCellId || '').trim().toUpperCase(),
  ]
    .filter(Boolean)
    .join(':');
}

function nowDate() {
  return new Date();
}

function withShortCache(key, ttlMs, load) {
  const normalizedKey = String(key || '').trim();
  const current = jobQueryCache.get(normalizedKey);
  const now = Date.now();
  if (current && current.expiresAt > now && current.data !== undefined) {
    return Promise.resolve(current.data);
  }
  if (current && current.promise) {
    return current.promise;
  }
  const promise = Promise.resolve()
    .then(load)
    .then((data) => {
      jobQueryCache.set(normalizedKey, {
        data,
        promise: null,
        expiresAt: Date.now() + Math.max(50, Number(ttlMs) || 250),
      });
      return data;
    })
    .catch((error) => {
      jobQueryCache.delete(normalizedKey);
      throw error;
    });
  jobQueryCache.set(normalizedKey, {
    data: undefined,
    promise,
    expiresAt: now + Math.max(50, Number(ttlMs) || 250),
  });
  return promise;
}

function buildJobSummaryRecord(job) {
  if (!job) return null;
  const payload = job && typeof job.payload === 'object' && job.payload ? job.payload : {};
  const sourceQueueMeta =
    payload.queueMeta && typeof payload.queueMeta === 'object' ? payload.queueMeta : {};
  const queueMeta = {
    sheetDocumentId: String(sourceQueueMeta.sheetDocumentId || '').trim(),
    activeSheetId: String(sourceQueueMeta.activeSheetId || '').trim(),
    sourceCellId: String(sourceQueueMeta.sourceCellId || '').trim(),
  };
  const hasQueueMeta =
    queueMeta.sheetDocumentId && queueMeta.activeSheetId && queueMeta.sourceCellId;
  return {
    _id: String(job._id || '').trim(),
    type: String(job.type || '').trim(),
    status: String(job.status || '').trim(),
    attempts: Number(job.attempts) || 0,
    maxAttempts: Number(job.maxAttempts) || 0,
    dedupeKey: String(job.dedupeKey || '').trim(),
    lastError: String(job.lastError || '').trim(),
    payload: {
      ...(hasQueueMeta ? { queueMeta } : {}),
      ...(payload.binaryArtifactId
        ? { binaryArtifactId: String(payload.binaryArtifactId || '').trim() }
        : {}),
    },
    createdAt: job.createdAt || null,
    updatedAt: job.updatedAt || null,
    startedAt: job.startedAt || null,
    completedAt: job.completedAt || null,
    runAt: job.runAt || null,
    notBeforeAt: job.notBeforeAt || null,
    nextRetryAt: job.nextRetryAt || null,
  };
}

async function loadActiveJobViews(limit, now = new Date()) {
  const rows = await Jobs.find({
    $or: [
      { status: JOB_STATUS.QUEUED },
      { status: JOB_STATUS.RETRYING },
      { status: JOB_STATUS.LEASED, lockUntil: { $gt: now } },
      { status: JOB_STATUS.RUNNING, lockUntil: { $gt: now } },
    ],
  }, {
    fields: {
      type: 1,
      status: 1,
      attempts: 1,
      maxAttempts: 1,
      dedupeKey: 1,
      lastError: 1,
      payload: 1,
      createdAt: 1,
      updatedAt: 1,
      startedAt: 1,
      completedAt: 1,
      runAt: 1,
      notBeforeAt: 1,
      nextRetryAt: 1,
    },
    sort: { updatedAt: -1, createdAt: -1 },
    limit: Math.max(1, Number(limit) || 200),
  }).fetchAsync();
  return rows
    .map((row) => buildJobSummaryRecord(row))
    .filter(Boolean)
    .map((job) => toLiveJobView(job));
}

async function loadJobViewById(jobId) {
  const normalizedJobId = String(jobId || '').trim();
  if (!normalizedJobId) return null;
  const row = await Jobs.findByIdAsync(normalizedJobId, {
    fields: {
      type: 1,
      status: 1,
      attempts: 1,
      maxAttempts: 1,
      dedupeKey: 1,
      lastError: 1,
      payload: 1,
      createdAt: 1,
      updatedAt: 1,
      startedAt: 1,
      completedAt: 1,
      runAt: 1,
      notBeforeAt: 1,
      nextRetryAt: 1,
    },
  });
  const summary = buildJobSummaryRecord(row);
  return summary ? toLiveJobView(summary) : null;
}

function toErrorMessage(error) {
  if (!error) return 'Unknown job error';
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string' && error.message.trim())
    return error.message.trim();
  return String(error);
}

function ensureHandler(type) {
  return ensureRegisteredHandler(type);
}

function getHandlerRetryPolicy(type) {
  return getRegisteredHandlerRetryPolicy(type);
}

function getHandlerConcurrency(type) {
  return getRegisteredHandlerConcurrency(type);
}

function getHandlerMaxAttempts(type) {
  return getRegisteredHandlerMaxAttempts(type);
}

function getHandlerRetryDelayMs(type) {
  return getRegisteredHandlerRetryDelayMs(type);
}

function getHandlerLeaseTimeoutMs(type) {
  return getRegisteredHandlerLeaseTimeoutMs(type);
}

function getHandlerHeartbeatIntervalMs(type) {
  return getRegisteredHandlerHeartbeatIntervalMs(type);
}

function getHandlerTimeoutMs(type) {
  return getRegisteredHandlerTimeoutMs(type);
}

function isWorkerEnabled() {
  if (typeof isWorkerEnabledHook === 'function') {
    try {
      return isWorkerEnabledHook() !== false;
    } catch (error) {
      log('worker.enabled_check_error', { message: toErrorMessage(error) });
    }
  }
  return true;
}

function createJobDeferred(delayMs, reason) {
  return {
    __jobDeferred: true,
    delayMs: Math.max(250, parseInt(delayMs, 10) || DEFAULT_RETRY_DELAY_MS),
    reason: String(reason || ''),
  };
}

export function deferJobExecution(delayMs, reason) {
  return createJobDeferred(delayMs, reason);
}

const localExecutor = createLocalJobsExecutor({
  isWorkerEnabled,
});

function scheduleDrain(type) {
  return localExecutor.scheduleDrain(type);
}

function stopJobHeartbeat(jobId) {
  return localExecutor.stopJobHeartbeat(jobId);
}

async function failJobBackendEnqueue(job, error) {
  const jobId = String(job && job._id ? job._id : '').trim();
  if (!jobId) throw error;
  const failedAt = nowDate();
  const message = `Backend enqueue failed: ${toErrorMessage(error)}`;
  await Jobs.updateAsync(
    {
      _id: jobId,
      status: {
        $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING],
      },
    },
    {
      $set: {
        status: JOB_STATUS.FAILED,
        updatedAt: failedAt,
        completedAt: failedAt,
        lastError: message,
      },
      $unset: {
        nextRetryAt: '',
      },
    },
  );
  const failedJob = (await Jobs.findOneAsync(jobId)) || {
    ...(job || {}),
    _id: jobId,
    status: JOB_STATUS.FAILED,
    updatedAt: failedAt,
    completedAt: failedAt,
    lastError: message,
  };
  await appendJobLog(failedJob, 'enqueue_failed', {
    backend: getJobsBackendKind(),
    message,
  });
  publishJobEvent('jobs.state', failedJob, {
    status: JOB_STATUS.FAILED,
    message,
  });
  throw error;
}

async function executeJetStreamDeliveredJob(type, delivery, handler) {
  return runJetStreamDeliveredJob(type, delivery, handler, {
    heartbeatIntervalMs: getHandlerHeartbeatIntervalMs(type),
    timeoutMs: getHandlerTimeoutMs(type),
    retryPolicy: getHandlerRetryPolicy(type),
  });
}

function getJetStreamHandlerConfig(type) {
  return {
    concurrency: getHandlerConcurrency(type),
    ackWaitMs: getHandlerLeaseTimeoutMs(type),
    maxDeliver: Math.max(100, getHandlerMaxAttempts(type)),
  };
}

function startRecoverySweep() {
  localExecutor.startRecoverySweep(() => {
    pokeJobsWorker();
  });
}

async function recoverInterruptedJobs() {
  return localExecutor.recoverInterruptedJobs();
}

export { getJobsBackendKind };

function getJobHandlerMetadata(type) {
  return getRegisteredJobHandlerMetadata(type);
}

export function registerJobHandler(type, options) {
  const normalizedType = registerHandlerDefinition(type, options);

  if (jobsWorkerStarted) {
    ensureJobsExecutionBackendType(normalizedType, {
      ...getJetStreamHandlerConfig(normalizedType),
      onDelivery: async (delivery) => {
        const handler = ensureHandler(normalizedType);
        await executeJetStreamDeliveredJob(normalizedType, delivery, handler);
      },
      onEnqueue: () => {
        scheduleDrain(normalizedType);
      },
    }).catch((error) => {
      log('worker.type_start_error', {
        type: normalizedType,
        backend: getJobsBackendKind(),
        message: toErrorMessage(error),
      });
    });
  }
}

export async function enqueueDurableJob({
  type,
  payload,
  dedupeKey = '',
  stalePolicy = '',
  priority = 0,
  maxAttempts,
  retryDelayMs,
  runAt = null,
  timeoutMs,
  leaseTimeoutMs,
  heartbeatIntervalMs,
}) {
  const normalizedType = String(type || '').trim();
  if (!normalizedType) throw new Error('enqueueDurableJob requires a type');
  const handler = ensureHandler(normalizedType);

  const normalizedPayload = payload || {};
  check(normalizedPayload, handler.payloadSchema || jobPayloadMatch);

  const normalizedDedupeKey = String(dedupeKey || '').trim();
  if (normalizedDedupeKey) {
    const existing = await Jobs.findOneAsync({
      type: normalizedType,
      dedupeKey: normalizedDedupeKey,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
        ],
      },
    });
    if (existing) {
      await appendJobLog(existing, 'dedupe_hit', {
        dedupeKey: normalizedDedupeKey,
      });
      registerLatestCellJobToken(existing);
      return existing;
    }

    const completed = await Jobs.findOneAsync(
      {
        type: normalizedType,
        dedupeKey: normalizedDedupeKey,
        status: JOB_STATUS.COMPLETED,
      },
      {
        sort: { completedAt: -1, updatedAt: -1, createdAt: -1 },
      },
    );
    if (completed) {
      return completed;
    }
  }

  const createdAt = nowDate();
  const jobId = crypto.randomUUID();
  const normalizedStalePolicy = String(stalePolicy || '').trim();
  const backendCapabilities = getJobsBackendCapabilities();
  const scheduledRunAt = runAt instanceof Date ? runAt : createdAt;
  const notBeforeAt =
    backendCapabilities.delayedDelivery &&
    scheduledRunAt.getTime() > createdAt.getTime()
      ? scheduledRunAt
      : null;
  const jobDoc = {
    _id: jobId,
    type: normalizedType,
    payload: await externalizeJobPayloadValue(normalizedPayload, {
      ownerType: 'job',
      ownerId: jobId,
      fieldKey: 'payload',
    }),
    dedupeKey: normalizedDedupeKey,
    stalePolicy: normalizedStalePolicy,
    status: JOB_STATUS.QUEUED,
    attempts: 0,
    maxAttempts: Math.max(
      1,
      parseInt(maxAttempts, 10) || getHandlerMaxAttempts(normalizedType),
    ),
    retryDelayMs: Math.max(
      250,
      parseInt(retryDelayMs, 10) || getHandlerRetryDelayMs(normalizedType),
    ),
    timeoutMs: Math.max(
      1_000,
      parseInt(timeoutMs, 10) || getHandlerTimeoutMs(normalizedType),
    ),
    leaseTimeoutMs: Math.max(
      1_000,
      parseInt(leaseTimeoutMs, 10) || getHandlerLeaseTimeoutMs(normalizedType),
    ),
    heartbeatIntervalMs: Math.max(
      500,
      parseInt(heartbeatIntervalMs, 10) ||
        getHandlerHeartbeatIntervalMs(normalizedType),
    ),
    priority: parseInt(priority, 10) || 0,
    createdAt,
    updatedAt: createdAt,
    startedAt: null,
    completedAt: null,
    lastError: '',
    result: null,
    handlerMeta: getJobHandlerMetadata(normalizedType),
    ...(backendCapabilities.needsLocalDrainWakeup
      ? {
          runAt: scheduledRunAt,
          leasedAt: null,
          heartbeatAt: null,
          lockUntil: null,
          lockToken: '',
        }
      : {
          notBeforeAt,
          nextRetryAt: null,
        }),
  };

  await Jobs.insertAsync(jobDoc);
  const job = await Jobs.findOneAsync(jobId);
  registerLatestCellJobToken({
    ...jobDoc,
    payload: normalizedPayload,
  });
  await appendJobLog(job, 'queued', {
    dedupeKey: normalizedDedupeKey,
    runAt: job && job.runAt ? job.runAt : null,
    notBeforeAt: job && job.notBeforeAt ? job.notBeforeAt : null,
  });
  publishJobEvent('jobs.state', job, {
    status: JOB_STATUS.QUEUED,
    runAt: job && job.runAt ? job.runAt : null,
    notBeforeAt: job && job.notBeforeAt ? job.notBeforeAt : null,
  });
  try {
    const accepted = await enqueueJobToExecutionBackend({
      type: normalizedType,
      jobId: String(jobId || ''),
      notBeforeAt,
    });
    if (accepted === false) {
      throw new Error(
        `Jobs backend ${getJobsBackendKind()} did not accept job ${String(jobId || '')}`,
      );
    }
  } catch (error) {
    log('backend.enqueue_error', {
      type: normalizedType,
      jobId: String(jobId || ''),
      backend: getJobsBackendKind(),
      message: toErrorMessage(error),
    });
    await failJobBackendEnqueue(job, error);
  }
  return hydrateJobRecordPayload(job);
}

export async function requeueDurableJob(job, reason = '') {
  const jobId = String(job && job._id ? job._id : '').trim();
  const type = String(job && job.type ? job.type : '').trim();
  if (!jobId || !type) {
    throw new Error('requeueDurableJob requires an existing job with _id and type');
  }
  ensureHandler(type);
  const queuedAt = nowDate();
  await Jobs.updateAsync(
    { _id: jobId },
    {
      $set: {
        status: JOB_STATUS.QUEUED,
        updatedAt: queuedAt,
        startedAt: null,
        completedAt: null,
        result: null,
        resultMeta: null,
        lastError: String(reason || 'Requeued job'),
        notBeforeAt: null,
        nextRetryAt: null,
      },
    },
  );
  const nextJob = (await Jobs.findOneAsync(jobId)) || {
    ...job,
    status: JOB_STATUS.QUEUED,
    updatedAt: queuedAt,
    startedAt: null,
    completedAt: null,
    result: null,
    resultMeta: null,
    lastError: String(reason || 'Requeued job'),
    notBeforeAt: null,
    nextRetryAt: null,
  };
  await appendJobLog(nextJob, 'requeued', {
    reason: String(reason || ''),
    backend: getJobsBackendKind(),
  });
  publishJobEvent('jobs.state', nextJob, {
    status: JOB_STATUS.QUEUED,
    message: String(reason || ''),
  });
  try {
    const accepted = await enqueueJobToExecutionBackend({
      type,
      jobId,
      notBeforeAt: null,
      messageIdSuffix: `requeue:${queuedAt.getTime()}`,
    });
    if (accepted === false) {
      throw new Error(
        `Jobs backend ${getJobsBackendKind()} did not accept job ${jobId}`,
      );
    }
  } catch (error) {
    log('backend.requeue_error', {
      type,
      jobId,
      backend: getJobsBackendKind(),
      message: toErrorMessage(error),
    });
    await failJobBackendEnqueue(nextJob, error);
  }
  return hydrateJobRecordPayload(nextJob);
}

export async function waitForJobResult(jobId, options = {}) {
  const timeoutMs = Math.max(
    1_000,
    parseInt(options.timeoutMs, 10) || DEFAULT_WAIT_TIMEOUT_MS,
  );
  const pollIntervalMs = Math.max(
    50,
    parseInt(options.pollIntervalMs, 10) || DEFAULT_POLL_INTERVAL_MS,
  );
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const job = await Jobs.findOneAsync(jobId, {
      fields: {
        status: 1,
        result: 1,
        resultMeta: 1,
        lastError: 1,
      },
    });
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }
    if (job.status === JOB_STATUS.COMPLETED) {
      const hydratedJob = await hydrateJobRecordPayload({
        _id: String(jobId || ''),
        result: job.result,
        resultMeta: job.resultMeta,
      });
      if (options && options.includeResultMeta === true) {
        return {
          __jobResultEnvelope: true,
          result:
            hydratedJob && Object.prototype.hasOwnProperty.call(hydratedJob, 'result')
              ? hydratedJob.result
              : job.result,
          resultMeta:
            hydratedJob &&
            hydratedJob.resultMeta &&
            typeof hydratedJob.resultMeta === 'object'
              ? hydratedJob.resultMeta
              : job.resultMeta && typeof job.resultMeta === 'object'
                ? job.resultMeta
                : {},
        };
      }
      return hydratedJob && Object.prototype.hasOwnProperty.call(hydratedJob, 'result')
        ? hydratedJob.result
        : job.result;
    }
    if (job.status === JOB_STATUS.FAILED) {
      throw new Error(String(job.lastError || 'Job failed'));
    }
    if (job.status === JOB_STATUS.CANCELLED) {
      if (options && options.includeResultMeta === true) {
        return {
          __jobResultEnvelope: true,
          result: '',
          resultMeta: {
            skipped: true,
            reason: 'cancelled',
            providerFetch: false,
            message: String(job.lastError || 'Job cancelled'),
          },
        };
      }
      throw new Error(String(job.lastError || 'Job cancelled'));
    }
    const remainingMs = Math.max(0, timeoutMs - (Date.now() - startedAt));
    await waitForJobStateChange(jobId, Math.min(pollIntervalMs, remainingMs));
  }

  throw new Error(`Timed out waiting for job ${jobId}`);
}

export async function enqueueDurableJobAndWait(options = {}, waitOptions = {}) {
  const job = await enqueueDurableJob(options);
  return waitForJobResult(job && job._id, waitOptions);
}

export function startJobsWorker() {
  if (jobsWorkerStarted) return;
  jobsWorkerStarted = true;
  if (!getJobsBackendCapabilities().needsLocalDrainWakeup) {
    startJetStreamWorkerRuntime({
      listTypes: () => listRegisteredJobHandlerTypes(),
      getTypeConfig: (type) => getJetStreamHandlerConfig(type),
      onDelivery: async (delivery) => {
        const type = String(delivery && delivery.type ? delivery.type : '').trim();
        if (!type) {
          delivery.fail('missing-job-type');
          return;
        }
        const handler = ensureHandler(type);
        await executeJetStreamDeliveredJob(type, delivery, handler);
      },
      log,
    });
    return;
  }
  startLocalWorkerRuntime({
    listTypes: () => listRegisteredJobHandlerTypes(),
    scheduleType: (type) => scheduleDrain(type),
    recoverInterruptedJobs,
    startRecoverySweep,
    log,
  });
}

export function isJobsWorkerStarted() {
  return jobsWorkerStarted;
}

export function getRegisteredJobHandlerTypes() {
  return listRegisteredJobHandlerTypes();
}

export function pokeJobsWorker() {
  if (!jobsWorkerStarted) return;
  if (!getJobsBackendCapabilities().needsLocalDrainWakeup) return;
  localExecutor.pokeAllTypes(listRegisteredJobHandlerTypes());
}

export function registerJobsRuntimeHooks(hooks) {
  const nextHooks = hooks || {};
  if (typeof nextHooks.isWorkerEnabled === 'function') {
    isWorkerEnabledHook = nextHooks.isWorkerEnabled;
  }
}

registerMethods({
  async 'jobs.listActive'(limit = 200) {
    check(limit, Match.Optional(Number));
    const normalizedLimit = Math.max(1, Math.min(1000, parseInt(limit, 10) || 200));
    return withShortCache(`jobs.listActive:${normalizedLimit}`, 500, () =>
      loadActiveJobViews(normalizedLimit, new Date()),
    );
  },
  async 'jobs.view'(jobId) {
    check(jobId, String);
    const normalizedJobId = String(jobId || '').trim();
    return withShortCache(`jobs.view:${normalizedJobId}`, 250, () =>
      loadJobViewById(normalizedJobId),
    );
  },
  async 'jobs.get'(jobId) {
    check(jobId, String);
    return hydrateJobRecordPayload(await Jobs.findOneAsync(jobId));
  },
  async 'jobs.logs'(jobId, limit = 100) {
    check(jobId, String);
    check(limit, Match.Optional(Number));
    return JobLogs.find(
      { jobId },
      {
        sort: { createdAt: -1 },
        limit: Math.max(1, Math.min(500, parseInt(limit, 10) || 100)),
      },
    ).fetchAsync();
  },
  async 'jobs.deadLetters'(type = '', limit = 100) {
    check(type, Match.Optional(String));
    check(limit, Match.Optional(Number));
    const selector = String(type || '').trim()
      ? { type: String(type || '').trim() }
      : {};
    return DeadLetterJobs.find(selector, {
      sort: { failedAt: -1 },
      limit: Math.max(1, Math.min(500, parseInt(limit, 10) || 100)),
    }).fetchAsync();
  },
  async 'jobs.cancel'(jobId) {
    check(jobId, String);
    const now = nowDate();
    const current = await Jobs.findOneAsync(jobId);
    if (!current) {
      throw new AppError('job-not-found', 'Job not found');
    }
    if (
      [
        JOB_STATUS.COMPLETED,
        JOB_STATUS.FAILED,
        JOB_STATUS.CANCELLED,
      ].includes(String(current.status || ''))
    ) {
      return current;
    }

    await Jobs.updateAsync(
      { _id: jobId },
      buildJobCancellationUpdate(now, 'Cancelled manually'),
    );
    if (getJobsBackendCapabilities().needsLocalDrainWakeup) {
      stopJobHeartbeat(jobId);
    }
    await appendJobLog(current, 'cancelled', {
      reason: 'manual-cancel',
    });
    return Jobs.findOneAsync(jobId);
  },
  async 'jobs.enqueue'(type, payload) {
    check(type, String);
    check(payload, jobPayloadMatch);
    const job = await enqueueDurableJob({ type, payload });
    return job && job._id;
  },
});

export const __testing = {
  getJetStreamHandlerConfig,
};
