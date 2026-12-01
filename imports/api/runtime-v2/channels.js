import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import {
  createTextArtifact,
  getArtifactById,
} from '../artifacts/index.js';
import {
  RuntimeV2Operations,
  enqueueRuntimeV2CommandDescriptor,
  registerRuntimeV2CommandHandler,
  registerRuntimeV2ResetHook,
} from './core.js';
import { assertRuntimeV2QueueExecutionAllowed } from './rollout.js';
import {
  assertRuntimeV2EnterpriseCapabilityAllowed,
  readRuntimeV2EnterprisePolicy,
  recordRuntimeV2AuditEvent,
} from './enterprise.js';

export const RUNTIME_V2_CHANNEL_COMMAND_KIND = 'execute_channel_action';
export const RuntimeV2ChannelEvents = defineModel('runtime_v2_channel_events', {
  store: 'runtime',
});

let runtimeV2ChannelExecutor = async ({ connectorId }) => {
  const error = new Error(
    `Runtime V2 channel executor is not configured for ${connectorId}`,
  );
  error.code = 'runtime_v2_channel_executor_unconfigured';
  error.retryable = false;
  throw error;
};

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

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((entry) => normalizeText(entry).toLowerCase())
    .filter(Boolean);
}

function isProduction() {
  return normalizeText(process.env.NODE_ENV).toLowerCase() === 'production';
}

function assertConnectorAllowlisted(connectorId) {
  const normalized = normalizeText(connectorId).toLowerCase();
  if (!normalized) throw new Error('connectorId is required');
  const allowlist = parseList(
    process.env.METACELLS_RUNTIME_V2_CONNECTOR_ALLOWLIST,
  );
  if ((isProduction() || allowlist.length) && !allowlist.includes(normalized)) {
    const error = new Error(
      `Runtime V2 connector is not allowlisted: ${normalized}`,
    );
    error.code = 'runtime_v2_connector_not_allowlisted';
    error.retryable = false;
    throw error;
  }
  return normalized;
}

const SECRET_KEY_PATTERN =
  /(?:api[_-]?key|token|secret|password|authorization|cookie)/i;

function assertNoCredentialMaterial(value, path = 'input') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertNoCredentialMaterial(entry, `${path}[${index}]`),
    );
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, nested] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      const error = new Error(
        `Credential material is forbidden in Runtime V2 channel payload: ${path}.${key}`,
      );
      error.code = 'runtime_v2_channel_credential_material_forbidden';
      error.retryable = false;
      throw error;
    }
    assertNoCredentialMaterial(nested, `${path}.${key}`);
  }
}

function normalizeOwner(source) {
  const workbookId = normalizeText(source.workbookId);
  if (!workbookId) throw new Error('workbookId is required');
  return {
    tenantId: normalizeText(source.tenantId) || 'local',
    workspaceId:
      normalizeText(source.workspaceId) || `workbook:${workbookId}`,
    workbookId,
    sheetId: normalizeText(source.sheetId) || '*',
    cellId: normalizeText(source.cellId).toUpperCase() || 'A1',
  };
}

export function setRuntimeV2ChannelExecutorForTest(executor) {
  runtimeV2ChannelExecutor =
    typeof executor === 'function'
      ? executor
      : async ({ connectorId }) => {
          const error = new Error(
            `Runtime V2 channel executor is not configured for ${connectorId}`,
          );
          error.code = 'runtime_v2_channel_executor_unconfigured';
          error.retryable = false;
          throw error;
        };
}

async function enqueueChannelAction(operation, actorId) {
  const inputRef = operation.inputRef || {};
  return enqueueRuntimeV2CommandDescriptor({
    kind: RUNTIME_V2_CHANNEL_COMMAND_KIND,
    queueFamily: 'runtime.channels',
    idempotencyKey: operation.idempotencyKey,
    maxAttempts: operation.maxAttempts || 5,
    timeoutMs: operation.timeoutMs || 120000,
    payload: {
      ...(operation.owner || {}),
      operationId: operation._id,
      connectorId: operation.connectorId,
      credentialRef: operation.credentialRef,
      action: operation.action,
      inputArtifactId: inputRef.artifactId,
      inputArtifactHash: inputRef.immutableHash,
      actorId: normalizeText(actorId) || 'system',
    },
  });
}

