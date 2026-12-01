import nats from 'nats';
import { debugLog } from '../../../lib/debug-log.js';
import {
  createDeliveryHandle,
  createJobsBackendCapabilities,
} from './contract.js';
import { JOB_STATUS } from '../constants.js';
import { getDefaultNatsUrl } from '../../../../lib/service-defaults.js';

const {
  AckPolicy,
  DeliverPolicy,
  ReplayPolicy,
  RetentionPolicy,
  StorageType,
  connect,
  nanos,
} = nats;

const DEFAULT_STREAM = 'METACELLS_JOBS';
const DEFAULT_SUBJECT_PREFIX = 'metacells.jobs.execute';
const DEFAULT_DURABLE_PREFIX = 'metacells_jobs_worker';
const DEFAULT_PULL_EXPIRES_MS = 30_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const JETSTREAM_CAPABILITIES = createJobsBackendCapabilities({
  kind: 'jetstream',
  durable: true,
  delayedDelivery: true,
  claims: true,
  heartbeats: true,
  needsLocalDrainWakeup: false,
});

let natsConnectionPromise = null;
let jetStreamManagerPromise = null;
let jetStreamClientPromise = null;
let natsConnection = null;
const workerSessionsByType = new Map();

function log(event, payload) {
  debugLog('jobsBackend', `[jobs-backend] ${event}`, payload);
}

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

async function withTimeout(promise, label, timeoutMs = DEFAULT_STARTUP_TIMEOUT_MS) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${String(label || 'operation')} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        unrefTimer(timer);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sanitizeToken(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function getNatsServers() {
  const raw = String(getDefaultNatsUrl()).trim();
  return raw
    .split(',')
    .map((entry) => String(entry || '').trim())
    .filter(Boolean);
}

function getJobsStreamName() {
  return (
    String(process.env.METACELLS_NATS_JOBS_STREAM || '').trim() ||
    DEFAULT_STREAM
  );
}

function getJobsSubjectPrefix() {
  return (
    String(process.env.METACELLS_NATS_JOBS_SUBJECT_PREFIX || '')
      .trim()
      .replace(/\.+$/, '') || DEFAULT_SUBJECT_PREFIX
  );
}

function buildTypeSubject(type) {
  return `${getJobsSubjectPrefix()}.${String(type || '').trim()}`;
}

function buildConsumerName(type) {
  const token = sanitizeToken(type) || 'job';
  return `${DEFAULT_DURABLE_PREFIX}_${token}`;
}

function getWorkerInstanceId() {
  return (
    String(process.env.METACELLS_WORKER_INSTANCE_ID || '').trim() ||
    String(process.env.METACELLS_WORKER_NAME || '').trim() ||
    `worker-pid-${process.pid || '0'}`
  );
}

function normalizePositiveInteger(value, fallback, minimum = 1) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback;
  return parsed;
}

function buildConsumerConfig(type, options = {}) {
  const ackWaitMs = Math.max(
    5_000,
    normalizePositiveInteger(options.ackWaitMs, DEFAULT_PULL_EXPIRES_MS),
  );
  const maxDeliver = Math.max(
    1,
    normalizePositiveInteger(options.maxDeliver, 1),
  );
  const concurrency = Math.max(
    1,
    normalizePositiveInteger(options.concurrency, 1),
  );
  const maxAckPending = Math.max(
    concurrency,
    normalizePositiveInteger(options.maxAckPending, concurrency),
  );
  const maxWaiting = Math.max(
    8,
    normalizePositiveInteger(options.maxWaiting, concurrency * 4),
  );
  return {
    durable_name: buildConsumerName(type),
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.All,
    replay_policy: ReplayPolicy.Instant,
    ack_wait: nanos(ackWaitMs),
    max_deliver: maxDeliver,
    max_waiting: maxWaiting,
    max_ack_pending: maxAckPending,
    filter_subject: buildTypeSubject(type),
    inactive_threshold: nanos(10 * 60_000),
  };
}

