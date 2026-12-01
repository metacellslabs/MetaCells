import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import { createTextArtifact } from '../artifacts/index.js';
import {
  RuntimeV2Commands,
  enqueueRuntimeV2CommandDescriptor,
  enqueueRuntimeV2ComputeCommand,
  enqueueRuntimeV2ProjectionRebuildCommand,
  registerRuntimeV2CommandHandler,
  registerRuntimeV2ResetHook,
} from './core.js';
import { assertRuntimeV2QueueExecutionAllowed } from './rollout.js';

export const RUNTIME_V2_RUN_ADVANCE_COMMAND_KIND = 'advance_run';
export const RuntimeV2Runs = defineModel('runtime_v2_runs', {
  store: 'runtime',
});
export const RuntimeV2RunReadModels = defineModel(
  'runtime_v2_run_read_models',
  { store: 'runtime' },
);

const SUPPORTED_STEP_KINDS = new Set([
  'compute_cells',
  'rebuild_workbook_projection',
]);

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashValue(value) {
  return crypto
    .createHash('sha256')
    .update(stableJson(value))
    .digest('hex');
}

function normalizeRunKind(value) {
  const kind = normalizeText(value).toLowerCase();
  if (!['virtual', 'mobile'].includes(kind)) {
    throw new Error('runKind must be virtual or mobile');
  }
  return kind;
}

function normalizeRunOwner(source) {
  const workbookId = normalizeText(source.workbookId);
  if (!workbookId) throw new Error('workbookId is required');
  return {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId:
      normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
    actorId: normalizeText(source.actorId) || 'system',
    deviceId: normalizeText(source.deviceId),
  };
}

function normalizeRunSteps(value, owner) {
  const steps = Array.isArray(value) ? value : [];
  if (!steps.length) throw new Error('steps are required');
  return steps.map((step, index) => {
    const source = step && typeof step === 'object' ? step : {};
    const kind = normalizeText(source.kind);
    if (!SUPPORTED_STEP_KINDS.has(kind)) {
      throw new Error(
        `Unsupported Runtime V2 run step kind at index ${index}: ${kind || 'missing'}`,
      );
    }
    const payload =
      source.payload && typeof source.payload === 'object'
        ? source.payload
        : {};
    if (
      payload.workbookId &&
      normalizeText(payload.workbookId) !== owner.workbookId
    ) {
      throw new Error('Runtime V2 run step cannot target another workbook');
    }
    return {
      index,
      kind,
      payload: {
        ...payload,
        tenantId: owner.tenantId,
        workspaceId: owner.workspaceId,
        workbookId: owner.workbookId,
        actorId: owner.actorId,
      },
      outputName: normalizeText(source.outputName) || `step_${index + 1}`,
    };
  });
}

function buildRunProjection(run) {
  return {
    _id: `run-projection:${run._id}`,
    ownerType: `${run.runKind}-run`,
    owner: run.owner,
    runId: run._id,
    runKind: run.runKind,
    revisionId: run.revisionId,
    state: run.state,
    currentStepIndex: Number(run.currentStepIndex) || 0,
    stepCount: Array.isArray(run.steps) ? run.steps.length : 0,
    activeStepCommandId: run.activeStepCommandId || '',
    outputs: run.outputs || {},
    errorRef: run.errorRef || null,
    projectionVersion: Number(run.version) || 1,
    updatedAt: run.updatedAt || new Date(),
  };
}

async function projectRun(run) {
  const projection = buildRunProjection(run);
  await RuntimeV2RunReadModels.upsertAsync(
    { _id: projection._id },
    { $set: projection },
  );
  return RuntimeV2RunReadModels.findByIdAsync(projection._id);
}

