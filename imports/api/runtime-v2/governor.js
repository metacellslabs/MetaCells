import { defineModel, runModelTransaction } from '../../../lib/orm.js';

export const RuntimeV2ExecutionPermits = defineModel(
  'runtime_v2_execution_permits',
  { store: 'runtime' },
);
export const RuntimeV2RetryBudgets = defineModel('runtime_v2_retry_budgets', {
  store: 'runtime',
});
export const RuntimeV2CircuitBreakers = defineModel(
  'runtime_v2_circuit_breakers',
  { store: 'runtime' },
);
export const RuntimeV2GovernorPolicies = defineModel(
  'runtime_v2_governor_policies',
  { store: 'runtime' },
);
export const RuntimeV2WorkerControls = defineModel(
  'runtime_v2_worker_controls',
  { store: 'runtime' },
);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizePositiveInt(value, fallback, maximum = 10000) {
  return Math.max(
    1,
    Math.min(maximum, Math.floor(Number(value) || fallback)),
  );
}

function getCommandScope(command) {
  const payload =
    command && command.payload && typeof command.payload === 'object'
      ? command.payload
      : {};
  return {
    tenantId: normalizeText(payload.tenantId) || 'local',
    workbookId: normalizeText(payload.workbookId) || 'unknown',
    runId: normalizeText(payload.runId),
    providerId:
      normalizeText(payload.providerId) ||
      normalizeText(payload.connectorId) ||
      normalizeText(payload.artifactProviderId),
    credentialRef: normalizeText(payload.credentialRef),
    queueFamily: normalizeText(command && command.queueFamily) || 'unknown',
    commandId: normalizeText(command && command._id),
  };
}

async function readGovernorPolicy(scope) {
  const stored = await RuntimeV2GovernorPolicies.findByIdAsync(
    `governor:${scope.tenantId}`,
  );
  return {
    tenantActiveLimit: normalizePositiveInt(
      stored && stored.tenantActiveLimit,
      process.env.METACELLS_RUNTIME_V2_TENANT_ACTIVE_LIMIT || 100,
      10000,
    ),
    workbookActiveLimit: normalizePositiveInt(
      stored && stored.workbookActiveLimit,
      process.env.METACELLS_RUNTIME_V2_WORKBOOK_ACTIVE_LIMIT || 20,
      1000,
    ),
    runActiveLimit: normalizePositiveInt(
      stored && stored.runActiveLimit,
      process.env.METACELLS_RUNTIME_V2_RUN_ACTIVE_LIMIT || 10,
      1000,
    ),
    providerActiveLimit: normalizePositiveInt(
      stored && stored.providerActiveLimit,
      process.env.METACELLS_RUNTIME_V2_PROVIDER_ACTIVE_LIMIT || 50,
      10000,
    ),
    credentialActiveLimit: normalizePositiveInt(
      stored && stored.credentialActiveLimit,
      process.env.METACELLS_RUNTIME_V2_CREDENTIAL_ACTIVE_LIMIT || 5,
      1000,
    ),
    queueFamilyActiveLimit: normalizePositiveInt(
      stored &&
        stored.queueFamilyLimits &&
        stored.queueFamilyLimits[scope.queueFamily],
      process.env.METACELLS_RUNTIME_V2_QUEUE_FAMILY_ACTIVE_LIMIT || 50,
      1000,
    ),
    retryBudgetPerMinute: normalizePositiveInt(
      stored && stored.retryBudgetPerMinute,
      process.env.METACELLS_RUNTIME_V2_RETRY_BUDGET_PER_MINUTE || 100,
      100000,
    ),
    circuitFailureThreshold: normalizePositiveInt(
      stored && stored.circuitFailureThreshold,
      process.env.METACELLS_RUNTIME_V2_CIRCUIT_FAILURE_THRESHOLD || 5,
      1000,
    ),
    circuitOpenMs: normalizePositiveInt(
      stored && stored.circuitOpenMs,
      process.env.METACELLS_RUNTIME_V2_CIRCUIT_OPEN_MS || 60000,
      24 * 60 * 60 * 1000,
    ),
  };
}