export async function requestRuntimeV2ChannelAction(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    workbookId: owner.workbookId,
    queueFamily: 'runtime.channels',
  });
  const connectorId = assertConnectorAllowlisted(source.connectorId);
  await assertRuntimeV2EnterpriseCapabilityAllowed({
    ...owner,
    capabilityKind: 'connector',
    capabilityId: connectorId,
  });
  const credentialRef = normalizeText(source.credentialRef);
  if (!credentialRef) {
    throw new Error('credentialRef is required');
  }
  const action = normalizeText(source.action);
  if (!action) throw new Error('action is required');
  const actionInput =
    source.input && typeof source.input === 'object' ? source.input : {};
  assertNoCredentialMaterial(actionInput);
  const inputArtifact = await createTextArtifact({
    text: JSON.stringify(actionInput),
    mimeType: 'application/json; charset=utf-8',
    fileName: 'channel-action-input.json',
    dedupeScope: owner.tenantId,
    owner: {
      ownerType: 'runtime-v2-channel-input',
      ownerId: `${owner.workbookId}:${connectorId}:${action}`,
      scope: owner.tenantId,
    },
  });
  const inputFingerprint = hashValue({
    owner,
    connectorId,
    credentialRef,
    action,
    inputArtifactHash: inputArtifact.hash,
  });
  const operationId = `channel-op:${inputFingerprint}`;
  const existing = await RuntimeV2Operations.findByIdAsync(operationId);
  if (
    existing &&
    ['pending_approval', 'rejected', 'queued', 'running', 'completed'].includes(
      existing.state,
    )
  ) {
    return {
      operation: existing,
      command: existing.commandId
        ? { _id: existing.commandId, state: existing.state }
        : null,
      state: existing.state,
      reviewId:
        existing.state === 'pending_approval' ? existing._id : '',
      reused: true,
    };
  }
  const now = new Date();
  const policy = await readRuntimeV2EnterprisePolicy(owner);
  const requiresApproval = Boolean(
    policy && policy.reviews && policy.reviews.channelActions,
  );
  await RuntimeV2Operations.upsertAsync(
    { _id: operationId },
    {
      $set: {
        _id: operationId,
        ownerType: 'workbook-cell',
        owner,
        kind: `channel_${connectorId}_${action}`,
        state: existing && existing.state ? existing.state : 'accepted',
        inputFingerprint,
        idempotencyKey: operationId,
        connectorId,
        credentialRef,
        action,
        maxAttempts: source.maxAttempts || 5,
        timeoutMs: source.timeoutMs || 120000,
        approvalRequired: requiresApproval,
        inputRef: {
          kind: 'artifact',
          artifactId: inputArtifact._id,
          immutableHash: inputArtifact.hash,
        },
        updatedAt: now,
      },
    },
  );
  if (requiresApproval) {
    await RuntimeV2Operations.updateAsync(
      { _id: operationId },
      {
        $set: {
          state: 'pending_approval',
          approvalRequestedBy: normalizeText(source.actorId) || 'system',
          approvalRequestedAt: now,
        },
      },
    );
    await recordRuntimeV2AuditEvent({
      owner,
      actorId: normalizeText(source.actorId) || 'system',
      action: 'channel.action_approval_requested',
      target: { kind: 'runtime-operation', id: operationId },
      operationId,
      afterManifest: {
        connectorId,
        action,
        credentialRef,
        inputArtifactId: inputArtifact._id,
      },
    });
    return {
      operation: await RuntimeV2Operations.findByIdAsync(operationId),
      command: null,
      state: 'pending_approval',
      reviewId: operationId,
      reused: false,
    };
  }
  const operation = await RuntimeV2Operations.findByIdAsync(operationId);
  const command = await enqueueChannelAction(
    operation,
    normalizeText(source.actorId) || 'system',
  );
  await RuntimeV2Operations.updateAsync(
    { _id: operationId },
    { $set: { commandId: command._id, state: 'queued' } },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: normalizeText(source.actorId) || 'system',
    action: 'channel.action_requested',
    target: { kind: 'runtime-operation', id: operationId },
    operationId,
    afterManifest: {
      connectorId,
      action,
      credentialRef,
      inputArtifactId: inputArtifact._id,
    },
  });
  return {
    operation: await RuntimeV2Operations.findByIdAsync(operationId),
    command,
    reused: false,
  };
}

