import crypto from 'node:crypto';

import { defineModel, runModelTransaction } from '../../../lib/orm.js';
import {
  createTextArtifact,
} from '../artifacts/index.js';
import {
  RuntimeV2CommandAttempts,
  RuntimeV2Commands,
  RuntimeV2Events,
  RuntimeV2Operations,
  RuntimeV2Outbox,
  rebuildRuntimeV2WorkbookProjections,
  recordRuntimeV2Event,
  registerRuntimeV2ResetHook,
} from './core.js';

export const RuntimeV2EnterprisePolicies = defineModel(
  'runtime_v2_enterprise_policies',
  { store: 'runtime' },
);
export const RuntimeV2MaintenanceApprovals = defineModel(
  'runtime_v2_maintenance_approvals',
  { store: 'runtime' },
);
export const RuntimeV2RestoreDrills = defineModel('runtime_v2_restore_drills', {
  store: 'runtime',
});

export const RUNTIME_V2_SERVICE_IAM_MATRIX = Object.freeze({
  'api-control': [
    'authoring.read',
    'authoring.write',
    'operation.enqueue',
    'projection.read',
    'policy.read',
  ],
  'runtime-coordinator': [
    'authoring.read',
    'runtime.read',
    'runtime.write',
    'operation.claim',
    'operation.execute',
    'event.append',
  ],
  'effect-worker': [
    'operation.claim',
    'operation.execute.effect',
    'credential.resolve',
    'artifact.read',
    'artifact.write',
    'event.append',
  ],
  'conversation-service': [
    'conversation.read',
    'conversation.write',
    'operation.enqueue',
    'event.append',
  ],
  'automation-service': [
    'schedule.read',
    'schedule.write',
    'operation.enqueue',
    'event.append',
  ],
  'projection-service': [
    'runtime.read',
    'projection.read',
    'projection.write',
    'event.read',
  ],
  'notification-service': [
    'projection.read',
    'event.read',
    'notification.send',
  ],
  'enterprise-admin': ['*'],
});

const SECRET_KEY_PATTERN =
  /(?:api[_-]?key|token|secret|password|authorization|cookie|credential)/i;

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
  return crypto.createHash('sha256').update(stableJson(value)).digest('hex');
}

function normalizeOwner(input) {
  const source = input && typeof input === 'object' ? input : {};
  const tenantId = normalizeText(source.tenantId);
  if (!tenantId) throw new Error('tenantId is required');
  const workbookId = normalizeText(source.workbookId) || '*';
  return {
    tenantId,
    workspaceId:
      normalizeText(source.workspaceId) ||
      (workbookId === '*' ? '*' : `workbook:${workbookId}`),
    workbookId,
    sheetId: normalizeText(source.sheetId) || '*',
    cellId: normalizeText(source.cellId).toUpperCase() || 'A1',
  };
}

function redactAuditValue(value) {
  if (Array.isArray(value)) return value.map(redactAuditValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      SECRET_KEY_PATTERN.test(key) ? '[REDACTED]' : redactAuditValue(nested),
    ]),
  );
}

export function assertRuntimeV2ServicePermission(input) {
  const source = input && typeof input === 'object' ? input : {};
  const serviceIdentity = normalizeText(source.serviceIdentity);
  const action = normalizeText(source.action);
  const permissions = RUNTIME_V2_SERVICE_IAM_MATRIX[serviceIdentity] || [];
  if (!action || (!permissions.includes('*') && !permissions.includes(action))) {
    const error = new Error(
      `Runtime V2 service identity ${serviceIdentity || 'missing'} cannot ${action || 'perform this action'}`,
    );
    error.code = 'runtime_v2_service_iam_forbidden';
    error.statusCode = 403;
    error.retryable = false;
    error.details = { serviceIdentity, action };
    throw error;
  }
  return { serviceIdentity, action, allowed: true };
}