export async function updateRuntimeV2GovernorPolicy(input) {
  const source = input && typeof input === 'object' ? input : {};
  const tenantId = normalizeText(source.tenantId);
  if (!tenantId) throw new Error('tenantId is required');
  const now = new Date();
  const policy = {
    _id: `governor:${tenantId}`,
    tenantId,
    tenantActiveLimit: normalizePositiveInt(source.tenantActiveLimit, 100),
    workbookActiveLimit: normalizePositiveInt(source.workbookActiveLimit, 20),
    runActiveLimit: normalizePositiveInt(source.runActiveLimit, 10, 1000),
    providerActiveLimit: normalizePositiveInt(
      source.providerActiveLimit,
      50,
      10000,
    ),
    credentialActiveLimit: normalizePositiveInt(
      source.credentialActiveLimit,
      5,
      1000,
    ),
    queueFamilyLimits:
      source.queueFamilyLimits && typeof source.queueFamilyLimits === 'object'
        ? Object.fromEntries(
            Object.entries(source.queueFamilyLimits)
              .map(([family, limit]) => [
                normalizeText(family),
                normalizePositiveInt(limit, 1, 1000),
              ])
              .filter(([family]) => family),
          )
        : {},
    retryBudgetPerMinute: normalizePositiveInt(
      source.retryBudgetPerMinute,
      100,
      100000,
    ),
    circuitFailureThreshold: normalizePositiveInt(
      source.circuitFailureThreshold,
      5,
      1000,
    ),
    circuitOpenMs: normalizePositiveInt(
      source.circuitOpenMs,
      60000,
      24 * 60 * 60 * 1000,
    ),
    updatedBy: normalizeText(source.actorId) || 'system',
    updatedAt: now,
  };
  await RuntimeV2GovernorPolicies.upsertAsync(
    { _id: policy._id },
    { $set: policy },
  );
  return RuntimeV2GovernorPolicies.findByIdAsync(policy._id);
}