function buildCapabilityManifest(steps, resourceBindings) {
  const commandKinds = [...new Set(steps.map((step) => step.kind))];
  return {
    schemaVersion: 1,
    commandKinds,
    queueFamilies: [
      ...new Set(
        commandKinds.map((kind) =>
          kind === 'compute_cells'
            ? 'runtime.formula'
            : 'runtime.projections',
        ),
      ),
    ],
    resources: Object.keys(
      resourceBindings && typeof resourceBindings === 'object'
        ? resourceBindings
        : {},
    ).sort(),
    requiresCredentials: [],
  };
}

export async function createRuntimeV2Run(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeRunOwner(source);
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    workbookId: owner.workbookId,
    queueFamily:
      normalizeText(source.runKind).toLowerCase() === 'mobile'
        ? 'runtime.mobile'
        : 'runtime.virtual',
  });
  const runKind = normalizeRunKind(source.runKind);
  const revisionId = normalizeText(source.revisionId);
  if (!revisionId) throw new Error('revisionId is required');
  if (
    source.portableSnapshot == null &&
    !normalizeText(source.portableSnapshotArtifactId)
  ) {
    throw new Error(
      'portableSnapshot or portableSnapshotArtifactId is required',
    );
  }
  const steps = normalizeRunSteps(source.steps, owner);
  let portableSnapshotArtifactId = normalizeText(
    source.portableSnapshotArtifactId,
  );
  let portableSnapshotHash = normalizeText(source.portableSnapshotHash);
  if (!portableSnapshotArtifactId) {
    const snapshotText =
      typeof source.portableSnapshot === 'string'
        ? source.portableSnapshot
        : JSON.stringify(source.portableSnapshot, null, 2);
    const snapshotArtifact = await createTextArtifact({
      text: snapshotText,
      mimeType: 'application/json; charset=utf-8',
      fileName: `${revisionId}.runtime-v2-snapshot.json`,
      dedupeScope: owner.tenantId,
      owner: {
        ownerType: 'runtime-v2-run-revision',
        ownerId: revisionId,
        scope: owner.tenantId,
      },
    });
    portableSnapshotArtifactId = snapshotArtifact._id;
    portableSnapshotHash = snapshotArtifact.hash;
  }
  const inputBindings =
    source.inputBindings && typeof source.inputBindings === 'object'
      ? source.inputBindings
      : {};
  const resourceBindings =
    source.resourceBindings && typeof source.resourceBindings === 'object'
      ? source.resourceBindings
      : {};
  const idempotencyKey =
    normalizeText(source.idempotencyKey) ||
    hashValue({
      owner,
      runKind,
      revisionId,
      portableSnapshotHash,
      inputBindings,
      resourceBindings,
      steps,
    });
  const runId = `run:${hashValue({
    tenantId: owner.tenantId,
    workbookId: owner.workbookId,
    runKind,
    revisionId,
    idempotencyKey,
  })}`;
  const existing = await RuntimeV2Runs.findByIdAsync(runId);
  if (existing) {
    return {
      run: existing,
      projection: await RuntimeV2RunReadModels.findByIdAsync(
        `run-projection:${runId}`,
      ),
      advanceCommand: existing.advanceCommandId
        ? await RuntimeV2Commands.findByIdAsync(existing.advanceCommandId)
        : null,
      reused: true,
    };
  }
  const now = new Date();
  const run = {
    _id: runId,
    owner,
    runKind,
    revisionId,
    portableSnapshotRef: {
      kind: 'artifact',
      artifactId: portableSnapshotArtifactId,
      immutableHash: portableSnapshotHash,
    },
    inputBindings,
    resourceBindings,
    capabilityManifest: buildCapabilityManifest(steps, resourceBindings),
    steps,
    state: 'accepted',
    currentStepIndex: 0,
    activeStepCommandId: '',
    advanceCommandId: '',
    outputs: {},
    idempotencyKey,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  await RuntimeV2Runs.insertAsync(run);
  await projectRun(run);
  const advanceCommand = await enqueueRuntimeV2RunAdvance({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    workbookId: owner.workbookId,
    runId,
    actorId: owner.actorId,
  });
  return {
    run: await RuntimeV2Runs.findByIdAsync(runId),
    projection: await RuntimeV2RunReadModels.findByIdAsync(
      `run-projection:${runId}`,
    ),
    advanceCommand,
    reused: false,
  };
}

