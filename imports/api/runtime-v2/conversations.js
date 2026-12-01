import crypto from 'node:crypto';

import { defineModel, runModelTransaction } from '../../../lib/orm.js';
import {
  RuntimeV2Operations,
  enqueueRuntimeV2CommandDescriptor,
  enqueueRuntimeV2ComputeCommand,
  enqueueRuntimeV2ProjectionRebuildCommand,
  registerRuntimeV2CommandHandler,
  registerRuntimeV2ResetHook,
} from './core.js';
import { assertRuntimeV2QueueExecutionAllowed } from './rollout.js';
import { recordRuntimeV2AuditEvent } from './enterprise.js';

export const RUNTIME_V2_CONVERSATION_COMMAND_KIND =
  'apply_conversation_response';
export const RuntimeV2Conversations = defineModel('runtime_v2_conversations', {
  store: 'runtime',
});
export const RuntimeV2ConversationResponses = defineModel(
  'runtime_v2_conversation_responses',
  { store: 'runtime' },
);
export const RuntimeV2ActionRequests = defineModel(
  'runtime_v2_action_requests',
  { store: 'runtime' },
);

const ALLOWED_DEFERRED_KINDS = new Set([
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

function normalizeDeferredCommand(value, owner) {
  const source = value && typeof value === 'object' ? value : {};
  const kind = normalizeText(source.kind);
  if (!ALLOWED_DEFERRED_KINDS.has(kind)) {
    const error = new Error(
      `Unsupported deferred Runtime V2 command kind: ${kind || 'missing'}`,
    );
    error.code = 'runtime_v2_deferred_command_unsupported';
    error.retryable = false;
    throw error;
  }
  const payload =
    source.payload && typeof source.payload === 'object'
      ? source.payload
      : {};
  if (
    payload.workbookId &&
    normalizeText(payload.workbookId) !== owner.workbookId
  ) {
    const error = new Error('Deferred command cannot target another workbook');
    error.code = 'runtime_v2_deferred_command_scope_mismatch';
    error.retryable = false;
    throw error;
  }
  return {
    kind,
    payload: {
      ...payload,
      ...owner,
    },
  };
}

function buildActionRequestProjection(conversation) {
  return {
    _id: `action-request:${conversation._id}`,
    ownerType: 'runtime-v2-conversation',
    owner: conversation.owner,
    conversationId: conversation._id,
    operationId: conversation.operationId,
    state: conversation.state,
    prompt: conversation.prompt,
    mediaRefs: conversation.mediaRefs || [],
    responseId: conversation.responseId || '',
    decision: conversation.decision || '',
    deferredCommandId: conversation.deferredCommandId || '',
    projectionVersion: Number(conversation.version) || 1,
    updatedAt: conversation.updatedAt || new Date(),
  };
}

async function projectActionRequest(conversation) {
  const projection = buildActionRequestProjection(conversation);
  await RuntimeV2ActionRequests.upsertAsync(
    { _id: projection._id },
    { $set: projection },
  );
  return RuntimeV2ActionRequests.findByIdAsync(projection._id);
}

export async function createRuntimeV2ApprovalRequest(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = normalizeOwner(source);
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    workbookId: owner.workbookId,
    queueFamily: 'runtime.conversations',
  });
  const prompt = normalizeText(source.prompt);
  if (!prompt) throw new Error('prompt is required');
  const deferredCommand = normalizeDeferredCommand(
    source.deferredCommand,
    owner,
  );
  const idempotencyKey =
    normalizeText(source.idempotencyKey) ||
    hashValue({ owner, prompt, deferredCommand });
  const conversationId = `conversation:${hashValue({
    owner,
    idempotencyKey,
  })}`;
  const operationId = `conversation-op:${hashValue({ conversationId })}`;
  const existing = await RuntimeV2Conversations.findByIdAsync(conversationId);
  if (existing) {
    return {
      conversation: existing,
      actionRequest: await RuntimeV2ActionRequests.findByIdAsync(
        `action-request:${conversationId}`,
      ),
      reused: true,
    };
  }
  const now = new Date();
  const conversation = {
    _id: conversationId,
    owner,
    operationId,
    state: 'waiting_user',
    prompt,
    mediaRefs: Array.isArray(source.mediaRefs) ? source.mediaRefs : [],
    deferredCommand,
    idempotencyKey,
    version: 1,
    createdBy: normalizeText(source.actorId) || 'system',
    createdAt: now,
    updatedAt: now,
  };
  await runModelTransaction(
    async () => {
      await RuntimeV2Conversations.insertAsync(conversation);
      await RuntimeV2Operations.upsertAsync(
        { _id: operationId },
        {
          $set: {
            _id: operationId,
            ownerType: 'workbook-cell',
            owner,
            kind: 'confirm',
            state: 'waiting_user',
            inputFingerprint: hashValue({
              prompt,
              mediaRefs: conversation.mediaRefs,
              deferredCommand,
            }),
            idempotencyKey: operationId,
            inputRef: {
              kind: 'conversation',
              conversationId,
            },
            updatedAt: now,
          },
        },
      );
      await projectActionRequest(conversation);
    },
    { store: 'runtime' },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: conversation.createdBy,
    action: 'conversation.approval_requested',
    target: { kind: 'conversation', id: conversationId },
    operationId,
    afterManifest: {
      state: conversation.state,
      deferredCommandKind: deferredCommand && deferredCommand.kind,
    },
  });
  return {
    conversation: await RuntimeV2Conversations.findByIdAsync(conversationId),
    actionRequest: await RuntimeV2ActionRequests.findByIdAsync(
      `action-request:${conversationId}`,
    ),
    reused: false,
  };
}