export async function acquireRuntimeV2ExecutionPermit(command, options = {}) {
  const scope = getCommandScope(command);
  if (!scope.commandId) throw new Error('command id is required');
  const now = options.now instanceof Date ? options.now : new Date();
  const leaseUntil =
    options.leaseUntil instanceof Date
      ? options.leaseUntil
      : new Date(now.getTime() + 30000);
  const permitId = `permit:${scope.commandId}`;
  return runModelTransaction(
    async (client) => {
      if (client && typeof client.query === 'function') {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `runtime-v2-governor:${scope.tenantId}:${scope.queueFamily}`,
        ]);
      }
      await RuntimeV2ExecutionPermits.removeAsync({
        state: 'active',
        leaseUntil: { $lte: now },
      });
      const existing =
        await RuntimeV2ExecutionPermits.findByIdAsync(permitId);
      if (existing && existing.state === 'active') {
        return { acquired: true, permit: existing, reused: true };
      }
      const policy = await readGovernorPolicy(scope);
      const tenantActive = await RuntimeV2ExecutionPermits.find({
          tenantId: scope.tenantId,
          state: 'active',
          leaseUntil: { $gt: now },
        }).countAsync();
      const workbookActive = await RuntimeV2ExecutionPermits.find({
          tenantId: scope.tenantId,
          workbookId: scope.workbookId,
          state: 'active',
          leaseUntil: { $gt: now },
        }).countAsync();
      const familyActive = await RuntimeV2ExecutionPermits.find({
          tenantId: scope.tenantId,
          queueFamily: scope.queueFamily,
          state: 'active',
          leaseUntil: { $gt: now },
        }).countAsync();
      const runActive = scope.runId
        ? await RuntimeV2ExecutionPermits.find({
            tenantId: scope.tenantId,
            runId: scope.runId,
            state: 'active',
            leaseUntil: { $gt: now },
          }).countAsync()
        : 0;
      const providerActive = scope.providerId
        ? await RuntimeV2ExecutionPermits.find({
            tenantId: scope.tenantId,
            providerId: scope.providerId,
            state: 'active',
            leaseUntil: { $gt: now },
          }).countAsync()
        : 0;
      const credentialActive = scope.credentialRef
        ? await RuntimeV2ExecutionPermits.find({
            tenantId: scope.tenantId,
            credentialRef: scope.credentialRef,
            state: 'active',
            leaseUntil: { $gt: now },
          }).countAsync()
        : 0;
      const reason =
        tenantActive >= policy.tenantActiveLimit
          ? 'tenant_active_limit'
          : workbookActive >= policy.workbookActiveLimit
            ? 'workbook_active_limit'
            : scope.runId && runActive >= policy.runActiveLimit
              ? 'run_active_limit'
              : scope.providerId &&
                  providerActive >= policy.providerActiveLimit
                ? 'provider_active_limit'
                : scope.credentialRef &&
                    credentialActive >= policy.credentialActiveLimit
                  ? 'credential_active_limit'
            : familyActive >= policy.queueFamilyActiveLimit
              ? 'queue_family_active_limit'
              : '';
      if (reason) {
        return {
          acquired: false,
          reason,
          retryAfterMs: 1000,
          policy,
        };
      }
      const permit = {
        _id: permitId,
        ...scope,
        state: 'active',
        leaseUntil,
        acquiredAt: now,
        updatedAt: now,
      };
      await RuntimeV2ExecutionPermits.upsertAsync(
        { _id: permitId },
        { $set: permit },
      );
      return { acquired: true, permit, reused: false };
    },
    { store: 'runtime' },
  );
}

export async function renewRuntimeV2ExecutionPermit(commandId, leaseUntil) {
  const normalizedCommandId = normalizeText(commandId);
  if (!normalizedCommandId) return null;
  await RuntimeV2ExecutionPermits.updateAsync(
    { _id: `permit:${normalizedCommandId}`, state: 'active' },
    { $set: { leaseUntil, updatedAt: new Date() } },
  );
  return RuntimeV2ExecutionPermits.findByIdAsync(
    `permit:${normalizedCommandId}`,
  );
}

export async function releaseRuntimeV2ExecutionPermit(
  commandId,
  state = 'released',
) {
  const normalizedCommandId = normalizeText(commandId);
  if (!normalizedCommandId) return null;
  const now = new Date();
  await RuntimeV2ExecutionPermits.updateAsync(
    { _id: `permit:${normalizedCommandId}` },
    {
      $set: {
        state: normalizeText(state) || 'released',
        releasedAt: now,
        leaseUntil: now,
        updatedAt: now,
      },
    },
  );
  return RuntimeV2ExecutionPermits.findByIdAsync(
    `permit:${normalizedCommandId}`,
  );
}

function isCircuitManagedFamily(queueFamily) {
  return [
    'runtime.ai',
    'runtime.artifacts',
    'runtime.channels',
  ].includes(normalizeText(queueFamily));
}

