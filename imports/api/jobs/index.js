import { AppError } from '../../../lib/app-error.js';
import { defineModel } from '../../../lib/orm.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import crypto from 'crypto';
import { publishServerEvent } from '../../../server/ws-events.js';

export const Jobs = defineModel('jobs');
export const JobLogs = defineModel('job_logs');
export const DeadLetterJobs = defineModel('dead_letter_jobs');

export const JOB_STATUS = {
  QUEUED: 'queued',
  LEASED: 'leased',
  RUNNING: 'running',
  RETRYING: 'retrying',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_LEASE_TIMEOUT_MS = 60_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_RECOVERY_SWEEP_INTERVAL_MS = 15_000;
const DEFAULT_RETRY_DELAY_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_BACKOFF_MULTIPLIER = 1.75;
const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
const jobPayloadMatch = Match.Where(
  (value) => !!value && typeof value === 'object' && !Array.isArray(value),
);

const jobHandlers = new Map();
const activeCountsByType = new Map();
const heartbeatTimersByJobId = new Map();
const jobChangeWaitersByJobId = new Map();
let jobsWorkerStarted = false;
let isWorkerEnabledHook = null;
let recoverySweepTimer = null;

function log(event, payload) {
  console.log(`[jobs] ${event}`, payload);
}

function publishJobEvent(type, job, payload = {}) {
  const source = job && typeof job === 'object' ? job : {};
  const jobId = String(source._id || source.jobId || '');
  const result = publishServerEvent({
    type,
    scope: 'jobs',
    jobId,
    jobType: String(source.type || ''),
    jobStatus: String(source.status || ''),
    payload: {
      attempts: Number(source.attempts) || 0,
      dedupeKey: String(source.dedupeKey || ''),
      ...payload,
    },
  });
  if (jobId) {
    const waiters = jobChangeWaitersByJobId.get(jobId);
    if (Array.isArray(waiters) && waiters.length) {
      waiters.slice().forEach((resolve) => {
        try {
          resolve({
            type,
            jobId,
            status: String(payload.status || source.status || ''),
          });
        } catch (_error) {}
      });
      jobChangeWaitersByJobId.delete(jobId);
    }
  }
  return result;
}

function deriveJobOwner(sourceJob) {
  const job = sourceJob && typeof sourceJob === 'object' ? sourceJob : {};
  const payload = job.payload && typeof job.payload === 'object' ? job.payload : {};
  const queueMeta =
    payload.queueMeta && typeof payload.queueMeta === 'object'
      ? payload.queueMeta
      : {};

  if (
    queueMeta.sheetDocumentId &&
    queueMeta.activeSheetId &&
    queueMeta.sourceCellId
  ) {
    const sheetDocumentId = String(queueMeta.sheetDocumentId || '').trim();
    const sheetId = String(queueMeta.activeSheetId || '').trim();
    const cellId = String(queueMeta.sourceCellId || '').trim().toUpperCase();
    return {
      ownerType: 'workbook-cell',
      ownerId: `${sheetDocumentId}:${sheetId}:${cellId}`,
      sheetDocumentId,
      sheetId,
      cellId,
    };
  }

  if (job.type === 'files.extract_content' && payload.binaryArtifactId) {
    return {
      ownerType: 'attachment-artifact',
      ownerId: String(payload.binaryArtifactId || '').trim(),
      sheetDocumentId: '',
      sheetId: '',
      cellId: '',
    };
  }

  return {
    ownerType: '',
    ownerId: '',
    sheetDocumentId: '',
    sheetId: '',
    cellId: '',
  };
}

function toLiveJobView(job) {
  const source = job && typeof job === 'object' ? job : {};
  const owner = deriveJobOwner(source);
  return {
    _id: String(source._id || ''),
    jobId: String(source._id || ''),
    type: String(source.type || ''),
    status: String(source.status || '').toLowerCase(),
    attempts: Number(source.attempts) || 0,
    maxAttempts: Number(source.maxAttempts) || 0,
    dedupeKey: String(source.dedupeKey || ''),
    error: String(source.lastError || ''),
    active: true,
    ownerType: owner.ownerType,
    ownerId: owner.ownerId,
    sheetDocumentId: owner.sheetDocumentId,
    sheetId: owner.sheetId,
    cellId: owner.cellId,
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    startedAt: source.startedAt || null,
    finishedAt: source.completedAt || null,
  };
}

function waitForJobStateChange(jobId, timeoutMs) {
  const normalizedJobId = String(jobId || '').trim();
  if (!normalizedJobId) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const timeout = Math.max(25, parseInt(timeoutMs, 10) || DEFAULT_POLL_INTERVAL_MS);
    const current = jobChangeWaitersByJobId.get(normalizedJobId) || [];
    const wrappedResolve = (value) => {
      clearTimeout(timer);
      const remaining = jobChangeWaitersByJobId.get(normalizedJobId) || [];
      const next = remaining.filter((entry) => entry !== wrappedResolve);
      if (next.length) {
        jobChangeWaitersByJobId.set(normalizedJobId, next);
      } else {
        jobChangeWaitersByJobId.delete(normalizedJobId);
      }
      resolve(value || null);
    };
    const timer = setTimeout(() => {
      wrappedResolve(null);
    }, timeout);
    current.push(wrappedResolve);
    jobChangeWaitersByJobId.set(normalizedJobId, current);
  });
}