export async function updateRuntimeV2EnterprisePolicy(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const policyId = `enterprise-policy:${hashValue({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
  })}`;
  const policy = {
    _id: policyId,
    owner,
    providerAllowlist: Array.isArray(source.providerAllowlist)
      ? [...new Set(source.providerAllowlist.map(normalizeText).filter(Boolean))]
      : [],
    connectorAllowlist: Array.isArray(source.connectorAllowlist)
      ? [...new Set(source.connectorAllowlist.map(normalizeText).filter(Boolean))]
      : [],
    packageAllowlist: Array.isArray(source.packageAllowlist)
      ? [...new Set(source.packageAllowlist.map(normalizeText).filter(Boolean))]
      : [],
    publicShareAllowed: source.publicShareAllowed === true,
    reviews: {
      schedules: source.reviews && source.reviews.schedules === true,
      channelActions: source.reviews && source.reviews.channelActions === true,
      packageInstalls: source.reviews && source.reviews.packageInstalls === true,
      capabilityEscalation:
        !source.reviews ||
        source.reviews.capabilityEscalation !== false,
    },
    retentionDays: {
      audit: Math.max(
        1,
        Math.floor(Number(source.retentionDays && source.retentionDays.audit) || 365),
      ),
      terminalCommands: Math.max(
        1,
        Math.floor(
          Number(
            source.retentionDays && source.retentionDays.terminalCommands,
          ) || 30,
        ),
      ),
    },
    updatedBy: normalizeText(source.actorId) || 'system',
    updatedAt: new Date(),
  };
  await RuntimeV2EnterprisePolicies.upsertAsync(
    { _id: policyId },
    { $set: policy },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: policy.updatedBy,
    action: 'enterprise_policy.updated',
    target: { kind: 'enterprise-policy', id: policyId },
    afterManifest: policy,
  });
  return RuntimeV2EnterprisePolicies.findByIdAsync(policyId);
}

export async function readRuntimeV2EnterprisePolicy(input) {
  const owner = normalizeOwner(input);
  const exact = await RuntimeV2EnterprisePolicies.findByIdAsync(
    `enterprise-policy:${hashValue({
      tenantId: owner.tenantId,
      workspaceId: owner.workspaceId,
    })}`,
  );
  if (exact || owner.workspaceId === '*') return exact;
  return RuntimeV2EnterprisePolicies.findByIdAsync(
    `enterprise-policy:${hashValue({
      tenantId: owner.tenantId,
      workspaceId: '*',
    })}`,
  );
}

export async function assertRuntimeV2EnterpriseCapabilityAllowed(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const capabilityKind = normalizeText(source.capabilityKind);
  const capabilityId = normalizeText(source.capabilityId);
  const policy = await readRuntimeV2EnterprisePolicy(owner);
  if (!policy) return { allowed: true, policy: null };
  const fieldByKind = {
    provider: 'providerAllowlist',
    connector: 'connectorAllowlist',
    package: 'packageAllowlist',
  };
  if (capabilityKind === 'publicShare') {
    if (policy.publicShareAllowed !== true) {
      const error = new Error('Public sharing is blocked by enterprise policy');
      error.code = 'runtime_v2_public_share_policy_forbidden';
      error.statusCode = 403;
      error.retryable = false;
      throw error;
    }
    return { allowed: true, policy };
  }
  const field = fieldByKind[capabilityKind];
  const allowlist = field && Array.isArray(policy[field]) ? policy[field] : [];
  if (allowlist.length && (!capabilityId || !allowlist.includes(capabilityId))) {
    const error = new Error(
      `Runtime V2 ${capabilityKind || 'capability'} is blocked by enterprise policy`,
    );
    error.code = `runtime_v2_${capabilityKind || 'capability'}_policy_forbidden`;
    error.statusCode = 403;
    error.retryable = false;
    error.details = { capabilityKind, capabilityId };
    throw error;
  }
  return { allowed: true, policy };
}

export async function recordRuntimeV2AuditEvent(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source.owner || source);
  const action = normalizeText(source.action);
  if (!action) throw new Error('audit action is required');
  return recordRuntimeV2Event({
    owner,
    type: 'runtime_v2.audit',
    payload: redactAuditValue({
      auditVersion: 1,
      actor: {
        actorId: normalizeText(source.actorId) || 'system',
        serviceIdentity: normalizeText(source.serviceIdentity),
        ip: normalizeText(source.ip),
        deviceId: normalizeText(source.deviceId),
      },
      target:
        source.target && typeof source.target === 'object'
          ? source.target
          : {},
      action,
      beforeManifest: source.beforeManifest || null,
      afterManifest: source.afterManifest || null,
      operationId: normalizeText(source.operationId),
      sourceRevision: normalizeText(source.sourceRevision),
      packageRevision: normalizeText(source.packageRevision),
      reason: normalizeText(source.reason),
    }),
  });
}

