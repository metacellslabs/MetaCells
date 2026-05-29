const GLOBAL_PREFIX = 'METACELLS_JOBS';

const FIELD_ENV_NAMES = {
  maxAttempts: 'MAX_ATTEMPTS',
  retryDelayMs: 'RETRY_DELAY_MS',
  maxRetryDelayMs: 'MAX_RETRY_DELAY_MS',
  backoffMultiplier: 'BACKOFF_MULTIPLIER',
  timeoutMs: 'TIMEOUT_MS',
  leaseTimeoutMs: 'LEASE_TIMEOUT_MS',
  heartbeatIntervalMs: 'HEARTBEAT_INTERVAL_MS',
  concurrency: 'CONCURRENCY',
};

const FIELD_FALLBACKS = {
  maxAttempts: 1,
  retryDelayMs: 1000,
  maxRetryDelayMs: 60000,
  backoffMultiplier: 1.75,
  timeoutMs: 180000,
  leaseTimeoutMs: 60000,
  heartbeatIntervalMs: 15000,
  concurrency: 1,
};

function normalizeEnvSegment(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function getJobTypePrefix(type) {
  const normalized = normalizeEnvSegment(type);
  return normalized ? `${GLOBAL_PREFIX}_${normalized}` : '';
}

function getJobGroupPrefix(type) {
  const normalizedType = String(type || '').trim();
  const firstSegment = normalizedType.split('.')[0] || '';
  const normalized = normalizeEnvSegment(firstSegment);
  return normalized ? `METACELLS_${normalized}_JOBS` : '';
}

export function getSystemJobPolicyEnvKeys(type, field) {
  const envName = FIELD_ENV_NAMES[field] || normalizeEnvSegment(field);
  if (!envName) return [];
  return [
    getJobTypePrefix(type),
    getJobGroupPrefix(type),
    GLOBAL_PREFIX,
  ]
    .filter(Boolean)
    .map((prefix) => `${prefix}_${envName}`);
}

function readFirstEnv(keys) {
  for (const key of keys) {
    if (!key || !Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    const value = String(process.env[key] || '').trim();
    if (value) return value;
  }
  return '';
}

function coercePolicyValue(field, value) {
  if (field === 'backoffMultiplier') {
    const numeric = Number.parseFloat(value);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
  }
  const numeric = Number.parseInt(value, 10);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

export function readSystemJobPolicyValue(type, field) {
  const raw = readFirstEnv(getSystemJobPolicyEnvKeys(type, field));
  if (!raw) return null;
  return coercePolicyValue(field, raw);
}

export function resolveSystemJobPolicyValue(type, field, fallback) {
  const override = readSystemJobPolicyValue(type, field);
  if (override != null) return override;
  return fallback == null ? FIELD_FALLBACKS[field] : fallback;
}

export function applySystemJobRetryPolicy(type, retryPolicy) {
  const source = retryPolicy && typeof retryPolicy === 'object' ? retryPolicy : {};
  return {
    ...source,
    maxAttempts: Math.max(
      1,
      resolveSystemJobPolicyValue(type, 'maxAttempts', source.maxAttempts),
    ),
    retryDelayMs: Math.max(
      250,
      resolveSystemJobPolicyValue(type, 'retryDelayMs', source.retryDelayMs),
    ),
    maxRetryDelayMs: Math.max(
      250,
      resolveSystemJobPolicyValue(type, 'maxRetryDelayMs', source.maxRetryDelayMs),
    ),
    backoffMultiplier: Math.max(
      1,
      resolveSystemJobPolicyValue(
        type,
        'backoffMultiplier',
        source.backoffMultiplier,
      ),
    ),
  };
}

export function applySystemJobSettings(jobSettings) {
  const source = jobSettings && typeof jobSettings === 'object' ? jobSettings : {};
  return {
    ...source,
    aiChatConcurrency: resolveSystemJobPolicyValue(
      'ai.request_chat',
      'concurrency',
      source.aiChatConcurrency,
    ),
    aiChatMaxAttempts: resolveSystemJobPolicyValue(
      'ai.request_chat',
      'maxAttempts',
      source.aiChatMaxAttempts,
    ),
    aiChatRetryDelayMs: resolveSystemJobPolicyValue(
      'ai.request_chat',
      'retryDelayMs',
      source.aiChatRetryDelayMs,
    ),
    aiChatTimeoutMs: resolveSystemJobPolicyValue(
      'ai.request_chat',
      'timeoutMs',
      source.aiChatTimeoutMs,
    ),
    aiChatLeaseTimeoutMs: resolveSystemJobPolicyValue(
      'ai.request_chat',
      'leaseTimeoutMs',
      source.aiChatLeaseTimeoutMs,
    ),
    aiChatHeartbeatIntervalMs: resolveSystemJobPolicyValue(
      'ai.request_chat',
      'heartbeatIntervalMs',
      source.aiChatHeartbeatIntervalMs,
    ),
  };
}