function normalizeNanos(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function getConsumerConfigMismatches(currentConfig, expectedConfig) {
  const current =
    currentConfig && typeof currentConfig === 'object' ? currentConfig : {};
  const expected =
    expectedConfig && typeof expectedConfig === 'object' ? expectedConfig : {};
  const checks = [
    ['ack_policy', String],
    ['deliver_policy', String],
    ['replay_policy', String],
    ['ack_wait', normalizeNanos],
    ['max_deliver', Number],
    ['max_waiting', Number],
    ['max_ack_pending', Number],
    ['filter_subject', String],
    ['inactive_threshold', normalizeNanos],
  ];
  return checks
    .map(([key, normalizer]) => {
      const currentValue = normalizer(current[key] ?? '');
      const expectedValue = normalizer(expected[key] ?? '');
      if (currentValue === expectedValue) return null;
      return {
        field: key,
        current: currentValue,
        expected: expectedValue,
      };
    })
    .filter(Boolean);
}

function hasRecreateOnlyConsumerMismatch(mismatches) {
  const recreateOnlyFields = new Set([
    'ack_policy',
    'deliver_policy',
    'replay_policy',
    'filter_subject',
  ]);
  return mismatches.some((mismatch) =>
    recreateOnlyFields.has(String(mismatch.field || '')),
  );
}

async function recreateConsumerIfIdle(jsm, stream, durable, config, info, reason) {
  const ackPending = Number(info && info.num_ack_pending) || 0;
  if (ackPending > 0) {
    log('consumer.config_recreate_deferred', {
      stream,
      durable,
      workerInstanceId: getWorkerInstanceId(),
      ackPending,
      reason,
    });
    return info;
  }
  await withTimeout(
    jsm.consumers.delete(stream, durable),
    'jetstream consumer.delete',
  );
  const recreated = await withTimeout(
    jsm.consumers.add(stream, config),
    'jetstream consumer.recreate',
  );
  log('consumer.config_recreated', {
    stream,
    durable,
    workerInstanceId: getWorkerInstanceId(),
    maxAckPending: config.max_ack_pending,
    reason,
  });
  return recreated;
}

async function updateOrRecreateConsumer(jsm, stream, durable, config, info) {
  const mismatches = getConsumerConfigMismatches(info && info.config, config);
  if (!mismatches.length) return info;
  log('consumer.config_mismatch', {
    stream,
    durable,
    workerInstanceId: getWorkerInstanceId(),
    mismatches,
  });
  if (hasRecreateOnlyConsumerMismatch(mismatches)) {
    try {
      return await recreateConsumerIfIdle(
        jsm,
        stream,
        durable,
        config,
        info,
        'recreate-only-field-mismatch',
      );
    } catch (error) {
      log('consumer.config_recreate_error', {
        stream,
        durable,
        workerInstanceId: getWorkerInstanceId(),
        message: error && error.message ? error.message : String(error),
      });
      return info;
    }
  }
  try {
    const updated = await withTimeout(
      jsm.consumers.update(stream, durable, {
        ack_wait: config.ack_wait,
        max_deliver: config.max_deliver,
        max_waiting: config.max_waiting,
        max_ack_pending: config.max_ack_pending,
        inactive_threshold: config.inactive_threshold,
      }),
      'jetstream consumer.update',
    );
    log('consumer.config_updated', {
      stream,
      durable,
      workerInstanceId: getWorkerInstanceId(),
      maxAckPending: config.max_ack_pending,
    });
    return updated;
  } catch (error) {
    log('consumer.config_update_error', {
      stream,
      durable,
      workerInstanceId: getWorkerInstanceId(),
      ackPending: Number(info && info.num_ack_pending) || 0,
      message: error && error.message ? error.message : String(error),
    });
    try {
      return await recreateConsumerIfIdle(
        jsm,
        stream,
        durable,
        config,
        info,
        'update-failed',
      );
    } catch (recreateError) {
      log('consumer.config_recreate_error', {
        stream,
        durable,
        workerInstanceId: getWorkerInstanceId(),
        message:
          recreateError && recreateError.message
            ? recreateError.message
            : String(recreateError),
      });
      return info;
    }
  }
}

function resetJetStreamRuntime(reason, payload = {}) {
  natsConnectionPromise = null;
  jetStreamManagerPromise = null;
  jetStreamClientPromise = null;
  natsConnection = null;
  log('runtime.reset', {
    reason: String(reason || '').trim() || 'unknown',
    ...payload,
  });
}

async function getNatsConnection() {
  if (!natsConnectionPromise) {
    const servers = getNatsServers();
    natsConnectionPromise = withTimeout(
      connect({
        servers,
        name: 'metacells-jobs-backend',
      }),
      'jetstream connect',
    )
      .then((connection) => {
        natsConnection = connection;
        log('connected', { servers });
        connection.closed().then((error) => {
          resetJetStreamRuntime('connection.closed', {
            message: error && error.message ? error.message : '',
          });
          log('closed', {
            message: error && error.message ? error.message : '',
          });
        });
        return connection;
      })
      .catch((error) => {
        resetJetStreamRuntime('connect_error', {
          servers,
          message: error && error.message ? error.message : String(error),
        });
        log('connect_error', {
          servers,
          message: error && error.message ? error.message : String(error),
        });
        throw error;
      });
  }
  return natsConnectionPromise;
}

async function getJetStreamManager() {
  if (!jetStreamManagerPromise) {
    jetStreamManagerPromise = getNatsConnection().then((connection) =>
      connection ? connection.jetstreamManager() : null,
    );
  }
  return jetStreamManagerPromise;
}

async function getJetStreamClient() {
  if (!jetStreamClientPromise) {
    jetStreamClientPromise = getNatsConnection().then((connection) =>
      connection ? connection.jetstream() : null,
    );
  }
  return jetStreamClientPromise;
}

async function ensureJobsStream() {
  const jsm = await getJetStreamManager();
  if (!jsm) return null;
  const streamName = getJobsStreamName();
  try {
    await withTimeout(jsm.streams.info(streamName), 'jetstream stream.info');
    return streamName;
  } catch (_error) {}
  await withTimeout(
    jsm.streams.add({
    name: streamName,
    subjects: [`${getJobsSubjectPrefix()}.>`],
    retention: RetentionPolicy.Workqueue,
    storage: StorageType.File,
    max_consumers: -1,
    max_msgs: -1,
    max_msgs_per_subject: -1,
    max_bytes: -1,
    max_msg_size: -1,
    max_age: 0,
    duplicate_window: nanos(5 * 60_000),
    discard: 'old',
    allow_rollup_hdrs: false,
    num_replicas: 1,
    deny_delete: false,
    deny_purge: false,
    allow_direct: false,
    mirror_direct: false,
    sealed: false,
    first_seq: 0,
    }),
    'jetstream stream.add',
  );
  log('stream.created', { stream: streamName });
  return streamName;
}

async function ensureTypeConsumer(type, options = {}) {
  const jsm = await getJetStreamManager();
  if (!jsm) return null;
  const stream = await ensureJobsStream();
  const durable = buildConsumerName(type);
  const config = buildConsumerConfig(type, options);
  try {
    const info = await withTimeout(
      jsm.consumers.info(stream, durable),
      'jetstream consumer.info',
    );
    await updateOrRecreateConsumer(jsm, stream, durable, config, info);
    return { stream, durable };
  } catch (_error) {
    await withTimeout(
      jsm.consumers.add(stream, config),
      'jetstream consumer.add',
    );
  }
  return { stream, durable };
}

async function getBoundConsumer(type, options = {}) {
  const normalizedType = String(type || '').trim();
  if (!normalizedType) return null;
  const consumerInfo = await ensureTypeConsumer(normalizedType, {
    ackWaitMs: options.ackWaitMs,
    maxDeliver: options.maxDeliver,
    maxWaiting: options.maxWaiting,
    concurrency: options.concurrency,
  });
  const js = await getJetStreamClient();
  if (!consumerInfo || !js) return null;
  const consumer = await withTimeout(
    js.consumers.get(
      consumerInfo.stream,
      consumerInfo.durable,
    ),
    'jetstream consumers.get',
  );
  return {
    consumer,
    consumerInfo,
  };
}

export async function enqueueJobToExecutionBackend({
  type,
  jobId,
  notBeforeAt = null,
  messageIdSuffix = '',
}) {
  const normalizedNotBeforeAt =
    notBeforeAt instanceof Date
      ? notBeforeAt.toISOString()
      : String(notBeforeAt || '').trim() || null;
  const payload = {
    jobId: String(jobId || '').trim(),
    type: String(type || '').trim(),
    notBeforeAt: normalizedNotBeforeAt,
    ts: Date.now(),
  };
  const normalizedMessageIdSuffix = String(messageIdSuffix || '').trim();
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const js = await getJetStreamClient();
      if (!js) return false;
      await ensureJobsStream();
      await withTimeout(
        js.publish(
          buildTypeSubject(type),
          new TextEncoder().encode(JSON.stringify(payload)),
          {
            msgID: `job:${payload.jobId}${normalizedMessageIdSuffix ? `:${normalizedMessageIdSuffix}` : ''}`,
          },
        ),
        'jetstream publish',
      );
      log('published', {
        ...payload,
        attempt: attempt + 1,
      });
      return true;
    } catch (error) {
      lastError = error;
      resetJetStreamRuntime('publish_error', {
        attempt: attempt + 1,
        type: payload.type,
        jobId: payload.jobId,
        message: error && error.message ? error.message : String(error),
      });
      if (attempt >= 1) break;
    }
  }
  throw lastError || new Error('JetStream publish failed');
}

