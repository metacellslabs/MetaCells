import crypto from 'node:crypto';
import { Match } from '../../../lib/check.js';
import {
  enqueueDurableJob,
  registerJobHandler,
} from '../jobs/index.js';
import { Jobs } from '../jobs/store.js';

export const RUNTIME_V2_AI_JOB_TYPE = 'runtime_v2.ai_value';

let applyResultHook = null;
let applyFailureHook = null;
let applyControlOutcomeHook = null;
let claimInvocationHook = null;
let updateInvocationHook = null;
let providerExecutorOverride = null;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function isFinalAttempt(job) {
  const attempts = Math.max(1, Number(job && job.attempts) || 1);
  const maxAttempts = Math.max(1, Number(job && job.maxAttempts) || 1);
  return attempts >= maxAttempts;
}

export function classifyRuntimeV2AIError(error) {
  const message = normalizeText(error && error.message ? error.message : error);
  const lower = message.toLowerCase();
  let code =
    normalizeText(error && error.code).startsWith('runtime_v2_')
      ? normalizeText(error.code)
      : 'runtime_v2_ai_provider_failed';
  let retryable = true;
  if (
    lower.includes('configure') ||
    lower.includes('not configured') ||
    lower.includes('api key')
  ) {
    code = 'runtime_v2_ai_provider_unconfigured';
    retryable = false;
  } else if (lower.includes('unsupported') || lower.includes('not support')) {
    code = 'runtime_v2_ai_capability_unsupported';
    retryable = false;
  } else if (
    lower.includes('balance') ||
    lower.includes('quota') ||
    lower.includes('budget')
  ) {
    code = 'runtime_v2_ai_quota_exceeded';
    retryable = false;
  } else if (lower.includes('unauthorized') || lower.includes('forbidden')) {
    code = 'runtime_v2_ai_provider_unauthorized';
    retryable = false;
  } else if (lower.includes('rate limit') || lower.includes('429')) {
    code = 'runtime_v2_ai_provider_rate_limited';
  }
  if (error && (error.nonRetryable === true || error.retryable === false)) retryable = false;
  return {
    code,
    message: message || 'Runtime V2 AI provider request failed',
    retryable,
  };
}

async function executeDefaultProvider(payload, job, callbacks) {
  const { executeRuntimeV2TextProviderOperation } = await import('../ai/index.js');
  return executeRuntimeV2TextProviderOperation({
    ...payload,
    ...callbacks,
    jobId: normalizeText(job && job._id),
    idempotencyKey: normalizeText(job && job.dedupeKey),
  });
}

async function executeProvider(payload, job, callbacks) {
  if (typeof providerExecutorOverride === 'function') {
    await callbacks.beforeProviderRequest();
    return providerExecutorOverride(payload, job);
  }
  return executeDefaultProvider(payload, job, callbacks);
}

export function registerRuntimeV2AIApplyHooks(hooks = {}) {
  if (typeof hooks.claimInvocation === 'function') claimInvocationHook = hooks.claimInvocation;
  if (typeof hooks.updateInvocation === 'function') updateInvocationHook = hooks.updateInvocation;
  if (typeof hooks.applyResult === 'function') {
    applyResultHook = hooks.applyResult;
  }
  if (typeof hooks.applyFailure === 'function') {
    applyFailureHook = hooks.applyFailure;
  }
  if (typeof hooks.applyControlOutcome === 'function') {
    applyControlOutcomeHook = hooks.applyControlOutcome;
  }
}

export const RUNTIME_V2_AI_OUTCOME_UNKNOWN = 'runtime_v2_ai_outcome_unknown';
export const RUNTIME_V2_AI_INVOCATION_STATES = Object.freeze({
  PREPARED: 'prepared',
  STARTED: 'started',
  RECEIVED: 'received',
  RETRYABLE: 'retryable',
  FAILED: 'failed',
  UNKNOWN: 'unknown',
});
const INVOCATION = RUNTIME_V2_AI_INVOCATION_STATES;

function unknownOutcomeError() {
  return Object.assign(new Error(
    'The AI request may have completed, but its response was not saved. Automatic retry is paused to avoid a duplicate request. Check the provider history before starting a new operation.',
  ), { code: RUNTIME_V2_AI_OUTCOME_UNKNOWN, retryable: false, nonRetryable: true });
}