export async function respondRuntimeV2Conversation(input) {
  const source = input && typeof input === 'object' ? input : {};
  const conversationId = normalizeText(source.conversationId);
  const workbookId = normalizeText(source.workbookId);
  const decision = normalizeText(source.decision).toLowerCase();
  if (!conversationId || !workbookId) {
    throw new Error('workbookId and conversationId are required');
  }
  if (!['approve', 'reject'].includes(decision)) {
    throw new Error('decision must be approve or reject');
  }
  const conversation =
    await RuntimeV2Conversations.findByIdAsync(conversationId);
  if (
    !conversation ||
    normalizeText(conversation.owner && conversation.owner.workbookId) !==
      workbookId ||
    (
      normalizeText(source.tenantId) &&
      normalizeText(conversation.owner && conversation.owner.tenantId) !==
        normalizeText(source.tenantId)
    ) ||
    (
      normalizeText(source.workspaceId) &&
      normalizeText(conversation.owner && conversation.owner.workspaceId) !==
        normalizeText(source.workspaceId)
    )
  ) {
    return null;
  }
  if (['approved', 'rejected'].includes(conversation.state)) {
    return {
      conversation,
      command: conversation.responseCommandId
        ? { _id: conversation.responseCommandId, state: 'completed' }
        : null,
      reused: true,
      terminal: true,
    };
  }
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: conversation.owner && conversation.owner.tenantId,
    workspaceId: conversation.owner && conversation.owner.workspaceId,
    workbookId,
    queueFamily: 'runtime.conversations',
  });
  const actorId = normalizeText(source.actorId) || 'system';
  const responseId =
    normalizeText(source.responseId) ||
    `response:${hashValue({ conversationId, decision, actorId })}`;
  const existingResponse =
    await RuntimeV2ConversationResponses.findByIdAsync(responseId);
  if (existingResponse) {
    const existingCommand = existingResponse.commandId
      ? { _id: existingResponse.commandId }
      : null;
    return {
      conversation:
        (await RuntimeV2Conversations.findByIdAsync(conversationId)) ||
        conversation,
      response: existingResponse,
      command: existingCommand,
      reused: true,
    };
  }
  const now = new Date();
  await RuntimeV2ConversationResponses.insertAsync({
    _id: responseId,
    conversationId,
    operationId: conversation.operationId,
    owner: conversation.owner,
    decision,
    message: normalizeText(source.message),
    actorId,
    state: 'accepted',
    createdAt: now,
    updatedAt: now,
  });
  const command = await enqueueRuntimeV2CommandDescriptor({
    kind: RUNTIME_V2_CONVERSATION_COMMAND_KIND,
    queueFamily: 'runtime.conversations',
    idempotencyKey: `conversation-response:${responseId}`,
    maxAttempts: 5,
    timeoutMs: 120000,
    payload: {
      ...conversation.owner,
      conversationId,
      responseId,
      actorId,
    },
  });
  await RuntimeV2ConversationResponses.updateAsync(
    { _id: responseId },
    { $set: { commandId: command._id, state: 'queued' } },
  );
  await RuntimeV2Conversations.updateAsync(
    { _id: conversationId },
    {
      $set: {
        responseId,
        responseCommandId: command._id,
        decision,
        state: 'response_received',
        version: Number(conversation.version) + 1,
      },
    },
  );
  const updated =
    await RuntimeV2Conversations.findByIdAsync(conversationId);
  await projectActionRequest(updated);
  return {
    conversation: updated,
    response:
      await RuntimeV2ConversationResponses.findByIdAsync(responseId),
    command,
    reused: false,
  };
}