function nowDate() {
  return new Date();
}

function toErrorMessage(error) {
  if (!error) return 'Unknown job error';
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string' && error.message.trim())
    return error.message.trim();
  return String(error);
}

function hashPreview(value) {
  return crypto.createHash('sha1').update(String(value || '')).digest('hex').slice(0, 12);
}

function compactLargeString(value, limit = 4096) {
  const text = String(value == null ? '' : value);
  if (text.length <= limit) return text;
  const preview = text.slice(0, 512);
  return `[omitted large text len=${text.length} sha1=${hashPreview(text)}]\n${preview}\n...[truncated]`;
}

function compactLargeValue(value, options = {}) {
  const depth = Number(options.depth) || 0;
  if (depth > 8) return '[omitted deep value]';
  if (typeof value === 'string') {
    return compactLargeString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => compactLargeValue(item, { depth: depth + 1 }));
  }
  if (value && typeof value === 'object') {
    const next = {};
    Object.keys(value).forEach((key) => {
      next[key] = compactLargeValue(value[key], { depth: depth + 1 });
    });
    return next;
  }
  return value;
}

async function compactStoredJobPayload(jobOrId) {
  const jobId =
    typeof jobOrId === 'string'
      ? String(jobOrId || '').trim()
      : String(jobOrId && jobOrId._id ? jobOrId._id : '').trim();
  if (!jobId) return;
  const job = await Jobs.findByIdAsync(jobId);
  if (!job) return;
  const status = String(job.status || '').trim().toLowerCase();
  if (!['completed', 'failed', 'cancelled'].includes(status)) return;
  const compactedPayload = compactLargeValue(job.payload || {});
  const before = JSON.stringify(job.payload || null);
  const after = JSON.stringify(compactedPayload || null);
  if (before === after) return;
  await Jobs.updateAsync(jobId, {
    $set: {
      payload: compactedPayload,
    },
  });
}

function ensureHandler(type) {
  const handler = jobHandlers.get(String(type || ''));
  if (!handler) {
    throw new Error(`No job handler registered for ${String(type || '')}`);
  }
  return handler;
}

