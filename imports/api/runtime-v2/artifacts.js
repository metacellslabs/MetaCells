import crypto from 'node:crypto';

import { defineModel } from '../../../lib/orm.js';
import {
  buildArtifactPath,
  createBinaryArtifact,
  createTextArtifact,
  getArtifactById,
  getArtifactBinary,
  getArtifactText,
  parseAttachmentSourceValue,
} from '../artifacts/index.js';
import {
  RuntimeV2Operations,
  enqueueRuntimeV2CommandDescriptor,
  registerRuntimeV2CommandHandler,
  registerRuntimeV2ResetHook,
} from './core.js';
import { assertRuntimeV2QueueExecutionAllowed } from './rollout.js';
import { recordRuntimeV2AuditEvent } from './enterprise.js';

export const RUNTIME_V2_ARTIFACT_COMMAND_KIND = 'materialize_artifact';
export const RuntimeV2ArtifactCache = defineModel('runtime_v2_artifact_cache', {
  store: 'runtime',
});

const ARTIFACT_KINDS = Object.freeze({
  text: {
    mimeType: 'text/plain; charset=utf-8',
    fileName: 'output.txt',
  },
  json: {
    mimeType: 'application/json; charset=utf-8',
    fileName: 'output.json',
  },
  website: {
    mimeType: 'text/html; charset=utf-8',
    fileName: 'index.html',
  },
  image: {
    mimeType: 'image/png',
    fileName: 'image.png',
    binary: true,
  },
  pdf: {
    mimeType: 'application/pdf',
    fileName: 'document.pdf',
    binary: true,
  },
  docx: {
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    fileName: 'document.docx',
    binary: true,
  },
  xls: {
    mimeType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName: 'workbook.xlsx',
    binary: true,
  },
});

async function executeDefaultRuntimeV2Artifact({
  artifactKind,
  content,
  fileName,
  operationId,
  actorId,
}) {
  if (ARTIFACT_KINDS[artifactKind] && !ARTIFACT_KINDS[artifactKind].binary) {
    return { text: content };
  }
  if (artifactKind === 'image') {
    const { enqueueAIImageRequest } = await import('../ai/index.js');
    const attachmentSource = await enqueueAIImageRequest(
      content,
      operationId,
      fileName || ARTIFACT_KINDS.image.fileName,
      {
        settingsUserId: normalizeText(actorId),
        runtimeAuthority: 'v2',
      },
      null,
      { timeoutMs: 180_000 },
    );
    const attachment = parseAttachmentSourceValue(attachmentSource);
    const binaryArtifactId = normalizeText(
      attachment && attachment.binaryArtifactId,
    );
    const binary = binaryArtifactId
      ? await getArtifactBinary(binaryArtifactId)
      : null;
    if (!binary || !binary.buffer) {
      const error = new Error(
        'Runtime V2 image provider returned no binary artifact',
      );
      error.code = 'runtime_v2_artifact_binary_missing';
      error.retryable = false;
      throw error;
    }
    return {
      binaryBase64: Buffer.from(binary.buffer).toString('base64'),
      mimeType: normalizeText(binary.mimeType) || ARTIFACT_KINDS.image.mimeType,
      fileName: normalizeText(binary.fileName) || ARTIFACT_KINDS.image.fileName,
    };
  }
  const error = new Error(
    `Runtime V2 ${artifactKind} artifact provider is not configured`,
  );
  error.code = 'runtime_v2_artifact_provider_unconfigured';
  error.retryable = false;
  throw error;
}

let runtimeV2ArtifactExecutor = executeDefaultRuntimeV2Artifact;

export function setRuntimeV2ArtifactExecutorForTest(executor) {
  runtimeV2ArtifactExecutor =
    typeof executor === 'function'
      ? executor
      : executeDefaultRuntimeV2Artifact;
}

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

function normalizeArtifactKind(value) {
  const kind = normalizeText(value).toLowerCase();
  if (!ARTIFACT_KINDS[kind]) {
    const error = new Error(
      `Unsupported Runtime V2 artifact kind: ${kind || 'missing'}`,
    );
    error.code = 'runtime_v2_artifact_kind_unsupported';
    error.retryable = false;
    throw error;
  }
  return kind;
}

