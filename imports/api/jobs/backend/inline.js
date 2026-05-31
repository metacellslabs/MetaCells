import { debugLog } from '../../../lib/debug-log.js';
import { JOB_STATUS } from '../constants.js';
import {
  createDeliveryHandle,
  createJobsBackendCapabilities,
} from './contract.js';

const sessionsByType = new Map();
const pendingByType = new Map();
const MAX_INLINE_RETRIES = 25;
const INLINE_CAPABILITIES = createJobsBackendCapabilities({
  kind: 'inline',
  durable: false,
  delayedDelivery: true,
  claims: false,
  heartbeats: false,
  needsLocalDrainWakeup: false,
});

function log(event, payload) {
  debugLog('jobsBackend', `[jobs-backend:inline] ${event}`, payload);
}

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

function getQueue(type) {
  const normalizedType = String(type || '').trim();
  if (!pendingByType.has(normalizedType)) {
    pendingByType.set(normalizedType, []);
  }
  return pendingByType.get(normalizedType);
}

async function drainType(type) {
  const normalizedType = String(type || '').trim();
  const session = sessionsByType.get(normalizedType);
  if (!session) return false;
  const queue = getQueue(normalizedType);
  while (queue.length) {
    const item = queue.shift();
    if (!item) continue;
    if (
      item.notBeforeAt instanceof Date &&
      !Number.isNaN(item.notBeforeAt.getTime()) &&
      item.notBeforeAt.getTime() > Date.now()
    ) {
      const delayMs = item.notBeforeAt.getTime() - Date.now();
      const timer = setTimeout(() => {
        getQueue(normalizedType).push(item);
        drainType(normalizedType).catch(() => {});
      }, delayMs);
      unrefTimer(timer);
      continue;
    }
    const delivery = createDeliveryHandle({
      type: normalizedType,
      payload: item.payload,
      jobId: item.jobId,
      ack: () => {},
      retry: (delayMs) => {
        item.attempts = Math.max(0, Number(item.attempts) || 0) + 1;
        if (item.attempts > MAX_INLINE_RETRIES) {
          log('retry.exhausted', {
            type: normalizedType,
            jobId: String(item.jobId || ''),
            attempts: item.attempts,
          });
          return;
        }
        const normalizedDelay = Math.max(0, parseInt(delayMs, 10) || 0);
        const timer = setTimeout(() => {
          getQueue(normalizedType).push(item);
          drainType(normalizedType).catch(() => {});
        }, normalizedDelay);
        unrefTimer(timer);
      },
      fail: () => {},
      heartbeat: () => {},
    });
    try {
      await Promise.resolve(session.onDelivery(delivery));
      delivery.ack();
    } catch (error) {
      log('delivery_error', {
        type: normalizedType,
        jobId: String(item.jobId || ''),
        message: error && error.message ? error.message : String(error),
      });
      delivery.retry(1_000);
    }
  }
  return true;
}

export async function enqueueJobToExecutionBackend(options = {}) {
  const type = String(options && options.type ? options.type : '').trim();
  if (!type) return false;
  const notBeforeAt =
    options && options.notBeforeAt instanceof Date
      ? options.notBeforeAt
      : options && options.notBeforeAt
        ? new Date(options.notBeforeAt)
        : null;
  getQueue(type).push({
    type,
    jobId: String(options && options.jobId ? options.jobId : '').trim(),
    attempts: 0,
    notBeforeAt:
      notBeforeAt && !Number.isNaN(notBeforeAt.getTime()) ? notBeforeAt : null,
    payload:
      options && Object.prototype.hasOwnProperty.call(options, 'payload')
        ? options.payload
        : null,
  });
  const timer = setTimeout(() => {
    drainType(type).catch(() => {});
  }, 0);
  unrefTimer(timer);
  return true;
}

export async function startJobsExecutionBackend(options = {}) {
  const listTypes =
    typeof options.listTypes === 'function' ? options.listTypes : () => [];
  const onDelivery =
    typeof options.onDelivery === 'function'
      ? options.onDelivery
      : async () => {};
  const types = Array.from(
    new Set(
      listTypes()
        .map((value) => String(value || '').trim())
        .filter(Boolean),
    ),
  );
  for (let index = 0; index < types.length; index += 1) {
    const type = types[index];
    sessionsByType.set(type, { onDelivery });
    await drainType(type);
  }
  return true;
}

export async function ensureJobsExecutionBackendType(type, options = {}) {
  const normalizedType = String(type || '').trim();
  if (!normalizedType) return false;
  const onDelivery =
    typeof options.onDelivery === 'function'
      ? options.onDelivery
      : async () => {};
  sessionsByType.set(normalizedType, { onDelivery });
  await drainType(normalizedType);
  return true;
}

export function getJobsBackendCapabilities() {
  return { ...INLINE_CAPABILITIES };
}

export function getActiveJobsSelector() {
  return {
    status: {
      $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING, JOB_STATUS.RUNNING],
    },
  };
}

export function buildJobCancellationUpdate(now = new Date(), reason = 'Cancelled manually') {
  return {
    $set: {
      status: JOB_STATUS.CANCELLED,
      updatedAt: now,
      completedAt: now,
      lastError: String(reason || 'Cancelled manually'),
    },
  };
}