function resolveHandlerValue(value, type, fallback) {
  if (typeof value === 'function') {
    const resolved = value(type);
    return resolveHandlerValue(resolved, type, fallback);
  }
  const numeric = parseInt(value, 10);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function getHandlerRetryPolicy(type) {
  const handler = ensureHandler(type);
  const policy =
    handler.retryPolicy && typeof handler.retryPolicy === 'object'
      ? handler.retryPolicy
      : {};
  return {
    maxAttempts: Math.max(
      1,
      resolveHandlerValue(
        policy.maxAttempts,
        type,
        resolveHandlerValue(handler.maxAttempts, type, 1),
      ),
    ),
    retryDelayMs: Math.max(
      250,
      resolveHandlerValue(
        policy.retryDelayMs,
        type,
        resolveHandlerValue(handler.retryDelayMs, type, DEFAULT_RETRY_DELAY_MS),
      ),
    ),
    backoffMultiplier: Math.max(
      1,
      Number(policy.backoffMultiplier || DEFAULT_BACKOFF_MULTIPLIER),
    ),
    maxRetryDelayMs: Math.max(
      250,
      resolveHandlerValue(
        policy.maxRetryDelayMs,
        type,
        DEFAULT_MAX_RETRY_DELAY_MS,
      ),
    ),
  };
}

function getHandlerConcurrency(type) {
  const handler = ensureHandler(type);
  return Math.max(1, resolveHandlerValue(handler.concurrency, type, 1));
}

function getHandlerMaxAttempts(type) {
  return getHandlerRetryPolicy(type).maxAttempts;
}

function getHandlerRetryDelayMs(type) {
  return getHandlerRetryPolicy(type).retryDelayMs;
}

function getHandlerLeaseTimeoutMs(type) {
  const handler = ensureHandler(type);
  return Math.max(
    1_000,
    resolveHandlerValue(handler.leaseTimeoutMs, type, DEFAULT_LEASE_TIMEOUT_MS),
  );
}

function getHandlerHeartbeatIntervalMs(type) {
  const handler = ensureHandler(type);
  const requested = Math.max(
    500,
    resolveHandlerValue(
      handler.heartbeatIntervalMs,
      type,
      DEFAULT_HEARTBEAT_INTERVAL_MS,
    ),
  );
  return Math.min(
    requested,
    Math.max(500, Math.floor(getHandlerLeaseTimeoutMs(type) / 2)),
  );
}

function getHandlerTimeoutMs(type) {
  const handler = ensureHandler(type);
  return Math.max(
    1_000,
    resolveHandlerValue(handler.timeoutMs, type, DEFAULT_TIMEOUT_MS),
  );
}

function getActiveCount(type) {
  return activeCountsByType.get(type) || 0;
}

function setActiveCount(type, count) {
  activeCountsByType.set(type, Math.max(0, count));
}

function canRunMore(type) {
  return getActiveCount(type) < getHandlerConcurrency(type);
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

async function appendJobLog(jobOrFields, event, details = {}) {
  const source =
    jobOrFields && typeof jobOrFields === 'object' ? jobOrFields : {};
  const entry = {
    jobId: String(source._id || source.jobId || ''),
    type: String(source.type || ''),
    status: String(source.status || ''),
    event: String(event || ''),
    attempt: Number(source.attempts) || 0,
    lockToken: String(source.lockToken || ''),
    createdAt: nowDate(),
    details:
      details && typeof details === 'object' ? details : { value: details },
  };
  try {
    await JobLogs.insertAsync(entry);
  } catch (error) {
    log('log.insert_error', {
      jobId: entry.jobId,
      event: entry.event,
      message: toErrorMessage(error),
    });
  }
  publishJobEvent(`jobs.${entry.event}`, source, entry.details);
}

async function appendDeadLetter(job, error, reason) {
  if (!job) return;
  const deadLetter = {
    jobId: String(job._id || ''),
    type: String(job.type || ''),
    dedupeKey: String(job.dedupeKey || ''),
    payload: job.payload || {},
    attempts: Number(job.attempts) || 0,
    maxAttempts: Number(job.maxAttempts) || 0,
    failedAt: nowDate(),
    reason: String(reason || 'final-failure'),
    errorMessage: toErrorMessage(error),
    lastError: String(job.lastError || ''),
    timeoutMs: Number(job.timeoutMs) || 0,
    leaseTimeoutMs: Number(job.leaseTimeoutMs) || 0,
    heartbeatIntervalMs: Number(job.heartbeatIntervalMs) || 0,
    snapshot: compactLargeValue({
      ...job,
      payload: job.payload || {},
    }),
  };
  try {
    await DeadLetterJobs.insertAsync(deadLetter);
  } catch (insertError) {
    log('dead_letter.insert_error', {
      jobId: deadLetter.jobId,
      message: toErrorMessage(insertError),
    });
  }
}

function scheduleDrain(type) {
  setTimeout(() => {
    drainJobs(type).catch((error) => {
      log('drain.error', { type, message: toErrorMessage(error) });
    });
  }, 0);
}

function stopJobHeartbeat(jobId) {
  const timer = heartbeatTimersByJobId.get(String(jobId || ''));
  if (timer) {
    clearInterval(timer);
    heartbeatTimersByJobId.delete(String(jobId || ''));
  }
}

async function heartbeatJobLease(job) {
  const leaseTimeoutMs = Math.max(
    1_000,
    parseInt(job.leaseTimeoutMs, 10) || DEFAULT_LEASE_TIMEOUT_MS,
  );
  const heartbeatAt = nowDate();
  const leaseUntil = new Date(heartbeatAt.getTime() + leaseTimeoutMs);
  const result = await Jobs.rawCollection().findOneAndUpdate(
    {
      _id: job._id,
      lockToken: job.lockToken,
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
    },
    {
      $set: {
        updatedAt: heartbeatAt,
        heartbeatAt,
        lockUntil: leaseUntil,
      },
    },
    {
      returnDocument: 'after',
    },
  );
  const nextJob =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  if (nextJob) {
    job.lockUntil = nextJob.lockUntil;
    job.heartbeatAt = nextJob.heartbeatAt;
    await appendJobLog(nextJob, 'heartbeat', {
      lockUntil: nextJob.lockUntil,
    });
  }
  return nextJob;
}

function startJobHeartbeat(job) {
  stopJobHeartbeat(job && job._id);
  const intervalMs = Math.max(
    500,
    parseInt(job && job.heartbeatIntervalMs, 10) ||
      DEFAULT_HEARTBEAT_INTERVAL_MS,
  );
  const timer = setInterval(() => {
    heartbeatJobLease(job).catch((error) => {
      log('heartbeat.error', {
        jobId: job && job._id,
        type: job && job.type,
        message: toErrorMessage(error),
      });
    });
  }, intervalMs);
  heartbeatTimersByJobId.set(String((job && job._id) || ''), timer);
  return () => stopJobHeartbeat(job && job._id);
}

async function claimNextJob(type) {
  const collection = Jobs.rawCollection();
  const now = nowDate();
  const leaseTimeoutMs = getHandlerLeaseTimeoutMs(type);
  const heartbeatIntervalMs = getHandlerHeartbeatIntervalMs(type);
  const timeoutMs = getHandlerTimeoutMs(type);
  const result = await collection.findOneAndUpdate(
    {
      type,
      status: { $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING] },
      runAt: { $lte: now },
    },
    {
      $set: {
        status: JOB_STATUS.LEASED,
        updatedAt: now,
        leasedAt: now,
        startedAt: null,
        heartbeatAt: now,
        timeoutMs,
        leaseTimeoutMs,
        heartbeatIntervalMs,
        lockToken: crypto.randomUUID(),
        lockUntil: new Date(now.getTime() + leaseTimeoutMs),
      },
      $inc: { attempts: 1 },
    },
    {
      sort: { priority: -1, runAt: 1, createdAt: 1 },
      returnDocument: 'after',
    },
  );

  const job =
    result &&
    typeof result === 'object' &&
    Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  if (job) {
    log('claimed', {
      jobId: job._id,
      type,
      attempts: job.attempts,
      dedupeKey: job.dedupeKey || '',
      leaseUntil: job.lockUntil,
    });
    await appendJobLog(job, 'claimed', {
      dedupeKey: job.dedupeKey || '',
      leaseUntil: job.lockUntil,
    });
  }
  return job;
}

async function markJobRunning(job) {
  const startedAt = nowDate();
  const result = await Jobs.rawCollection().findOneAndUpdate(
    {
      _id: job._id,
      lockToken: job.lockToken,
      status: JOB_STATUS.LEASED,
    },
    {
      $set: {
        status: JOB_STATUS.RUNNING,
        startedAt,
        updatedAt: startedAt,
      },
    },
    {
      returnDocument: 'after',
    },
  );
  const nextJob =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  if (nextJob) {
    Object.assign(job, nextJob);
    await appendJobLog(nextJob, 'running', {});
  }
  return nextJob;
}

async function markJobCompleted(job, resultValue) {
  const completedAt = nowDate();
  const result = await Jobs.rawCollection().findOneAndUpdate(
    {
      _id: job._id,
      lockToken: job.lockToken,
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
    },
    {
      $set: {
        status: JOB_STATUS.COMPLETED,
        result: resultValue,
        updatedAt: completedAt,
        completedAt,
        heartbeatAt: completedAt,
        lockUntil: null,
      },
      $unset: {
        lastError: '',
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
    },
    {
      returnDocument: 'after',
    },
  );
  const nextJob =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  const completedJob = nextJob || job;
  if (completedJob && completedJob.type && completedJob.dedupeKey) {
    await Jobs.updateAsync(
      {
        _id: { $ne: completedJob._id },
        type: String(completedJob.type || ''),
        dedupeKey: String(completedJob.dedupeKey || ''),
        status: {
          $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING],
        },
      },
      {
        $set: {
          status: JOB_STATUS.CANCELLED,
          updatedAt: completedAt,
          completedAt,
          lastError: 'Cancelled as duplicate of completed job',
          lockUntil: null,
        },
        $unset: {
          leaseTimeoutMs: '',
          heartbeatIntervalMs: '',
          lockToken: '',
        },
      },
      { multi: true },
    );
  }
  await appendJobLog(completedJob, 'completed', {});
  publishJobEvent('jobs.state', completedJob, {
    status: JOB_STATUS.COMPLETED,
    hasResult: resultValue !== undefined,
  });
  await compactStoredJobPayload(completedJob);
}

async function markJobCancelled(job, reason) {
  const cancelledAt = nowDate();
  const result = await Jobs.rawCollection().findOneAndUpdate(
    {
      _id: job._id,
      lockToken: job.lockToken,
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
    },
    {
      $set: {
        status: JOB_STATUS.CANCELLED,
        updatedAt: cancelledAt,
        completedAt: cancelledAt,
        lastError: String(reason || 'cancelled'),
        lockUntil: null,
      },
      $unset: {
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
    },
    {
      returnDocument: 'after',
    },
  );
  const nextJob =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  await appendJobLog(nextJob || job, 'cancelled', {
    reason: String(reason || 'cancelled'),
  });
  await compactStoredJobPayload(nextJob || job);
}

async function requeueDeferredJob(job, outcome) {
  const delayMs = Math.max(
    250,
    parseInt(outcome && outcome.delayMs, 10) || DEFAULT_RETRY_DELAY_MS,
  );
  const runAt = new Date(Date.now() + delayMs);
  await Jobs.rawCollection().findOneAndUpdate(
    {
      _id: job._id,
      lockToken: job.lockToken,
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
    },
    {
      $set: {
        status: JOB_STATUS.RETRYING,
        runAt,
        updatedAt: nowDate(),
        heartbeatAt: nowDate(),
        lockUntil: null,
        lastError: outcome && outcome.reason ? String(outcome.reason) : '',
      },
      $unset: {
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
      $inc: { attempts: -1 },
    },
    {
      returnDocument: 'after',
    },
  );
  await appendJobLog(job, 'deferred', {
    delayMs,
    reason: outcome && outcome.reason ? String(outcome.reason) : '',
  });
  log('deferred', {
    jobId: job._id,
    type: job.type,
    delayMs,
    reason: outcome && outcome.reason ? String(outcome.reason) : '',
  });
  publishJobEvent('jobs.state', job, {
    status: JOB_STATUS.RETRYING,
    delayMs,
    reason: outcome && outcome.reason ? String(outcome.reason) : '',
  });
}

async function requeueFailedJob(job, error) {
  const retryPolicy = getHandlerRetryPolicy(job.type);
  const maxAttempts = Math.max(
    1,
    parseInt(job.maxAttempts, 10) || retryPolicy.maxAttempts,
  );
  const retryDelayMs = Math.max(
    250,
    parseInt(job.retryDelayMs, 10) || retryPolicy.retryDelayMs,
  );
  const attempts = Math.max(1, Number(job.attempts) || 1);
  const nextDelayMs = Math.min(
    retryPolicy.maxRetryDelayMs,
    Math.round(
      retryDelayMs *
        Math.pow(retryPolicy.backoffMultiplier, Math.max(0, attempts - 1)),
    ),
  );

  if ((job.attempts || 0) < maxAttempts) {
    const runAt = new Date(Date.now() + nextDelayMs);
    await Jobs.rawCollection().findOneAndUpdate(
      {
        _id: job._id,
        lockToken: job.lockToken,
        status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
      },
      {
        $set: {
          status: JOB_STATUS.RETRYING,
          runAt,
          updatedAt: nowDate(),
          heartbeatAt: nowDate(),
          lockUntil: null,
          lastError: toErrorMessage(error),
        },
        $unset: {
          leaseTimeoutMs: '',
          heartbeatIntervalMs: '',
          lockToken: '',
        },
      },
      {
        returnDocument: 'after',
      },
    );
    await appendJobLog(job, 'retrying', {
      delayMs: nextDelayMs,
      maxAttempts,
      message: toErrorMessage(error),
    });
    log('retry', {
      jobId: job._id,
      type: job.type,
      attempts: job.attempts,
      maxAttempts,
      message: toErrorMessage(error),
      delayMs: nextDelayMs,
    });
    publishJobEvent('jobs.state', job, {
      status: JOB_STATUS.RETRYING,
      delayMs: nextDelayMs,
      message: toErrorMessage(error),
      maxAttempts,
    });
    return;
  }

  const failedAt = nowDate();
  await Jobs.rawCollection().findOneAndUpdate(
    {
      _id: job._id,
      lockToken: job.lockToken,
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
    },
    {
      $set: {
        status: JOB_STATUS.FAILED,
        updatedAt: failedAt,
        completedAt: failedAt,
        heartbeatAt: failedAt,
        lockUntil: null,
        lastError: toErrorMessage(error),
      },
      $unset: {
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
    },
    {
      returnDocument: 'after',
    },
  );
  await appendDeadLetter(job, error, 'final-failure');
  await appendJobLog(job, 'failed', {
    maxAttempts,
    message: toErrorMessage(error),
  });
  log('failed', {
    jobId: job._id,
    type: job.type,
    attempts: job.attempts,
    message: toErrorMessage(error),
  });
  publishJobEvent('jobs.state', job, {
    status: JOB_STATUS.FAILED,
    message: toErrorMessage(error),
    maxAttempts,
  });
  await compactStoredJobPayload(job);
}

async function executeClaimedJob(type, job, handler) {
  const stopHeartbeat = startJobHeartbeat(job);
  let timeoutTimer = null;
  let runPromise = null;
  try {
    const runningJob = await markJobRunning(job);
    if (!runningJob) {
      return;
    }

    const timeoutMs = Math.max(
      1_000,
      parseInt(runningJob.timeoutMs, 10) || DEFAULT_TIMEOUT_MS,
    );
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => {
        reject(new Error(`Job timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });
    runPromise = Promise.resolve().then(() => handler.run(runningJob));
    runPromise.catch(() => {});

    const result = await Promise.race([runPromise, timeoutPromise]);

    if (result && result.__jobDeferred) {
      await requeueDeferredJob(runningJob, result);
    } else {
      await markJobCompleted(runningJob, result);
      log('completed', { jobId: runningJob._id, type });
    }
  } catch (error) {
    await requeueFailedJob(job, error);
  } finally {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
    }
    stopHeartbeat();
    setActiveCount(type, getActiveCount(type) - 1);
    scheduleDrain(type);
  }
}

async function drainJobs(type) {
  if (!isWorkerEnabled()) {
    return;
  }
  while (canRunMore(type)) {
    const job = await claimNextJob(type);
    if (!job) {
      return;
    }

    const handler = ensureHandler(type);
    setActiveCount(type, getActiveCount(type) + 1);
    executeClaimedJob(type, job, handler).catch((error) => {
      log('execute.error', {
        jobId: job && job._id,
        type,
        message: toErrorMessage(error),
      });
    });
  }
}

async function recoverInterruptedJobs() {
  const now = nowDate();
  await Jobs.updateAsync(
    {
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
    },
    {
      $set: {
        status: JOB_STATUS.QUEUED,
        updatedAt: now,
        runAt: now,
        lockUntil: null,
        lastError: 'Recovered on worker startup',
      },
      $unset: {
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
    },
    { multi: true },
  );
}

async function recoverExpiredLeases() {
  const now = nowDate();
  const expiredJobs = await Jobs.find(
    {
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
      lockUntil: { $lte: now },
    },
    {
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        attempts: 1,
        lockToken: 1,
        lastError: 1,
      },
    },
  ).fetchAsync();

  if (!expiredJobs.length) return;

  await Jobs.updateAsync(
    {
      status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
      lockUntil: { $lte: now },
    },
    {
      $set: {
        status: JOB_STATUS.RETRYING,
        updatedAt: now,
        runAt: now,
        lockUntil: null,
        lastError: 'Recovered expired lease',
      },
      $unset: {
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
    },
    { multi: true },
  );

  for (let i = 0; i < expiredJobs.length; i += 1) {
    const job = expiredJobs[i];
    stopJobHeartbeat(job && job._id);
    await appendJobLog(job, 'lease_recovered', {
      reason: 'expired-lease',
    });
    log('lease.recovered', {
      jobId: job && job._id,
      type: job && job.type,
      status: job && job.status,
    });
  }
}

function startRecoverySweep() {
  if (recoverySweepTimer) return;
  recoverySweepTimer = setInterval(() => {
    recoverExpiredLeases()
      .then(() => {
        pokeJobsWorker();
      })
      .catch((error) => {
        log('recovery.error', { message: toErrorMessage(error) });
      });
  }, DEFAULT_RECOVERY_SWEEP_INTERVAL_MS);
}

function validateRegisteredHandler(type, options) {
  const normalizedType = String(type || '').trim();
  if (!normalizedType) throw new Error('Job handler requires a type');
  if (!options || typeof options.run !== 'function') {
    throw new Error(
      `Job handler ${normalizedType} must provide a run(job) function`,
    );
  }
  if (!options.payloadSchema) {
    throw new Error(
      `Job handler ${normalizedType} must provide a payloadSchema`,
    );
  }
  if (!options.idempotencyStrategy) {
    throw new Error(
      `Job handler ${normalizedType} must provide an idempotencyStrategy`,
    );
  }
  const timeoutMs = resolveHandlerValue(options.timeoutMs, normalizedType, NaN);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      `Job handler ${normalizedType} must provide a positive timeoutMs`,
    );
  }
}

function getJobHandlerMetadata(type) {
  const handler = ensureHandler(type);
  return {
    description: String(handler.description || ''),
    payloadSchema: String(handler.payloadSchemaDescription || 'custom'),
    idempotencyStrategy: String(handler.idempotencyStrategy || ''),
    timeoutMs: getHandlerTimeoutMs(type),
    leaseTimeoutMs: getHandlerLeaseTimeoutMs(type),
    heartbeatIntervalMs: getHandlerHeartbeatIntervalMs(type),
    retryPolicy: getHandlerRetryPolicy(type),
  };
}

export function registerJobHandler(type, options) {
  validateRegisteredHandler(type, options);
  const normalizedType = String(type || '').trim();

  jobHandlers.set(normalizedType, {
    run: options.run,
    concurrency: options.concurrency,
    maxAttempts: options.maxAttempts,
    retryDelayMs: options.retryDelayMs,
    retryPolicy: options.retryPolicy,
    timeoutMs: options.timeoutMs,
    leaseTimeoutMs: options.leaseTimeoutMs,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    payloadSchema: options.payloadSchema,
    payloadSchemaDescription: String(options.payloadSchemaDescription || ''),
    idempotencyStrategy: String(options.idempotencyStrategy || ''),
    description: String(options.description || ''),
  });

  if (jobsWorkerStarted) {
    scheduleDrain(normalizedType);
  }
}

export async function enqueueDurableJob({
  type,
  payload,
  dedupeKey = '',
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
      await appendJobLog(completed, 'dedupe_hit_completed', {
        dedupeKey: normalizedDedupeKey,
      });
      return completed;
    }
  }

  const createdAt = nowDate();
  const jobDoc = {
    type: normalizedType,
    payload: normalizedPayload,
    dedupeKey: normalizedDedupeKey,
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
    runAt: runAt instanceof Date ? runAt : createdAt,
    createdAt,
    updatedAt: createdAt,
    leasedAt: null,
    startedAt: null,
    completedAt: null,
    heartbeatAt: null,
    lockUntil: null,
    lockToken: '',
    lastError: '',
    result: null,
    handlerMeta: getJobHandlerMetadata(normalizedType),
  };

  const jobId = await Jobs.insertAsync(jobDoc);
  const job = await Jobs.findOneAsync(jobId);
  await appendJobLog(job, 'queued', {
    dedupeKey: normalizedDedupeKey,
    runAt: job && job.runAt,
  });
  publishJobEvent('jobs.state', job, {
    status: JOB_STATUS.QUEUED,
    runAt: job && job.runAt ? job.runAt : null,
  });
  scheduleDrain(normalizedType);
  return job;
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
        lastError: 1,
      },
    });
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }
    if (job.status === JOB_STATUS.COMPLETED) {
      return job.result;
    }
    if (job.status === JOB_STATUS.FAILED) {
      throw new Error(String(job.lastError || 'Job failed'));
    }
    if (job.status === JOB_STATUS.CANCELLED) {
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
  recoverInterruptedJobs()
    .then(() => {
      startRecoverySweep();
      log('worker.started', { handlers: Array.from(jobHandlers.keys()) });
      Array.from(jobHandlers.keys()).forEach((type) => {
        scheduleDrain(type);
      });
    })
    .catch((error) => {
      log('worker.start_error', { message: toErrorMessage(error) });
    });
}

export function isJobsWorkerStarted() {
  return jobsWorkerStarted;
}

export function pokeJobsWorker() {
  if (!jobsWorkerStarted) return;
  Array.from(jobHandlers.keys()).forEach((type) => {
    scheduleDrain(type);
  });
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
    const records = await Jobs.find(
      {
        $or: [
          {
            status: {
              $in: ['queued', 'retrying'],
            },
          },
          {
            status: {
              $in: ['leased', 'running'],
            },
            lockUntil: { $gt: new Date() },
          },
        ],
      },
      {
        sort: { updatedAt: -1, createdAt: -1 },
        limit: Math.max(1, Math.min(1000, parseInt(limit, 10) || 200)),
      },
    ).fetchAsync();
    return (Array.isArray(records) ? records : []).map((item) => toLiveJobView(item));
  },
  async 'jobs.view'(jobId) {
    check(jobId, String);
    const job = await Jobs.findOneAsync(jobId);
    return job ? toLiveJobView(job) : null;
  },
  async 'jobs.get'(jobId) {
    check(jobId, String);
    return Jobs.findOneAsync(jobId);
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
      {
        $set: {
          status: JOB_STATUS.CANCELLED,
          updatedAt: now,
          completedAt: now,
          lastError: 'Cancelled manually',
          lockUntil: null,
        },
        $unset: {
          leaseTimeoutMs: '',
          heartbeatIntervalMs: '',
          lockToken: '',
        },
      },
    );
    stopJobHeartbeat(jobId);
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