function buildArtifactOwner(source) {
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

function buildArtifactRef(artifact, artifactKind) {
  return {
    kind: 'artifact',
    artifactId: artifact._id,
    artifactKind,
    immutableHash: artifact.hash,
    mimeType: artifact.mimeType,
    fileName: artifact.fileName,
    size: Number(artifact.size) || 0,
    downloadPath: buildArtifactPath(artifact._id),
  };
}

export async function requestRuntimeV2Artifact(input) {
  const source = input && typeof input === 'object' ? input : {};
  const owner = buildArtifactOwner(source);
  await assertRuntimeV2QueueExecutionAllowed({
    tenantId: owner.tenantId,
    workspaceId: owner.workspaceId,
    workbookId: owner.workbookId,
    queueFamily: 'runtime.artifacts',
  });
  const artifactKind = normalizeArtifactKind(source.artifactKind || source.kind);
  const descriptor = ARTIFACT_KINDS[artifactKind];
  const content =
    artifactKind === 'json' && typeof source.content !== 'string'
      ? JSON.stringify(source.content == null ? null : source.content, null, 2)
      : String(source.content == null ? '' : source.content);
  const inputArtifact = await createTextArtifact({
    text: content,
    mimeType: 'text/plain; charset=utf-8',
    fileName: 'runtime-v2-artifact-input.txt',
    dedupeScope: owner.tenantId,
    owner: {
      ownerType: 'runtime-v2-artifact-input',
      ownerId: `${owner.workbookId}:${owner.sheetId}:${owner.cellId}`,
      scope: owner.tenantId,
    },
  });
  const inputFingerprint = hashValue({
    owner,
    artifactKind,
    inputArtifactHash: inputArtifact.hash,
    mimeType: normalizeText(source.mimeType) || descriptor.mimeType,
    fileName: normalizeText(source.fileName) || descriptor.fileName,
  });
  const operationId = `artifact-op:${inputFingerprint}`;
  const existing = await RuntimeV2Operations.findByIdAsync(operationId);
  if (existing && existing.state === 'completed' && existing.resultRef) {
    return {
      operation: existing,
      command: existing.commandId
        ? { _id: existing.commandId, state: 'completed', reused: true }
        : null,
      reused: true,
    };
  }
  const now = new Date();
  await RuntimeV2Operations.upsertAsync(
    { _id: operationId },
    {
      $set: {
        _id: operationId,
        ownerType: 'workbook-cell',
        owner,
        kind: `artifact_${artifactKind}`,
        state: existing && existing.state ? existing.state : 'accepted',
        inputFingerprint,
        idempotencyKey: operationId,
        inputRef: {
          kind: 'artifact',
          artifactId: inputArtifact._id,
          immutableHash: inputArtifact.hash,
        },
        requestedArtifactKind: artifactKind,
        requestedMimeType:
          normalizeText(source.mimeType) || descriptor.mimeType,
        requestedFileName:
          normalizeText(source.fileName) || descriptor.fileName,
        updatedAt: now,
      },
    },
  );
  const command = await enqueueRuntimeV2CommandDescriptor({
    kind: RUNTIME_V2_ARTIFACT_COMMAND_KIND,
    queueFamily: 'runtime.artifacts',
    idempotencyKey: operationId,
    maxAttempts: source.maxAttempts || 3,
    timeoutMs: source.timeoutMs || 120000,
    payload: {
      ...owner,
      operationId,
      artifactKind,
      inputArtifactId: inputArtifact._id,
      inputArtifactHash: inputArtifact.hash,
      mimeType: normalizeText(source.mimeType) || descriptor.mimeType,
      fileName: normalizeText(source.fileName) || descriptor.fileName,
      actorId: normalizeText(source.actorId) || 'system',
    },
  });
  await RuntimeV2Operations.updateAsync(
    { _id: operationId },
    {
      $set: {
        commandId: command._id,
        state: command.state === 'completed' ? 'completed' : 'queued',
      },
    },
  );
  await recordRuntimeV2AuditEvent({
    owner,
    actorId: normalizeText(source.actorId) || 'system',
    action: 'artifact.materialization_requested',
    target: { kind: 'runtime-operation', id: operationId },
    operationId,
    afterManifest: {
      artifactKind,
      inputArtifactId: inputArtifact._id,
    },
  });
  return {
    operation: await RuntimeV2Operations.findByIdAsync(operationId),
    command,
    reused: false,
  };
}

export async function readRuntimeV2ArtifactOperation(input) {
  const source = input && typeof input === 'object' ? input : {};
  const operationId = normalizeText(source.operationId);
  const workbookId = normalizeText(source.workbookId);
  if (!operationId || !workbookId) {
    throw new Error('workbookId and operationId are required');
  }
  const operation = await RuntimeV2Operations.findByIdAsync(operationId);
  if (
    !operation ||
    normalizeText(operation.owner && operation.owner.workbookId) !== workbookId ||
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
    !normalizeText(operation.kind).startsWith('artifact_')
  ) {
    return null;
  }
  return operation;
}

async function executeArtifactCommand(command) {
  const payload = command.payload || {};
  const operation = await RuntimeV2Operations.findByIdAsync(payload.operationId);
  if (!operation) {
    const error = new Error('Runtime V2 artifact operation not found');
    error.code = 'runtime_v2_artifact_operation_not_found';
    error.retryable = false;
    throw error;
  }
  if (operation.state === 'completed' && operation.resultRef) {
    return {
      operationId: operation._id,
      artifactRef: operation.resultRef,
      reused: true,
    };
  }
  const inputArtifact = await getArtifactById(payload.inputArtifactId);
  if (
    !inputArtifact ||
    inputArtifact.hash !== payload.inputArtifactHash
  ) {
    const error = new Error('Runtime V2 artifact input ref is missing or invalid');
    error.code = 'runtime_v2_artifact_input_invalid';
    error.retryable = false;
    throw error;
  }
  const cached = await RuntimeV2ArtifactCache.findByIdAsync(
    `artifact-cache:${operation.inputFingerprint}`,
  );
  if (cached && cached.artifactRef) {
    const artifact = await getArtifactById(cached.artifactRef.artifactId);
    if (artifact && artifact.hash === cached.artifactRef.immutableHash) {
      const completedAt = new Date();
      await RuntimeV2Operations.updateAsync(
        { _id: operation._id },
        {
          $set: {
            state: 'completed',
            resultRef: cached.artifactRef,
            cacheHit: true,
            completedAt,
          },
        },
      );
      return {
        operationId: operation._id,
        artifactRef: cached.artifactRef,
        reused: true,
      };
    }
  }
  await RuntimeV2Operations.updateAsync(
    { _id: operation._id },
    { $set: { state: 'running', startedAt: new Date() } },
  );
  const text = await getArtifactText(inputArtifact._id);
  const materialized = await runtimeV2ArtifactExecutor({
    artifactKind: payload.artifactKind,
    content: text,
    mimeType: payload.mimeType,
    fileName: payload.fileName,
    operationId: operation._id,
    idempotencyKey: operation.idempotencyKey,
    owner: operation.owner,
    actorId: normalizeText(payload.actorId) || 'system',
  });
  const artifact =
    materialized && normalizeText(materialized.binaryBase64)
      ? await createBinaryArtifact({
          base64Data: materialized.binaryBase64,
          dedupeScope: payload.tenantId,
          mimeType:
            normalizeText(materialized.mimeType) || payload.mimeType,
          fileName:
            normalizeText(materialized.fileName) || payload.fileName,
          owner: {
            ownerType: 'runtime-v2-operation',
            ownerId: operation._id,
            scope: payload.tenantId,
          },
        })
      : await createTextArtifact({
          text:
            materialized &&
            Object.prototype.hasOwnProperty.call(materialized, 'text')
              ? materialized.text
              : text,
          mimeType:
            normalizeText(materialized && materialized.mimeType) ||
            payload.mimeType,
          fileName:
            normalizeText(materialized && materialized.fileName) ||
            payload.fileName,
          dedupeScope: payload.tenantId,
          owner: {
            ownerType: 'runtime-v2-operation',
            ownerId: operation._id,
            scope: payload.tenantId,
          },
        });
  const artifactRef = buildArtifactRef(artifact, payload.artifactKind);
  const completedAt = new Date();
  await RuntimeV2ArtifactCache.upsertAsync(
    { _id: `artifact-cache:${operation.inputFingerprint}` },
    {
      $set: {
        _id: `artifact-cache:${operation.inputFingerprint}`,
        inputFingerprint: operation.inputFingerprint,
        artifactRef,
        completedAt,
      },
    },
  );
  await RuntimeV2Operations.updateAsync(
    { _id: operation._id },
    {
      $set: {
        state: 'completed',
        resultRef: artifactRef,
        cacheHit: false,
        completedAt,
      },
    },
  );
  await recordRuntimeV2AuditEvent({
    owner: operation.owner,
    actorId: normalizeText(payload.actorId) || 'system',
    serviceIdentity: 'effect-worker',
    action: 'artifact.materialized',
    target: { kind: 'artifact', id: artifact._id },
    operationId: operation._id,
    afterManifest: artifactRef,
  });
  return {
    operationId: operation._id,
    artifactRef,
    reused: false,
  };
}

registerRuntimeV2CommandHandler(RUNTIME_V2_ARTIFACT_COMMAND_KIND, {
  validate(command) {
    const payload = command && command.payload ? command.payload : {};
    if (!normalizeText(payload.operationId) || !normalizeText(payload.inputArtifactId)) {
      return {
        code: 'runtime_v2_invalid_artifact_command',
        message: 'Artifact command requires operationId and inputArtifactId.',
        details: { required: ['operationId', 'inputArtifactId'] },
      };
    }
    try {
      normalizeArtifactKind(payload.artifactKind);
    } catch (error) {
      return {
        code: error.code,
        message: error.message,
        details: {},
      };
    }
    return null;
  },
  execute: executeArtifactCommand,
  summarize(result) {
    return {
      operationId: result.operationId,
      artifactRef: result.artifactRef,
      reused: result.reused === true,
    };
  },
});

registerRuntimeV2ResetHook(async () => {
  await RuntimeV2ArtifactCache.removeAsync({});
  setRuntimeV2ArtifactExecutorForTest(null);
});