async function startTypeWorkers(type, options = {}) {
  const normalizedType = String(type || '').trim();
  if (!normalizedType) return false;
  if (workerSessionsByType.has(normalizedType)) return true;
  const session = {
    closed: false,
    loops: [],
  };
  const concurrency = Math.max(1, parseInt(options.concurrency, 10) || 1);
  try {
    await getBoundConsumer(normalizedType, {
      ackWaitMs: options.ackWaitMs,
      maxDeliver: options.maxDeliver,
      concurrency,
      maxWaiting: concurrency * 4,
    });
  } catch (error) {
    workerSessionsByType.delete(normalizedType);
    throw error;
  }
  workerSessionsByType.set(normalizedType, session);

  for (let index = 0; index < concurrency; index += 1) {
    const loop = (async () => {
      let consumerInfo = null;
      let consumer = null;
      while (!session.closed) {
        let msg = null;
        try {
          if (!consumer) {
            const bound = await getBoundConsumer(normalizedType, {
              ackWaitMs: options.ackWaitMs,
              maxDeliver: options.maxDeliver,
              concurrency,
              maxWaiting: concurrency * 4,
            });
            consumerInfo = bound ? bound.consumerInfo : null;
            consumer = bound ? bound.consumer : null;
            if (!consumer) {
              await new Promise((resolve) => {
                const timer = setTimeout(resolve, 1_000);
                unrefTimer(timer);
              });
              continue;
            }
          }
          msg = await consumer.next({
            expires: DEFAULT_PULL_EXPIRES_MS,
            bind: true,
          });
        } catch (error) {
          log('consumer.next_error', {
            type: normalizedType,
            workerIndex: index,
            workerInstanceId: getWorkerInstanceId(),
            message: error && error.message ? error.message : String(error),
          });
          consumer = null;
          resetJetStreamRuntime('consumer.next_error', {
            type: normalizedType,
            workerIndex: index,
            workerInstanceId: getWorkerInstanceId(),
            message: error && error.message ? error.message : String(error),
          });
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 1_000);
            unrefTimer(timer);
          });
          continue;
        }
        if (!msg) continue;

        let payload = null;
        try {
          payload = msg.json();
        } catch (_error) {
          payload = null;
        }

        let settled = false;
        const delivery = createDeliveryHandle({
          type: normalizedType,
          payload,
          jobId: String(payload && payload.jobId ? payload.jobId : '').trim(),
          ack: () => {
            settled = true;
            msg.ack();
          },
          retry: (delayMs) => {
            settled = true;
            const normalizedDelay = Math.max(0, parseInt(delayMs, 10) || 0);
            msg.nak(normalizedDelay > 0 ? normalizedDelay : undefined);
          },
          fail: (reason = '') => {
            settled = true;
            msg.term(String(reason || '').trim() || undefined);
          },
          heartbeat: () => {
            msg.working();
          },
        });

        try {
          await Promise.resolve(options.onDelivery(delivery));
          if (!settled) {
            delivery.ack();
          }
        } catch (error) {
          log('consumer.delivery_error', {
            type: normalizedType,
            workerIndex: index,
            workerInstanceId: getWorkerInstanceId(),
            jobId: delivery.jobId,
            message: error && error.message ? error.message : String(error),
          });
          if (!settled) {
            delivery.retry(1_000);
          }
        }
      }
    })();
    session.loops.push(loop);
  }

  log('consumer.started', {
    type: normalizedType,
    stream: getJobsStreamName(),
    durable: buildConsumerName(normalizedType),
    concurrency,
    maxAckPending: concurrency,
    workerInstanceId: getWorkerInstanceId(),
  });
  return true;
}

