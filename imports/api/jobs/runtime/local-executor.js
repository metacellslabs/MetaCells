import crypto from 'crypto';
import { debugLog } from '../../../lib/debug-log.js';
import { recordAIProfileEvent } from '../../ai/profile-events.js';
import {
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LEASE_TIMEOUT_MS,
  DEFAULT_RECOVERY_SWEEP_INTERVAL_MS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  JOB_STATUS,
} from '../constants.js';
import {
  appendDeadLetter,
  appendJobLog,
  compactStoredJobPayload,
  externalizeJobResultValue,
  hydrateJobRecordPayload,
  Jobs,
  publishJobEvent,
} from '../store.js';
import {
  ensureHandler,
  getHandlerConcurrency,
  getHandlerHeartbeatIntervalMs,
  getHandlerLeaseTimeoutMs,
  getHandlerRetryPolicy,
  getHandlerTimeoutMs,
} from '../registry.js';
import { applySystemJobRetryPolicy } from '../system-policy.js';
import { findNewerCellJob } from './stale-check.js';

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function nowDate() {
  return new Date();
}

function toErrorMessage(error) {
  if (!error) return 'Unknown job error';
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim();
  }
  return String(error);
}

function isNonRetryableJobError(error) {
  return !!(error && typeof error === 'object' && error.retryable === false);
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

function log(event, payload) {
  debugLog('jobs', `[jobs-local] ${event}`, payload);
}

export function createLocalJobsExecutor({ isWorkerEnabled }) {
  const activeCountsByType = new Map();
  const heartbeatTimersByJobId = new Map();
  let recoverySweepTimer = null;

  function getActiveCount(type) {
    return activeCountsByType.get(type) || 0;
  }

  function setActiveCount(type, count) {
    activeCountsByType.set(type, Math.max(0, count));
  }

  function canRunMore(type) {
    return getActiveCount(type) < getHandlerConcurrency(type);
  }

  function scheduleDrain(type) {
    const timer = setTimeout(() => {
      drainJobs(type).catch((error) => {
        log('drain.error', { type, message: toErrorMessage(error) });
      });
    }, 0);
    unrefTimer(timer);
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
    unrefTimer(timer);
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
      const aiTraceId = buildAIJobTraceId(job);
      const payload = job.payload && typeof job.payload === 'object' ? job.payload : {};
      const queueMeta =
        payload.queueMeta && typeof payload.queueMeta === 'object'
          ? payload.queueMeta
          : {};
      log('claimed', {
        jobId: job._id,
        type,
        attempts: job.attempts,
        dedupeKey: job.dedupeKey || '',
        leaseUntil: job.lockUntil,
      });
      if (aiTraceId) {
        debugLog('aiJobQueue', '[ai-job][server]', {
          traceId: aiTraceId,
          step: 'job.claimed',
          attempts: Number(job.attempts) || 0,
        });
        await recordAIProfileEvent({
          traceId: aiTraceId,
          source: 'aiJobQueue',
          step: 'job.claimed',
          sheetDocumentId: String(queueMeta.sheetDocumentId || ''),
          activeSheetId: String(queueMeta.activeSheetId || ''),
          sourceCellId: String(queueMeta.sourceCellId || ''),
          attempts: Number(job.attempts) || 0,
        });
      }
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
      const aiTraceId = buildAIJobTraceId(nextJob);
      const nextPayload =
        nextJob.payload && typeof nextJob.payload === 'object' ? nextJob.payload : {};
      const nextQueueMeta =
        nextPayload.queueMeta && typeof nextPayload.queueMeta === 'object'
          ? nextPayload.queueMeta
          : {};
      if (aiTraceId) {
        debugLog('aiJobQueue', '[ai-job][server]', {
          traceId: aiTraceId,
          step: 'job.running',
          attempts: Number(nextJob.attempts) || 0,
        });
        await recordAIProfileEvent({
          traceId: aiTraceId,
          source: 'aiJobQueue',
          step: 'job.running',
          sheetDocumentId: String(nextQueueMeta.sheetDocumentId || ''),
          activeSheetId: String(nextQueueMeta.activeSheetId || ''),
          sourceCellId: String(nextQueueMeta.sourceCellId || ''),
          attempts: Number(nextJob.attempts) || 0,
        });
      }
      await appendJobLog(nextJob, 'running', {});
    }
    return nextJob;
  }

  async function markJobCompleted(job, resultValue) {
    const completedAt = nowDate();
    const resultEnvelope =
      resultValue &&
      typeof resultValue === 'object' &&
      resultValue.__jobResultEnvelope === true
        ? resultValue
        : null;
    const publicResultValue = resultEnvelope ? resultEnvelope.result : resultValue;
    let resultMeta =
      resultEnvelope && resultEnvelope.resultMeta && typeof resultEnvelope.resultMeta === 'object'
        ? resultEnvelope.resultMeta
        : null;
    if (!resultMeta && /^ai\./.test(String(job && job.type ? job.type : ''))) {
      resultMeta = {
        reason: 'missing_result_meta',
        providerFetch: false,
        anomaly: true,
      };
    }
    const storedResultValue = await externalizeJobResultValue(publicResultValue, {
      ownerType: 'job',
      ownerId: String(job && job._id ? job._id : '').trim(),
      fieldKey: 'result',
    });
    const setFields = {
      status: JOB_STATUS.COMPLETED,
      result: storedResultValue,
      updatedAt: completedAt,
      completedAt,
      heartbeatAt: completedAt,
      lockUntil: null,
    };
    if (resultMeta) setFields.resultMeta = resultMeta;
    const result = await Jobs.rawCollection().findOneAndUpdate(
      {
        _id: job._id,
        lockToken: job.lockToken,
        status: { $in: [JOB_STATUS.LEASED, JOB_STATUS.RUNNING] },
      },
      {
        $set: setFields,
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
          status: { $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING] },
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

  function buildSkippedJobResultEnvelope(reason, details = {}) {
    return {
      __jobResultEnvelope: true,
      result: '',
      resultMeta: {
        skipped: true,
        reason: String(reason || '') || 'stale-cell-job',
        ...details,
      },
    };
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
    const effectiveRetryPolicy = applySystemJobRetryPolicy(job.type, {
      ...retryPolicy,
      maxAttempts: parseInt(job.maxAttempts, 10) || retryPolicy.maxAttempts,
      retryDelayMs: parseInt(job.retryDelayMs, 10) || retryPolicy.retryDelayMs,
    });
    const maxAttempts = effectiveRetryPolicy.maxAttempts;
    const retryDelayMs = effectiveRetryPolicy.retryDelayMs;
    const attempts = Math.max(1, Number(job.attempts) || 1);
    const nextDelayMs = Math.min(
      effectiveRetryPolicy.maxRetryDelayMs,
      Math.round(
        retryDelayMs *
          Math.pow(
            effectiveRetryPolicy.backoffMultiplier,
            Math.max(0, attempts - 1),
          ),
      ),
    );

    if (!isNonRetryableJobError(error) && (job.attempts || 0) < maxAttempts) {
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
    let runningJob = null;
    let timeoutTimer = null;
    let runPromise = null;
    try {
      runningJob = await markJobRunning(job);
      if (!runningJob) return;
      runningJob = await hydrateJobRecordPayload(runningJob);
      const newerCellJob = await findNewerCellJob(runningJob);
      if (newerCellJob) {
        await appendJobLog(runningJob, 'skipped_stale', {
          newerJobId: String(newerCellJob._id || ''),
          newerStatus: String(newerCellJob.status || ''),
          staleReason: String(newerCellJob.reason || ''),
        });
        await markJobCompleted(
          runningJob,
          buildSkippedJobResultEnvelope(
            String(newerCellJob.reason || '') || 'stale-cell-job',
            {
              newerJobId: String(newerCellJob._id || ''),
            },
          ),
        );
        log('skipped.stale', {
          jobId: String(runningJob._id || ''),
          type,
          newerJobId: String(newerCellJob._id || ''),
          newerStatus: String(newerCellJob.status || ''),
          staleReason: String(newerCellJob.reason || ''),
        });
        return;
      }
      const aiTraceId = buildAIJobTraceId(runningJob);
      const timeoutMs = Math.max(
        1_000,
        parseInt(runningJob.timeoutMs, 10) || DEFAULT_TIMEOUT_MS,
      );
      const timeoutPromise = new Promise((_, reject) => {
        timeoutTimer = setTimeout(() => {
          reject(new Error(`Job timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        unrefTimer(timeoutTimer);
      });
      runPromise = Promise.resolve().then(() => {
        if (aiTraceId) {
          debugLog('aiJobQueue', '[ai-job][server]', {
            traceId: aiTraceId,
            step: 'job.handler.enter',
            attempts: Number(runningJob.attempts) || 0,
          });
          const runningPayload =
            runningJob.payload && typeof runningJob.payload === 'object'
              ? runningJob.payload
              : {};
          const runningQueueMeta =
            runningPayload.queueMeta && typeof runningPayload.queueMeta === 'object'
              ? runningPayload.queueMeta
              : {};
          recordAIProfileEvent({
            traceId: aiTraceId,
            source: 'aiJobQueue',
            step: 'job.handler.enter',
            sheetDocumentId: String(runningQueueMeta.sheetDocumentId || ''),
            activeSheetId: String(runningQueueMeta.activeSheetId || ''),
            sourceCellId: String(runningQueueMeta.sourceCellId || ''),
            attempts: Number(runningJob.attempts) || 0,
          }).catch(() => {});
        }
        return handler.run(runningJob);
      });
      runPromise.catch(() => {});

      const result = await Promise.race([runPromise, timeoutPromise]);
      if (result && result.__jobDeferred) {
        await requeueDeferredJob(runningJob, result);
      } else {
        await markJobCompleted(runningJob, result);
        log('completed', { jobId: runningJob._id, type });
      }
    } catch (error) {
      await requeueFailedJob(runningJob || job, error);
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      stopHeartbeat();
      setActiveCount(type, getActiveCount(type) - 1);
      scheduleDrain(type);
    }
  }

  async function drainJobs(type) {
    if (typeof isWorkerEnabled === 'function' && !isWorkerEnabled()) return;
    while (canRunMore(type)) {
      const job = await claimNextJob(type);
      if (!job) return;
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

  function startRecoverySweep(onRecovered) {
    if (recoverySweepTimer) return;
    recoverySweepTimer = setInterval(() => {
      recoverExpiredLeases()
        .then(() => {
          if (typeof onRecovered === 'function') onRecovered();
        })
        .catch((error) => {
          log('recovery.error', { message: toErrorMessage(error) });
        });
    }, DEFAULT_RECOVERY_SWEEP_INTERVAL_MS);
    unrefTimer(recoverySweepTimer);
  }

  function pokeAllTypes(types) {
    (Array.isArray(types) ? types : []).forEach((type) => {
      scheduleDrain(type);
    });
  }

  return {
    scheduleDrain,
    stopJobHeartbeat,
    recoverInterruptedJobs,
    startRecoverySweep,
    pokeAllTypes,
  };
}