export async function readRuntimeV2Circuit(commandOrScope) {
  const scope =
    commandOrScope && commandOrScope.payload
      ? getCommandScope(commandOrScope)
      : {
          tenantId: normalizeText(commandOrScope && commandOrScope.tenantId) || 'local',
          queueFamily: normalizeText(
            commandOrScope && commandOrScope.queueFamily,
          ),
          providerId: normalizeText(
            commandOrScope && commandOrScope.providerId,
          ),
        };
  if (!isCircuitManagedFamily(scope.queueFamily)) {
    return {
      state: 'closed',
      managed: false,
      tenantId: scope.tenantId,
      queueFamily: scope.queueFamily,
      providerId: scope.providerId,
    };
  }
  if (!normalizeText(scope.providerId)) {
    const circuits = await RuntimeV2CircuitBreakers.find(
      {
        tenantId: scope.tenantId,
        queueFamily: scope.queueFamily,
      },
      { sort: { updatedAt: -1 }, limit: 100 },
    ).fetchAsync();
    if (circuits.length) {
      const open =
        circuits.find(
          (circuit) =>
            circuit.state === 'open' &&
            circuit.openUntil &&
            new Date(circuit.openUntil).getTime() > Date.now(),
        ) || circuits[0];
      return {
        ...open,
        state:
          open.state === 'open' &&
          open.openUntil &&
          new Date(open.openUntil).getTime() <= Date.now()
            ? 'half_open'
            : open.state,
        managed: true,
      };
    }
  }
  const providerId = normalizeText(scope.providerId) || 'default';
  const id = `circuit:${scope.tenantId}:${scope.queueFamily}:${providerId}`;
  const stored = await RuntimeV2CircuitBreakers.findByIdAsync(id);
  if (!stored) {
    return {
      _id: id,
      state: 'closed',
      managed: true,
      tenantId: scope.tenantId,
      queueFamily: scope.queueFamily,
      providerId,
      failureCount: 0,
      openUntil: null,
    };
  }
  if (
    stored.state === 'open' &&
    stored.openUntil &&
    new Date(stored.openUntil).getTime() <= Date.now()
  ) {
    return { ...stored, state: 'half_open', managed: true };
  }
  return { ...stored, managed: true };
}

export async function assertRuntimeV2CircuitAllows(command) {
  const circuit = await readRuntimeV2Circuit(command);
  if (circuit.state === 'open') {
    const error = new Error(
      `Runtime V2 circuit is open for ${circuit.queueFamily}`,
    );
    error.code = 'runtime_v2_circuit_open';
    error.retryable = true;
    error.retryAfterMs = Math.max(
      1000,
      new Date(circuit.openUntil).getTime() - Date.now(),
    );
    throw error;
  }
  return circuit;
}

export async function recordRuntimeV2CircuitSuccess(command) {
  const scope = getCommandScope(command);
  if (!isCircuitManagedFamily(scope.queueFamily)) return null;
  const now = new Date();
  const id = `circuit:${scope.tenantId}:${scope.queueFamily}:${scope.providerId || 'default'}`;
  await RuntimeV2CircuitBreakers.upsertAsync(
    { _id: id },
    {
      $set: {
        _id: id,
        tenantId: scope.tenantId,
        queueFamily: scope.queueFamily,
        providerId: scope.providerId || 'default',
        state: 'closed',
        failureCount: 0,
        openUntil: null,
        lastSuccessAt: now,
        updatedAt: now,
      },
    },
  );
  return RuntimeV2CircuitBreakers.findByIdAsync(id);
}

export async function recordRuntimeV2CircuitFailure(command, error) {
  const scope = getCommandScope(command);
  if (!isCircuitManagedFamily(scope.queueFamily)) return null;
  const policy = await readGovernorPolicy(scope);
  const id = `circuit:${scope.tenantId}:${scope.queueFamily}:${scope.providerId || 'default'}`;
  const current = await RuntimeV2CircuitBreakers.findByIdAsync(id);
  const failureCount = (Number(current && current.failureCount) || 0) + 1;
  const now = new Date();
  const opens = failureCount >= policy.circuitFailureThreshold;
  await RuntimeV2CircuitBreakers.upsertAsync(
    { _id: id },
    {
      $set: {
        _id: id,
        tenantId: scope.tenantId,
        queueFamily: scope.queueFamily,
        providerId: scope.providerId || 'default',
        state: opens ? 'open' : 'closed',
        failureCount,
        openUntil: opens
          ? new Date(now.getTime() + policy.circuitOpenMs)
          : null,
        lastFailureCode: normalizeText(error && error.code) || 'unknown',
        lastFailureAt: now,
        updatedAt: now,
      },
    },
  );
  return RuntimeV2CircuitBreakers.findByIdAsync(id);
}