export async function startJobsExecutionBackend(options = {}) {
  const listTypes =
    typeof options.listTypes === 'function' ? options.listTypes : () => [];
  const getTypeConfig =
    typeof options.getTypeConfig === 'function'
      ? options.getTypeConfig
      : () => ({});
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
    const config = getTypeConfig(type) || {};
    await startTypeWorkers(type, {
      concurrency: config.concurrency,
      ackWaitMs: config.ackWaitMs,
      maxDeliver: config.maxDeliver,
      onDelivery,
    });
  }
  return true;
}

export async function ensureJobsExecutionBackendType(type, options = {}) {
  return startTypeWorkers(type, options);
}

export function getJobsBackendCapabilities() {
  return { ...JETSTREAM_CAPABILITIES };
}

export function getActiveJobsSelector() {
  return {
    status: {
      $in: [JOB_STATUS.QUEUED, JOB_STATUS.RETRYING, JOB_STATUS.RUNNING],
    },
  };
}

export function buildJobCancellationUpdate(
  now = new Date(),
  reason = 'Cancelled manually',
) {
  return {
    $set: {
      status: JOB_STATUS.CANCELLED,
      updatedAt: now,
      completedAt: now,
      lastError: String(reason || 'Cancelled manually'),
    },
  };
}

export const __testing = {
  buildConsumerConfig,
  buildConsumerName,
  getConsumerConfigMismatches,
  hasRecreateOnlyConsumerMismatch,
};