export async function exportRuntimeV2Audit(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const from = source.from ? new Date(source.from) : new Date(0);
  const to = source.to ? new Date(source.to) : new Date();
  const limit = Math.max(1, Math.min(100000, Number(source.limit) || 10000));
  const events = await RuntimeV2Events.find(
    {
      'owner.tenantId': owner.tenantId,
      ...(owner.workspaceId !== '*'
        ? { 'owner.workspaceId': owner.workspaceId }
        : {}),
      type: 'runtime_v2.audit',
      createdAt: { $gte: from, $lte: to },
    },
    { sort: { createdAt: 1, _id: 1 }, limit },
  ).fetchAsync();
  const text = events
    .map((event) =>
      JSON.stringify({
        eventId: event._id,
        schemaVersion: event.schemaVersion,
        owner: event.owner,
        ...redactAuditValue(event.payload || {}),
        timestamp: event.createdAt,
      }),
    )
    .join('\n');
  const artifact = await createTextArtifact({
    text,
    mimeType: 'application/x-ndjson; charset=utf-8',
    fileName: `runtime-v2-audit-${owner.tenantId}.ndjson`,
    dedupeScope: owner.tenantId,
    owner: {
      ownerType: 'runtime-v2-audit-export',
      ownerId: `${owner.tenantId}:${owner.workspaceId}`,
      scope: owner.tenantId,
    },
  });
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: source.actorId,
    action: 'audit.exported',
    target: { kind: 'artifact', id: artifact._id },
    reason: `exported ${events.length} events`,
  });
  return {
    artifactId: artifact._id,
    immutableHash: artifact.hash,
    eventCount: events.length,
    from,
    to,
  };
}

function buildTerminalRetentionQuery(owner, cutoff) {
  return {
    'payload.tenantId': owner.tenantId,
    ...(owner.workspaceId !== '*'
      ? { 'payload.workspaceId': owner.workspaceId }
      : {}),
    state: { $in: ['completed', 'canceled', 'dead_lettered'] },
    updatedAt: { $lt: cutoff },
  };
}

export async function previewRuntimeV2Retention(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const cutoff = source.cutoff
    ? new Date(source.cutoff)
    : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const commandQuery = buildTerminalRetentionQuery(owner, cutoff);
  const commands = await RuntimeV2Commands.find(commandQuery).fetchAsync();
  const commandIds = commands.map((command) => command._id);
  const attempts = commandIds.length
    ? await RuntimeV2CommandAttempts.find({
        commandId: { $in: commandIds },
      }).fetchAsync()
    : [];
  const outbox = commandIds.length
    ? await RuntimeV2Outbox.find({
        commandId: { $in: commandIds },
        state: 'delivered',
      }).fetchAsync()
    : [];
  const backup = await createTextArtifact({
    text: JSON.stringify({ owner, cutoff, commands, attempts, outbox }),
    mimeType: 'application/json; charset=utf-8',
    fileName: `runtime-v2-retention-backup-${owner.tenantId}.json`,
    dedupeScope: owner.tenantId,
    owner: {
      ownerType: 'runtime-v2-maintenance-backup',
      ownerId: owner.tenantId,
      scope: owner.tenantId,
    },
  });
  const previewHash = hashValue({
    owner,
    cutoff: cutoff.toISOString(),
    commandIds,
    backupHash: backup.hash,
  });
  const approvalId = `maintenance-approval:${previewHash}`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  await RuntimeV2MaintenanceApprovals.upsertAsync(
    { _id: approvalId },
    {
      $set: {
        _id: approvalId,
        kind: 'terminal-retention',
        owner,
        cutoff,
        commandIds,
        backupArtifactId: backup._id,
        backupHash: backup.hash,
        state: 'previewed',
        requestedBy: normalizeText(source.actorId) || 'system',
        expiresAt,
        createdAt: new Date(),
      },
    },
  );
  return {
    approvalId,
    owner,
    cutoff,
    backupArtifactId: backup._id,
    counts: {
      commands: commands.length,
      attempts: attempts.length,
      outbox: outbox.length,
    },
    expiresAt,
  };
}