export async function enqueueRuntimeV2RunAdvance(input) {
  const source = input && typeof input === 'object' ? input : {};
  const runId = normalizeText(source.runId);
  const workbookId = normalizeText(source.workbookId);
  const run = await RuntimeV2Runs.findByIdAsync(runId);
  if (
    !run ||
    normalizeText(run.owner && run.owner.workbookId) !== workbookId ||
    (
      normalizeText(source.tenantId) &&
      normalizeText(run.owner && run.owner.tenantId) !==
        normalizeText(source.tenantId)
    ) ||
    (
      normalizeText(source.workspaceId) &&
      normalizeText(run.owner && run.owner.workspaceId) !==
        normalizeText(source.workspaceId)
    )
  ) {
    return null;
  }
  if (['completed', 'failed', 'canceled'].includes(run.state)) return null;
  if (run.advanceCommandId) {
    const active = await RuntimeV2Commands.findByIdAsync(run.advanceCommandId);
    if (active && ['queued', 'running'].includes(active.state)) return active;
  }
  const activeStepCommand = run.activeStepCommandId
    ? await RuntimeV2Commands.findByIdAsync(run.activeStepCommandId)
    : null;
  const cursor = {
    stepIndex: Number(run.currentStepIndex) || 0,
    activeStepCommandId: run.activeStepCommandId || '',
    activeStepCommandState: activeStepCommand && activeStepCommand.state,
    version: Number(run.version) || 1,
  };
  const queueFamily =
    run.runKind === 'mobile' ? 'runtime.mobile' : 'runtime.virtual';
  const command = await enqueueRuntimeV2CommandDescriptor({
    kind: RUNTIME_V2_RUN_ADVANCE_COMMAND_KIND,
    queueFamily,
    idempotencyKey: `advance:${runId}:${hashValue(cursor)}`,
    maxAttempts: 5,
    timeoutMs: 120000,
    payload: {
      ...run.owner,
      sheetId: '*',
      runId,
      runKind: run.runKind,
      cursor,
      actorId: normalizeText(source.actorId) || run.owner.actorId,
    },
  });
  await RuntimeV2Runs.updateAsync(
    { _id: runId },
    { $set: { advanceCommandId: command._id } },
  );
  return command;
}

async function enqueueRunStep(run, step) {
  if (step.kind === 'compute_cells') {
    return enqueueRuntimeV2ComputeCommand(step.payload);
  }
  if (step.kind === 'rebuild_workbook_projection') {
    return enqueueRuntimeV2ProjectionRebuildCommand(step.payload);
  }
  return enqueueRuntimeV2CommandDescriptor({
    kind: step.kind,
    payload: step.payload,
    idempotencyKey: `run:${run._id}:step:${step.index}`,
  });
}

