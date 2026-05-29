import { debugLog } from '../../../lib/debug-log.js';
import { recordAIProfileEvent } from '../../ai/profile-events.js';
import { getJobsBackendKind } from '../backend.js';
import { JOB_STATUS, DEFAULT_RETRY_DELAY_MS, DEFAULT_TIMEOUT_MS } from '../constants.js';
import { applySystemJobRetryPolicy } from '../system-policy.js';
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
  findNewerCellJob,
  getJobQueueMeta,
} from './stale-check.js';

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function nowDate() {
  return new Date();
}

function asValidDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getFutureDelayMs(...values) {
  const now = Date.now();
  for (let index = 0; index < values.length; index += 1) {
    const date = asValidDate(values[index]);
    if (date && date.getTime() > now) {
      return date.getTime() - now;
    }
  }
  return 0;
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

async function markJobRunningFromDelivery(job) {
  const startedAt = nowDate();
  const result = await Jobs.rawCollection().findOneAndUpdate(
    {
      _id: job._id,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.RETRYING,
          JOB_STATUS.RUNNING,
        ],
      },
    },
    {
      $set: {
        status: JOB_STATUS.RUNNING,
        startedAt,
        updatedAt: startedAt,
      },
      $unset: {
        nextRetryAt: '',
      },
      $inc: { attempts: 1 },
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
    await appendJobLog(nextJob, 'running', {
      backend: getJobsBackendKind(),
    });
  }
  return nextJob;
}

async function heartbeatDeliveredJob(job) {
  const heartbeatAt = nowDate();
  await Jobs.updateAsync(
    {
      _id: job._id,
      status: JOB_STATUS.RUNNING,
    },
    {
      $set: {
        updatedAt: heartbeatAt,
      },
    },
  );
}

async function markJobCompletedFromDelivery(job, resultValue) {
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
  };
  if (resultMeta) setFields.resultMeta = resultMeta;
  await Jobs.updateAsync(
    {
      _id: job._id,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.RETRYING,
          JOB_STATUS.RUNNING,
        ],
      },
    },
    {
      $set: setFields,
      $unset: {
        lastError: '',
        nextRetryAt: '',
      },
    },
  );
  const completedJob = (await Jobs.findOneAsync(job._id)) || job;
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
        },
      },
      { multi: true },
    );
  }
  await appendJobLog(completedJob, 'completed', {
    backend: getJobsBackendKind(),
  });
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

async function markJobRetryingFromDelivery(job, error, delayMs) {
  const nextRetryAt = new Date(Date.now() + delayMs);
  await Jobs.updateAsync(
    {
      _id: job._id,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.RETRYING,
          JOB_STATUS.RUNNING,
        ],
      },
    },
    {
      $set: {
        status: JOB_STATUS.RETRYING,
        updatedAt: nowDate(),
        lastError: toErrorMessage(error),
        nextRetryAt,
      },
    },
  );
  await appendJobLog(job, 'retrying', {
    delayMs,
    maxAttempts: Number(job.maxAttempts) || 0,
    message: toErrorMessage(error),
    backend: getJobsBackendKind(),
  });
  publishJobEvent('jobs.state', job, {
    status: JOB_STATUS.RETRYING,
    delayMs,
    message: toErrorMessage(error),
    maxAttempts: Number(job.maxAttempts) || 0,
  });
}

async function markJobFailedFromDelivery(job, error, maxAttempts) {
  const failedAt = nowDate();
  await Jobs.updateAsync(
    {
      _id: job._id,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.RETRYING,
          JOB_STATUS.RUNNING,
        ],
      },
    },
    {
      $set: {
        status: JOB_STATUS.FAILED,
        updatedAt: failedAt,
        completedAt: failedAt,
        lastError: toErrorMessage(error),
      },
      $unset: {
        nextRetryAt: '',
      },
    },
  );
  const failedJob = (await Jobs.findOneAsync(job._id)) || job;
  await appendDeadLetter(failedJob, error, 'final-failure');
  await appendJobLog(failedJob, 'failed', {
    maxAttempts,
    message: toErrorMessage(error),
    backend: getJobsBackendKind(),
  });
  publishJobEvent('jobs.state', failedJob, {
    status: JOB_STATUS.FAILED,
    message: toErrorMessage(error),
    maxAttempts,
  });
  await compactStoredJobPayload(failedJob);
}

