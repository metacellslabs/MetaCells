import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import {
  enqueueRuntimeV2CommandDescriptor,
  enqueueRuntimeV2ComputeCommand,
  registerRuntimeV2CommandHandler,
  registerRuntimeV2ResetHook,
} from './core.js';
import { createRuntimeV2ApprovalRequest } from './conversations.js';
import { assertRuntimeV2QueueExecutionAllowed } from './rollout.js';
import {
  readRuntimeV2EnterprisePolicy,
  recordRuntimeV2AuditEvent,
} from './enterprise.js';

export const RUNTIME_V2_SCHEDULE_MATERIALIZE_COMMAND_KIND =
  'materialize_due_schedules';
export const RuntimeV2Schedules = defineModel('runtime_v2_schedules', {
  store: 'runtime',
});
export const RuntimeV2ScheduleOccurrences = defineModel(
  'runtime_v2_schedule_occurrences',
  { store: 'runtime' },
);
export const RuntimeV2ScheduleReadModels = defineModel(
  'runtime_v2_schedule_read_models',
  { store: 'runtime' },
);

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

function normalizeDate(value, label) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${label} is invalid`);
  return date;
}

function normalizeOwner(source) {
  const workbookId = normalizeText(source.workbookId);
  if (!workbookId) throw new Error('workbookId is required');
  return {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId:
      normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
    actorId: normalizeText(source.actorId) || 'system',
  };
}

function normalizeTargetDescriptor(value, owner) {
  const source = value && typeof value === 'object' ? value : {};
  const kind = normalizeText(source.kind);
  if (kind !== 'compute_cells') {
    throw new Error('Stage 2 schedule target kind must be compute_cells');
  }
  const payload =
    source.payload && typeof source.payload === 'object'
      ? source.payload
      : {};
  if (
    payload.workbookId &&
    normalizeText(payload.workbookId) !== owner.workbookId
  ) {
    throw new Error('Schedule target cannot reference another workbook');
  }
  if (!normalizeText(payload.sheetId)) {
    throw new Error('Schedule compute target requires sheetId');
  }
  if (!Array.isArray(payload.cellIds) || !payload.cellIds.length) {
    throw new Error('Schedule compute target requires cellIds');
  }
  return {
    kind,
    payload: {
      ...payload,
      ...owner,
    },
  };
}

function normalizeRecurrence(value) {
  if (!value) return null;
  const source = value && typeof value === 'object' ? value : {};
  const every = Math.max(1, Math.floor(Number(source.every) || 0));
  const unit = normalizeText(source.unit).toLowerCase();
  const multipliers = {
    minute: 60 * 1000,
    hour: 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
  };
  if (!every || !multipliers[unit]) {
    throw new Error('recurrence requires positive every and minute/hour/day unit');
  }
  return {
    every,
    unit,
    intervalMs: every * multipliers[unit],
  };
}

function buildScheduleProjection(schedule) {
  return {
    _id: `schedule-projection:${schedule._id}`,
    ownerType: 'runtime-v2-schedule',
    owner: schedule.owner,
    scheduleId: schedule._id,
    state: schedule.state,
    timezone: schedule.timezone,
    recurrenceSpec: schedule.recurrenceSpec,
    nextOccurrenceAt: schedule.nextOccurrenceAt,
    confirmationPolicy: schedule.confirmationPolicy,
    lastOccurrenceId: schedule.lastOccurrenceId || '',
    projectionVersion: Number(schedule.version) || 1,
    updatedAt: schedule.updatedAt || new Date(),
  };
}

async function projectSchedule(schedule) {
  const projection = buildScheduleProjection(schedule);
  await RuntimeV2ScheduleReadModels.upsertAsync(
    { _id: projection._id },
    { $set: projection },
  );
  return RuntimeV2ScheduleReadModels.findByIdAsync(projection._id);
}

export async function createRuntimeV2Schedule(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    workbookId: owner.workbookId,
    queueFamily: 'runtime.schedules',
  });
  const targetDescriptor = normalizeTargetDescriptor(
    source.targetDescriptor,
    owner,
  );
  const recurrenceSpec = normalizeRecurrence(source.recurrenceSpec);
  const runAt = normalizeDate(source.runAt, 'runAt');
  const timezone = normalizeText(source.timezone) || 'UTC';
  const confirmationPolicy =
    normalizeText(source.confirmationPolicy).toLowerCase() === 'required'
      ? 'required'
      : 'none';
  const sourceVersion = normalizeText(source.sourceVersion);
  const targetFingerprint = hashValue({
    targetDescriptor,
    sourceVersion,
  });
  const idempotencyKey =
    normalizeText(source.idempotencyKey) ||
    hashValue({
      owner,
      targetFingerprint,
      runAt: runAt.toISOString(),
      recurrenceSpec,
      timezone,
      confirmationPolicy,
    });
  const scheduleId = `schedule:${hashValue({
    tenantId: owner.tenantId,
    workbookId: owner.workbookId,
    idempotencyKey,
  })}`;
  const existing = await RuntimeV2Schedules.findByIdAsync(scheduleId);
  if (existing) {
    return {
      schedule: existing,
      projection: await RuntimeV2ScheduleReadModels.findByIdAsync(
        `schedule-projection:${scheduleId}`,
      ),
      reused: true,
    };
  }
  const now = new Date();
  const policy = await readRuntimeV2EnterprisePolicy(owner);
  const requiresApproval = Boolean(
    policy && policy.reviews && policy.reviews.schedules,
  );
  const schedule = {
    _id: scheduleId,
    owner,
    targetDescriptor,
    targetFingerprint,
    sourceVersion,
    runAt,
    recurrenceSpec,
    timezone,
    confirmationPolicy,
    nextOccurrenceAt: runAt,
    state: requiresApproval ? 'pending_approval' : 'active',
    approvalRequired: requiresApproval,
    idempotencyKey,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  await RuntimeV2Schedules.insertAsync(schedule);
  await projectSchedule(schedule);
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: normalizeText(source.actorId) || 'system',
    action: 'schedule.created',
    target: { kind: 'schedule', id: scheduleId },
    afterManifest: {
      runAt,
      recurrenceSpec,
      timezone,
      confirmationPolicy,
      targetFingerprint,
    },
    sourceRevision: sourceVersion,
  });
  return {
    schedule: await RuntimeV2Schedules.findByIdAsync(scheduleId),
    projection: await RuntimeV2ScheduleReadModels.findByIdAsync(
      `schedule-projection:${scheduleId}`,
    ),
    reused: false,
    state: schedule.state,
    reviewId: requiresApproval ? scheduleId : '',
  };
}

export async function reviewRuntimeV2Schedule(input) {
  const source = input && typeof input === 'object' ? input : {};
  const scheduleId = normalizeText(source.scheduleId);
  const decision = normalizeText(source.decision).toLowerCase();
  if (!['approve', 'reject'].includes(decision)) {
    throw new Error('decision must be approve or reject');
  }
  const schedule = await RuntimeV2Schedules.findByIdAsync(scheduleId);
  if (!schedule) return null;
  if (
    normalizeText(source.tenantId) &&
    normalizeText(schedule.owner && schedule.owner.tenantId) !==
      normalizeText(source.tenantId)
  ) {
    const error = new Error('Schedule review belongs to another tenant');
    error.code = 'runtime_v2_schedule_review_forbidden';
    error.statusCode = 403;
    throw error;
  }
  if (schedule.state !== 'pending_approval') {
    return {
      schedule,
      projection: await RuntimeV2ScheduleReadModels.findByIdAsync(
        `schedule-projection:${scheduleId}`,
      ),
      reused: true,
    };
  }
  const actorId = normalizeText(source.actorId) || 'system';
  const state = decision === 'approve' ? 'active' : 'rejected';
  await RuntimeV2Schedules.updateAsync(
    { _id: scheduleId, state: 'pending_approval' },
    {
      $set: {
        state,
        approvalDecision: decision,
        approvalDecidedBy: actorId,
        approvalDecidedAt: new Date(),
        updatedAt: new Date(),
      },
      $inc: { version: 1 },
    },
  );
  const updated = await RuntimeV2Schedules.findByIdAsync(scheduleId);
  await projectSchedule(updated);
  await recordRuntimeV2AuditEvent({
    owner: schedule.owner,
    actorId,
    action:
      decision === 'approve'
        ? 'schedule.approved'
        : 'schedule.rejected',
    target: { kind: 'schedule', id: scheduleId },
    afterManifest: { state },
  });
  return {
    schedule: updated,
    projection: await RuntimeV2ScheduleReadModels.findByIdAsync(
      `schedule-projection:${scheduleId}`,
    ),
    reused: false,
  };
}

export async function enqueueRuntimeV2ScheduleMaterialization(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeText(source.workbookId);
  if (!workbookId) throw new Error('workbookId is required');
  const dueThrough = normalizeDate(
    source.dueThrough || new Date(),
    'dueThrough',
  );
  return enqueueRuntimeV2CommandDescriptor({
    kind: RUNTIME_V2_SCHEDULE_MATERIALIZE_COMMAND_KIND,
    queueFamily: 'runtime.schedules',
    idempotencyKey:
      normalizeText(source.idempotencyKey) ||
      `schedule-sweep:${workbookId}:${dueThrough.toISOString()}`,
    payload: {
      tenantId: normalizeText(source.tenantId) || 'local',
      workspaceId:
        normalizeText(source.workspaceId) || `workbook:${workbookId}`,
      workbookId,
      sheetId: '*',
      actorId: normalizeText(source.actorId) || 'scheduler-service',
      dueThrough: dueThrough.toISOString(),
    },
  });
}

async function enqueueOccurrenceTarget(schedule, occurrence) {
  const descriptor = schedule.targetDescriptor;
  if (schedule.confirmationPolicy === 'required') {
    const approval = await createRuntimeV2ApprovalRequest({
      ...schedule.owner,
      sheetId: descriptor.payload.sheetId,
      cellId: descriptor.payload.cellIds[0],
      prompt: `Run scheduled action due ${occurrence.dueAt.toISOString()}?`,
      deferredCommand: descriptor,
      idempotencyKey: `schedule-occurrence:${occurrence._id}:approval`,
    });
    return {
      kind: 'conversation',
      id: approval.conversation._id,
      commandId: '',
    };
  }
  const command = await enqueueRuntimeV2ComputeCommand({
    ...descriptor.payload,
    actorId: schedule.owner.actorId,
  });
  return {
    kind: 'command',
    id: command._id,
    commandId: command._id,
  };
}

async function executeScheduleMaterialization(command) {
  const workbookId = normalizeText(command.payload.workbookId);
  const dueThrough = normalizeDate(command.payload.dueThrough, 'dueThrough');
  const schedules = await RuntimeV2Schedules.find({
    'owner.tenantId': normalizeText(command.payload.tenantId) || 'local',
    'owner.workspaceId':
      normalizeText(command.payload.workspaceId) ||
      `workbook:${workbookId}`,
    'owner.workbookId': workbookId,
    state: 'active',
    nextOccurrenceAt: { $lte: dueThrough },
  }).fetchAsync();
  const occurrences = [];
  for (const schedule of schedules) {
    const dueAt = normalizeDate(schedule.nextOccurrenceAt, 'nextOccurrenceAt');
    const occurrenceId = `occurrence:${hashValue({
      scheduleId: schedule._id,
      dueAt: dueAt.toISOString(),
      targetFingerprint: schedule.targetFingerprint,
    })}`;
    let occurrence =
      await RuntimeV2ScheduleOccurrences.findByIdAsync(occurrenceId);
    if (!occurrence) {
      await RuntimeV2ScheduleOccurrences.insertAsync({
        _id: occurrenceId,
        scheduleId: schedule._id,
        owner: schedule.owner,
        targetFingerprint: schedule.targetFingerprint,
        dueAt,
        state: 'due',
        idempotencyKey: occurrenceId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      occurrence =
        await RuntimeV2ScheduleOccurrences.findByIdAsync(occurrenceId);
    }
    if (occurrence.state === 'due') {
      const target = await enqueueOccurrenceTarget(schedule, occurrence);
      await RuntimeV2ScheduleOccurrences.updateAsync(
        { _id: occurrenceId },
        {
          $set: {
            state: 'command_created',
            commandId: target.commandId,
            conversationId:
              target.kind === 'conversation' ? target.id : '',
            materializedAt: new Date(),
          },
        },
      );
    }
    const nextOccurrenceAt = schedule.recurrenceSpec
      ? new Date(
          dueAt.getTime() +
            Number(schedule.recurrenceSpec.intervalMs),
        )
      : null;
    await RuntimeV2Schedules.updateAsync(
      { _id: schedule._id },
      {
        $set: {
          state: nextOccurrenceAt ? 'active' : 'completed',
          nextOccurrenceAt,
          lastOccurrenceId: occurrenceId,
          version: Number(schedule.version) + 1,
          completedAt: nextOccurrenceAt ? null : new Date(),
        },
      },
    );
    const updatedSchedule =
      await RuntimeV2Schedules.findByIdAsync(schedule._id);
    await projectSchedule(updatedSchedule);
    occurrences.push(
      await RuntimeV2ScheduleOccurrences.findByIdAsync(occurrenceId),
    );
    await recordRuntimeV2AuditEvent({
      owner: schedule.owner,
      actorId: normalizeText(command.payload.actorId) || 'scheduler-service',
      serviceIdentity: 'automation-service',
      action: 'schedule.occurrence_materialized',
      target: { kind: 'schedule-occurrence', id: occurrenceId },
      afterManifest: {
        scheduleId: schedule._id,
        dueAt,
        commandId:
          (await RuntimeV2ScheduleOccurrences.findByIdAsync(occurrenceId))
            .commandId,
        nextOccurrenceAt,
      },
      sourceRevision: schedule.sourceVersion,
    });
  }
  return {
    workbookId,
    dueThrough,
    materializedCount: occurrences.length,
    occurrences,
  };
}

export async function readRuntimeV2ScheduleProjection(input) {
  const source = input && typeof input === 'object' ? input : {};
  const projection = await RuntimeV2ScheduleReadModels.findByIdAsync(
    `schedule-projection:${normalizeText(source.scheduleId)}`,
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

export async function listRuntimeV2ScheduleOccurrences(input) {
  const source = input && typeof input === 'object' ? input : {};
  const scheduleId = normalizeText(source.scheduleId);
  const workbookId = normalizeText(source.workbookId);
  const schedule = await RuntimeV2Schedules.findByIdAsync(scheduleId);
  if (
    !schedule ||
    normalizeText(schedule.owner && schedule.owner.workbookId) !== workbookId ||
    (
      normalizeText(source.tenantId) &&
      normalizeText(schedule.owner && schedule.owner.tenantId) !==
        normalizeText(source.tenantId)
    ) ||
    (
      normalizeText(source.workspaceId) &&
      normalizeText(schedule.owner && schedule.owner.workspaceId) !==
        normalizeText(source.workspaceId)
    )
  ) {
    return null;
  }
  return RuntimeV2ScheduleOccurrences.find(
    { scheduleId },
    { sort: { dueAt: -1 }, limit: 200 },
  ).fetchAsync();
}

registerRuntimeV2CommandHandler(
  RUNTIME_V2_SCHEDULE_MATERIALIZE_COMMAND_KIND,
  {
    validate(command) {
      if (
        !normalizeText(
          command && command.payload && command.payload.dueThrough,
        )
      ) {
        return {
          code: 'runtime_v2_invalid_schedule_materialization_command',
          message: 'Schedule materialization command requires dueThrough.',
          details: { required: ['dueThrough'] },
        };
      }
      return null;
    },
    execute: executeScheduleMaterialization,
    summarize(result) {
      return {
        workbookId: result.workbookId,
        materializedCount: result.materializedCount,
        occurrenceIds: result.occurrences.map(
          (occurrence) => occurrence._id,
        ),
      };
    },
  },
);

registerRuntimeV2ResetHook(() =>
  Promise.all([
    RuntimeV2Schedules.removeAsync({}),
    RuntimeV2ScheduleOccurrences.removeAsync({}),
    RuntimeV2ScheduleReadModels.removeAsync({}),
  ]),
);