function fencedInvocationError() {
  return Object.assign(new Error('Runtime V2 AI invocation was superseded before dispatch'), {
    code: 'runtime_v2_ai_invocation_superseded', nonRetryable: true, retryable: false,
  });
}

// Persist only the normalized output, never provider credentials, headers or raw payloads.
function providerReceipt(result) {
  const meta = result && result.resultMeta;
  if (result && (result.skipped === true || meta?.skipped === true)) {
    return {
      skipped: true,
      reason: normalizeText(result.reason || meta?.reason) || 'runtime_v2_ai_control_outcome',
      message: normalizeText(result.message || meta?.message) || 'Runtime V2 AI operation is waiting',
    };
  }
  return {
    content: normalizeText(result && Object.hasOwn(result, 'content') ? result.content : result),
    providerId: normalizeText(result && result.providerId),
    modelId: normalizeText(result && result.modelId),
  };
}

export async function runRuntimeV2AIJob(job) {
  const payload = job?.payload && typeof job.payload === 'object' ? job.payload : {};
  const jobId = normalizeText(job && job._id);
  const token = crypto.randomUUID();
  let dispatched = false;
  let received = false;
  let providerFetch = false;
  try {
    if (!claimInvocationHook || !updateInvocationHook || !applyResultHook) {
      throw new Error('Runtime V2 AI invocation hooks are not registered');
    }
    const prepared = await claimInvocationHook(payload, {
      token, jobId,
      // Jobs created before the journal existed cannot prove that a prior delivery sent nothing.
      legacyRedelivery: payload.providerInvocationVersion !== 1 && Number(job?.attempts) > 1,
    });
    if (prepared.outcome) {
      const existing = prepared.outcome;
      return {
        __jobResultEnvelope: true,
        result: existing.completed ? existing.content : '',
        resultMeta: {
          providerFetch: false,
          ...(existing.completed
            ? { appliedToRuntimeV2: true, reused: true, operationId: payload.operationId }
            : { skipped: true, reason: existing.reason }),
        },
      };
    }
    if (prepared.deferred) {
      return { __jobDeferred: true, delayMs: prepared.delayMs, reason: 'runtime_v2_ai_invocation_in_progress' };
    }
    const invocation = prepared.invocation;
    if (invocation.state === INVOCATION.UNKNOWN) throw unknownOutcomeError();
    if (invocation.state === INVOCATION.FAILED) {
      throw Object.assign(new Error(invocation.failure.message), invocation.failure, { nonRetryable: true });
    }
    let receipt = invocation.result;
    if (invocation.state === INVOCATION.RECEIVED) {
      received = true;
    } else {
      const callbacks = {
        beforeProviderRequest: async () => {
          const updated = await updateInvocationHook(payload, token, {
            state: INVOCATION.STARTED,
          }, [INVOCATION.PREPARED]);
          if (!updated) throw fencedInvocationError();
          dispatched = true;
          providerFetch = true;
        },
        recordProviderResponse: async (result) => {
          receipt = providerReceipt(result);
          const updated = await updateInvocationHook(payload, token, {
            state: INVOCATION.RECEIVED, result: receipt,
          }, [INVOCATION.STARTED, INVOCATION.UNKNOWN, INVOCATION.RECEIVED]);
          if (!updated) throw fencedInvocationError();
          received = true;
        },
      };
      let result;
      try {
        result = await executeProvider(payload, job, callbacks);
      } catch (error) {
        if (received) throw error;
        // After dispatch a timeout/connection loss/5xx cannot prove non-execution.
        if (dispatched && error?.providerRequestRejected !== true) {
          // A commit acknowledgement can be lost while the receipt itself is durable.
          const saved = await claimInvocationHook(payload, { token, jobId });
          if (saved.invocation?.state === INVOCATION.RECEIVED) {
            receipt = saved.invocation.result;
            received = true;
          } else {
            await updateInvocationHook(payload, token, { state: INVOCATION.UNKNOWN }, [INVOCATION.STARTED]);
            throw unknownOutcomeError();
          }
        } else {
          const failure = classifyRuntimeV2AIError(error);
          const terminal = !failure.retryable || isFinalAttempt(job);
          await updateInvocationHook(payload, token, {
            state: terminal ? INVOCATION.FAILED : INVOCATION.RETRYABLE,
            failure: { ...failure, retryable: !terminal },
          }, [INVOCATION.PREPARED, INVOCATION.STARTED]);
          throw error;
        }
      }
      if (!received) await callbacks.recordProviderResponse(result);
    }
    if (receipt.skipped) {
      await applyControlOutcomeHook(payload, { ...receipt, jobId });
      return {
        __jobResultEnvelope: true, result: '',
        resultMeta: { skipped: true, providerFetch: false, reason: receipt.reason },
      };
    }
    if (!receipt.content) {
      throw Object.assign(new Error('Runtime V2 AI provider returned an empty result'), { nonRetryable: true });
    }
    const applied = await applyResultHook(payload, { ...receipt, jobId });
    if (!applied || applied.applied !== true) {
      return {
        __jobResultEnvelope: true, result: '',
        resultMeta: { skipped: true, providerFetch, reason: normalizeText(applied?.reason) || 'runtime_v2_ai_result_not_applied' },
      };
    }
    return {
      __jobResultEnvelope: true, result: receipt.content,
      resultMeta: {
        providerFetch, reused: !providerFetch, appliedToRuntimeV2: true,
        operationId: normalizeText(payload.operationId), providerId: receipt.providerId, modelId: receipt.modelId,
      },
    };
  } catch (error) {
    if (error?.code === 'runtime_v2_ai_invocation_superseded') {
      return {
        __jobResultEnvelope: true, result: '',
        resultMeta: { skipped: true, providerFetch, reason: error.code },
      };
    }
    if (error?.code === RUNTIME_V2_AI_OUTCOME_UNKNOWN) {
      // End automatic execution visibly; a later receipt can still resolve the node.
      await applyFailureHook(payload, { code: error.code, message: error.message, retryable: false, jobId });
      throw error;
    }
    const classified = classifyRuntimeV2AIError(error);
    if (!classified.retryable) error.retryable = false;
    if ((!classified.retryable || isFinalAttempt(job)) && applyFailureHook) {
      await applyFailureHook(payload, { ...classified, jobId });
    }
    throw error;
  }
}