export async function consumeRuntimeV2RetryBudget(command) {
  const scope = getCommandScope(command);
  const policy = await readGovernorPolicy(scope);
  const now = new Date();
  const bucket = now.toISOString().slice(0, 16);
  const id = `retry-budget:${scope.tenantId}:${scope.queueFamily}:${bucket}`;
  const result = await RuntimeV2RetryBudgets.rawCollection().findOneAndUpdate(
    { _id: id },
    {
      $set: {
        tenantId: scope.tenantId,
        queueFamily: scope.queueFamily,
        bucket,
        limit: policy.retryBudgetPerMinute,
        updatedAt: now,
      },
      $inc: { consumed: 1 },
      $setOnInsert: {
        _id: id,
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: 'after' },
  );
  const row =
    result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result || null;
  return {
    allowed:
      (Number(row && row.consumed) || 0) <= policy.retryBudgetPerMinute,
    consumed: Number(row && row.consumed) || 0,
    limit: policy.retryBudgetPerMinute,
    bucket,
  };
}

export async function readRuntimeV2GovernorStatus(input = {}) {
  const tenantId = normalizeText(input.tenantId) || 'local';
  const now = new Date();
  const [permits, circuits, budgets] = await Promise.all([
    RuntimeV2ExecutionPermits.find({
      tenantId,
      state: 'active',
      leaseUntil: { $gt: now },
    }).fetchAsync(),
    RuntimeV2CircuitBreakers.find({ tenantId }).fetchAsync(),
    RuntimeV2RetryBudgets.find({ tenantId }, {
      sort: { updatedAt: -1 },
      limit: 100,
    }).fetchAsync(),
  ]);
  return {
    tenantId,
    observedAt: now,
    activePermitCount: permits.length,
    permits,
    circuits,
    retryBudgets: budgets,
  };
}

export function simulateRuntimeV2Admission(input = {}) {
  const operations = Array.isArray(input.operations) ? input.operations : [];
  const policy = {
    tenantActiveLimit: normalizePositiveInt(
      input.policy && input.policy.tenantActiveLimit,
      100,
      100000,
    ),
    workbookActiveLimit: normalizePositiveInt(
      input.policy && input.policy.workbookActiveLimit,
      20,
      100000,
    ),
    runActiveLimit: normalizePositiveInt(
      input.policy && input.policy.runActiveLimit,
      10,
      100000,
    ),
    providerActiveLimit: normalizePositiveInt(
      input.policy && input.policy.providerActiveLimit,
      50,
      100000,
    ),
    credentialActiveLimit: normalizePositiveInt(
      input.policy && input.policy.credentialActiveLimit,
      5,
      100000,
    ),
    queueFamilyActiveLimit: normalizePositiveInt(
      input.policy && input.policy.queueFamilyActiveLimit,
      50,
      100000,
    ),
  };
  const counts = {
    tenant: new Map(),
    workbook: new Map(),
    run: new Map(),
    provider: new Map(),
    credential: new Map(),
    queueFamily: new Map(),
  };
  const admitted = [];
  const deferred = [];
  const read = (bucket, key) => counts[bucket].get(key) || 0;
  const increment = (bucket, key) => {
    if (!key) return;
    counts[bucket].set(key, read(bucket, key) + 1);
  };
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index] || {};
    const tenantId = normalizeText(operation.tenantId) || 'local';
    const workbookId = normalizeText(operation.workbookId) || 'unknown';
    const queueFamily =
      normalizeText(operation.queueFamily) || 'runtime.maintenance';
    const runId = normalizeText(operation.runId);
    const providerId = normalizeText(operation.providerId);
    const credentialRef = normalizeText(operation.credentialRef);
    const keys = {
      tenant: tenantId,
      workbook: `${tenantId}:${workbookId}`,
      run: runId ? `${tenantId}:${runId}` : '',
      provider: providerId ? `${tenantId}:${providerId}` : '',
      credential: credentialRef ? `${tenantId}:${credentialRef}` : '',
      queueFamily: `${tenantId}:${queueFamily}`,
    };
    const reason =
      read('tenant', keys.tenant) >= policy.tenantActiveLimit
        ? 'tenant_active_limit'
        : read('workbook', keys.workbook) >= policy.workbookActiveLimit
          ? 'workbook_active_limit'
          : keys.run &&
              read('run', keys.run) >= policy.runActiveLimit
            ? 'run_active_limit'
            : keys.provider &&
                read('provider', keys.provider) >=
                  policy.providerActiveLimit
              ? 'provider_active_limit'
              : keys.credential &&
                  read('credential', keys.credential) >=
                    policy.credentialActiveLimit
                ? 'credential_active_limit'
                : read('queueFamily', keys.queueFamily) >=
                      policy.queueFamilyActiveLimit
                  ? 'queue_family_active_limit'
                  : '';
    if (reason) {
      deferred.push({ index, reason });
      continue;
    }
    for (const [bucket, key] of Object.entries(keys)) {
      increment(bucket, key);
    }
    admitted.push(index);
  }
  return {
    inputCount: operations.length,
    admittedCount: admitted.length,
    deferredCount: deferred.length,
    admitted,
    deferred,
    maxima: Object.fromEntries(
      Object.entries(counts).map(([bucket, values]) => [
        bucket,
        Math.max(0, ...values.values()),
      ]),
    ),
    policy,
  };
}