export async function reviewRuntimeV2ChannelAction(input) {
  const source = input && typeof input === 'object' ? input : {};
  const operationId = normalizeText(source.operationId);
  const decision = normalizeText(source.decision).toLowerCase();
  if (!['approve', 'reject'].includes(decision)) {
    throw new Error('decision must be approve or reject');
  }
  const operation = await RuntimeV2Operations.findByIdAsync(operationId);
  if (!operation) return null;
  if (
    normalizeText(source.tenantId) &&
    normalizeText(operation.owner && operation.owner.tenantId) !==
      normalizeText(source.tenantId)
  ) {
    const error = new Error('Channel action review belongs to another tenant');
    error.code = 'runtime_v2_channel_review_forbidden';
    error.statusCode = 403;
    throw error;
  }
  if (operation.state !== 'pending_approval') {
    return { operation, command: null, reused: true };
  }
  const actorId = normalizeText(source.actorId) || 'system';
  if (decision === 'reject') {
    await RuntimeV2Operations.updateAsync(
      { _id: operationId, state: 'pending_approval' },
      {
        $set: {
          state: 'rejected',
          approvalDecision: 'reject',
          approvalDecidedBy: actorId,
          approvalDecidedAt: new Date(),
        },
      },
    );
    await recordRuntimeV2AuditEvent({
      owner: operation.owner,
      actorId,
      action: 'channel.action_rejected',
      target: { kind: 'runtime-operation', id: operationId },
      operationId,
    });
    return {
      operation: await RuntimeV2Operations.findByIdAsync(operationId),
      command: null,
      reused: false,
    };
  }
  const command = await enqueueChannelAction(operation, actorId);
  await RuntimeV2Operations.updateAsync(
    { _id: operationId, state: 'pending_approval' },
    {
      $set: {
        state: 'queued',
        commandId: command._id,
        approvalDecision: 'approve',
        approvalDecidedBy: actorId,
        approvalDecidedAt: new Date(),
      },
    },
  );
  await recordRuntimeV2AuditEvent({
    owner: operation.owner,
    actorId,
    action: 'channel.action_approved',
    target: { kind: 'runtime-operation', id: operationId },
    operationId,
    commandId: command._id,
  });
  return {
    operation: await RuntimeV2Operations.findByIdAsync(operationId),
    command,
    reused: false,
  };
}

async function executeChannelActionCommand(command) {
  const payload = command.payload || {};
  const operation = await RuntimeV2Operations.findByIdAsync(payload.operationId);
  if (!operation) {
    const error = new Error('Runtime V2 channel operation not found');
    error.code = 'runtime_v2_channel_operation_not_found';
    error.retryable = false;
    throw error;
  }
  if (
    normalizeText(payload.tenantId) !==
      normalizeText(operation.owner && operation.owner.tenantId) ||
    normalizeText(payload.workspaceId) !==
      normalizeText(operation.owner && operation.owner.workspaceId) ||
    normalizeText(payload.workbookId) !==
      normalizeText(operation.owner && operation.owner.workbookId)
  ) {
    const error = new Error('Runtime V2 channel command owner mismatch');
    error.code = 'runtime_v2_channel_owner_mismatch';
    error.retryable = false;
    throw error;
  }
  if (operation.state === 'completed' && operation.resultRef) {
    return {
      operationId: operation._id,
      resultRef: operation.resultRef,
      reused: true,
    };
  }
  const inputArtifact = await getArtifactById(payload.inputArtifactId);
  if (!inputArtifact || inputArtifact.hash !== payload.inputArtifactHash) {
    const error = new Error('Runtime V2 channel input ref is invalid');
    error.code = 'runtime_v2_channel_input_invalid';
    error.retryable = false;
    throw error;
  }
  await RuntimeV2Operations.updateAsync(
    { _id: operation._id },
    { $set: { state: 'running', startedAt: new Date() } },
  );
  const result = await runtimeV2ChannelExecutor({
    connectorId: payload.connectorId,
    credentialRef: payload.credentialRef,
    action: payload.action,
    inputArtifactId: payload.inputArtifactId,
    operationId: operation._id,
    idempotencyKey: operation.idempotencyKey,
    owner: operation.owner,
  });
  const normalizedResult =
    result && Object.prototype.hasOwnProperty.call(result, 'result')
      ? result.result
      : result || {};
  assertNoCredentialMaterial(normalizedResult, 'result');
  const resultArtifact = await createTextArtifact({
    text: JSON.stringify(normalizedResult),
    mimeType: 'application/json; charset=utf-8',
    fileName: 'channel-action-result.json',
    dedupeScope: payload.tenantId,
    owner: {
      ownerType: 'runtime-v2-operation',
      ownerId: operation._id,
      scope: payload.tenantId,
    },
  });
  const resultRef = {
    kind: 'artifact',
    artifactId: resultArtifact._id,
    immutableHash: resultArtifact.hash,
    mimeType: resultArtifact.mimeType,
  };
  const completedAt = new Date();
  await RuntimeV2Operations.updateAsync(
    { _id: operation._id },
    {
      $set: {
        state: 'completed',
        resultRef,
        providerRef: {
          connectorId: payload.connectorId,
          providerRequestId: normalizeText(
            result && result.providerRequestId,
          ),
        },
        completedAt,
      },
    },
  );
  await recordRuntimeV2AuditEvent({
    owner: operation.owner,
    actorId: normalizeText(payload.actorId) || 'system',
    serviceIdentity: 'effect-worker',
    action: 'channel.action_completed',
    target: { kind: 'runtime-operation', id: operation._id },
    operationId: operation._id,
    afterManifest: {
      connectorId: payload.connectorId,
      action: payload.action,
      resultArtifactId: resultArtifact._id,
    },
  });
  return {
    operationId: operation._id,
    resultRef,
    reused: false,
  };
}

