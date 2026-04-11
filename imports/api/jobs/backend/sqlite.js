import { createJobsBackendCapabilities } from './contract.js';

const wakeHandlersByType = new Map();
const SQLITE_CAPABILITIES = createJobsBackendCapabilities({
  kind: 'sqlite',
  durable: true,
  delayedDelivery: true,
  claims: true,
  heartbeats: true,
  needsLocalDrainWakeup: true,
});

function registerWakeHandler(type, handler) {
  const normalizedType = String(type || '').trim();
  if (!normalizedType || typeof handler !== 'function') return false;
  wakeHandlersByType.set(normalizedType, handler);
  return true;
}

export async function enqueueJobToExecutionBackend(options = {}) {
  const normalizedType = String(options && options.type ? options.type : '').trim();
  if (!normalizedType) return false;
  const wakeHandler = wakeHandlersByType.get(normalizedType);
  if (typeof wakeHandler === 'function') {
    const jobId = String(options && options.jobId ? options.jobId : '').trim();
    const notBeforeAt =
      options && options.notBeforeAt instanceof Date
        ? options.notBeforeAt
        : options && options.notBeforeAt
          ? new Date(options.notBeforeAt)
          : null;
    setTimeout(() => {
      Promise.resolve(
        wakeHandler({
          type: normalizedType,
          jobId,
          notBeforeAt:
            notBeforeAt && !Number.isNaN(notBeforeAt.getTime()) ? notBeforeAt : null,
        }),
      ).catch(() => {});
    }, 0).unref?.();
  }
  return true;
}

export async function startJobsExecutionBackend(options = {}) {
  const listTypes =
    typeof options.listTypes === 'function' ? options.listTypes : () => [];
  const onEnqueueType =
    typeof options.onEnqueueType === 'function' ? options.onEnqueueType : null;
  const types = Array.from(
    new Set(
      listTypes()
        .map((value) => String(value || '').trim())
        .filter(Boolean),
    ),
  );
  for (let index = 0; index < types.length; index += 1) {
    const type = types[index];
    registerWakeHandler(type, (request) => {
      if (!onEnqueueType) return false;
      return onEnqueueType(type, request || {});
    });
  }
  return true;
}

export async function ensureJobsExecutionBackendType(type, options = {}) {
  const onEnqueue =
    typeof options.onEnqueue === 'function'
      ? options.onEnqueue
      : typeof options.onEnqueueType === 'function'
        ? (request) => options.onEnqueueType(String(type || '').trim(), request || {})
        : null;
  return registerWakeHandler(type, onEnqueue);
}

export function getJobsBackendCapabilities() {
  return { ...SQLITE_CAPABILITIES };
}

export function getActiveJobsSelector(now = new Date()) {
  return {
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
        lockUntil: { $gt: now },
      },
    ],
  };
}

export function buildJobCancellationUpdate(now = new Date(), reason = 'Cancelled manually') {
  return {
    $set: {
      status: 'cancelled',
      updatedAt: now,
      completedAt: now,
      lastError: String(reason || 'Cancelled manually'),
      lockUntil: null,
    },
    $unset: {
      leaseTimeoutMs: '',
      heartbeatIntervalMs: '',
      lockToken: '',
    },
  };
}