async function enqueueDeferredCommand(conversation, response) {
  const descriptor = conversation.deferredCommand || {};
  const payload = {
    ...(descriptor.payload || {}),
    ...conversation.owner,
    actorId: response.actorId,
  };
  if (descriptor.kind === 'compute_cells') {
    return enqueueRuntimeV2ComputeCommand({
      ...payload,
      idempotencyKey: `conversation:${conversation._id}:approved-target`,
    });
  }
  if (descriptor.kind === 'rebuild_workbook_projection') {
    return enqueueRuntimeV2ProjectionRebuildCommand(payload);
  }
  return enqueueRuntimeV2CommandDescriptor({
    kind: descriptor.kind,
    queueFamily: descriptor.queueFamily,
    idempotencyKey: `conversation:${conversation._id}:approved-target`,
    payload,
  });
}

async function executeConversationResponseCommand(command) {
  const payload = command.payload || {};
  const conversation =
    await RuntimeV2Conversations.findByIdAsync(payload.conversationId);
  const response =
    await RuntimeV2ConversationResponses.findByIdAsync(payload.responseId);
  if (!conversation || !response) {
    const error = new Error('Runtime V2 conversation or response not found');
    error.code = 'runtime_v2_conversation_response_not_found';
    error.retryable = false;
    throw error;
  }
  if (
    conversation.appliedResponseId &&
    conversation.appliedResponseId !== response._id
  ) {
    return {
      conversationId: conversation._id,
      decision: conversation.decision,
      deferredCommandId: conversation.deferredCommandId || '',
      reused: true,
    };
  }
  if (['approved', 'rejected'].includes(conversation.state)) {
    return {
      conversationId: conversation._id,
      decision: conversation.decision,
      deferredCommandId: conversation.deferredCommandId || '',
      reused: true,
    };
  }
  let deferredCommand = null;
  if (response.decision === 'approve') {
    deferredCommand = await enqueueDeferredCommand(conversation, response);
  }
  const completedAt = new Date();
  const state = response.decision === 'approve' ? 'approved' : 'rejected';
  await runModelTransaction(
    async () => {
      await RuntimeV2Conversations.updateAsync(
        { _id: conversation._id },
        {
          $set: {
            state,
            decision: response.decision,
            appliedResponseId: response._id,
            deferredCommandId: deferredCommand ? deferredCommand._id : '',
            version: Number(conversation.version) + 1,
            completedAt,
          },
        },
      );
      await RuntimeV2ConversationResponses.updateAsync(
        { _id: response._id },
        {
          $set: {
            state: 'applied',
            deferredCommandId: deferredCommand ? deferredCommand._id : '',
            appliedAt: completedAt,
          },
        },
      );
      await RuntimeV2Operations.updateAsync(
        { _id: conversation.operationId },
        {
          $set: {
            state: response.decision === 'approve' ? 'completed' : 'canceled',
            resultRef:
              response.decision === 'approve'
                ? {
                    kind: 'deferred-command',
                    commandId: deferredCommand && deferredCommand._id,
                  }
                : null,
            controlRef:
              response.decision === 'reject'
                ? {
                    kind: 'user-rejected',
                    responseId: response._id,
                  }
                : null,
            completedAt,
          },
        },
      );
    },
    { store: 'runtime' },
  );
  const updated =
    await RuntimeV2Conversations.findByIdAsync(conversation._id);
  await projectActionRequest(updated);
  await recordRuntimeV2AuditEvent({
    owner: conversation.owner,
    actorId: response.actorId,
    action:
      response.decision === 'approve'
        ? 'conversation.approved'
        : 'conversation.rejected',
    target: { kind: 'conversation', id: conversation._id },
    operationId: conversation.operationId,
    beforeManifest: { state: conversation.state },
    afterManifest: {
      state,
      responseId: response._id,
      deferredCommandId: deferredCommand ? deferredCommand._id : '',
    },
  });
  return {
    conversationId: conversation._id,
    decision: response.decision,
    deferredCommandId: deferredCommand ? deferredCommand._id : '',
    reused: false,
  };
}