registerJobHandler(RUNTIME_V2_AI_JOB_TYPE, {
  description: 'Runtime V2 durable AI value-cell provider operation',
  concurrency: 4,
  retryPolicy: {
    maxAttempts: 3,
    retryDelayMs: 1_000,
  },
  timeoutMs: 180_000,
  leaseTimeoutMs: 210_000,
  heartbeatIntervalMs: 15_000,
  payloadSchema: {
    operationId: String,
    providerInvocationVersion: Match.Maybe(Number),
    owner: Object,
    sourceVersion: String,
    dependencyFingerprint: String,
    messages: [Object],
    settingsUserId: Match.Maybe(String),
    providerOverride: Match.Maybe(Object),
    resultKind: Match.Maybe(String),
    tenantId: Match.Maybe(String),
    workspaceId: Match.Maybe(String),
  },
  payloadSchemaDescription:
    'Runtime V2 AI operation identity, immutable input versions, messages, and provider capability override',
  idempotencyStrategy: 'durable per-operation invocation fence and response receipt; ambiguous requests never auto-replay',
  run: runRuntimeV2AIJob,
});

export function enqueueRuntimeV2AIJob(payload) {
  const operationId = normalizeText(payload && payload.operationId);
  if (!operationId) {
    throw new Error('Runtime V2 AI operation id is required');
  }
  return enqueueDurableJob({
    type: RUNTIME_V2_AI_JOB_TYPE,
    payload: { ...payload, providerInvocationVersion: 1 },
    dedupeKey: `runtime-v2-ai:${operationId}`,
    maxAttempts: 3,
    retryDelayMs: 1_000,
    timeoutMs: 180_000,
    leaseTimeoutMs: 210_000,
    heartbeatIntervalMs: 15_000,
  });
}

export function setRuntimeV2AIProviderExecutorForTest(executor) {
  providerExecutorOverride = typeof executor === 'function' ? executor : null;
}

export async function resetRuntimeV2AITransportTestState() {
  providerExecutorOverride = null;
  await Jobs.removeAsync({ type: RUNTIME_V2_AI_JOB_TYPE });
}