async function executeAdvanceRunCommand(command) {
  const run = await RuntimeV2Runs.findByIdAsync(command.payload.runId);
  if (!run) {
    const error = new Error('Runtime V2 run not found');
    error.code = 'runtime_v2_run_not_found';
    error.retryable = false;
    throw error;
  }
  if (['completed', 'failed', 'canceled'].includes(run.state)) {
    return {
      runId: run._id,
      state: run.state,
      currentStepIndex: run.currentStepIndex,
      reused: true,
    };
  }
  let currentStepIndex = Number(run.currentStepIndex) || 0;
  let outputs = { ...(run.outputs || {}) };
  if (run.activeStepCommandId) {
    const active = await RuntimeV2Commands.findByIdAsync(
      run.activeStepCommandId,
    );
    if (!active || ['queued', 'running'].includes(active.state)) {
      await RuntimeV2Runs.updateAsync(
        { _id: run._id },
        {
          $set: {
            state: 'waiting',
            advanceCommandId: '',
            version: Number(run.version) + 1,
          },
        },
      );
      const waiting = await RuntimeV2Runs.findByIdAsync(run._id);
      await projectRun(waiting);
      return {
        runId: run._id,
        state: 'waiting',
        currentStepIndex,
        activeStepCommandId: run.activeStepCommandId,
      };
    }
    if (active.state !== 'completed') {
      await RuntimeV2Runs.updateAsync(
        { _id: run._id },
        {
          $set: {
            state: 'failed',
            advanceCommandId: '',
            errorRef: active.lastError || {
              code: 'runtime_v2_run_step_failed',
              message: `Run step command ended in ${active.state}`,
            },
            version: Number(run.version) + 1,
          },
        },
      );
      const failed = await RuntimeV2Runs.findByIdAsync(run._id);
      await projectRun(failed);
      return {
        runId: run._id,
        state: 'failed',
        currentStepIndex,
        errorRef: failed.errorRef,
      };
    }
    const completedStep = run.steps[currentStepIndex];
    if (completedStep) {
      outputs[completedStep.outputName] = {
        commandId: active._id,
        resultSummary: active.resultSummary || null,
      };
    }
    currentStepIndex += 1;
  }
  if (currentStepIndex >= run.steps.length) {
    await RuntimeV2Runs.updateAsync(
      { _id: run._id },
      {
        $set: {
          state: 'completed',
          currentStepIndex,
          activeStepCommandId: '',
          advanceCommandId: '',
          outputs,
          completedAt: new Date(),
          version: Number(run.version) + 1,
        },
      },
    );
    const completed = await RuntimeV2Runs.findByIdAsync(run._id);
    await projectRun(completed);
    return {
      runId: run._id,
      state: 'completed',
      currentStepIndex,
      outputs,
    };
  }
  const step = run.steps[currentStepIndex];
  const stepCommand = await enqueueRunStep(run, step);
  await RuntimeV2Runs.updateAsync(
    { _id: run._id },
    {
      $set: {
        state: 'waiting',
        currentStepIndex,
        activeStepCommandId: stepCommand._id,
        advanceCommandId: '',
        outputs,
        version: Number(run.version) + 1,
      },
    },
  );
  const waiting = await RuntimeV2Runs.findByIdAsync(run._id);
  await projectRun(waiting);
  return {
    runId: run._id,
    state: 'waiting',
    currentStepIndex,
    activeStepCommandId: stepCommand._id,
  };
}

export async function readRuntimeV2RunProjection(input) {
  const source = input && typeof input === 'object' ? input : {};
  const projection = await RuntimeV2RunReadModels.findByIdAsync(
    `run-projection:${normalizeText(source.runId)}`,
  );
  if (
    !projection ||
    normalizeText(projection.owner && projection.owner.workbookId) !==
      normalizeText(source.workbookId) ||
    (
      normalizeText(source.tenantId) &&
      normalizeText(projection.owner && projection.owner.tenantId) !==
        normalizeText(source.tenantId)
    ) ||
    (
      normalizeText(source.workspaceId) &&
      normalizeText(projection.owner && projection.owner.workspaceId) !==
        normalizeText(source.workspaceId)
    )
  ) {
    return null;
  }
  return projection;
}

registerRuntimeV2CommandHandler(RUNTIME_V2_RUN_ADVANCE_COMMAND_KIND, {
  validate(command) {
    if (!normalizeText(command && command.payload && command.payload.runId)) {
      return {
        code: 'runtime_v2_invalid_run_advance_command',
        message: 'Run advance command requires runId.',
        details: { required: ['runId'] },
      };
    }
    return null;
  },
  execute: executeAdvanceRunCommand,
  summarize(result) {
    return {
      runId: result.runId,
      state: result.state,
      currentStepIndex: result.currentStepIndex,
      activeStepCommandId: result.activeStepCommandId || '',
    };
  },
});

registerRuntimeV2ResetHook(() =>
  Promise.all([
    RuntimeV2Runs.removeAsync({}),
    RuntimeV2RunReadModels.removeAsync({}),
  ]),
);
