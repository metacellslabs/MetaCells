/**
 * @typedef {Object} JobsDeliveryHandle
 * @property {string} type
 * @property {unknown} payload
 * @property {string} jobId
 * @property {() => void} ack
 * @property {(delayMs?: number) => void} retry
 * @property {(reason?: string) => void} fail
 * @property {() => void} heartbeat
 */

/**
 * @typedef {Object} JobsEnqueueRequest
 * @property {string} type
 * @property {string} jobId
 * @property {unknown} [payload]
  * @property {Date|string|null} [notBeforeAt]
 */

/**
 * @typedef {Object} JobsBackendCapabilities
 * @property {string} kind
 * @property {boolean} durable
 * @property {boolean} delayedDelivery
 * @property {boolean} claims
 * @property {boolean} heartbeats
 * @property {boolean} needsLocalDrainWakeup
 */

/**
 * @typedef {Object} JobsBackendImplementation
 * @property {(options?: JobsEnqueueRequest) => Promise<boolean>} enqueueJobToExecutionBackend
 * @property {(options?: Object) => Promise<boolean>} startJobsExecutionBackend
 * @property {(type: string, options?: Object) => Promise<boolean>} ensureJobsExecutionBackendType
 * @property {() => JobsBackendCapabilities} getJobsBackendCapabilities
 * @property {(now?: Date) => Object} getActiveJobsSelector
 * @property {(now?: Date, reason?: string) => Object} buildJobCancellationUpdate
 */

export function normalizeJobsBackendKind(value) {
  const explicit = String(value || '')
    .trim()
    .toLowerCase();
  if (explicit === 'nats' || explicit === 'jetstream') return 'jetstream';
  if (explicit === 'inline' || explicit === 'memory' || explicit === 'in-memory') {
    return 'inline';
  }
  if (explicit === 'mongo') return 'sqlite';
  return 'sqlite';
}

export function createDeliveryHandle({
  type = '',
  payload = null,
  jobId = '',
  ack = () => {},
  retry = () => {},
  fail = () => {},
  heartbeat = () => {},
} = {}) {
  let settled = false;
  return {
    type: String(type || '').trim(),
    payload,
    jobId: String(jobId || '').trim(),
    ack() {
      if (settled) return;
      settled = true;
      ack();
    },
    retry(delayMs) {
      if (settled) return;
      settled = true;
      retry(delayMs);
    },
    fail(reason) {
      if (settled) return;
      settled = true;
      fail(reason);
    },
    heartbeat() {
      if (settled) return;
      heartbeat();
    },
  };
}

export function createJobsBackendCapabilities(overrides = {}) {
  return {
    kind: String(overrides.kind || 'sqlite').trim() || 'sqlite',
    durable: overrides.durable !== false,
    delayedDelivery: overrides.delayedDelivery !== false,
    claims: overrides.claims !== false,
    heartbeats: overrides.heartbeats !== false,
    needsLocalDrainWakeup: overrides.needsLocalDrainWakeup === true,
  };
}

export function validateJobsBackendImplementation(name, implementation) {
  const source =
    implementation && typeof implementation === 'object' ? implementation : {};
  const methods = [
    'enqueueJobToExecutionBackend',
    'startJobsExecutionBackend',
    'ensureJobsExecutionBackendType',
    'getJobsBackendCapabilities',
    'getActiveJobsSelector',
    'buildJobCancellationUpdate',
  ];
  for (let index = 0; index < methods.length; index += 1) {
    const method = methods[index];
    if (typeof source[method] !== 'function') {
      throw new Error(
        `Jobs backend ${String(name || 'unknown')} must implement ${method}()`,
      );
    }
  }
  return source;
}