export async function executeRuntimeV2Retention(input) {
  const source = input && typeof input === 'object' ? input : {};
  const approvalId = normalizeText(source.approvalId);
  const approval =
    await RuntimeV2MaintenanceApprovals.findByIdAsync(approvalId);
  if (
    !approval ||
    approval.kind !== 'terminal-retention' ||
    approval.state !== 'previewed' ||
    new Date(approval.expiresAt).getTime() <= Date.now()
  ) {
    const error = new Error('Valid retention preview approval is required');
    error.code = 'runtime_v2_maintenance_approval_required';
    error.retryable = false;
    throw error;
  }
  if (
    normalizeText(source.tenantId) &&
    normalizeText(approval.owner && approval.owner.tenantId) !==
      normalizeText(source.tenantId)
  ) {
    const error = new Error('Retention approval belongs to another tenant');
    error.code = 'runtime_v2_maintenance_forbidden';
    error.statusCode = 403;
    throw error;
  }
  const commandIds = Array.isArray(approval.commandIds)
    ? approval.commandIds
    : [];
  const counts = { commands: 0, attempts: 0, outbox: 0 };
  await runModelTransaction(
    async () => {
      if (commandIds.length) {
        counts.attempts = await RuntimeV2CommandAttempts.removeAsync({
          commandId: { $in: commandIds },
        });
        counts.outbox = await RuntimeV2Outbox.removeAsync({
          commandId: { $in: commandIds },
          state: 'delivered',
        });
        counts.commands = await RuntimeV2Commands.removeAsync({
          _id: { $in: commandIds },
          state: { $in: ['completed', 'canceled', 'dead_lettered'] },
        });
      }
      await RuntimeV2MaintenanceApprovals.updateAsync(
        { _id: approvalId, state: 'previewed' },
        {
          $set: {
            state: 'executed',
            executedBy: normalizeText(source.actorId) || 'system',
            executedAt: new Date(),
            counts,
          },
        },
      );
    },
    { store: 'runtime' },
  );
  await recordRuntimeV2AuditEvent({
    owner: approval.owner,
    actorId: source.actorId,
    action: 'retention.executed',
    target: { kind: 'maintenance-approval', id: approvalId },
    afterManifest: {
      counts,
      backupArtifactId: approval.backupArtifactId,
      backupHash: approval.backupHash,
    },
  });
  return {
    approvalId,
    counts,
    backupArtifactId: approval.backupArtifactId,
  };
}

export async function runRuntimeV2RestoreDrill(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  if (owner.workbookId === '*') throw new Error('workbookId is required');
  const externalEffectQuery = {
    'owner.tenantId': owner.tenantId,
    'owner.workspaceId': owner.workspaceId,
    'owner.workbookId': owner.workbookId,
    state: 'completed',
  };
  const countExternalEffects = async () => {
    const operations =
      await RuntimeV2Operations.find(externalEffectQuery).fetchAsync();
    return operations.filter((operation) => {
      const kind = normalizeText(operation.kind);
      return (
        kind.startsWith('channel_') ||
        kind.startsWith('artifact_') ||
        kind.startsWith('ai_')
      );
    }).length;
  };
  const externalBefore = await countExternalEffects();
  const startedAt = new Date();
  const rebuild = await rebuildRuntimeV2WorkbookProjections(owner);
  const externalAfter = await countExternalEffects();
  const finishedAt = new Date();
  const report = {
    _id: `restore-drill:${crypto.randomUUID()}`,
    owner,
    status: externalBefore === externalAfter ? 'passed' : 'failed',
    rpoTargetMinutes: Math.max(
      0,
      Number(source.rpoTargetMinutes) || 15,
    ),
    rtoTargetMinutes: Math.max(
      1,
      Number(source.rtoTargetMinutes) || 60,
    ),
    rebuiltCount: rebuild.rebuiltCount,
    externalEffectsBefore: externalBefore,
    externalEffectsAfter: externalAfter,
    externalEffectsReplayed: externalAfter - externalBefore,
    startedAt,
    finishedAt,
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    actorId: normalizeText(source.actorId) || 'system',
  };
  await RuntimeV2RestoreDrills.insertAsync(report);
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: report.actorId,
    action: 'restore.drill_completed',
    target: { kind: 'workbook', id: owner.workbookId },
    afterManifest: report,
  });
  return report;
}

registerRuntimeV2ResetHook(() =>
  Promise.all([
    RuntimeV2EnterprisePolicies.removeAsync({}),
    RuntimeV2MaintenanceApprovals.removeAsync({}),
    RuntimeV2RestoreDrills.removeAsync({}),
  ]),
);

export const __testing = {
  redactAuditValue,
};