export async function readRuntimeV2ChannelOperation(input) {
  const source = input && typeof input === 'object' ? input : {};
  const operation = await RuntimeV2Operations.findByIdAsync(
    source.operationId,
  );
  if (
    !operation ||
    normalizeText(operation.owner && operation.owner.workbookId) !==
      normalizeText(source.workbookId) ||
    (
      normalizeText(source.tenantId) &&
      normalizeText(operation.owner && operation.owner.tenantId) !==
        normalizeText(source.tenantId)
    ) ||
    (
      normalizeText(source.workspaceId) &&
      normalizeText(operation.owner && operation.owner.workspaceId) !==
        normalizeText(source.workspaceId)
    ) ||
    !normalizeText(operation.kind).startsWith('channel_')
  ) {
    return null;
  }
  return operation;
}

export async function ingestRuntimeV2ChannelEvent(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  const connectorId = assertConnectorAllowlisted(source.connectorId);
  await assertRuntimeV2EnterpriseCapabilityAllowed({
    ...owner,
    capabilityKind: 'connector',
    capabilityId: connectorId,
  });
  const channelId = normalizeText(source.channelId);
  const providerEventId = normalizeText(source.providerEventId);
  const cursor = normalizeText(source.cursor) || providerEventId;
  if (!channelId || !providerEventId) {
    throw new Error('channelId and providerEventId are required');
  }
  const normalizedPayload =
    source.payload && typeof source.payload === 'object' ? source.payload : {};
  assertNoCredentialMaterial(normalizedPayload, 'event');
  const eventArtifact = await createTextArtifact({
    text: JSON.stringify(normalizedPayload),
    mimeType: 'application/json; charset=utf-8',
    fileName: 'channel-event.json',
    dedupeScope: owner.tenantId,
    owner: {
      ownerType: 'runtime-v2-channel-event',
      ownerId: `${connectorId}:${channelId}:${providerEventId}`,
      scope: owner.tenantId,
    },
  });
  const eventId = `channel-event:${hashValue({
    tenantId: owner.tenantId,
    connectorId,
    channelId,
    providerEventId,
  })}`;
  const existing = await RuntimeV2ChannelEvents.findByIdAsync(eventId);
  if (existing) return { event: existing, reused: true };
  const event = {
    _id: eventId,
    owner,
    connectorId,
    channelId,
    providerEventId,
    cursor,
    payloadRef: {
      kind: 'artifact',
      artifactId: eventArtifact._id,
      immutableHash: eventArtifact.hash,
    },
    receivedAt: new Date(),
  };
  await RuntimeV2ChannelEvents.insertAsync(event);
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: normalizeText(source.actorId) || 'connector-webhook',
    serviceIdentity: 'effect-worker',
    action: 'channel.event_ingested',
    target: { kind: 'channel-event', id: eventId },
    afterManifest: {
      connectorId,
      channelId,
      providerEventId,
      cursor,
      payloadArtifactId: eventArtifact._id,
    },
  });
  return {
    event: await RuntimeV2ChannelEvents.findByIdAsync(eventId),
    reused: false,
  };
}

registerRuntimeV2CommandHandler(RUNTIME_V2_CHANNEL_COMMAND_KIND, {
  validate(command) {
    const payload = command && command.payload ? command.payload : {};
    if (
      !normalizeText(payload.operationId) ||
      !normalizeText(payload.connectorId) ||
      !normalizeText(payload.credentialRef) ||
      !normalizeText(payload.inputArtifactId)
    ) {
      return {
        code: 'runtime_v2_invalid_channel_command',
        message:
          'Channel command requires operationId, connectorId, credentialRef, and inputArtifactId.',
        details: {
          required: [
            'operationId',
            'connectorId',
            'credentialRef',
            'inputArtifactId',
          ],
        },
      };
    }
    return null;
  },
  execute: executeChannelActionCommand,
  summarize(result) {
    return {
      operationId: result.operationId,
      resultRef: result.resultRef,
      reused: result.reused === true,
    };
  },
});

registerRuntimeV2ResetHook(async () => {
  await RuntimeV2ChannelEvents.removeAsync({});
  setRuntimeV2ChannelExecutorForTest(null);
});

export const __testing = {
  assertNoCredentialMaterial,
  assertConnectorAllowlisted,
};
