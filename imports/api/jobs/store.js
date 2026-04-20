import crypto from 'crypto';
import { defineModel } from '../../../lib/orm.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import { debugLog } from '../../lib/debug-log.js';
import {
  buildJobPayloadSummary,
  externalizeJobPayloadValue,
  externalizeJobResultValue,
  hydrateDeadLetterJobRecordPayload,
  hydrateJobPayloadValue,
  hydrateJobRecordPayload,
  parseJobPayloadRef,
} from './payload-store.js';

export const Jobs = defineModel('jobs', { store: 'runtime' });
export const JobLogs = defineModel('job_logs', { store: 'runtime' });
export const DeadLetterJobs = defineModel('dead_letter_jobs', { store: 'runtime' });

export {
  buildJobPayloadSummary,
  externalizeJobPayloadValue,
  externalizeJobResultValue,
  hydrateDeadLetterJobRecordPayload,
  hydrateJobPayloadValue,
  hydrateJobRecordPayload,
  parseJobPayloadRef,
};

const jobChangeWaitersByJobId = new Map();

function log(event, payload) {
  debugLog('jobs', `[jobs-store] ${event}`, payload);
}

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

function deriveJobOwner(sourceJob) {
  const job = sourceJob && typeof sourceJob === 'object' ? sourceJob : {};
  const payload =
    job.payload && typeof job.payload === 'object' ? job.payload : {};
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

export function publishJobEvent(type, job, payload = {}) {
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

export function toLiveJobView(job) {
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
    runAt: source.runAt || null,
    notBeforeAt: source.notBeforeAt || null,
    nextRetryAt: source.nextRetryAt || null,
  };
}

export function waitForJobStateChange(jobId, timeoutMs) {
  const normalizedJobId = String(jobId || '').trim();
  if (!normalizedJobId) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timeout = Math.max(25, parseInt(timeoutMs, 10) || 250);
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
    unrefTimer(timer);
    current.push(wrappedResolve);
    jobChangeWaitersByJobId.set(normalizedJobId, current);
  });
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
  if (typeof value === 'string') return compactLargeString(value);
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

export async function compactStoredJobPayload(jobOrId) {
  const jobId =
    typeof jobOrId === 'string'
      ? String(jobOrId || '').trim()
      : String(jobOrId && jobOrId._id ? jobOrId._id : '').trim();
  if (!jobId) return;
  const job =
    jobOrId && typeof jobOrId === 'object' && jobOrId._id
      ? jobOrId
      : await Jobs.findByIdAsync(jobId);
  if (!job) return;
  const status = String(job.status || '').trim().toLowerCase();
  if (!['completed', 'failed', 'cancelled'].includes(status)) return;
  const compactedPayload = await externalizeJobPayloadValue(job.payload || {}, {
    ownerType: 'job',
    ownerId: jobId,
    fieldKey: 'payload',
  });
  const before = JSON.stringify(job.payload || null);
  const after = JSON.stringify(compactedPayload || null);
  if (before === after) return;
  await Jobs.updateAsync(jobId, {
    $set: {
      payload: compactedPayload,
    },
  });
}

export async function appendJobLog(jobOrFields, event, details = {}) {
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

export async function appendDeadLetter(job, error, reason) {
  if (!job) return;
  const deadLetterId = crypto.randomUUID();
  const hydratedPayload = await hydrateJobPayloadValue(job.payload || {});
  const compactPayload = await externalizeJobPayloadValue(hydratedPayload || {}, {
    ownerType: 'dead-letter-job',
    ownerId: deadLetterId,
    fieldKey: 'payload',
  });
  const deadLetter = {
    _id: deadLetterId,
    jobId: String(job._id || ''),
    type: String(job.type || ''),
    dedupeKey: String(job.dedupeKey || ''),
    payload: compactPayload || {},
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
      payload: compactPayload || {},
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