export async function updateRuntimeV2WorkerControl(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workerId = normalizeText(source.workerId);
  if (!workerId) throw new Error('workerId is required');
  const queueFamilies = Array.isArray(source.queueFamilies)
    ? [...new Set(source.queueFamilies.map(normalizeText).filter(Boolean))]
    : [];
  const now = new Date();
  const control = {
    _id: `worker-control:${workerId}`,
    workerId,
    draining: source.draining === true,
    queueFamilies,
    reason: normalizeText(source.reason),
    updatedBy: normalizeText(source.actorId) || 'system',
    updatedAt: now,
  };
  await RuntimeV2WorkerControls.upsertAsync(
    { _id: control._id },
    { $set: control },
  );
  return RuntimeV2WorkerControls.findByIdAsync(control._id);
}

export async function readRuntimeV2WorkerControl(workerId) {
  const normalizedWorkerId = normalizeText(workerId);
  if (!normalizedWorkerId) throw new Error('workerId is required');
  return RuntimeV2WorkerControls.findByIdAsync(
    `worker-control:${normalizedWorkerId}`,
  );
}

export async function isRuntimeV2WorkerDraining(workerId, queueFamily = '') {
  const normalizedWorkerId = normalizeText(workerId);
  if (!normalizedWorkerId) return false;
  const control = await RuntimeV2WorkerControls.findByIdAsync(
    `worker-control:${normalizedWorkerId}`,
  );
  if (!control || control.draining !== true) return false;
  const families = Array.isArray(control.queueFamilies)
    ? control.queueFamilies
    : [];
  return (
    !families.length ||
    (Boolean(normalizeText(queueFamily)) &&
      families.includes(normalizeText(queueFamily)))
  );
}

export async function resetRuntimeV2GovernorTestState() {
  await Promise.all([
    RuntimeV2ExecutionPermits.removeAsync({}),
    RuntimeV2RetryBudgets.removeAsync({}),
    RuntimeV2CircuitBreakers.removeAsync({}),
    RuntimeV2GovernorPolicies.removeAsync({}),
    RuntimeV2WorkerControls.removeAsync({}),
  ]);
}
