import {
  DEFAULT_BACKOFF_MULTIPLIER,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_LEASE_TIMEOUT_MS,
  DEFAULT_MAX_RETRY_DELAY_MS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
} from './constants.js';
import {
  applySystemJobRetryPolicy,
  resolveSystemJobPolicyValue,
} from './system-policy.js';

const jobHandlers = new Map();

function resolveHandlerValue(value, type, fallback) {
  if (typeof value === 'function') {
    const resolved = value(type);
    return resolveHandlerValue(resolved, type, fallback);
  }
  const numeric = parseInt(value, 10);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function ensureHandler(type) {
  const handler = jobHandlers.get(String(type || ''));
  if (!handler) {
    throw new Error(`No job handler registered for ${String(type || '')}`);
  }
  return handler;
}

export function getHandlerRetryPolicy(type) {
  const handler = ensureHandler(type);
  const policy =
    handler.retryPolicy && typeof handler.retryPolicy === 'object'
      ? handler.retryPolicy
      : {};
  const resolved = {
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
  return applySystemJobRetryPolicy(type, resolved);
}

export function getHandlerConcurrency(type) {
  const handler = ensureHandler(type);
  return Math.max(
    1,
    resolveSystemJobPolicyValue(
      type,
      'concurrency',
      resolveHandlerValue(handler.concurrency, type, 1),
    ),
  );
}

export function getHandlerMaxAttempts(type) {
  return getHandlerRetryPolicy(type).maxAttempts;
}

export function getHandlerRetryDelayMs(type) {
  return getHandlerRetryPolicy(type).retryDelayMs;
}

export function getHandlerLeaseTimeoutMs(type) {
  const handler = ensureHandler(type);
  return Math.max(
    1_000,
    resolveSystemJobPolicyValue(
      type,
      'leaseTimeoutMs',
      resolveHandlerValue(handler.leaseTimeoutMs, type, DEFAULT_LEASE_TIMEOUT_MS),
    ),
  );
}

export function getHandlerHeartbeatIntervalMs(type) {
  const handler = ensureHandler(type);
  const requested = Math.max(
    500,
    resolveSystemJobPolicyValue(
      type,
      'heartbeatIntervalMs',
      resolveHandlerValue(
        handler.heartbeatIntervalMs,
        type,
        DEFAULT_HEARTBEAT_INTERVAL_MS,
      ),
    ),
  );
  return Math.min(
    requested,
    Math.max(500, Math.floor(getHandlerLeaseTimeoutMs(type) / 2)),
  );
}

export function getHandlerTimeoutMs(type) {
  const handler = ensureHandler(type);
  return Math.max(
    1_000,
    resolveSystemJobPolicyValue(
      type,
      'timeoutMs',
      resolveHandlerValue(handler.timeoutMs, type, DEFAULT_TIMEOUT_MS),
    ),
  );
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

export function getJobHandlerMetadata(type) {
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
  return normalizedType;
}

export function getRegisteredJobHandlerTypes() {
  return Array.from(jobHandlers.keys());
}