export async function readRuntimeV2Conversation(input) {
  const source = input && typeof input === 'object' ? input : {};
  const conversation =
    await RuntimeV2Conversations.findByIdAsync(source.conversationId);
  if (
    !conversation ||
    normalizeText(conversation.owner && conversation.owner.workbookId) !==
      normalizeText(source.workbookId) ||
    (
      normalizeText(source.tenantId) &&
      normalizeText(conversation.owner && conversation.owner.tenantId) !==
        normalizeText(source.tenantId)
    ) ||
    (
      normalizeText(source.workspaceId) &&
      normalizeText(conversation.owner && conversation.owner.workspaceId) !==
        normalizeText(source.workspaceId)
    )
  ) {
    return null;
  }
  return conversation;
}

export async function listRuntimeV2ActionRequests(input) {
  const source = input && typeof input === 'object' ? input : {};
  const workbookId = normalizeText(source.workbookId);
  if (!workbookId) throw new Error('workbookId is required');
  const states = Array.isArray(source.states)
    ? source.states.map((state) => normalizeText(state)).filter(Boolean)
    : [];
  return RuntimeV2ActionRequests.find(
    {
      'owner.tenantId': normalizeText(source.tenantId) || 'local',
      'owner.workspaceId':
        normalizeText(source.workspaceId) || `workbook:${workbookId}`,
      'owner.workbookId': workbookId,
      ...(states.length ? { state: { $in: states } } : {}),
    },
    { sort: { updatedAt: -1 }, limit: 200 },
  ).fetchAsync();
}

registerRuntimeV2CommandHandler(RUNTIME_V2_CONVERSATION_COMMAND_KIND, {
  validate(command) {
    const payload = command && command.payload ? command.payload : {};
    if (!normalizeText(payload.conversationId) || !normalizeText(payload.responseId)) {
      return {
        code: 'runtime_v2_invalid_conversation_command',
        message:
          'Conversation response command requires conversationId and responseId.',
        details: { required: ['conversationId', 'responseId'] },
      };
    }
    return null;
  },
  execute: executeConversationResponseCommand,
  summarize(result) {
    return {
      conversationId: result.conversationId,
      decision: result.decision,
      deferredCommandId: result.deferredCommandId,
      reused: result.reused === true,
    };
  },
});

registerRuntimeV2ResetHook(() =>
  Promise.all([
    RuntimeV2Conversations.removeAsync({}),
    RuntimeV2ConversationResponses.removeAsync({}),
    RuntimeV2ActionRequests.removeAsync({}),
  ]),
);