export async function executeJetStreamDeliveredJob(type, delivery, handler, options = {}) {
  let runningJob = null;
  let timeoutTimer = null;
  let heartbeatTimer = null;
  try {
    const deliveredJobId = String(delivery && delivery.jobId ? delivery.jobId : '').trim();
    if (!deliveredJobId) {
      delivery.fail('missing-job-id');
      return;
    }
    const current = await Jobs.findOneAsync(deliveredJobId);
    if (!current) {
      delivery.fail('job-not-found');
      return;
    }
    const currentStatus = String(current.status || '').trim().toLowerCase();
    if (
      [
        JOB_STATUS.COMPLETED,
        JOB_STATUS.FAILED,
        JOB_STATUS.CANCELLED,
      ].includes(currentStatus)
    ) {
      delivery.ack();
      return;
    }
    const deferredDelayMs = getFutureDelayMs(
      current.notBeforeAt,
      current.nextRetryAt,
    );
    if (deferredDelayMs > 0) {
      delivery.retry(deferredDelayMs);
      return;
    }

    runningJob = await markJobRunningFromDelivery(current);
    if (!runningJob) {
      delivery.ack();
      return;
    }
    runningJob = await hydrateJobRecordPayload(runningJob);

    const heartbeatIntervalMs = Math.max(
      500,
      parseInt(options.heartbeatIntervalMs, 10) || 15_000,
    );
    heartbeatTimer = setInterval(() => {
      try {
        delivery.heartbeat();
      } catch (_error) {}
      heartbeatDeliveredJob(runningJob).catch(() => {});
    }, heartbeatIntervalMs);
    unrefTimer(heartbeatTimer);

    const newerCellJob = await findNewerCellJob(runningJob);
    if (newerCellJob) {
      await appendJobLog(runningJob, 'skipped_stale', {
        newerJobId: String(newerCellJob._id || ''),
        newerStatus: String(newerCellJob.status || ''),
        staleReason: String(newerCellJob.reason || ''),
      });
      await markJobCompletedFromDelivery(runningJob, {
        ...buildSkippedJobResultEnvelope(
          String(newerCellJob.reason || '') || 'stale-cell-job',
          {
            newerJobId: String(newerCellJob._id || ''),
          },
        ),
      });
      delivery.ack();
      return;
    }

    const timeoutMs = Math.max(
      1_000,
      parseInt(runningJob.timeoutMs, 10) || options.timeoutMs || DEFAULT_TIMEOUT_MS,
    );
    const timeoutPromise = new Promise((_, reject) => {
      timeoutTimer = setTimeout(() => {
        reject(new Error(`Job timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      unrefTimer(timeoutTimer);
    });

    const aiTraceId = buildAIJobTraceId(runningJob);
    const runPromise = Promise.resolve().then(() => {
      if (aiTraceId) {
        const queueMeta = getJobQueueMeta(runningJob) || {};
        debugLog('aiJobQueue', '[ai-job][server]', {
          traceId: aiTraceId,
          step: 'job.handler.enter',
          attempts: Number(runningJob.attempts) || 0,
        });
        recordAIProfileEvent({
          traceId: aiTraceId,
          source: 'aiJobQueue',
          step: 'job.handler.enter',
          sheetDocumentId: String(queueMeta.sheetDocumentId || ''),
          activeSheetId: String(queueMeta.activeSheetId || ''),
          sourceCellId: String(queueMeta.sourceCellId || ''),
          attempts: Number(runningJob.attempts) || 0,
        }).catch(() => {});
      }
      return handler.run(runningJob);
    });
    const result = await Promise.race([runPromise, timeoutPromise]);

    if (result && result.__jobDeferred) {
      const delayMs = Math.max(
        250,
        parseInt(result.delayMs, 10) || DEFAULT_RETRY_DELAY_MS,
      );
      await markJobRetryingFromDelivery(
        runningJob,
        result.reason || 'deferred',
        delayMs,
      );
      delivery.retry(delayMs);
      return;
    }

    await markJobCompletedFromDelivery(runningJob, result);
    delivery.ack();
  } catch (error) {
    if (!runningJob) {
      if (delivery && typeof delivery.retry === 'function') {
        delivery.retry(DEFAULT_RETRY_DELAY_MS);
      }
      return;
    }
    if (isNonRetryableJobError(error)) {
      await markJobFailedFromDelivery(runningJob, error, Math.max(
        1,
        parseInt(runningJob.maxAttempts, 10) || 1,
      ));
      delivery.fail(toErrorMessage(error));
      return;
    }
    const retryPolicy =
      options.retryPolicy && typeof options.retryPolicy === 'object'
        ? options.retryPolicy
        : {};
    const effectiveRetryPolicy = applySystemJobRetryPolicy(runningJob.type, {
      ...retryPolicy,
      maxAttempts:
        parseInt(runningJob.maxAttempts, 10) || retryPolicy.maxAttempts || 1,
      retryDelayMs:
        parseInt(runningJob.retryDelayMs, 10) ||
        retryPolicy.retryDelayMs ||
        DEFAULT_RETRY_DELAY_MS,
    });
    const maxAttempts = effectiveRetryPolicy.maxAttempts;
    const retryDelayMs = effectiveRetryPolicy.retryDelayMs;
    const attempts = Math.max(1, Number(runningJob.attempts) || 1);
    const nextDelayMs = Math.min(
      effectiveRetryPolicy.maxRetryDelayMs,
      Math.round(
        retryDelayMs *
          Math.pow(effectiveRetryPolicy.backoffMultiplier, Math.max(0, attempts - 1)),
      ),
    );
    if ((runningJob.attempts || 0) < maxAttempts) {
      await markJobRetryingFromDelivery(runningJob, error, nextDelayMs);
      delivery.retry(nextDelayMs);
      return;
    }
    await markJobFailedFromDelivery(runningJob, error, maxAttempts);
    delivery.fail(toErrorMessage(error));
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  }
}
