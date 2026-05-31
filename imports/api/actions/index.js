import crypto from 'crypto';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { defineModel } from '../../../lib/orm.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import { FormulaEngine } from '../../engine/formula-engine.js';
import { AIService } from '../../ui/metacell/runtime/ai-service.js';
import { WorkbookStorageAdapter } from '../../engine/server-workbook-storage-adapter.js';
import { StorageService } from '../../engine/storage-service.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import {
  VirtualFormulaRuns,
  VirtualFormulaRunSteps,
  failVirtualFormulaRunById,
  loadInstalledVirtualFormulaDefinitions,
  resumeVirtualFormulaRunById,
} from '../virtual-formulas/index.js';
import {
  listWorkbookSheetIds,
  listWorkbookSheetCellEntries,
} from '../sheets/cell-snapshot-facade.js';
import {
  getWorkbookCellRecord,
  getCellSourceText,
  getCellStateText,
  listWorkbookCellEntries,
} from '../sheets/cell-record-helpers.js';
import {
  ACTION_DECISIONS,
  ACTION_DELIVERY_STATUSES,
  ACTION_REQUEST_STATUSES,
  ARTIFACT_LIFECYCLES,
  ARTIFACT_STATUSES,
  ATTACHMENT_CONTENT_STATUSES,
  CELL_STATUSES,
  CONTENT_KINDS,
  FORMULA_RESULT_KINDS,
  RUNTIME_PREVIEW_STATES,
  RUNTIME_STATUS_CODES,
  VIRTUAL_FORMULA_RUN_STATUSES,
  getAttachmentLifecycle,
  isRuntimeInvocationPending,
  isRuntimePreviewPending,
  isVirtualFormulaRunStatus,
  normalizeArtifactStatus,
  normalizeCellStatusCode,
  normalizeVirtualFormulaRunStatus,
  runtimeStatusText,
} from '../../lib/cell-state.js';
import { RUNTIME_VALUE_MARKERS } from '../../lib/runtime-results.js';
import {
  buildCellRunToken,
  checkCellRunTokenForWorkbook,
} from '../sheets/cell-run-token.js';
import { mergeRuntimeWorkbookIntoDocumentWorkbook } from '../sheets/runtime-workbook-merge.js';
import { resolveChannelFormulaInvocation } from '../channels/formula-runtime.js';
import { getRegisteredChannelFormulaDefinitions } from '../channels/extensions/formulas.js';
import { resolveActionFormulaInvocation } from './formula-runtime.js';
import {
  buildInteractPreviewFromValue,
  buildInteractSpec,
} from '../../engine/formulas/INTERACT.js';
import {
  buildAttachmentSourceValue,
  getArtifactText,
  parseAttachmentSourceValue,
} from '../artifacts/index.js';
import { describeImageAttachmentArtifact } from '../files/index.js';
import { normalizeAttachmentThumbnails } from '../../lib/attachment-thumbnails.js';
import {
  sendMobilePushForActionRequest,
  sendMobilePushForActionResolution,
} from '../push/index.js';

export const ActionRequests = defineModel('action_requests');
export const ActionResponses = defineModel('action_responses');
export const ActionDeliveries = defineModel('action_deliveries');
export const ActionRequestMessages = defineModel('action_request_messages');
const Sheets = defineModel('sheets');

var resolutionHandlers = new Set();
const pendingDeferredActionExecutions = new Map();
const actionRequestQueryCache = new Map();
const actionRequestMaterializeCache = new Map();
const CHANNEL_DEFERRED_FORMULA_NAMES = new Set(
  getRegisteredChannelFormulaDefinitions().map((definition) =>
    normalizeText(definition && definition.name).toUpperCase(),
  ),
);

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeId(value) {
  return normalizeText(value);
}

async function loadMergedWorkbookForActionSource(source) {
  const sheetDocumentId = normalizeId(source && source.sheetDocumentId);
  if (!sheetDocumentId) return null;
  const sheetDocument = await Sheets.findOneAsync(
    { _id: sheetDocumentId },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!sheetDocument) return null;
  return mergeRuntimeWorkbookIntoDocumentWorkbook(
    decodeWorkbookDocument(sheetDocument.workbook || {}),
    decodeWorkbookDocument(sheetDocument.runtimeWorkbook || {}),
  );
}

async function buildActionRequestCellRunToken(source) {
  const sheetDocumentId = normalizeId(source && source.sheetDocumentId);
  const sheetId = normalizeId(source && source.sheetId);
  const cellId = normalizeText(source && source.cellId).toUpperCase();
  if (!sheetDocumentId || !sheetId || !cellId) return null;
  const explicitVersion = Number(source && source.sourceVersion) || 0;
  const explicitHash = normalizeText(source && source.sourceHash);
  if (explicitVersion || explicitHash) {
    return buildCellRunToken({
      sheetDocumentId,
      activeSheetId: sheetId,
      sourceCellId: cellId,
      sourceVersion: explicitVersion,
      sourceHash: explicitHash,
    });
  }
  const workbook = await loadMergedWorkbookForActionSource(source);
  if (!workbook) return null;
  return buildCellRunToken({
    sheetDocumentId,
    workbook,
    activeSheetId: sheetId,
    sourceCellId: cellId,
  });
}

async function checkActionRequestCellRunCurrent(request) {
  const source = asPlainObject(request);
  const token = asPlainObject(source.cellRunToken);
  if (!token.sourceVersion && !token.sourceHash) {
    return { current: true, reason: 'missing-cell-run-token' };
  }
  const workbook = await loadMergedWorkbookForActionSource(source);
  if (!workbook) return { current: false, reason: 'missing-workbook' };
  return checkCellRunTokenForWorkbook(workbook, token, {
    activeSheetId: normalizeId(source.sheetId),
    sourceCellId: normalizeText(source.cellId).toUpperCase(),
  });
}

function isInteractionRequestKind(value) {
  const kind = normalizeText(value).toLowerCase();
  return (
    kind === 'interact' ||
    kind === 'runtime-interaction' ||
    kind === 'review' ||
    kind === 'conversation'
  );
}

function hasInteractionPayload(value) {
  const source = asPlainObject(value);
  const payload = asPlainObject(source.payload);
  return !!(payload.interaction && typeof payload.interaction === 'object');
}

function normalizeStringArray(value) {
  const items = Array.isArray(value) ? value : [];
  const seen = new Set();
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const text = normalizeText(items[index]);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

function withActionQueryCache(key, ttlMs, load) {
  const normalizedKey = normalizeText(key);
  const current = actionRequestQueryCache.get(normalizedKey);
  const now = Date.now();
  if (current && current.expiresAt > now && current.data !== undefined) {
    return Promise.resolve(current.data);
  }
  if (current && current.promise) {
    return current.promise;
  }
  const promise = Promise.resolve()
    .then(load)
    .then((data) => {
      actionRequestQueryCache.set(normalizedKey, {
        data,
        promise: null,
        expiresAt: Date.now() + Math.max(50, Number(ttlMs) || 250),
      });
      return data;
    })
    .catch((error) => {
      actionRequestQueryCache.delete(normalizedKey);
      throw error;
    });
  actionRequestQueryCache.set(normalizedKey, {
    data: undefined,
    promise,
    expiresAt: now + Math.max(50, Number(ttlMs) || 250),
  });
  return promise;
}

function buildPendingActionScopeKey(actorId, options = {}) {
  const opts = asPlainObject(options);
  return [
    normalizeId(actorId) || 'local-user',
    normalizeId(opts.sheetDocumentId),
    normalizeId(opts.sheetId),
    normalizeText(opts.cellId).toUpperCase(),
    Math.max(1, Math.min(200, Number(opts.limit) || 50)),
  ].join(':');
}

async function maybeMaterializePendingActionRequestsForActor(actorId, options = {}) {
  const key = buildPendingActionScopeKey(actorId, options);
  const current = actionRequestMaterializeCache.get(key);
  const now = Date.now();
  if (current && current.expiresAt > now) {
    if (current.promise) return current.promise;
    return;
  }
  const promise = materializePendingActionRequestsForActor(actorId, options)
    .catch((error) => {
      actionRequestMaterializeCache.delete(key);
      throw error;
    })
    .finally(() => {
      actionRequestMaterializeCache.set(key, {
        promise: null,
        expiresAt: Date.now() + 1_000,
      });
    });
  actionRequestMaterializeCache.set(key, {
    promise,
    expiresAt: now + 1_000,
  });
  await promise;
}

function sha1(value) {
  return crypto.createHash('sha1').update(String(value || '')).digest('hex');
}

function cloneJsonValue(value) {
  try {
    return JSON.parse(JSON.stringify(value == null ? null : value));
  } catch (_error) {
    return null;
  }
}

function normalizeChatMessage(source, fallbackId) {
  const item = asPlainObject(source);
  const text = normalizeText(item.text || item.content);
  if (!text) return null;
  return {
    id: normalizeText(item.id) || normalizeText(fallbackId),
    role: normalizeText(item.role) || 'assistant',
    kind: normalizeText(item.kind) || FORMULA_RESULT_KINDS.MESSAGE,
    text,
    createdAt: item.createdAt || new Date().toISOString(),
  };
}

function normalizeChatThread(items) {
  const source = Array.isArray(items) ? items : [];
  const result = [];
  for (let index = 0; index < source.length; index += 1) {
    const normalized = normalizeChatMessage(source[index], `msg-${index + 1}`);
    if (!normalized) continue;
    result.push(normalized);
  }
  return result;
}

function normalizeInteractionPreview(source) {
  const preview = asPlainObject(source);
  return {
    iteration: Math.max(1, Number(preview.iteration) || 1),
    status: normalizeText(preview.status) || ATTACHMENT_CONTENT_STATUSES.READY,
    kind: normalizeText(preview.kind) || CONTENT_KINDS.TEXT,
    value: String(preview.value == null ? '' : preview.value),
    rawValue: String(
      Object.prototype.hasOwnProperty.call(preview, 'rawValue')
        ? preview.rawValue
        : preview.value == null
          ? ''
          : preview.value,
    ),
    displayValue: String(preview.displayValue == null ? '' : preview.displayValue),
    attachment:
      preview.attachment && typeof preview.attachment === 'object'
        ? cloneJsonValue(preview.attachment)
        : null,
    pending: isRuntimePreviewPending(preview),
  };
}

function normalizeInteractPayload(source) {
  const interaction = asPlainObject(source);
  return {
    sourceKind: normalizeText(interaction.sourceKind),
    wrappedFormulaSource: String(interaction.wrappedFormulaSource || ''),
    effectiveFormulaSource: String(interaction.effectiveFormulaSource || ''),
    systemPromptSource: String(interaction.systemPromptSource || ''),
    systemPrompt: normalizeText(interaction.systemPrompt),
    awaitingProceedConfirmation: interaction.awaitingProceedConfirmation === true,
    slots: Array.isArray(interaction.slots)
      ? interaction.slots.map((slot) => cloneJsonValue(slot)).filter(Boolean)
      : [],
    revisions: Array.isArray(interaction.revisions)
      ? interaction.revisions.map((item) => cloneJsonValue(item)).filter(Boolean)
      : [],
    chat: normalizeChatThread(interaction.chat),
    preview: normalizeInteractionPreview(interaction.preview),
    rewriteStrategy: normalizeText(interaction.rewriteStrategy) || 'self_contained_formula',
    control:
      interaction.control && typeof interaction.control === 'object'
        ? cloneJsonValue(interaction.control)
        : null,
  };
}

function normalizeDeferredActionPayload(source) {
  const deferred = asPlainObject(source);
  const formulaName = normalizeText(deferred.formulaName).toUpperCase();
  const kind = normalizeText(deferred.kind).toLowerCase();
  const normalizedSource = String(deferred.source || '').trim().replace(/^=\s*/, '');
  if (!normalizedSource) return null;
  return {
    kind: kind || FORMULA_RESULT_KINDS.CHANNEL,
    source: normalizedSource,
    formulaName,
    preview: normalizeText(deferred.preview),
  };
}

function isFormulaDrivenInteraction(interaction) {
  const current = normalizeInteractPayload(interaction);
  return !!(
    normalizeText(current.wrappedFormulaSource) ||
    normalizeText(current.effectiveFormulaSource)
  );
}

function isRuntimeControlledInteraction(interaction) {
  const current = normalizeInteractPayload(interaction);
  const control = asPlainObject(current.control);
  return (
    normalizeText(control.kind).toLowerCase() === 'virtual-formula-run' &&
    !!normalizeId(control.runId)
  );
}

function shouldMaterializeRuntimeInteractionRequest(pendingInvocation, interaction) {
  const current = asPlainObject(pendingInvocation);
  if (interaction) return true;
  if (current.deferredAction && typeof current.deferredAction === 'object') return true;
  const kind = normalizeText(current.kind).toLowerCase();
  return (
    kind === FORMULA_RESULT_KINDS.CONFIRM ||
    kind === 'action' ||
    kind === 'human.action' ||
    kind === 'runtime-interaction' ||
    kind === 'review' ||
    kind === 'approval' ||
    kind === 'interact' ||
    kind === 'conversation'
  );
}

function mergeRuntimeInteractionPayload(existingInteraction, incomingInteraction) {
  const existing = normalizeInteractPayload(existingInteraction);
  const incoming = normalizeInteractPayload(incomingInteraction);
  return {
    ...incoming,
    systemPrompt: incoming.systemPrompt || existing.systemPrompt,
    systemPromptSource: incoming.systemPromptSource || existing.systemPromptSource,
    revisions:
      incoming.revisions && incoming.revisions.length >= existing.revisions.length
        ? incoming.revisions
        : existing.revisions,
    chat:
      incoming.chat && incoming.chat.length >= existing.chat.length
        ? incoming.chat
        : existing.chat,
    control:
      incoming.control && typeof incoming.control === 'object'
        ? incoming.control
        : existing.control,
  };
}

function buildAttachmentInteractionPreview(value, iteration = 1) {
  const rawValue = String(value == null ? '' : value);
  const attachment = parseAttachmentSourceValue(rawValue);
  if (!attachment) return null;
  const type = normalizeText(attachment.type).toLowerCase();
  const generatedAs = normalizeText(attachment.generatedAs).toUpperCase();
  const lifecycle = getAttachmentLifecycle(attachment);
  return {
    iteration: Math.max(1, Number(iteration) || 1),
    status: ATTACHMENT_CONTENT_STATUSES.READY,
    kind:
      generatedAs === 'WEBSITE' || type.indexOf('text/html') === 0
        ? CONTENT_KINDS.HTML
        : type.indexOf('video/') === 0
        ? CONTENT_KINDS.VIDEO
        : type.indexOf('image/') === 0
          ? CONTENT_KINDS.IMAGE
          : CONTENT_KINDS.ATTACHMENT,
    value: rawValue,
    rawValue,
    displayValue:
      normalizeText(attachment.name) ||
      normalizeText(attachment.generatedAs) ||
      normalizeText(attachment.type) ||
      'Generated preview',
    attachment: {
      kind: CONTENT_KINDS.ATTACHMENT,
      name: normalizeText(attachment.name),
      type: normalizeText(attachment.type),
      url: normalizeText(attachment.url || attachment.downloadUrl),
      previewUrl: normalizeText(attachment.previewUrl),
      binaryArtifactId: normalizeText(attachment.binaryArtifactId),
      contentArtifactId: normalizeText(attachment.contentArtifactId),
      pending: lifecycle === ARTIFACT_LIFECYCLES.PENDING,
      converting:
        lifecycle === ARTIFACT_LIFECYCLES.PENDING &&
        normalizeArtifactStatus(attachment.artifactStatus) ===
          ARTIFACT_STATUSES.CONVERTING,
      statusText: normalizeText(attachment.statusText),
      generatedAs: normalizeText(attachment.generatedAs),
    },
    pending: lifecycle === ARTIFACT_LIFECYCLES.PENDING,
  };
}

function hydrateInteractionPreviewFromRunOutput(interaction, run, pendingInvocation = {}) {
  const current = normalizeInteractPayload(interaction);
  const externalOutput = asPlainObject(run && run.externalResumeOutput);
  const appliedByCell = asPlainObject(externalOutput.appliedAIResultsByCell);
  const directMention = /^@?([A-Z]+[0-9]+)$/i.exec(
    normalizeText(current.effectiveFormulaSource || current.wrappedFormulaSource),
  );
  const directKey = directMention && normalizeId(run && run.activeSheetId)
    ? `${normalizeId(run.activeSheetId)}:${String(directMention[1] || '').toUpperCase()}`
    : '';
  if (
    !directMention &&
    current.preview &&
    current.preview.attachment &&
    !isRuntimePreviewPending(current.preview)
  ) {
    return current;
  }
  if (
    directMention &&
    directKey &&
    !Object.prototype.hasOwnProperty.call(appliedByCell, directKey)
  ) {
    const externalSourceCellId = normalizeText(externalOutput.sourceCellId).toUpperCase();
    const directCellId = String(directMention[1] || '').toUpperCase();
    const preview = normalizeInteractionPreview(current.preview);
    if (
      externalSourceCellId &&
      externalSourceCellId !== directCellId &&
      normalizeText(preview.rawValue || preview.value) === normalizeText(externalOutput.resultContent)
    ) {
      return {
        ...current,
        preview: {
          ...preview,
          kind: CONTENT_KINDS.TEXT,
          value: '',
          rawValue: '',
          displayValue: runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
          attachment: null,
          pending: true,
        },
        sourceKind: current.sourceKind || 'ai-value',
      };
    }
    return current;
  }
  const dependencies = Array.isArray(
    asPlainObject(pendingInvocation).dependencySnapshot &&
      asPlainObject(pendingInvocation).dependencySnapshot.attachments,
  )
    ? asPlainObject(pendingInvocation).dependencySnapshot.attachments
    : [];
  const candidateKeys = [];
  if (directKey) {
    candidateKeys.push(directKey);
  }
  if (!directMention) {
    dependencies.forEach((dependency) => {
      const dep = asPlainObject(dependency);
      const sheetId = normalizeId(dep.sheetId);
      const cellId = normalizeText(dep.cellId).toUpperCase();
      if (sheetId && cellId) candidateKeys.push(`${sheetId}:${cellId}`);
    });
    Object.keys(appliedByCell).forEach((key) => candidateKeys.push(key));
  }
  for (let index = 0; index < candidateKeys.length; index += 1) {
    const key = candidateKeys[index];
    if (!Object.prototype.hasOwnProperty.call(appliedByCell, key)) continue;
    const preview = buildAttachmentInteractionPreview(
      appliedByCell[key],
      current.preview && current.preview.iteration,
    );
    if (!preview) continue;
    return {
      ...current,
      preview,
      sourceKind:
        preview.kind === CONTENT_KINDS.IMAGE || preview.kind === CONTENT_KINDS.VIDEO
          ? preview.kind
          : current.sourceKind || 'ai-value',
    };
  }
  return current;
}

function splitFormulaArgumentList(text) {
  const source = String(text == null ? '' : text);
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = '';

  for (let index = 0; index < source.length; index += 1) {
    const ch = source.charAt(index);
    const prev = index > 0 ? source.charAt(index - 1) : '';
    if (quote) {
      current += ch;
      if (ch === quote && prev !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth > 0) depth -= 1;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  if (current.trim() || source.endsWith(',')) {
    parts.push(current.trim());
  }
  return parts;
}

function normalizeMediaPayload(value) {
  const raw = value == null ? '' : value;
  const rawObject = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const attachment =
    rawObject &&
    (normalizeText(rawObject.kind).toLowerCase() === CONTENT_KINDS.ATTACHMENT ||
      normalizeText(rawObject.contentArtifactId) ||
      normalizeText(rawObject.binaryArtifactId))
      ? rawObject
      : parseAttachmentSourceValue(raw);
  if (attachment) {
    const thumbnails = normalizeAttachmentThumbnails(attachment.thumbnails);
    const stableContentArtifactId = normalizeText(attachment.contentArtifactId);
    const stableContent = String(attachment.content == null ? '' : attachment.content);
    const fallbackBinaryArtifactId = stableContentArtifactId
      ? ''
      : normalizeText(attachment.binaryArtifactId);
    const fallbackUrl =
      stableContentArtifactId || stableContent
        ? ''
        : normalizeText(attachment.url || attachment.downloadUrl);
    return {
      kind: CONTENT_KINDS.ATTACHMENT,
      name: normalizeText(attachment.name),
      type: normalizeText(attachment.type),
      contentArtifactId: stableContentArtifactId,
      binaryArtifactId: normalizeText(attachment.binaryArtifactId),
      downloadUrl: normalizeText(attachment.downloadUrl || attachment.url),
      previewUrl: normalizeText(attachment.previewUrl),
      url: normalizeText(attachment.url || attachment.downloadUrl),
      ...(thumbnails ? { thumbnails } : {}),
      generatedAs: normalizeText(attachment.generatedAs),
      contentHash: sha1(
        JSON.stringify({
          name: normalizeText(attachment.name),
          type: normalizeText(attachment.type),
          contentArtifactId: stableContentArtifactId,
          binaryArtifactId: fallbackBinaryArtifactId,
          url: fallbackUrl,
          generatedAs: normalizeText(attachment.generatedAs),
          content: stableContent,
        }),
      ),
    };
  }
  return {
    kind: raw == null ? CONTENT_KINDS.EMPTY : typeof raw,
    text: String(raw == null ? '' : raw),
  };
}

function buildMediaFingerprintPayload(value) {
  const media = normalizeMediaPayload(value);
  if (normalizeText(media.kind).toLowerCase() === CONTENT_KINDS.ATTACHMENT) {
    const contentArtifactId = normalizeText(media.contentArtifactId);
    return {
      kind: CONTENT_KINDS.ATTACHMENT,
      name: normalizeText(media.name),
      type: normalizeText(media.type),
      contentArtifactId,
      generatedAs: normalizeText(media.generatedAs),
      contentHash: contentArtifactId ? '' : normalizeText(media.contentHash),
    };
  }
  return media;
}

export function buildActionRequestInputFingerprint({
  message,
  media,
  interaction,
  deferredAction,
  title,
}) {
  return sha1(
    JSON.stringify({
      message: normalizeText(message),
      title: normalizeText(title),
      media: buildMediaFingerprintPayload(media),
      interaction:
        interaction && typeof interaction === 'object'
          ? {
              sourceKind: normalizeText(interaction.sourceKind),
              wrappedFormulaSource: String(interaction.wrappedFormulaSource || ''),
              effectiveFormulaSource: String(interaction.effectiveFormulaSource || ''),
              systemPrompt: normalizeText(interaction.systemPrompt),
              rewriteStrategy: normalizeText(interaction.rewriteStrategy),
              control:
                interaction.control && typeof interaction.control === 'object'
                  ? {
                      kind: normalizeText(interaction.control.kind),
                      runId: normalizeId(interaction.control.runId),
                    }
                  : null,
            }
          : null,
      deferredAction: normalizeDeferredActionPayload(deferredAction),
    }),
  );
}

function buildInputFingerprint(source) {
  return buildActionRequestInputFingerprint(source);
}

function buildStoredPayloadFingerprint(payload) {
  const source = normalizeStoredPayload(payload);
  return buildInputFingerprint({
    message: source.text,
    title: source.title,
    media: source.media,
    interaction: source.interaction,
    deferredAction: source.deferredAction,
  });
}

function buildRequestKey({
  sheetDocumentId,
  sheetId,
  cellId,
  formulaName,
  actorId,
  scope,
  runId,
  stepId,
}) {
  return [
    normalizeText(scope).toLowerCase() || 'cell-evaluation',
    normalizeId(sheetDocumentId),
    normalizeId(sheetId),
    normalizeText(cellId).toUpperCase(),
    normalizeText(formulaName).toUpperCase() || 'CONFIRM',
    normalizeId(actorId) || 'local-user',
    normalizeId(runId),
    normalizeText(stepId),
  ].join(':');
}

function buildResolutionPolicy(source) {
  const input = asPlainObject(source);
  const eligibleActors = normalizeStringArray(input.eligibleActors);
  const mode = normalizeText(input.mode).toLowerCase() || 'single';
  const parsedRequiredApprovals = Number(input.requiredApprovals);
  const requiredApprovals = Number.isFinite(parsedRequiredApprovals)
    ? Math.max(1, Math.floor(parsedRequiredApprovals))
    : 1;
  const rejectionPolicy =
    normalizeText(input.rejectionPolicy).toLowerCase() ||
    'single-cancel-fails';
  return {
    mode,
    requiredApprovals,
    eligibleActors: eligibleActors.length ? eligibleActors : ['local-user'],
    rejectionPolicy,
  };
}

function buildDeliveryPolicy(source, resolutionPolicy) {
  const input = asPlainObject(source);
  const transports = normalizeStringArray(input.transports);
  const normalizedTransports = transports.length ? transports : ['inapp'];
  const eligibleActors = normalizeStringArray(
    resolutionPolicy && resolutionPolicy.eligibleActors,
  );
  return {
    mode: 'fanout',
    transports: normalizedTransports,
    targets: eligibleActors.map((actorId) => ({
      targetType: 'user',
      targetId: actorId,
    })),
  };
}

async function resolveRequestTargetUserIds(source) {
  const input = asPlainObject(source);
  const explicitTargetUserIds = normalizeStringArray(input.targetUserIds);
  if (explicitTargetUserIds.length) {
    return explicitTargetUserIds;
  }

  const explicitOwnerUserId = normalizeId(input.ownerUserId);
  if (explicitOwnerUserId) {
    return [explicitOwnerUserId];
  }

  const sheetDocumentId = normalizeId(input.sheetDocumentId);
  if (!sheetDocumentId) {
    return [];
  }

  const sheet = await Sheets.findOneAsync(
    { _id: sheetDocumentId },
    { fields: { ownerUserId: 1 } },
  );
  const ownerUserId = normalizeId(sheet && sheet.ownerUserId);
  return ownerUserId ? [ownerUserId] : [];
}

function buildRequestPayload(source) {
  const input = asPlainObject(source);
  return {
    text: normalizeText(input.message),
    media: normalizeMediaPayload(input.media),
    title: normalizeText(input.title),
    originLabel: normalizeText(input.originLabel),
    interaction:
      input.interactionSpec && typeof input.interactionSpec === 'object'
        ? normalizeInteractPayload(input.interactionSpec)
        : input.interaction && typeof input.interaction === 'object'
          ? normalizeInteractPayload(input.interaction)
          : null,
    deferredAction: normalizeDeferredActionPayload(input.deferredAction),
  };
}

function normalizeStoredPayload(source) {
  const input = asPlainObject(source);
  return {
    text: normalizeText(input.text),
    media:
      input.media && typeof input.media === 'object'
        ? { ...input.media }
        : normalizeMediaPayload(input.media),
    title: normalizeText(input.title),
    originLabel: normalizeText(input.originLabel),
    interaction:
      input.interaction && typeof input.interaction === 'object'
        ? normalizeInteractPayload(input.interaction)
        : null,
    deferredAction: normalizeDeferredActionPayload(input.deferredAction),
  };
}

function shouldBackfillActionRequestMediaThumbnails(request) {
  const source = asPlainObject(request);
  const payload = asPlainObject(source.payload);
  const media = asPlainObject(payload.media);
  const kind = normalizeText(media.kind).toLowerCase();
  const type = normalizeText(media.type).toLowerCase();
  if (kind !== CONTENT_KINDS.ATTACHMENT) return false;
  if (!type.startsWith('image/')) return false;
  if (normalizeAttachmentThumbnails(media.thumbnails)) return false;
  return !!normalizeId(media.binaryArtifactId);
}

async function backfillActionRequestMediaThumbnails(request) {
  const source = asPlainObject(request);
  if (!shouldBackfillActionRequestMediaThumbnails(source)) return source;

  const payload = asPlainObject(source.payload);
  const media = asPlainObject(payload.media);
  try {
    const described = await describeImageAttachmentArtifact(
      normalizeId(media.binaryArtifactId),
    );
    const thumbnails = normalizeAttachmentThumbnails(described && described.thumbnails);
    if (!thumbnails) return source;

    const nextPayload = cloneJsonValue(payload) || {};
    nextPayload.media = {
      ...media,
      downloadUrl:
        normalizeText(media.downloadUrl || media.url) ||
        normalizeText(described && described.downloadUrl),
      previewUrl:
        normalizeText(media.previewUrl) ||
        normalizeText(described && described.previewUrl),
      thumbnails,
    };

    await ActionRequests.updateAsync(
      { _id: normalizeId(source._id) },
      { $set: { payload: nextPayload, updatedAt: new Date() } },
    );
    return {
      ...source,
      payload: nextPayload,
      updatedAt: new Date(),
    };
  } catch (_error) {
    return source;
  }
}

const INTERACT_INTENT_SYSTEM_PROMPT = [
  'You interpret user replies in an INTERACT() review chat.',
  'Return JSON only. No markdown fences. No extra commentary.',
  'Understand whether the user wants to amend inputs, clarify, proceed, or cancel.',
  'If the user is ambiguous, ask a short clarification and do not apply changes.',
  'If the latest user message is a short fragment after the assistant asked which text, area, element, or parameter to change, treat it as the answer to that clarification question and apply the previously requested change to that target.',
  'When applying a clarification answer, write the full intended amendment in revisions, preserving quoted text literally.',
  'If the user requests concrete edits, map them onto the provided slots when possible.',
  'If the user confirms the current or amended inputs are fine, set proceed=true.',
  'Schema:',
  '{"assistant_reply":"string","clarification_needed":boolean,"apply_changes":boolean,"proceed":boolean,"cancel":boolean,"slot_updates":[{"slot":"arg:0","label":"Prompt","value":"new value"}],"revisions":["string"]}',
].join('\n');
const INTERACT_CHAT_FORMULA_KIND = 'interact_chat';

function stripJsonCodeFence(text) {
  const source = String(text || '').trim();
  if (!source) return '';
  const fencedMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(source);
  if (fencedMatch) return String(fencedMatch[1] || '').trim();
  return source;
}

function safeParseJsonObject(text) {
  const source = stripJsonCodeFence(text);
  if (!source) return null;
  try {
    const parsed = JSON.parse(source);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch (_error) {
    return null;
  }
}

function buildInteractReviewContext(request, interaction) {
  const source = asPlainObject(request);
  const payload = asPlainObject(source.payload);
  const current = normalizeInteractPayload(interaction);
  const preview = normalizeInteractionPreview(current.preview);
  const slotLines = current.slots.length
    ? current.slots
        .map((slot, index) => {
          const item = asPlainObject(slot);
          const label =
            normalizeText(item.label) ||
            normalizeText(item.id) ||
            `Arg ${index + 1}`;
          const value = String(
            Object.prototype.hasOwnProperty.call(item, 'effectiveValue')
              ? item.effectiveValue
              : item.baseValue,
          ).trim();
          return `- ${label}: ${value || '(empty)'}`;
        })
        .join('\n')
    : '- none';
  const revisionLines = current.revisions.length
    ? current.revisions
        .map((item) => `- ${normalizeText(item && item.text)}`)
        .filter(Boolean)
        .join('\n')
    : '- none';
  return [
    'Review context:',
    `Origin: ${normalizeText(payload.originLabel) || `${normalizeId(source.sheetId)}!${normalizeText(source.cellId).toUpperCase()}`}`,
    `Wrapped formula: ${String(current.wrappedFormulaSource || '').trim() || '(empty)'}`,
    `Effective formula: ${String(current.effectiveFormulaSource || current.wrappedFormulaSource || '').trim() || '(empty)'}`,
    `Preview kind: ${normalizeText(preview.kind) || CONTENT_KINDS.TEXT}`,
    `Preview status: ${
      isRuntimePreviewPending(preview)
        ? RUNTIME_PREVIEW_STATES.PENDING
        : normalizeText(preview.status) || RUNTIME_PREVIEW_STATES.READY
    }`,
    `Preview summary: ${String(preview.displayValue || preview.value || 'Preview is being prepared').trim() || 'Preview is being prepared'}`,
    'Current inputs:',
    slotLines,
    'Current amendments:',
    revisionLines,
  ].join('\n');
}

function buildInteractAssistantOpener(interaction) {
  const current = normalizeInteractPayload(interaction);
  const wrappedFormula =
    String(current.wrappedFormulaSource || current.effectiveFormulaSource || '').trim() ||
    '(empty)';
  if (!isFormulaDrivenInteraction(current)) {
    return [
      'Review this runtime step first.',
      'If the inputs are fine, say "proceed" or press Confirm.',
      'If you want changes, just tell me what to amend.',
    ].join('\n');
  }
  return [
    `Wrapped formula: ${wrappedFormula}`,
    'Please review these inputs first.',
    'If they are fine, say "proceed" or press Confirm.',
    'If you want changes, just tell me what to amend.',
  ].join('\n');
}

function ensureInteractAssistantOpener(interaction) {
  const current = normalizeInteractPayload(interaction);
  const chat = Array.isArray(current.chat) ? current.chat : [];
  const hasMeaningfulMessages = chat.some((item) => {
    const source = asPlainObject(item);
    const role = normalizeText(source.role).toLowerCase();
    const text = normalizeText(source.text || source.content);
    return (role === 'assistant' || role === 'user') && !!text;
  });
  if (hasMeaningfulMessages) return current;
  return appendInteractionChatMessage(current, {
    role: 'assistant',
    kind: FORMULA_RESULT_KINDS.MESSAGE,
    text: buildInteractAssistantOpener(current),
  });
}

function buildInteractIntentContext(request, interaction, userMessage) {
  const current = normalizeInteractPayload(interaction);
  const chat = Array.isArray(current.chat)
    ? current.chat
        .map((item) => {
          const source = asPlainObject(item);
          const role = normalizeText(source.role).toLowerCase();
          const text = normalizeText(source.text || source.content);
          if (!text || (role !== 'assistant' && role !== 'user')) return '';
          return `${role}: ${text}`;
        })
        .filter(Boolean)
        .join('\n')
    : '';
  return [
    buildInteractReviewContext(request, current),
    '',
    'Conversation rule:',
    'The latest user message may be an answer to the most recent assistant clarification question. Use the chat history to resolve such short replies before asking another clarification.',
    '',
    'Chat so far:',
    chat || '(none)',
    '',
    `Latest user message: ${normalizeText(userMessage) || '(empty)'}`,
  ].join('\n');
}

function interpretLocalInteractionUserMessage(interaction, userMessage) {
  const text = normalizeText(userMessage);
  if (!text) {
    return {
      assistantReply: 'Tell me what to amend, or say proceed when ready.',
      clarificationNeeded: true,
      applyChanges: false,
      proceed: false,
      cancel: false,
      slotUpdates: [],
      revisions: [],
    };
  }

  if (/^(?:ok|okay|proceed|confirm|yes|ready|go ahead|looks good|ship it|да|ок|подтверждаю|готово)\b/i.test(text)) {
    return {
      assistantReply: 'Understood. Proceeding with the current inputs.',
      clarificationNeeded: false,
      applyChanges: false,
      proceed: true,
      cancel: false,
      slotUpdates: [],
      revisions: [],
    };
  }

  if (/^(?:cancel|stop|abort|no\b|не надо|отмена|стоп)\b/i.test(text)) {
    return {
      assistantReply: 'Understood. Cancelling this step.',
      clarificationNeeded: false,
      applyChanges: false,
      proceed: false,
      cancel: true,
      slotUpdates: [],
      revisions: [],
    };
  }

  const operationsResult = buildInteractOperationsFromMessage(interaction, text);
  const operations = Array.isArray(operationsResult.operations)
    ? operationsResult.operations
    : [];
  const slotUpdates = operations
    .filter((item) => item && item.type === 'slot_patch' && item.slotId)
    .map((item) => {
      const source = asPlainObject(item);
      const slotId = normalizeText(source.slotId);
      const label =
        normalizeText(
          normalizeInteractPayload(interaction).slots.find(
            (slot) => normalizeText(slot && slot.id) === slotId,
          )?.label,
        ) || slotId;
      return {
        slotId,
        slot: slotId,
        label,
        value: String(source.value == null ? '' : source.value),
      };
    });
  const revisions = operations
    .filter((item) => item && item.type === 'global_revision' && normalizeText(item.text))
    .map((item) => normalizeText(item.text));

  const assistantReply = slotUpdates.length
    ? `${slotUpdates.map((item) => `${item.label}: ${item.value}`).join('\n')}\nSay proceed when ready.`
    : `Recorded: ${text}\nSay proceed when ready.`;

  return {
    assistantReply,
    clarificationNeeded: false,
    applyChanges: operations.length > 0,
    proceed: false,
    cancel: false,
    slotUpdates,
    revisions,
  };
}

function normalizeInteractIntentResult(raw, interaction, fallbackMessage) {
  const parsed = safeParseJsonObject(raw);
  const current = normalizeInteractPayload(interaction);
  const fallbackText =
    normalizeText(fallbackMessage) ||
    'Tell me what to amend, or say proceed if these inputs are fine.';
  if (!parsed) {
    return {
      assistantReply: fallbackText,
      clarificationNeeded: true,
      applyChanges: false,
      proceed: false,
      cancel: false,
      slotUpdates: [],
      revisions: [],
    };
  }

  const normalizedSlotUpdates = (Array.isArray(parsed.slot_updates) ? parsed.slot_updates : [])
    .map((item) => {
      const source = asPlainObject(item);
      const explicitSlot = normalizeText(source.slot);
      const explicitLabel = normalizeText(source.label);
      const value = String(source.value == null ? '' : source.value).trim();
      if (!value) return null;
      const resolvedSlot = current.slots.find((slot) => {
        const candidate = asPlainObject(slot);
        return (
          normalizeText(candidate.id) === explicitSlot ||
          normalizeText(candidate.label).toLowerCase() === explicitLabel.toLowerCase()
        );
      });
      if (!resolvedSlot) return null;
      return {
        slotId: normalizeText(resolvedSlot.id),
        label: normalizeText(resolvedSlot.label),
        value,
      };
    })
    .filter(Boolean);

  const normalizedRevisions = (Array.isArray(parsed.revisions) ? parsed.revisions : [])
    .map((item) => normalizeText(item))
    .filter(Boolean);

  return {
    assistantReply:
      normalizeText(parsed.assistant_reply) ||
      fallbackText,
    clarificationNeeded: parsed.clarification_needed === true,
    applyChanges:
      parsed.apply_changes === true ||
      normalizedSlotUpdates.length > 0 ||
      normalizedRevisions.length > 0,
    proceed: parsed.proceed === true,
    cancel: parsed.cancel === true,
    slotUpdates: normalizedSlotUpdates,
    revisions: normalizedRevisions,
  };
}

function applyInteractIntent(interaction, intent) {
  const current = normalizeInteractPayload(interaction);
  const next = normalizeInteractPayload(current);
  const slotPatchMap = {};
  (Array.isArray(intent.slotUpdates) ? intent.slotUpdates : []).forEach((item) => {
    if (!item || !item.slotId) return;
    slotPatchMap[String(item.slotId)] = String(item.value || '');
  });
  next.slots = normalizeInteractSlotUpdates(next.slots, slotPatchMap);
  if (Array.isArray(intent.revisions) && intent.revisions.length) {
    next.revisions = next.revisions.concat(
      intent.revisions.map((text, index) => ({
        id: `rev-${next.revisions.length + index + 1}`,
        kind: 'global_instruction',
        text,
      })),
    );
  }
  next.awaitingProceedConfirmation =
    intent.proceed === true
      ? false
      : intent.applyChanges === true
        ? true
        : next.awaitingProceedConfirmation === true;
  return next;
}

function buildInteractMessageAssistantReply(intent) {
  const source = asPlainObject(intent);
  if (
    source.applyChanges === true &&
    source.proceed !== true &&
    source.cancel !== true
  ) {
    return 'Updating preview. Continue reviewing when it finishes.';
  }
  return (
    normalizeText(source.assistantReply) ||
    'Tell me what to amend, or say proceed if these inputs are fine.'
  );
}

async function interpretInteractUserMessage(
  requestId,
  request,
  interaction,
  userMessage,
  aiService,
) {
  const service =
    aiService && typeof aiService.requestChat === 'function' ? aiService : null;
  const text = normalizeText(userMessage);
  const simpleProceed = /^(?:yes|yep|ok|okay|proceed|go ahead|looks good|fine|ship it|publish it)\b/i.test(
    text,
  );
  const simpleCancel = /^(?:cancel|stop|never mind|dont proceed|don't proceed)\b/i.test(
    text,
  );
  if (!service) {
    if (simpleCancel) {
      return {
        assistantReply: 'Understood. I will cancel this step.',
        clarificationNeeded: false,
        applyChanges: false,
        proceed: false,
        cancel: true,
        slotUpdates: [],
        revisions: [],
      };
    }
    if (simpleProceed) {
      return {
        assistantReply: 'Understood. Proceeding with these inputs.',
        clarificationNeeded: false,
        applyChanges: false,
        proceed: true,
        cancel: false,
        slotUpdates: [],
        revisions: [],
      };
    }
    const fallback = buildInteractOperationsFromMessage(interaction, userMessage);
    const hasChanges = Array.isArray(fallback.operations) && fallback.operations.length > 0;
    return {
      assistantReply: hasChanges
        ? 'I updated the inputs I understood. If this is right, say proceed. Otherwise tell me what to change.'
        : 'I did not understand the change yet. Tell me exactly what to amend, or say proceed if the current inputs are fine.',
      clarificationNeeded: !hasChanges,
      applyChanges: hasChanges,
      proceed: false,
      cancel: false,
      slotUpdates: (fallback.operations || [])
        .filter((item) => item.type === 'slot_patch')
        .map((item) => ({
          slotId: String(item.slotId || ''),
          value: String(item.value || ''),
        })),
      revisions: (fallback.operations || [])
        .filter((item) => item.type === 'global_revision')
        .map((item) => String(item.text || '')),
    };
  }
  try {
    const raw = await service.requestChat(
      [
        { role: 'system', content: INTERACT_INTENT_SYSTEM_PROMPT },
        { role: 'user', content: buildInteractIntentContext(request, interaction, userMessage) },
      ],
      typeof service.buildQueueMeta === 'function'
        ? service.buildQueueMeta({
            formulaKind: INTERACT_CHAT_FORMULA_KIND,
            sourceCellId: normalizeText(request && request.cellId).toUpperCase(),
            triggerReason: 'interact-intent-parse',
            interaction: {
              requestId: normalizeId(requestId),
              sheetDocumentId: normalizeId(request && request.sheetDocumentId),
              activeSheetId: normalizeId(request && request.sheetId),
              sourceCellId: normalizeText(request && request.cellId).toUpperCase(),
              progressText: 'Review understanding updated',
            },
          })
        : {
            sheetDocumentId: normalizeId(request && request.sheetDocumentId),
            activeSheetId: normalizeId(request && request.sheetId),
            sourceCellId: normalizeText(request && request.cellId).toUpperCase(),
            formulaKind: INTERACT_CHAT_FORMULA_KIND,
            triggerReason: 'interact-intent-parse',
          },
    );
    return normalizeInteractIntentResult(
      raw,
      interaction,
      'Tell me what to amend, or say proceed if these inputs are fine.',
    );
  } catch (error) {
    const message =
      normalizeText(error && error.message ? error.message : error) ||
      'Assistant reply unavailable right now.';
    if (simpleCancel) {
      return {
        assistantReply: `Understood. I will cancel this step.\n${message}`,
        clarificationNeeded: false,
        applyChanges: false,
        proceed: false,
        cancel: true,
        slotUpdates: [],
        revisions: [],
      };
    }
    if (simpleProceed) {
      return {
        assistantReply: `Understood. Proceeding with these inputs.\n${message}`,
        clarificationNeeded: false,
        applyChanges: false,
        proceed: true,
        cancel: false,
        slotUpdates: [],
        revisions: [],
      };
    }
    return normalizeInteractIntentResult(null, interaction, `Assistant reply unavailable right now.\n${message}`);
  }
}

function mergeRuntimeWorkbook(documentWorkbookValue, runtimeWorkbookValue) {
  return mergeRuntimeWorkbookIntoDocumentWorkbook(
    documentWorkbookValue,
    runtimeWorkbookValue,
  );
}

function evaluateExpression(engine, sheetId, cellId, expression, options) {
  if (
    !engine ||
    typeof engine.createContext !== 'function' ||
    typeof engine.preprocessFormula !== 'function'
  ) {
    return '';
  }
  const source = String(expression || '').trim();
  if (!source) return '';
  const sheetKey = normalizeId(sheetId);
  const cellKey = normalizeText(cellId).toUpperCase();
  const existingOverrides =
    options &&
    options.virtualFormulaOverrides &&
    typeof options.virtualFormulaOverrides === 'object'
      ? options.virtualFormulaOverrides
      : {};
  const sheetOverrides =
    existingOverrides[sheetKey] && typeof existingOverrides[sheetKey] === 'object'
      ? existingOverrides[sheetKey]
      : {};
  const evaluationOptions = {
    ...(options && typeof options === 'object' ? options : {}),
    virtualFormulaOverrides: {
      ...existingOverrides,
      [sheetKey]: {
        ...sheetOverrides,
        [cellKey]: '=' + source,
      },
    },
  };
  const context = engine.createContext(sheetKey, cellKey, {}, evaluationOptions, {
    emptyMentionAsZero:
      typeof engine.shouldTreatEmptyMentionsAsZero === 'function'
        ? engine.shouldTreatEmptyMentionsAsZero(source)
        : false,
  });
  const processed = engine.preprocessFormula(source, cellKey);
  const fn = Function('context', 'with (context) { return (' + processed + '); }');
  return fn(context);
}

function parseDeferredFormulaCall(source) {
  const raw = String(source || '').trim().replace(/^=\s*/, '');
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(raw);
  if (!match) return null;
  return {
    source: raw,
    formulaName: normalizeText(match[1]).toUpperCase(),
  };
}

function extractDeferredActionLocalMentionCellIds(deferredAction) {
  const action = normalizeDeferredActionPayload(deferredAction);
  if (!action || !action.source) return [];
  return Array.from(
    new Set(
      Array.from(
        String(action.source || '').matchAll(/(^|[^A-Za-z0-9_])@([A-Za-z]+[0-9]+)/g),
      )
        .map((match) => normalizeText(match[2]).toUpperCase())
        .filter(Boolean),
    ),
  );
}

function buildDeferredActionMediaOverrideMap(request, deferredAction, mediaAttachment) {
  const current = normalizeRequestForClient(request);
  const action = normalizeDeferredActionPayload(deferredAction);
  const media =
    mediaAttachment && typeof mediaAttachment === 'object'
      ? mediaAttachment
      : null;
  const thumbnails = normalizeAttachmentThumbnails(media && media.thumbnails);
  if (!action || !action.source || !media) return {};
  const localMentionCellIds = extractDeferredActionLocalMentionCellIds(action);
  if (localMentionCellIds.length !== 1) return {};
  const sheetId = normalizeId(current.sheetId);
  const cellId = localMentionCellIds[0];
  if (!sheetId || !cellId) return {};
  return {
    [sheetId]: {
      [cellId]: buildAttachmentSourceValue({
        name: normalizeText(media.name),
        type: normalizeText(media.type),
        content: String(media.content == null ? '' : media.content),
        contentArtifactId: normalizeId(media.contentArtifactId),
        binaryArtifactId: normalizeId(media.binaryArtifactId),
        downloadUrl: normalizeText(media.downloadUrl || media.url),
        previewUrl: normalizeText(media.previewUrl || media.url),
        ...(thumbnails ? { thumbnails } : {}),
        generated: media.generated === true,
        generatedAs: normalizeText(media.generatedAs),
      }),
    },
  };
}

async function resolveDeferredActionFromWorkbookFormula(input) {
  const source = asPlainObject(input);
  const sheetDocumentId = normalizeId(source.sheetDocumentId);
  const sheetId = normalizeId(source.sheetId);
  const cellId = normalizeText(source.cellId).toUpperCase();
  if (!sheetDocumentId || !sheetId || !cellId) return null;

  const sheetDocument = await Sheets.findOneAsync(
    { _id: sheetDocumentId },
    { fields: { workbook: 1 } },
  );
  if (!sheetDocument) return null;

  const workbook = decodeWorkbookDocument(sheetDocument.workbook || {});
  const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
  const rawFormula = normalizeText(getCellSourceText(cell));
  const match = /^=\s*CONFIRM\s*\(([\s\S]*)\)\s*$/i.exec(rawFormula);
  if (!match) return null;

  const args = splitFormulaArgumentList(match[1] || '');
  if (args.length < 3) return null;
  const formulaSpec = parseDeferredFormulaCall(args[2]);
  if (!formulaSpec || !CHANNEL_DEFERRED_FORMULA_NAMES.has(formulaSpec.formulaName)) {
    return null;
  }
  return {
    kind: FORMULA_RESULT_KINDS.CHANNEL,
    source: formulaSpec.source,
    formulaName: formulaSpec.formulaName,
    preview: formulaSpec.formulaName.replace(/_/g, ' ').toLowerCase(),
  };
}

function hasDeferredActionResult(request) {
  const result = asPlainObject(request && request.result);
  return !!normalizeText(result.finalFormulaSource);
}

async function executeDeferredAction(request) {
  const current = normalizeRequestForClient(request);
  const deferredAction = normalizeDeferredActionPayload(
    current && current.payload && current.payload.deferredAction,
  );
  if (!deferredAction || !deferredAction.source) {
    return {
      finalValue: '',
      finalRawValue: '',
      finalDisplayValue: '',
      finalAttachment: null,
      finalFormulaSource: '',
      executionError: '',
    };
  }
  const formulaSpec = parseDeferredFormulaCall(
    deferredAction.source || deferredAction.formulaName,
  );
  if (!formulaSpec || !CHANNEL_DEFERRED_FORMULA_NAMES.has(formulaSpec.formulaName)) {
    throw new Error('Deferred CONFIRM action must be a supported channel formula');
  }

  const sheetDocument = await Sheets.findOneAsync(
    { _id: normalizeId(current.sheetDocumentId) },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!sheetDocument) {
    throw new Error('Workbook not found for deferred action');
  }

  const workbook = mergeRuntimeWorkbook(
    sheetDocument.workbook || {},
    sheetDocument.runtimeWorkbook || {},
  );
  const storageService = new StorageService(
    new WorkbookStorageAdapter(workbook, {
      sheetDocumentId: normalizeId(current.sheetDocumentId),
    }),
  );
  const aiService = {
    getMode() {
      return 'auto';
    },
    ask() {
      return '...';
    },
    list() {
      return ['...'];
    },
    askTable() {
      return [['...']];
    },
  };
  const cellIds = listWorkbookCellEntries(workbook).map(({ cellId }) =>
    String(cellId || '').toUpperCase(),
  );
  extractDeferredActionLocalMentionCellIds(deferredAction).forEach((cellId) => {
    const normalizedCellId = normalizeText(cellId).toUpperCase();
    if (!normalizedCellId || cellIds.includes(normalizedCellId)) return;
    cellIds.push(normalizedCellId);
  });
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    cellIds,
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');
  const virtualFormulaOverrides = await loadConfirmedActionOverridesForRun(current.runId);
  const payload = normalizeStoredPayload(current.payload);
  const mediaAttachment =
    payload.media &&
    payload.media.kind === CONTENT_KINDS.ATTACHMENT &&
    (payload.media.downloadUrl ||
      payload.media.previewUrl ||
      payload.media.url ||
      payload.media.binaryArtifactId)
      ? cloneJsonValue(payload.media)
      : null;
  const deferredActionMediaOverrides = buildDeferredActionMediaOverrideMap(
    current,
    deferredAction,
    mediaAttachment,
  );

  const runtimeMeta = {};
  evaluateExpression(
    formulaEngine,
    current.sheetId,
    current.cellId,
    deferredAction.source,
    {
      runtimeMeta,
      actionActorId: normalizeId(current.actorId) || 'local-user',
      virtualFormulaOverrides: {
        ...virtualFormulaOverrides,
        ...deferredActionMediaOverrides,
        [normalizeId(current.sheetId)]: {
          ...(virtualFormulaOverrides[normalizeId(current.sheetId)] || {}),
          ...(deferredActionMediaOverrides[normalizeId(current.sheetId)] || {}),
        },
      },
    },
  );
  const invocation = asPlainObject(runtimeMeta.channelFormulaInvocation);
  if (!isRuntimeInvocationPending(invocation) || !normalizeText(invocation.connectorId)) {
    throw new Error('Deferred CONFIRM action did not produce a channel invocation');
  }

  const channelResult = await resolveChannelFormulaInvocation({
    ...invocation,
    mediaAttachment,
    sheetDocumentId: normalizeId(current.sheetDocumentId),
    activeSheetId: normalizeId(current.sheetId),
    rootCellId: normalizeText(current.cellId).toUpperCase(),
  });
  const output = asPlainObject(channelResult);
  if (
    normalizeCellStatusCode(output.state, CELL_STATUSES.EMPTY) === CELL_STATUSES.FAILED ||
    normalizeText(output.error)
  ) {
    throw new Error(normalizeText(output.error) || 'Deferred action failed');
  }
  return {
    finalValue: String(output.computedValue == null ? '' : output.computedValue),
    finalRawValue: String(output.computedValue == null ? '' : output.computedValue),
    finalDisplayValue: normalizeText(output.displayValue),
    finalAttachment:
      output.attachment && typeof output.attachment === 'object'
        ? cloneJsonValue(output.attachment)
        : null,
    finalFormulaSource: deferredAction.source,
    executionError: '',
  };
}

async function ensureConfirmedDeferredActionResolved(request) {
  const current = normalizeRequestForClient(request);
  const deferredAction = normalizeDeferredActionPayload(
    current && current.payload && current.payload.deferredAction,
  );
  if (
    normalizeText(current.status).toLowerCase() !== ACTION_REQUEST_STATUSES.CONFIRMED ||
    normalizeText(current.kind).toLowerCase() !== ACTION_DECISIONS.CONFIRM ||
    !deferredAction ||
    !deferredAction.source ||
    hasDeferredActionResult(current)
  ) {
    return current;
  }
  const requestId = normalizeId(current._id);
  if (!requestId) return current;
  if (pendingDeferredActionExecutions.has(requestId)) {
    return pendingDeferredActionExecutions.get(requestId);
  }

  const execution = (async () => {
    try {
      const currentRunCheck = await checkActionRequestCellRunCurrent(current);
      if (!currentRunCheck.current) {
        throw new Error('Action request source cell changed before execution');
      }
      const deferredResult = await executeDeferredAction(current);
      await ActionRequests.updateAsync(requestId, {
        $set: {
          statusText: '',
          updatedAt: new Date(),
          result: {
            ...asPlainObject(current.result),
            booleanValue: true,
            finalValue: deferredResult.finalValue,
            finalRawValue: deferredResult.finalRawValue,
            finalDisplayValue: deferredResult.finalDisplayValue,
            finalAttachment: deferredResult.finalAttachment,
            finalFormulaSource: deferredResult.finalFormulaSource,
            executionError: '',
          },
        },
      });
    } catch (error) {
      const message =
        normalizeText(error && error.message ? error.message : error) ||
        RUNTIME_VALUE_MARKERS.ERROR;
      await ActionRequests.updateAsync(requestId, {
        $set: {
          statusText: '',
          updatedAt: new Date(),
          result: {
            ...asPlainObject(current.result),
            booleanValue: true,
            finalValue: RUNTIME_VALUE_MARKERS.ERROR,
            finalRawValue: RUNTIME_VALUE_MARKERS.ERROR,
            finalDisplayValue: message,
            finalAttachment: null,
            finalFormulaSource: deferredAction.source,
            executionError: message,
          },
        },
      });
    }
    const updated = await ActionRequests.findOneAsync(requestId);
    const normalizedUpdated = normalizeRequestForClient(updated || request);
    publishActionsEvent('actions.request.updated', {
      request: normalizedUpdated,
      reason: 'deferred-action-resolved',
    });
    return normalizedUpdated;
  })().finally(() => {
    pendingDeferredActionExecutions.delete(requestId);
  });
  pendingDeferredActionExecutions.set(requestId, execution);
  return execution;
}

function publishActionsEvent(type, payload = {}) {
  return publishServerEvent({
    type,
    scope: 'actions',
    payload,
  });
}

function normalizeRequestForClient(request) {
  const source = asPlainObject(request);
  const resolutionPolicy = buildResolutionPolicy(source.resolutionPolicy);
  const aggregate =
    source.aggregate && typeof source.aggregate === 'object'
      ? source.aggregate
      : {};
  return {
    _id: normalizeId(source._id),
    kind: normalizeText(source.kind) || ACTION_DECISIONS.CONFIRM,
    scope: normalizeText(source.scope) || 'cell-evaluation',
    sheetDocumentId: normalizeId(source.sheetDocumentId),
    sheetId: normalizeId(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    runId: normalizeId(source.runId),
    stepId: normalizeText(source.stepId),
    formulaName: normalizeText(source.formulaName).toUpperCase(),
    requestKey: normalizeText(source.requestKey),
    inputFingerprint: normalizeText(source.inputFingerprint),
    cellRunToken:
      source.cellRunToken && typeof source.cellRunToken === 'object'
        ? cloneJsonValue(source.cellRunToken)
        : null,
    status: normalizeText(source.status) || ACTION_REQUEST_STATUSES.PENDING,
    statusText: normalizeText(source.statusText),
    payload: normalizeStoredPayload(source.payload),
    resolutionPolicy,
    deliveryPolicy: buildDeliveryPolicy(source.deliveryPolicy, resolutionPolicy),
    aggregate: {
      approvalsCount: Math.max(0, Number(aggregate.approvalsCount) || 0),
      rejectionsCount: Math.max(0, Number(aggregate.rejectionsCount) || 0),
      pendingActorsCount: Math.max(0, Number(aggregate.pendingActorsCount) || 0),
      respondedActorsCount: Math.max(0, Number(aggregate.respondedActorsCount) || 0),
    },
    result:
      source.result && typeof source.result === 'object'
        ? {
            booleanValue:
              source.result.booleanValue === true
                ? true
                : source.result.booleanValue === false
                  ? false
                  : null,
            resolvedBy: normalizeId(source.result.resolvedBy),
            resolvedVia: normalizeText(source.result.resolvedVia),
            resolutionReason: normalizeText(source.result.resolutionReason),
            finalValue: String(source.result.finalValue == null ? '' : source.result.finalValue),
            finalRawValue: String(
              source.result.finalRawValue == null ? '' : source.result.finalRawValue,
            ),
            finalDisplayValue: String(
              source.result.finalDisplayValue == null
                ? ''
                : source.result.finalDisplayValue,
            ),
            finalPreviewKind: normalizeText(source.result.finalPreviewKind),
            finalAttachment:
              source.result.finalAttachment &&
              typeof source.result.finalAttachment === 'object'
                ? cloneJsonValue(source.result.finalAttachment)
                : null,
            finalFormulaSource: String(
              source.result.finalFormulaSource == null
                ? ''
                : source.result.finalFormulaSource,
            ),
            executionError: String(
              source.result.executionError == null
                ? ''
                : source.result.executionError,
            ),
          }
        : {
            booleanValue: null,
            resolvedBy: '',
            resolvedVia: '',
            resolutionReason: '',
            finalValue: '',
            finalRawValue: '',
            finalDisplayValue: '',
            finalPreviewKind: '',
            finalAttachment: null,
            finalFormulaSource: '',
            executionError: '',
          },
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
    resolvedAt: source.resolvedAt || null,
    supersededAt: source.supersededAt || null,
  };
}

function normalizeDeliveryForClient(delivery) {
  const source = asPlainObject(delivery);
  return {
    _id: normalizeId(source._id),
    requestId: normalizeId(source.requestId),
    targetType: normalizeText(source.targetType) || 'user',
    targetId: normalizeId(source.targetId),
    transport: normalizeText(source.transport) || 'inapp',
    status: normalizeText(source.status) || ACTION_DELIVERY_STATUSES.PENDING,
    channel: normalizeText(source.channel),
    actedBy: normalizeId(source.actedBy),
    actedAt: source.actedAt || null,
    deliveredAt: source.deliveredAt || null,
    failedAt: source.failedAt || null,
    lastError: normalizeText(source.lastError),
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
  };
}

function getActionRequestThreadKey(request) {
  const source = asPlainObject(request);
  return normalizeText(source.requestKey) || normalizeId(source._id);
}

function normalizeActionRequestMessageForClient(message) {
  const source = asPlainObject(message);
  return {
    _id: normalizeId(source._id),
    requestId: normalizeId(source.requestId),
    requestKey: normalizeText(source.requestKey),
    scope: normalizeText(source.scope) || 'cell-evaluation',
    sheetDocumentId: normalizeId(source.sheetDocumentId),
    sheetId: normalizeId(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    runId: normalizeId(source.runId),
    stepId: normalizeText(source.stepId),
    role: normalizeText(source.role) || 'assistant',
    kind: normalizeText(source.kind) || FORMULA_RESULT_KINDS.MESSAGE,
    text: normalizeText(source.text),
    source: normalizeText(source.source),
    externalId: normalizeText(source.externalId),
    sequence: Math.max(1, Number(source.sequence) || 1),
    payload:
      source.payload && typeof source.payload === 'object'
        ? cloneJsonValue(source.payload)
        : null,
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null,
  };
}

async function upsertActionRequestMessage(input) {
  const source = asPlainObject(input);
  const requestKey = normalizeText(source.requestKey);
  const externalId = normalizeText(source.externalId);
  if (!requestKey || !externalId) return null;
  const now = new Date();
  const doc = {
    requestId: normalizeId(source.requestId),
    requestKey,
    scope: normalizeText(source.scope) || 'cell-evaluation',
    sheetDocumentId: normalizeId(source.sheetDocumentId),
    sheetId: normalizeId(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    runId: normalizeId(source.runId),
    stepId: normalizeText(source.stepId),
    role: normalizeText(source.role) || 'assistant',
    kind: normalizeText(source.kind) || FORMULA_RESULT_KINDS.MESSAGE,
    text: normalizeText(source.text),
    source: normalizeText(source.source),
    externalId,
    sequence: Math.max(1, Number(source.sequence) || 1),
    payload:
      source.payload && typeof source.payload === 'object'
        ? cloneJsonValue(source.payload)
        : null,
    updatedAt: now,
  };
  const existing = await ActionRequestMessages.findOneAsync({
    requestKey,
    externalId,
  });
  if (existing) {
    await ActionRequestMessages.updateAsync(existing._id, {
      $set: doc,
    });
    return ActionRequestMessages.findOneAsync(existing._id);
  }
  const messageId = await ActionRequestMessages.insertAsync({
    ...doc,
    createdAt: source.createdAt || now,
  });
  return ActionRequestMessages.findOneAsync(messageId);
}

async function syncActionRequestMessagesFromRequest(request, reason = '') {
  const current = normalizeRequestForClient(request);
  if (!isInteractionRequestKind(current.kind) && !hasInteractionPayload(current)) {
    return [];
  }
  const payload = normalizeStoredPayload(current.payload);
  const interaction = normalizeInteractPayload(payload.interaction);
  const threadKey = getActionRequestThreadKey(current);
  if (!threadKey) return [];
  const synced = [];
  for (let index = 0; index < interaction.chat.length; index += 1) {
    const item = asPlainObject(interaction.chat[index]);
    const syncedMessage = await upsertActionRequestMessage({
      requestId: current._id,
      requestKey: threadKey,
      scope: current.scope,
      sheetDocumentId: current.sheetDocumentId,
      sheetId: current.sheetId,
      cellId: current.cellId,
      runId: current.runId,
      stepId: current.stepId,
      role: normalizeText(item.role) || 'assistant',
      kind: normalizeText(item.kind) || FORMULA_RESULT_KINDS.MESSAGE,
      text: normalizeText(item.text),
      source: 'payload.interaction.chat',
      externalId: normalizeText(item.id) || `chat:${index + 1}`,
      sequence: index + 1,
      payload: {
        reason: normalizeText(reason),
      },
      createdAt: item.createdAt || current.createdAt || new Date(),
    });
    if (syncedMessage) synced.push(normalizeActionRequestMessageForClient(syncedMessage));
  }
  return synced;
}

async function appendActionRequestSystemMessage(request, message) {
  const current = normalizeRequestForClient(request);
  const threadKey = getActionRequestThreadKey(current);
  const source = asPlainObject(message);
  if (!threadKey) return null;
  const latest = await ActionRequestMessages.findOneAsync(
    { requestKey: threadKey },
    { sort: { sequence: -1, createdAt: -1 } },
  );
  const nextSequence = Math.max(0, Number(latest && latest.sequence) || 0) + 1;
  const inserted = await upsertActionRequestMessage({
    requestId: current._id,
    requestKey: threadKey,
    scope: current.scope,
    sheetDocumentId: current.sheetDocumentId,
    sheetId: current.sheetId,
    cellId: current.cellId,
    runId: current.runId,
    stepId: current.stepId,
    role: normalizeText(source.role) || 'system',
    kind: normalizeText(source.kind) || 'system',
    text: normalizeText(source.text),
    source: normalizeText(source.source) || 'action-resolution',
    externalId: normalizeText(source.externalId) || `system:${nextSequence}`,
    sequence: nextSequence,
    payload:
      source.payload && typeof source.payload === 'object'
        ? source.payload
        : null,
    createdAt: source.createdAt || new Date(),
  });
  return inserted ? normalizeActionRequestMessageForClient(inserted) : null;
}

export async function listActionRequestMessages(input = {}) {
  const source = asPlainObject(input);
  const normalizedActorId = normalizeId(source.actorId) || 'local-user';
  const normalizedRequestId = normalizeId(source.requestId);
  let threadKey = normalizeText(source.requestKey);
  let request = null;
  if (normalizedRequestId) {
    request = await ActionRequests.findOneAsync(normalizedRequestId);
    if (!request) {
      throw new AppError('not-found', 'Action request not found');
    }
    threadKey = getActionRequestThreadKey(request);
  } else if (threadKey) {
    request = await findLatestRequestByKey(threadKey);
  }
  if (!threadKey) {
    throw new AppError('invalid-request', 'Action request id or request key is required');
  }
  if (request) {
    const eligibleActors = normalizeStringArray(
      request &&
        request.resolutionPolicy &&
        request.resolutionPolicy.eligibleActors,
    );
    if (eligibleActors.length && !eligibleActors.includes(normalizedActorId)) {
      throw new AppError('forbidden', 'Actor is not allowed to read this request thread');
    }
    await syncActionRequestMessagesFromRequest(request, 'list-messages');
  }
  const rows = await ActionRequestMessages.find(
    { requestKey: threadKey },
    { sort: { sequence: 1, createdAt: 1, _id: 1 } },
  ).fetchAsync();
  return rows.map((row) => normalizeActionRequestMessageForClient(row));
}

async function notifyResolutionHandlers(request) {
  const handlers = Array.from(resolutionHandlers || []);
  for (let index = 0; index < handlers.length; index += 1) {
    const handler = handlers[index];
    try {
      await handler(normalizeRequestForClient(request));
    } catch (error) {
      console.error('[actions] resolution handler failed', error);
    }
  }
}

export function registerActionRequestResolutionHandler(handler) {
  if (typeof handler !== 'function') return () => {};
  if (!resolutionHandlers) {
    resolutionHandlers = new Set();
  }
  resolutionHandlers.add(handler);
  return () => {
    resolutionHandlers.delete(handler);
  };
}

async function findLatestRequestByKey(requestKey) {
  if (!requestKey) return null;
  return ActionRequests.findOneAsync(
    {
      requestKey,
      status: {
        $in: [
          ACTION_REQUEST_STATUSES.PENDING,
          ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED,
          ACTION_REQUEST_STATUSES.CONFIRMED,
          ACTION_REQUEST_STATUSES.CANCELLED,
        ],
      },
    },
    { sort: { updatedAt: -1, createdAt: -1 } },
  );
}

function getResolvedStatusFromRequest(request) {
  const source = asPlainObject(request);
  const result = asPlainObject(source.result);
  const status = normalizeText(source.status).toLowerCase();
  if (
    status === ACTION_REQUEST_STATUSES.CONFIRMED ||
    status === ACTION_REQUEST_STATUSES.CANCELLED
  ) {
    return status;
  }
  if (result.booleanValue === true) return ACTION_REQUEST_STATUSES.CONFIRMED;
  if (result.booleanValue === false) return ACTION_REQUEST_STATUSES.CANCELLED;
  return '';
}

async function findReusableResolvedRequestByKey(requestKey, inputFingerprint) {
  if (!requestKey || !inputFingerprint) return null;
  const rows = await ActionRequests.find(
    {
      requestKey,
      status: {
        $in: [
          ACTION_REQUEST_STATUSES.CONFIRMED,
          ACTION_REQUEST_STATUSES.CANCELLED,
          ACTION_REQUEST_STATUSES.SUPERSEDED,
        ],
      },
    },
    { sort: { resolvedAt: -1, updatedAt: -1, createdAt: -1 }, limit: 20 },
  ).fetchAsync();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const resolvedStatus = getResolvedStatusFromRequest(row);
    if (!resolvedStatus) continue;
    const storedFingerprint = buildStoredPayloadFingerprint(row.payload);
    if (storedFingerprint !== inputFingerprint) continue;
    if (normalizeText(row.status).toLowerCase() === ACTION_REQUEST_STATUSES.SUPERSEDED) {
      await ActionRequests.updateAsync(row._id, {
        $set: {
          status: resolvedStatus,
          statusText: '',
          inputFingerprint,
          updatedAt: new Date(),
        },
        $unset: {
          supersededAt: '',
        },
      });
      return ActionRequests.findOneAsync(row._id);
    }
    if (normalizeText(row.inputFingerprint) !== inputFingerprint) {
      await ActionRequests.updateAsync(row._id, {
        $set: {
          inputFingerprint,
          updatedAt: new Date(),
        },
      });
      return ActionRequests.findOneAsync(row._id);
    }
    return row;
  }
  return null;
}

async function findRuntimeInteractionWaitStep(runId) {
  const normalizedRunId = normalizeId(runId);
  if (!normalizedRunId) return null;
  return (
    (await VirtualFormulaRunSteps.findOneAsync(
      { runId: normalizedRunId, status: VIRTUAL_FORMULA_RUN_STATUSES.WAITING },
      { sort: { updatedAt: -1, createdAt: -1 } },
    )) ||
    (await VirtualFormulaRunSteps.findOneAsync(
      { runId: normalizedRunId, stepId: 'await-external' },
      { sort: { updatedAt: -1, createdAt: -1 } },
    )) ||
    null
  );
}

async function syncRuntimeInteractionControlState(request, interaction, statusText = '') {
  const normalizedRequest = normalizeRequestForClient(request);
  const current = normalizeInteractPayload(interaction);
  if (!isRuntimeControlledInteraction(current)) return null;
  const control = asPlainObject(current.control);
  const runId = normalizeId(control.runId);
  if (!runId) return null;
  const waitStep = await findRuntimeInteractionWaitStep(runId);
  if (!waitStep) return null;
  const output = asPlainObject(waitStep.output);
  const pendingInvocation = asPlainObject(output.pendingInvocation);
  await VirtualFormulaRunSteps.updateAsync(waitStep._id, {
    $set: {
      output: {
        ...output,
        pendingInvocation: {
          ...pendingInvocation,
          interaction: current,
        },
      },
      updatedAt: new Date(),
    },
  });
  if (statusText) {
    await VirtualFormulaRuns.updateAsync(runId, {
      $set: {
        statusText: normalizeText(statusText),
        updatedAt: new Date(),
      },
    });
  }
  publishActionsEvent('actions.request.updated', {
    request: normalizedRequest,
    reason: 'runtime-interaction-sync',
  });
  return true;
}

async function finalizeRuntimeInteractionControl(request, decision) {
  const normalizedRequest = normalizeRequestForClient(request);
  const payload = normalizeStoredPayload(normalizedRequest.payload);
  const interaction = normalizeInteractPayload(payload.interaction);
  if (!isRuntimeControlledInteraction(interaction)) return null;
  const control = asPlainObject(interaction.control);
  const runId = normalizeId(control.runId);
  if (!runId) return null;
  const normalizedDecision = normalizeText(decision).toLowerCase();
  if (normalizedDecision === ACTION_DECISIONS.CONFIRM) {
    return resumeVirtualFormulaRunById(runId, {
      statusText: 'Interaction confirmed',
      output: {
        waiting: false,
        ready: true,
        interactionResolution: {
          decision: ACTION_DECISIONS.CONFIRM,
          interaction,
          requestId: normalizeId(normalizedRequest._id),
        },
      },
    });
  }
  if (normalizedDecision === ACTION_DECISIONS.CANCEL) {
    return failVirtualFormulaRunById(runId, {
      statusText: 'Interaction cancelled',
      error: 'Cancelled by user',
      output: {
        cancelled: true,
        interactionResolution: {
          decision: ACTION_DECISIONS.CANCEL,
          interaction,
          requestId: normalizeId(normalizedRequest._id),
        },
      },
    });
  }
  return null;
}

async function finalizeLinkedVirtualFormulaRunRequest(request, decision) {
  const normalizedRequest = normalizeRequestForClient(request);
  const payload = normalizeStoredPayload(normalizedRequest.payload);
  const interaction = normalizeInteractPayload(payload.interaction);
  if (isRuntimeControlledInteraction(interaction)) return null;

  const runId = normalizeId(normalizedRequest.runId);
  if (!runId) return null;

  const normalizedDecision = normalizeText(decision).toLowerCase();
  if (normalizedDecision === ACTION_DECISIONS.CONFIRM) {
    return resumeVirtualFormulaRunById(runId, {
      statusText: 'Confirmation received',
      reopenWaitStep: true,
      output: {
        waiting: false,
        ready: true,
        interactionResolution: {
          decision: ACTION_DECISIONS.CONFIRM,
          requestId: normalizeId(normalizedRequest._id),
        },
      },
    });
  }
  if (normalizedDecision === ACTION_DECISIONS.CANCEL) {
    return failVirtualFormulaRunById(runId, {
      statusText: 'Confirmation cancelled',
      error: 'Cancelled by user',
      output: {
        cancelled: true,
        interactionResolution: {
          decision: ACTION_DECISIONS.CANCEL,
          requestId: normalizeId(normalizedRequest._id),
        },
      },
    });
  }
  return null;
}

export async function loadConfirmedActionOverridesForRun(runId) {
  const normalizedRunId = normalizeId(runId);
  if (!normalizedRunId) return {};
  const requests = await ActionRequests.find(
    {
      runId: normalizedRunId,
      status: ACTION_REQUEST_STATUSES.CONFIRMED,
    },
    { sort: { updatedAt: -1, createdAt: -1 } },
  ).fetchAsync();
  const overrides = {};
  requests.forEach((request) => {
    const source = asPlainObject(request);
    const sheetId = normalizeId(source.sheetId);
    const cellId = normalizeText(source.cellId).toUpperCase();
    if (!sheetId || !cellId) return;
    const result = asPlainObject(source.result);
    const value = String(
      Object.prototype.hasOwnProperty.call(result, 'finalRawValue')
        ? result.finalRawValue
        : Object.prototype.hasOwnProperty.call(result, 'finalValue')
          ? result.finalValue
          : '',
    );
    if (!value || value === RUNTIME_VALUE_MARKERS.ERROR) return;
    if (!overrides[sheetId]) overrides[sheetId] = {};
    if (!Object.prototype.hasOwnProperty.call(overrides[sheetId], cellId)) {
      overrides[sheetId][cellId] = value;
    }
  });
  return overrides;
}

function deriveInvocationArgsFromInteraction(existingArgs, interaction) {
  const nextArgs = Array.isArray(existingArgs) ? existingArgs.slice() : [];
  const current = normalizeInteractPayload(interaction);
  let changed = false;
  current.slots.forEach((slot) => {
    const item = asPlainObject(slot);
    const slotId = normalizeText(item.id);
    const match = /^arg:(\d+)$/i.exec(slotId);
    if (!match) return;
    const index = Number(match[1]);
    if (!Number.isInteger(index) || index < 0) return;
    const nextValue = String(
      Object.prototype.hasOwnProperty.call(item, 'effectiveValue')
        ? item.effectiveValue
        : item.baseValue,
    );
    if (String(nextArgs[index] == null ? '' : nextArgs[index]) === nextValue) {
      return;
    }
    nextArgs[index] = nextValue;
    changed = true;
  });
  return changed ? nextArgs : Array.isArray(existingArgs) ? existingArgs.slice() : [];
}

async function rerunRuntimeInteractionControl(request, interaction, actorId) {
  const normalizedRequest = normalizeRequestForClient(request);
  const current = normalizeInteractPayload(interaction);
  if (!isRuntimeControlledInteraction(current)) return normalizeRequestForClient(request);
  const control = asPlainObject(current.control);
  const runId = normalizeId(control.runId);
  if (!runId) return normalizeRequestForClient(request);

  const run = await VirtualFormulaRuns.findByIdAsync(runId);
  if (!run) return normalizeRequestForClient(request);

  const nextInvocationArgs = deriveInvocationArgsFromInteraction(
    run.invocationArgs,
    current,
  );
  await VirtualFormulaRuns.updateAsync(runId, {
    $set: {
      invocationArgs: nextInvocationArgs,
      statusText: 'Re-running with updated inputs',
      updatedAt: new Date(),
    },
  });

  const resumedRun = await resumeVirtualFormulaRunById(runId, {
    statusText: 'Re-running with updated inputs',
    reopenWaitStep: true,
    output: {
      waiting: false,
      ready: true,
      interactionResolution: {
        decision: 'rerun',
        interaction: current,
        actorId: normalizeId(actorId) || 'local-user',
        requestId: normalizeId(normalizedRequest._id),
      },
    },
  });

  await materializePendingActionRequestsForActor(actorId, {
    sheetDocumentId: normalizedRequest.sheetDocumentId,
    sheetId: normalizedRequest.sheetId,
    cellId: normalizedRequest.cellId,
  });

  const latest =
    (await findLatestRequestByKey(normalizeText(normalizedRequest.requestKey))) ||
    (await ActionRequests.findOneAsync(normalizeId(normalizedRequest._id)));

  if (
    resumedRun &&
    !isVirtualFormulaRunStatus(resumedRun, VIRTUAL_FORMULA_RUN_STATUSES.WAITING) &&
    latest &&
    [ACTION_REQUEST_STATUSES.PENDING, ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED].includes(normalizeText(latest.status).toLowerCase())
  ) {
    const rerunStatus = normalizeVirtualFormulaRunStatus(resumedRun);
    await ActionRequests.updateAsync(latest._id, {
      $set: {
        status: ACTION_REQUEST_STATUSES.PENDING,
        statusText:
          rerunStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED
            ? normalizeText(resumedRun.error) || 'Update preview'
            : runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
        updatedAt: new Date(),
        aggregate: {
          ...asPlainObject(latest.aggregate),
          pendingActorsCount: Math.max(
            1,
            Number(asPlainObject(latest.aggregate).pendingActorsCount) || 1,
          ),
        },
        result: {
          ...asPlainObject(latest.result),
          booleanValue: null,
          resolvedBy: '',
          resolvedVia: '',
          resolutionReason: '',
          executionError:
            rerunStatus === VIRTUAL_FORMULA_RUN_STATUSES.FAILED
              ? normalizeText(resumedRun.error)
              : '',
        },
      },
      $unset: {
        resolvedAt: '',
      },
    });
    const refreshed = await ActionRequests.findOneAsync(latest._id);
    if (refreshed) {
      await syncActionRequestMessagesFromRequest(refreshed, 'runtime-rerun-preview');
      publishActionsEvent('actions.request.updated', {
        request: normalizeRequestForClient(refreshed),
        reason: 'runtime-rerun-preview',
      });
    }
    return normalizeRequestForClient(refreshed || latest);
  }

  return normalizeRequestForClient(latest || normalizedRequest);
}

async function supersedeRequestsForKey(requestKey) {
  if (!requestKey) return 0;
  const updatedCount = await ActionRequests.updateAsync(
    {
      requestKey,
      status: {
        $in: [
          ACTION_REQUEST_STATUSES.PENDING,
          ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED,
        ],
      },
    },
    {
      $set: {
        status: ACTION_REQUEST_STATUSES.SUPERSEDED,
        supersededAt: new Date(),
      },
    },
    { multi: true },
  );
  await ActionDeliveries.updateAsync(
    {
      requestKey,
      status: {
        $in: [
          ACTION_DELIVERY_STATUSES.PENDING,
          ACTION_DELIVERY_STATUSES.DELIVERED,
        ],
      },
    },
    {
      $set: {
        status: ACTION_DELIVERY_STATUSES.SUPERSEDED,
        supersededAt: new Date(),
      },
    },
    { multi: true },
  );
  return updatedCount;
}

async function reconcilePendingRuntimeActionRequests(rows) {
  const sourceRows = Array.isArray(rows) ? rows : [];
  const nextRows = [];
  for (let index = 0; index < sourceRows.length; index += 1) {
    const row = sourceRows[index];
    const runId = normalizeId(row && row.runId);
    if (!runId) {
      const workbook = await loadMergedWorkbookForActionSource(row);
      const cell = workbook
        ? getWorkbookCellRecord(
            workbook,
            normalizeId(row && row.sheetId),
            normalizeText(row && row.cellId).toUpperCase(),
          )
        : null;
      const raw = getCellSourceText(cell);
      const staleDirectInteraction = !!(
        isInteractionRequestKind(row && row.kind) &&
        /^=/.test(String(raw || '').trim()) &&
        !/(^|[^A-Za-z0-9_])(CONFIRM|INTERACT)\s*\(/i.test(String(raw || ''))
      );
      const currentRunCheck = await checkActionRequestCellRunCurrent(
        normalizeRequestForClient(row),
      );
      if (staleDirectInteraction || !currentRunCheck.current) {
        await ActionRequests.updateAsync(row._id, {
          $set: {
            status: ACTION_REQUEST_STATUSES.SUPERSEDED,
            statusText: staleDirectInteraction
              ? 'Source cell no longer has a direct confirmation'
              : 'Source cell changed before confirmation',
            supersededAt: new Date(),
            updatedAt: new Date(),
          },
        });
        await ActionDeliveries.updateAsync(
          {
            requestId: normalizeId(row._id),
            status: {
              $in: [
                ACTION_DELIVERY_STATUSES.PENDING,
                ACTION_DELIVERY_STATUSES.DELIVERED,
              ],
            },
          },
          {
            $set: {
              status: ACTION_DELIVERY_STATUSES.SUPERSEDED,
              supersededAt: new Date(),
              updatedAt: new Date(),
            },
          },
          { multi: true },
        );
        const updated = await ActionRequests.findOneAsync(row._id);
        publishActionsEvent('actions.request.updated', {
          request: normalizeRequestForClient(updated || row),
          reason: 'stale-cell-run',
        });
        continue;
      }
      nextRows.push(row);
      continue;
    }
    const run = await VirtualFormulaRuns.findByIdAsync(runId);
    if (!run || !isVirtualFormulaRunStatus(run, VIRTUAL_FORMULA_RUN_STATUSES.WAITING)) {
      await ActionRequests.updateAsync(row._id, {
        $set: {
          status: ACTION_REQUEST_STATUSES.SUPERSEDED,
          statusText: 'Runtime run is no longer waiting for confirmation',
          supersededAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await ActionDeliveries.updateAsync(
        {
          requestId: normalizeId(row._id),
          status: {
            $in: [
              ACTION_DELIVERY_STATUSES.PENDING,
              ACTION_DELIVERY_STATUSES.DELIVERED,
            ],
          },
        },
        {
          $set: {
            status: ACTION_DELIVERY_STATUSES.SUPERSEDED,
            supersededAt: new Date(),
            updatedAt: new Date(),
          },
        },
        { multi: true },
      );
      const updated = await ActionRequests.findOneAsync(row._id);
      publishActionsEvent('actions.request.updated', {
        request: normalizeRequestForClient(updated || row),
        reason: 'runtime-run-not-waiting',
      });
      continue;
    }

    const runStatusText = normalizeText(run.statusText);
    if (isInteractionRequestKind(row && row.kind)) {
      const waitStep = await findRuntimeInteractionWaitStep(runId);
      const pendingInvocation = asPlainObject(asPlainObject(waitStep && waitStep.output).pendingInvocation);
      const payload = asPlainObject(row.payload);
      const interaction = payload.interaction;
      if (interaction && typeof interaction === 'object') {
        const hydratedInteraction = hydrateInteractionPreviewFromRunOutput(
          interaction,
          run,
          pendingInvocation,
        );
        const currentPreview = normalizeInteractionPreview(interaction.preview);
        const hydratedPreview = normalizeInteractionPreview(hydratedInteraction.preview);
        if (
          JSON.stringify(currentPreview) !== JSON.stringify(hydratedPreview)
        ) {
          await ActionRequests.updateAsync(row._id, {
            $set: {
              payload: {
                ...payload,
                interaction: hydratedInteraction,
              },
              updatedAt: new Date(),
            },
          });
          const updated = await ActionRequests.findOneAsync(row._id);
          if (updated) {
            publishActionsEvent('actions.request.updated', {
              request: normalizeRequestForClient(updated),
              reason: 'runtime-preview-sync',
            });
            nextRows.push(updated);
            continue;
          }
        }
      }
    }
    if (runStatusText && normalizeText(row.statusText) !== runStatusText) {
      await ActionRequests.updateAsync(row._id, {
        $set: {
          statusText: runStatusText,
          updatedAt: new Date(),
        },
      });
      const updated = await ActionRequests.findOneAsync(row._id);
      if (updated) {
        publishActionsEvent('actions.request.updated', {
          request: normalizeRequestForClient(updated),
          reason: 'runtime-run-status-sync',
        });
        nextRows.push(updated);
        continue;
      }
    }
    nextRows.push(row);
  }
  return nextRows;
}

async function ensureActionDeliveriesForRequest(request) {
  const current = normalizeRequestForClient(request);
  const transports = normalizeStringArray(
    current.deliveryPolicy && current.deliveryPolicy.transports,
  );
  const eligibleActors = normalizeStringArray(
    current.resolutionPolicy && current.resolutionPolicy.eligibleActors,
  );
  const normalizedTransports = transports.length ? transports : ['inapp'];
  const now = new Date();

  for (let actorIndex = 0; actorIndex < eligibleActors.length; actorIndex += 1) {
    const actorId = eligibleActors[actorIndex];
    for (let transportIndex = 0; transportIndex < normalizedTransports.length; transportIndex += 1) {
      const transport = normalizedTransports[transportIndex];
      const existing = await ActionDeliveries.findOneAsync({
        requestId: current._id,
        targetType: 'user',
        targetId: actorId,
        transport,
      });
      if (existing) continue;
      await ActionDeliveries.insertAsync({
        requestId: current._id,
        requestKey: current.requestKey,
        targetType: 'user',
        targetId: actorId,
        transport,
        status: transport === 'inapp' ? 'delivered' : 'pending',
        channel: '',
        actedBy: '',
        actedAt: null,
        deliveredAt: transport === 'inapp' ? now : null,
        failedAt: null,
        lastError: '',
      });
    }
  }
}

async function markActionDeliveriesActed(requestId, actorId, channel) {
  const normalizedRequestId = normalizeId(requestId);
  const normalizedActorId = normalizeId(actorId);
  if (!normalizedRequestId || !normalizedActorId) return;
  await ActionDeliveries.updateAsync(
    {
      requestId: normalizedRequestId,
      targetType: 'user',
      targetId: normalizedActorId,
      status: {
        $in: [
          ACTION_DELIVERY_STATUSES.PENDING,
          ACTION_DELIVERY_STATUSES.DELIVERED,
        ],
      },
    },
    {
      $set: {
        status: ACTION_DELIVERY_STATUSES.ACTED,
        channel: normalizeText(channel),
        actedBy: normalizedActorId,
        actedAt: new Date(),
      },
    },
    { multi: true },
  );
}

function buildWorkbookFormulaEngine(workbookData) {
  const workbook = decodeWorkbookDocument(workbookData || {});
  const storageService = new StorageService(
    new WorkbookStorageAdapter(workbook),
  );
  const aiStub = {
    getMode() {
      return 'auto';
    },
    ask() {
      return '...';
    },
    list() {
      return ['...'];
    },
    askTable() {
      return [['...']];
    },
  };
  const cellIds = listWorkbookCellEntries(workbook).map(({ cellId }) =>
    String(cellId || '').toUpperCase(),
  );
  return {
    workbook,
    formulaEngine: new FormulaEngine(
      storageService,
      aiStub,
      () => workbook.tabs || [],
      cellIds,
    ),
  };
}

const pendingInteractRefreshes = new Map();

function buildInteractionStateByCell(request) {
  const source = asPlainObject(request);
  const payload = asPlainObject(source.payload);
  const interaction = normalizeInteractPayload(payload.interaction);
  return {
    [normalizeId(source.sheetId)]: {
      [normalizeText(source.cellId).toUpperCase()]: {
        slotOverrides: interaction.slots.reduce((acc, slot) => {
          const current = slot && typeof slot === 'object' ? slot : null;
          if (!current || !current.id) return acc;
          if (
            Object.prototype.hasOwnProperty.call(current, 'effectiveValue') &&
            String(current.effectiveValue || '') !== String(current.baseValue || '')
          ) {
            acc[String(current.id)] = String(current.effectiveValue || '');
          }
          return acc;
        }, {}),
        revisions: Array.isArray(interaction.revisions) ? interaction.revisions : [],
        chat: Array.isArray(interaction.chat) ? interaction.chat : [],
        iteration: Math.max(1, Number(interaction.preview.iteration) || 1),
        preview: interaction.preview,
      },
    },
  };
}

async function resolveInteractionCurrentWebsiteHtml(interaction) {
  const current = normalizeInteractPayload(interaction);
  const preview = normalizeInteractionPreview(current.preview);
  let attachment = asPlainObject(preview.attachment);
  if (!Object.keys(attachment).length) {
    attachment =
      parseAttachmentSourceValue(preview.rawValue) ||
      parseAttachmentSourceValue(preview.value) ||
      {};
  }
  if (!attachment || !Object.keys(attachment).length) return '';
  const type = normalizeText(attachment.type).toLowerCase();
  const generatedAs = normalizeText(attachment.generatedAs).toUpperCase();
  if (generatedAs !== 'WEBSITE' && type.indexOf('text/html') !== 0) return '';
  const inlineContent = String(attachment.content || '').trim();
  if (inlineContent) return inlineContent;
  const contentArtifactId = normalizeText(attachment.contentArtifactId);
  if (!contentArtifactId) return '';
  try {
    return String((await getArtifactText(contentArtifactId)) || '').trim();
  } catch (_error) {
    return '';
  }
}

function normalizeInteractSlotUpdates(slots, updates) {
  const nextSlots = Array.isArray(slots)
    ? slots.map((slot) => cloneJsonValue(slot)).filter(Boolean)
    : [];
  const patchMap = asPlainObject(updates);
  nextSlots.forEach((slot) => {
    if (!slot || !slot.id) return;
    if (!Object.prototype.hasOwnProperty.call(patchMap, String(slot.id))) return;
    slot.effectiveValue = String(patchMap[String(slot.id)] == null ? '' : patchMap[String(slot.id)]);
  });
  return nextSlots;
}

function appendInteractionChatMessage(interaction, message) {
  const next = normalizeInteractPayload(interaction);
  const normalized = normalizeChatMessage(
    message,
    `msg-${next.chat.length + 1}`,
  );
  if (!normalized) return next;
  next.chat = next.chat.concat([normalized]);
  return next;
}

function buildInteractOperationsFromMessage(interaction, messageText) {
  const nextInteraction = normalizeInteractPayload(interaction);
  const text = normalizeText(messageText);
  const operations = [];
  if (!text) {
    return { operations, interaction: nextInteraction };
  }
  let matchedSlot = false;
  const colonMatch = /^([^:=]+)\s*[:=]\s*(.+)$/.exec(text);
  if (colonMatch) {
    const label = normalizeText(colonMatch[1]);
    const value = String(colonMatch[2] || '').trim();
    const slot = nextInteraction.slots.find((item) => {
      const current = item && typeof item === 'object' ? item : null;
      if (!current) return false;
      return (
        normalizeText(current.id).toLowerCase() === label.toLowerCase() ||
        normalizeText(current.label).toLowerCase() === label.toLowerCase()
      );
    });
    if (slot && value) {
      slot.effectiveValue = value;
      operations.push({
        type: 'slot_patch',
        slotId: String(slot.id || ''),
        value,
      });
      matchedSlot = true;
    }
  }
  if (!matchedSlot) {
    nextInteraction.revisions = nextInteraction.revisions.concat([
      {
        id: `rev-${nextInteraction.revisions.length + 1}`,
        kind: 'global_instruction',
        text,
      },
    ]);
    operations.push({
      type: 'global_revision',
      text,
    });
  }
  return { operations, interaction: nextInteraction };
}

async function buildLiveInteractFormulaEngine(requestId, request, onInvalidate) {
  const source = asPlainObject(request);
  const sheetDocumentId = normalizeId(source.sheetDocumentId);
  const sheetDoc = await Sheets.findOneAsync(
    { _id: sheetDocumentId },
    { fields: { workbook: 1 } },
  );
  const workbook = decodeWorkbookDocument(sheetDoc && sheetDoc.workbook);
  const storageService = new StorageService(
    new WorkbookStorageAdapter(workbook),
  );
  const aiService = new AIService(
    storageService,
    async (queueMeta) => {
      const interactionMeta =
        queueMeta &&
        queueMeta.interaction &&
        typeof queueMeta.interaction === 'object'
          ? queueMeta.interaction
          : {};
      if (typeof onInvalidate === 'function') {
        await onInvalidate({
          requestId,
          queueMeta,
          message:
            normalizeText(interactionMeta.progressText) || 'Preview updated',
        });
      }
    },
    {
      sheetDocumentId,
      getActiveSheetId: () => normalizeId(source.sheetId),
    },
  );
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    listWorkbookCellEntries(workbook).map(({ cellId }) =>
      String(cellId || '').toUpperCase(),
    ),
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');
  return {
    workbook,
    storageService,
    formulaEngine,
    aiService,
  };
}

async function evaluateInteractRequestPreview(requestId, request, options = {}) {
  const source = asPlainObject(request);
  const payload = asPlainObject(source.payload);
  const interaction = normalizeInteractPayload(payload.interaction);
  const live = await buildLiveInteractFormulaEngine(
    requestId,
    request,
    options.onInvalidate,
  );
  const runtimeMeta = {};
  let evaluatedValue = '';
  try {
    const interactionStateByCell = buildInteractionStateByCell({
      ...source,
      payload: {
        ...payload,
        interaction,
      },
    });
    const stateSheetId = normalizeId(source.sheetId);
    const stateCellId = normalizeText(source.cellId).toUpperCase();
    const sheetState = interactionStateByCell[stateSheetId];
    const state =
      sheetState && typeof sheetState === 'object' ? sheetState[stateCellId] : null;
    if (state) {
      state.currentHtml = await resolveInteractionCurrentWebsiteHtml(interaction);
    }
    evaluatedValue = live.formulaEngine.evaluateCell(
      normalizeId(source.sheetId),
      normalizeText(source.cellId).toUpperCase(),
      {},
      {
        runtimeMeta,
        actionActorId: normalizeId(source.actorId) || 'local-user',
        forceRefreshAI: options.forceRefreshAI === true,
        manualTriggerAI: true,
        interactionStateByCell,
        interactionQueueMeta: {
          requestId,
          sheetDocumentId: normalizeId(source.sheetDocumentId),
          activeSheetId: normalizeId(source.sheetId),
          sourceCellId: normalizeText(source.cellId).toUpperCase(),
          progressText: 'Preview updated',
        },
      },
    );
  } catch (error) {
    const message =
      normalizeText(error && error.message ? error.message : error) ||
      'Preview failed';
    return {
      aiService: live.aiService,
      interaction: {
        ...interaction,
        preview: normalizeInteractionPreview({
          ...(interaction.preview && typeof interaction.preview === 'object'
            ? interaction.preview
            : {}),
          status: ATTACHMENT_CONTENT_STATUSES.ERROR,
          kind: CONTENT_KINDS.TEXT,
          displayValue: message,
          value: '',
          rawValue: '',
          pending: false,
        }),
      },
      statusText: message,
    };
  }
  const invocation = asPlainObject(runtimeMeta.actionFormulaInvocation);
  if (!Object.keys(invocation).length) {
    const progressText =
      normalizeText(runtimeMeta.displayValue) ||
      (normalizeText(evaluatedValue) === '...' ? runtimeStatusText(RUNTIME_STATUS_CODES.BUILD_PREVIEW) : '');
    if (progressText) {
      const nextInteraction = normalizeInteractPayload(interaction);
      nextInteraction.preview = normalizeInteractionPreview({
        ...(nextInteraction.preview && typeof nextInteraction.preview === 'object'
          ? nextInteraction.preview
          : {}),
        status: ATTACHMENT_CONTENT_STATUSES.READY,
        kind: CONTENT_KINDS.TEXT,
        displayValue: progressText,
        value: '',
        rawValue: '',
        attachment: null,
        pending: true,
      });
      return {
        aiService: live.aiService,
        interaction: nextInteraction,
        statusText: progressText,
      };
    }
  }
  const nextInteraction = normalizeInteractPayload(
    invocation.interactionSpec || interaction,
  );
  nextInteraction.awaitingProceedConfirmation =
    interaction.awaitingProceedConfirmation === true;
  if (!nextInteraction.preview || !nextInteraction.preview.kind) {
    nextInteraction.preview = normalizeInteractionPreview(
      buildInteractPreviewFromValue(live.formulaEngine, ''),
    );
  }
  return {
    aiService: live.aiService,
    interaction: nextInteraction,
    statusText:
      isRuntimePreviewPending(nextInteraction.preview)
        ? normalizeText(nextInteraction.preview.displayValue) || 'Generating preview'
        : runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
  };
}

function scheduleInteractRequestRefresh(requestId, reason = '') {
  const normalizedRequestId = normalizeId(requestId);
  if (!normalizedRequestId) return Promise.resolve(null);
  const previous = pendingInteractRefreshes.get(normalizedRequestId) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      const current = await ActionRequests.findOneAsync(normalizedRequestId);
      if (!current) return null;
      const normalizedCurrent = normalizeRequestForClient(current);
      if (!isInteractionRequestKind(normalizedCurrent.kind) && !hasInteractionPayload(normalizedCurrent)) {
        return normalizedCurrent;
      }
      const currentRunCheck = await checkActionRequestCellRunCurrent(normalizedCurrent);
      if (!currentRunCheck.current) {
        await ActionRequests.updateAsync(normalizedRequestId, {
          $set: {
            status: ACTION_REQUEST_STATUSES.SUPERSEDED,
            statusText: 'Source cell changed before preview refresh',
            supersededAt: new Date(),
            updatedAt: new Date(),
          },
        });
        const updated = await ActionRequests.findOneAsync(normalizedRequestId);
        const normalizedUpdated = normalizeRequestForClient(updated || current);
        publishActionsEvent('actions.request.updated', {
          request: normalizedUpdated,
          reason: 'stale-cell-run',
        });
        return normalizedUpdated;
      }
      const previewResult = await evaluateInteractRequestPreview(
        normalizedRequestId,
        normalizedCurrent,
        {
          forceRefreshAI: false,
          onInvalidate: async ({ message }) => {
            const refreshed = await ActionRequests.findOneAsync(normalizedRequestId);
            if (!refreshed) return;
            const refreshedPayload = asPlainObject(refreshed.payload);
            const nextInteraction = appendInteractionChatMessage(
              refreshedPayload.interaction,
              {
                role: 'assistant',
                kind: 'progress',
                text: normalizeText(message) || 'Preview updated',
              },
            );
            await ActionRequests.updateAsync(normalizedRequestId, {
              $set: {
                payload: {
                  ...normalizeStoredPayload(refreshedPayload),
                  interaction: nextInteraction,
                },
                statusText:
                  isRuntimePreviewPending(nextInteraction.preview)
                    ? normalizeText(nextInteraction.preview.displayValue) || 'Generating preview'
                    : runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
              },
            });
            const updated = await ActionRequests.findOneAsync(normalizedRequestId);
            await syncActionRequestMessagesFromRequest(updated || refreshed, 'runtime-progress');
            publishActionsEvent('actions.request.updated', {
              request: normalizeRequestForClient(updated || refreshed),
              reason: 'runtime-progress',
            });
            return scheduleInteractRequestRefresh(normalizedRequestId, 'runtime-progress');
          },
        },
      );
      const payload = normalizeStoredPayload(current.payload);
      const interactionWithAssistant = ensureInteractAssistantOpener(
        previewResult.interaction,
      );
      const nextPayload = {
        ...payload,
        interaction: interactionWithAssistant,
      };
      await ActionRequests.updateAsync(normalizedRequestId, {
        $set: {
          payload: nextPayload,
          statusText: previewResult.statusText,
          updatedAt: new Date(),
        },
      });
      const updated = await ActionRequests.findOneAsync(normalizedRequestId);
      const normalizedUpdated = normalizeRequestForClient(updated || current);
      await syncActionRequestMessagesFromRequest(updated || current, reason || 'preview-refresh');
      publishActionsEvent('actions.request.updated', {
        request: normalizedUpdated,
        reason: normalizeText(reason) || 'preview-refresh',
      });
      return normalizedUpdated;
    });
  pendingInteractRefreshes.set(
    normalizedRequestId,
    next.finally(() => {
      if (pendingInteractRefreshes.get(normalizedRequestId) === next) {
        pendingInteractRefreshes.delete(normalizedRequestId);
      }
    }),
  );
  return next;
}

async function materializePendingActionRequestsForActor(actorId, options = {}) {
  const normalizedActorId = normalizeId(actorId) || 'local-user';
  const opts = asPlainObject(options);
  const query = {};
  if (normalizeId(opts.sheetDocumentId)) {
    query._id = normalizeId(opts.sheetDocumentId);
  }
  const docs = await Sheets.find(query, {
    fields: {
      workbook: 1,
    },
    sort: { updatedAt: -1 },
    limit: query._id ? 1 : 5,
  }).fetchAsync();
  let materializedCount = 0;

  for (let docIndex = 0; docIndex < docs.length; docIndex += 1) {
    if (materializedCount >= 10) break;
    const doc = docs[docIndex];
    const sheetDocumentId = normalizeId(doc && doc._id);
    if (!sheetDocumentId) continue;
    const workbook = decodeWorkbookDocument(doc && doc.workbook);
    const pendingActionCells = listWorkbookCellEntries(workbook).filter(
      ({ cell }) => {
        const raw = getCellSourceText(cell);
        const state = normalizeCellStatusCode(
          getCellStateText(cell),
          CELL_STATUSES.EMPTY,
        );
        return (
          state === CELL_STATUSES.PENDING &&
          /^=/.test(String(raw || '').trim()) &&
          /(^|[^A-Za-z0-9_])(CONFIRM|INTERACT)\s*\(/i.test(String(raw || ''))
        );
      },
    );
    if (normalizeId(opts.sheetId)) {
      const targetSheetId = normalizeId(opts.sheetId);
      pendingActionCells.splice(
        0,
        pendingActionCells.length,
        ...pendingActionCells.filter(
          ({ sheetId }) => normalizeId(sheetId) === targetSheetId,
        ),
      );
    }
    if (normalizeText(opts.cellId)) {
      const targetCellId = normalizeText(opts.cellId).toUpperCase();
      pendingActionCells.splice(
        0,
        pendingActionCells.length,
        ...pendingActionCells.filter(
          ({ cellId }) => normalizeText(cellId).toUpperCase() === targetCellId,
        ),
      );
    }
    if (!pendingActionCells.length) continue;

    const { formulaEngine } = buildWorkbookFormulaEngine(workbook);
    for (
      let cellIndex = 0;
      cellIndex < pendingActionCells.length && materializedCount < 10;
      cellIndex += 1
    ) {
      const entry = pendingActionCells[cellIndex];
      const sheetId = normalizeId(entry && entry.sheetId);
      const cellId = normalizeText(entry && entry.cellId).toUpperCase();
      if (!sheetId || !cellId) continue;
      try {
        const runtimeMeta = {};
        formulaEngine.evaluateCell(sheetId, cellId, {}, { runtimeMeta });
        if (
          !isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation)
        ) {
          continue;
        }
        await resolveActionFormulaInvocation({
          ...runtimeMeta.actionFormulaInvocation,
          actorId:
            normalizeId(runtimeMeta.actionFormulaInvocation.actorId) ||
            normalizedActorId,
          sheetDocumentId,
          sheetId,
          cellId,
          ensureRequest: ensureActionRequest,
        });
        materializedCount += 1;
      } catch (error) {
        console.error('[actions] failed to materialize pending request', {
          sheetDocumentId,
          sheetId,
          cellId,
          message: error && error.message ? error.message : String(error),
        });
      }
    }
  }

  const runQuery = {
    status: VIRTUAL_FORMULA_RUN_STATUSES.WAITING,
  };
  if (normalizeId(opts.sheetDocumentId)) {
    runQuery.sheetDocumentId = normalizeId(opts.sheetDocumentId);
  }
  if (normalizeId(opts.sheetId)) {
    runQuery.activeSheetId = normalizeId(opts.sheetId);
  }
  if (normalizeText(opts.cellId)) {
    runQuery.rootCellId = normalizeText(opts.cellId).toUpperCase();
  }
  const waitingRuns = await VirtualFormulaRuns.find(runQuery, {
    sort: { updatedAt: -1, createdAt: -1 },
    limit: 20,
  }).fetchAsync();

  for (let index = 0; index < waitingRuns.length && materializedCount < 20; index += 1) {
    const run = asPlainObject(waitingRuns[index]);
    const runId = normalizeId(run._id);
    if (!runId) continue;
    const waitStep = await findRuntimeInteractionWaitStep(runId);
    if (!waitStep) continue;
    const pendingInvocation = asPlainObject(asPlainObject(waitStep.output).pendingInvocation);
    const rawInteraction = pendingInvocation.interaction || pendingInvocation.interactionSpec;
    const interaction =
      rawInteraction && typeof rawInteraction === 'object'
        ? ensureInteractAssistantOpener({
            ...hydrateInteractionPreviewFromRunOutput(
              {
                ...normalizeInteractPayload(rawInteraction),
                sourceKind:
                  normalizeText(rawInteraction.sourceKind) || 'runtime-step',
                control: {
                  kind: 'virtual-formula-run',
                  runId,
                  stepId: normalizeText(waitStep.stepId) || 'await-external',
                },
              },
              run,
              pendingInvocation,
            ),
          })
        : null;
    if (!shouldMaterializeRuntimeInteractionRequest(pendingInvocation, interaction)) {
      continue;
    }
    try {
      await ensureActionRequest({
        actorId: normalizedActorId,
        kind: normalizeText(pendingInvocation.kind).toLowerCase() || 'runtime-interaction',
        formulaName:
          normalizeText(pendingInvocation.formulaName || pendingInvocation.definitionName) ||
          'RUNTIME_INTERACTION',
        scope: 'runtime-step',
        sheetDocumentId: normalizeId(run.sheetDocumentId),
        sheetId: normalizeId(run.activeSheetId),
        cellId: normalizeText(run.rootCellId).toUpperCase(),
        runId,
        stepId: normalizeText(waitStep.stepId) || 'await-external',
        statusText:
          normalizeText(run.statusText) ||
          normalizeText(pendingInvocation.statusText) ||
          runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
        title:
          normalizeText(pendingInvocation.title) ||
          normalizeText(pendingInvocation.definitionName) ||
          'Generated result',
        message:
          normalizeText(pendingInvocation.message) ||
          normalizeText(pendingInvocation.statusText) ||
          'Review this runtime step before execution continues.',
        originLabel: `${normalizeId(run.activeSheetId)}!${normalizeText(run.rootCellId).toUpperCase()}`,
        media: pendingInvocation.media,
        deferredAction: pendingInvocation.deferredAction,
        ...(interaction ? { interactionSpec: interaction } : {}),
      });
      materializedCount += 1;
    } catch (error) {
      console.error('[actions] failed to materialize runtime interaction request', {
        runId,
        message: error && error.message ? error.message : String(error),
      });
    }
  }
}

async function buildRequestResolutionAggregate(requestId, resolutionPolicy) {
  const policy = buildResolutionPolicy(resolutionPolicy);
  const eligibleActors = normalizeStringArray(policy.eligibleActors);
  const requiredApprovals = Math.min(
    Math.max(1, Number(policy.requiredApprovals) || 1),
    Math.max(1, eligibleActors.length),
  );
  const responses = await ActionResponses.find(
    { requestId: normalizeId(requestId) },
    { sort: { createdAt: 1 } },
  ).fetchAsync();
  const latestDecisionByActor = new Map();
  for (let index = 0; index < responses.length; index += 1) {
    const response = responses[index];
    const actorId = normalizeId(response && response.actorId);
    const decision = normalizeText(response && response.decision).toLowerCase();
    if (!actorId || !eligibleActors.includes(actorId)) continue;
    if (decision !== ACTION_DECISIONS.CONFIRM && decision !== ACTION_DECISIONS.CANCEL) {
      continue;
    }
    latestDecisionByActor.set(actorId, decision);
  }

  let approvalsCount = 0;
  let rejectionsCount = 0;
  for (const decision of latestDecisionByActor.values()) {
    if (decision === ACTION_DECISIONS.CONFIRM) approvalsCount += 1;
    if (decision === ACTION_DECISIONS.CANCEL) rejectionsCount += 1;
  }
  const respondedActorsCount = latestDecisionByActor.size;
  const pendingActorsCount = Math.max(0, eligibleActors.length - respondedActorsCount);
  const rejectionPolicy = normalizeText(policy.rejectionPolicy).toLowerCase();
  const confirmationsPossible = approvalsCount + pendingActorsCount;

  if (approvalsCount >= requiredApprovals) {
    return {
      status: ACTION_REQUEST_STATUSES.CONFIRMED,
      statusText: '',
      booleanValue: true,
      resolutionReason: ACTION_DECISIONS.CONFIRM,
      approvalsCount,
      rejectionsCount,
      pendingActorsCount,
      respondedActorsCount,
    };
  }

  if (
    rejectionsCount > 0 &&
    (rejectionPolicy === 'single-cancel-fails' ||
      rejectionPolicy === 'any-cancel-fails' ||
      confirmationsPossible < requiredApprovals)
  ) {
    return {
      status: ACTION_REQUEST_STATUSES.CANCELLED,
      statusText: '',
      booleanValue: false,
      resolutionReason:
        confirmationsPossible < requiredApprovals
          ? 'impossible'
          : ACTION_DECISIONS.CANCEL,
      approvalsCount,
      rejectionsCount,
      pendingActorsCount,
      respondedActorsCount,
    };
  }

  return {
    status: approvalsCount > 0
      ? ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED
      : ACTION_REQUEST_STATUSES.PENDING,
    statusText: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_CONFIRMATION, {
      approvalsCount,
      requiredApprovals,
    }),
    booleanValue: null,
    resolutionReason: '',
    approvalsCount,
    rejectionsCount,
    pendingActorsCount,
    respondedActorsCount,
  };
}

function buildInteractResolvedResult(request) {
  const source = asPlainObject(request);
  const payload = asPlainObject(source.payload);
  const interaction = normalizeInteractPayload(payload.interaction);
  const preview = normalizeInteractionPreview(interaction.preview);
  return {
    booleanValue: true,
    resolvedBy: '',
    resolvedVia: '',
    resolutionReason: ACTION_DECISIONS.CONFIRM,
    finalValue: String(preview.value == null ? '' : preview.value),
    finalRawValue: String(preview.rawValue == null ? '' : preview.rawValue),
    finalDisplayValue: String(preview.displayValue == null ? '' : preview.displayValue),
    finalPreviewKind: normalizeText(preview.kind),
    finalAttachment:
      preview.attachment && typeof preview.attachment === 'object'
        ? cloneJsonValue(preview.attachment)
        : null,
    finalFormulaSource: String(interaction.effectiveFormulaSource || interaction.wrappedFormulaSource || ''),
  };
}

export async function ensureActionRequest(input) {
  const source = asPlainObject(input);
  const actorId = normalizeId(source.actorId) || 'local-user';
  const targetUserIds = await resolveRequestTargetUserIds(source);
  const ownerUserId = normalizeId(targetUserIds[0]);
  const formulaName = normalizeText(source.formulaName).toUpperCase() || 'CONFIRM';
  const kind = normalizeText(source.kind).toLowerCase() || ACTION_DECISIONS.CONFIRM;
  const sourceInteraction = source.interactionSpec || source.interaction;
  const normalizedSourceInteraction =
    sourceInteraction && typeof sourceInteraction === 'object'
      ? normalizeInteractPayload(sourceInteraction)
      : null;
  const interactionControl = asPlainObject(
    normalizedSourceInteraction && normalizedSourceInteraction.control,
  );
  const scope = normalizeText(source.scope) || 'cell-evaluation';
  const runId = normalizeId(source.runId) || normalizeId(interactionControl.runId);
  const stepId =
    normalizeText(source.stepId) || normalizeText(interactionControl.stepId);
  const effectiveDeferredAction =
    normalizeDeferredActionPayload(source.deferredAction) ||
    (kind === ACTION_DECISIONS.CONFIRM
      ? await resolveDeferredActionFromWorkbookFormula(source)
      : null);
  const payload = buildRequestPayload({
    message: source.message,
    media: source.media,
    interaction: normalizedSourceInteraction,
    title: source.title,
    deferredAction: effectiveDeferredAction,
    originLabel:
      source.originLabel ||
      `${normalizeId(source.sheetId)}!${normalizeText(source.cellId).toUpperCase()}`,
  });
  const requestKey = buildRequestKey({
    scope,
    sheetDocumentId: source.sheetDocumentId,
    sheetId: source.sheetId,
    cellId: source.cellId,
    formulaName,
    actorId,
    runId,
    stepId,
  });
  const inputFingerprint = buildInputFingerprint({
    message: payload.text,
    title: payload.title,
    media: source.media,
    interaction: payload.interaction,
    deferredAction: payload.deferredAction,
  });
  const cellRunToken = await buildActionRequestCellRunToken(source);
  const resolutionPolicy = buildResolutionPolicy({
    eligibleActors:
      source.eligibleActors && source.eligibleActors.length
        ? source.eligibleActors
        : [actorId],
  });
  const deliveryPolicy = buildDeliveryPolicy(source.deliveryPolicy, resolutionPolicy);
  let existing = await findLatestRequestByKey(requestKey);
  const incomingDeferredAction = normalizeDeferredActionPayload(payload.deferredAction);
  const existingDeferredAction = normalizeDeferredActionPayload(
    existing && existing.payload ? existing.payload.deferredAction : null,
  );
  if (
    existing &&
    kind === ACTION_DECISIONS.CONFIRM &&
    incomingDeferredAction &&
    !existingDeferredAction
  ) {
    await ActionRequests.updateAsync(existing._id, {
      $set: {
        inputFingerprint,
        payload: {
          ...normalizeStoredPayload(existing.payload),
          deferredAction: incomingDeferredAction,
        },
      },
    });
    existing = await ActionRequests.findOneAsync(existing._id);
    if (existing) {
      await syncActionRequestMessagesFromRequest(existing, 'deferred-action-backfill');
      publishActionsEvent('actions.request.updated', {
        request: normalizeRequestForClient(existing),
        reason: 'deferred-action-backfill',
      });
    }
  }
  if (
    existing &&
    normalizeText(existing.inputFingerprint) === inputFingerprint &&
    [ACTION_REQUEST_STATUSES.PENDING, ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED, ACTION_REQUEST_STATUSES.CONFIRMED, ACTION_REQUEST_STATUSES.CANCELLED].includes(
      normalizeText(existing.status),
    )
  ) {
    if (
      isInteractionRequestKind(kind) &&
      existing.payload &&
      (!existing.payload.interaction ||
        !existing.payload.interaction.preview ||
        !String(existing.payload.interaction.preview.kind || '').trim() ||
        !Array.isArray(existing.payload.interaction.chat) ||
        !existing.payload.interaction.chat.length)
    ) {
      const existingInteraction = normalizeInteractPayload(existing.payload.interaction);
      if (isFormulaDrivenInteraction(existingInteraction)) {
        void scheduleInteractRequestRefresh(existing._id, 'materialize');
      }
    }
    if (
      existing &&
      isRuntimeControlledInteraction(payload.interaction) &&
      [ACTION_REQUEST_STATUSES.PENDING, ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED].includes(normalizeText(existing.status).toLowerCase())
    ) {
      const mergedInteraction = mergeRuntimeInteractionPayload(
        existing.payload && existing.payload.interaction,
        payload.interaction,
      );
      await ActionRequests.updateAsync(existing._id, {
        $set: {
          inputFingerprint,
          payload: {
            ...payload,
            interaction: mergedInteraction,
          },
          statusText:
            normalizeText(source.statusText) ||
            normalizeText(existing.statusText) ||
            runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
          updatedAt: new Date(),
        },
      });
      existing = await ActionRequests.findOneAsync(existing._id);
      if (existing) {
        await syncActionRequestMessagesFromRequest(existing, 'runtime-materialize');
        publishActionsEvent('actions.request.updated', {
          request: normalizeRequestForClient(existing),
          reason: 'runtime-materialize',
        });
      }
    }
    return ensureConfirmedDeferredActionResolved(existing);
  }
  const reusableResolvedRequest = await findReusableResolvedRequestByKey(
    requestKey,
    inputFingerprint,
  );
  if (reusableResolvedRequest) {
    await supersedeRequestsForKey(requestKey);
    return ensureConfirmedDeferredActionResolved(reusableResolvedRequest);
  }
  if (existing) {
    await supersedeRequestsForKey(requestKey);
  }

  const doc = {
    kind,
    scope,
    sheetDocumentId: normalizeId(source.sheetDocumentId),
    sheetId: normalizeId(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    ownerUserId,
    targetUserIds,
    runId,
    stepId,
    formulaName,
    actorId,
    requestKey,
    inputFingerprint,
    cellRunToken,
    status: ACTION_REQUEST_STATUSES.PENDING,
    statusText:
      normalizeText(source.statusText) ||
      (isInteractionRequestKind(kind)
        ? runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT)
        : runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_CONFIRMATION)),
    payload,
    resolutionPolicy,
    deliveryPolicy,
    aggregate: {
      approvalsCount: 0,
      rejectionsCount: 0,
      pendingActorsCount: resolutionPolicy.eligibleActors.length,
      respondedActorsCount: 0,
    },
    result: {
      booleanValue: null,
      resolvedBy: '',
      resolvedVia: '',
      resolutionReason: '',
      executionError: '',
    },
  };
  const requestId = await ActionRequests.insertAsync(doc);
  const created = await ActionRequests.findOneAsync(requestId);
  await ensureActionDeliveriesForRequest(created || { ...doc, _id: requestId });
  await syncActionRequestMessagesFromRequest(created || { ...doc, _id: requestId }, 'created');
  publishActionsEvent('actions.request.created', {
    request: normalizeRequestForClient(created || { ...doc, _id: requestId }),
  });
  try {
    await sendMobilePushForActionRequest(created || { ...doc, _id: requestId });
  } catch (error) {
    console.error('[actions] failed to send mobile push for request', {
      requestId,
      message: error && error.message ? error.message : String(error),
    });
  }
  if (
    isInteractionRequestKind(kind) &&
    isFormulaDrivenInteraction(payload.interaction)
  ) {
    void scheduleInteractRequestRefresh(requestId, 'created');
  }
  return normalizeRequestForClient(created || { ...doc, _id: requestId });
}

export async function listPendingActionRequestsForActor(actorId, options = {}) {
  const normalizedActorId = normalizeId(actorId) || 'local-user';
  const opts = asPlainObject(options);
  const query = {
    status: {
      $in: [
        ACTION_REQUEST_STATUSES.PENDING,
        ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED,
      ],
    },
  };
  if (normalizeId(opts.sheetDocumentId)) {
    query.sheetDocumentId = normalizeId(opts.sheetDocumentId);
  }
  const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50));
  const sort = { createdAt: -1 };
  const matchesActor = (row) =>
    normalizeStringArray(
      row && row.resolutionPolicy && row.resolutionPolicy.eligibleActors,
    ).includes(normalizedActorId);
  let rows = (await ActionRequests.find(query, {
    sort,
    limit: Math.max(limit * 4, 50),
  }).fetchAsync()).filter(matchesActor);
  rows = await reconcilePendingRuntimeActionRequests(rows);
  if (opts.materialize !== false) {
    await maybeMaterializePendingActionRequestsForActor(normalizedActorId, opts);
    rows = (await ActionRequests.find(query, {
      sort,
      limit: Math.max(limit * 4, 50),
    }).fetchAsync()).filter(matchesActor);
    rows = await reconcilePendingRuntimeActionRequests(rows);
  }
  const hydratedRows = await Promise.all(
    rows.slice(0, limit).map((row) => backfillActionRequestMediaThumbnails(row)),
  );
  return hydratedRows.map((row) => normalizeRequestForClient(row));
}

export async function listHistoricalActionRequestsForActor(actorId, options = {}) {
  const normalizedActorId = normalizeId(actorId) || 'local-user';
  const opts = asPlainObject(options);
  const requestedStatuses = normalizeStringArray(
    Array.isArray(opts.statuses) && opts.statuses.length
      ? opts.statuses
      : [opts.status || ACTION_REQUEST_STATUSES.CONFIRMED],
  )
    .map((value) => normalizeText(value).toLowerCase())
    .filter(
      (value) =>
        value === ACTION_REQUEST_STATUSES.CONFIRMED ||
        value === ACTION_REQUEST_STATUSES.CANCELLED,
    );
  const statuses = requestedStatuses.length
    ? requestedStatuses
    : [ACTION_REQUEST_STATUSES.CONFIRMED];
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || 20));
  const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
  const query = {
    status: { $in: statuses },
    'resolutionPolicy.eligibleActors': normalizedActorId,
  };
  if (normalizeId(opts.sheetDocumentId)) {
    query.sheetDocumentId = normalizeId(opts.sheetDocumentId);
  }
  let rows = await ActionRequests.find(query, {
    sort: { resolvedAt: -1, updatedAt: -1, createdAt: -1 },
    skip: offset,
    limit: limit + 1,
  }).fetchAsync();
  const hasMore = rows.length > limit;
  if (hasMore) {
    rows = rows.slice(0, limit);
  }
  return {
    items: rows.map((row) => normalizeRequestForClient(row)),
    hasMore,
  };
}

export async function resolveActionRequest(
  requestId,
  actorId,
  decision,
  channel = 'api',
  message = '',
) {
  const normalizedRequestId = normalizeId(requestId);
  const normalizedActorId = normalizeId(actorId) || 'local-user';
  const normalizedDecision = normalizeText(decision).toLowerCase();
  const normalizedChannel = normalizeText(channel).toLowerCase() || 'api';
  if (!normalizedRequestId) {
    throw new AppError('invalid-request', 'Action request id is required');
  }
  if (
    normalizedDecision !== ACTION_DECISIONS.CONFIRM &&
    normalizedDecision !== ACTION_DECISIONS.CANCEL &&
    normalizedDecision !== ACTION_DECISIONS.MESSAGE
  ) {
    throw new AppError(
      'invalid-request',
      'Action decision must be confirm, cancel or message',
    );
  }

  const current = await ActionRequests.findOneAsync(normalizedRequestId);
  if (!current) {
    throw new AppError('not-found', 'Action request not found');
  }
  const currentStatus = normalizeText(current.status).toLowerCase();
  if (
    currentStatus === ACTION_REQUEST_STATUSES.CANCELLED &&
    normalizedDecision === ACTION_DECISIONS.CONFIRM
  ) {
    await ActionResponses.removeAsync({
      requestId: normalizedRequestId,
      actorId: normalizedActorId,
    });
    await ActionRequests.updateAsync(normalizedRequestId, {
      $set: {
        status: ACTION_REQUEST_STATUSES.PENDING,
        statusText: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_CONFIRMATION),
        resolvedAt: null,
        updatedAt: new Date(),
      },
    });
  } else if (
    currentStatus === ACTION_REQUEST_STATUSES.CONFIRMED &&
    normalizedDecision === ACTION_DECISIONS.CONFIRM
  ) {
    return normalizeRequestForClient(current);
  }
  if (
    ![ACTION_REQUEST_STATUSES.PENDING, ACTION_REQUEST_STATUSES.PARTIALLY_APPROVED, ACTION_REQUEST_STATUSES.CANCELLED].includes(currentStatus)
  ) {
    return normalizeRequestForClient(current);
  }

  const eligibleActors = normalizeStringArray(
    current &&
      current.resolutionPolicy &&
      current.resolutionPolicy.eligibleActors,
  );
  if (eligibleActors.length && !eligibleActors.includes(normalizedActorId)) {
    throw new AppError('forbidden', 'Actor is not allowed to resolve this request');
  }
  if (normalizedDecision === ACTION_DECISIONS.MESSAGE) {
    if (!isInteractionRequestKind(current.kind) && !hasInteractionPayload(current)) {
      throw new AppError('invalid-request', 'Only interact requests accept chat messages');
    }
    const payload = normalizeStoredPayload(current.payload);
    const interactionWithUserMessage = appendInteractionChatMessage(payload.interaction, {
      role: 'user',
      kind: FORMULA_RESULT_KINDS.MESSAGE,
      text: message,
    });
    const interactionIsFormulaDriven = isFormulaDrivenInteraction(interactionWithUserMessage);
    const interpretedIntent = interactionIsFormulaDriven
      ? await (async () => {
          const live = await buildLiveInteractFormulaEngine(
            normalizedRequestId,
            normalizeRequestForClient(current),
          );
          return interpretInteractUserMessage(
            normalizedRequestId,
            normalizeRequestForClient(current),
            interactionWithUserMessage,
            message,
            live.aiService,
          );
        })()
      : interpretLocalInteractionUserMessage(
          interactionWithUserMessage,
          message,
        );
    let nextInteraction = applyInteractIntent(
      interactionWithUserMessage,
      interpretedIntent,
    );
    nextInteraction = appendInteractionChatMessage(nextInteraction, {
      role: 'assistant',
      kind: FORMULA_RESULT_KINDS.MESSAGE,
      text: buildInteractMessageAssistantReply(interpretedIntent),
    });
    const nextPayload = {
      ...payload,
      interaction: nextInteraction,
    };
    await ActionRequests.updateAsync(normalizedRequestId, {
      $set: {
        payload: nextPayload,
        statusText:
          interpretedIntent.applyChanges === true
            ? runtimeStatusText(RUNTIME_STATUS_CODES.UPDATING_PREVIEW)
            : interpretedIntent.proceed === true
              ? runtimeStatusText(RUNTIME_STATUS_CODES.PROCEEDING)
              : interpretedIntent.cancel === true
                ? runtimeStatusText(RUNTIME_STATUS_CODES.CANCELLING)
                : runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
        updatedAt: new Date(),
      },
    });
    const updatedRequest = await ActionRequests.findOneAsync(normalizedRequestId);
    await syncActionRequestMessagesFromRequest(updatedRequest || current, 'chat-message');
    publishActionsEvent('actions.request.updated', {
      request: normalizeRequestForClient(updatedRequest || current),
      reason: 'chat-message',
    });
    if (!interactionIsFormulaDriven) {
      try {
        await syncRuntimeInteractionControlState(
          updatedRequest || current,
          nextInteraction,
          interpretedIntent.applyChanges === true
            ? runtimeStatusText(RUNTIME_STATUS_CODES.UPDATING_PREVIEW)
            : interpretedIntent.proceed === true
              ? runtimeStatusText(RUNTIME_STATUS_CODES.PROCEEDING)
              : interpretedIntent.cancel === true
                ? runtimeStatusText(RUNTIME_STATUS_CODES.CANCELLING)
                : runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
        );
      } catch (error) {
        console.error('[actions] runtime interaction sync failed', {
          requestId: normalizedRequestId,
          message: error && error.message ? error.message : String(error),
        });
      }
    }
    if (interpretedIntent.cancel === true) {
      return resolveActionRequest(
        normalizedRequestId,
        normalizedActorId,
        'cancel',
        normalizedChannel,
      );
    }
    if (interpretedIntent.applyChanges === true) {
      try {
        if (interactionIsFormulaDriven) {
          await scheduleInteractRequestRefresh(normalizedRequestId, 'chat-message');
        } else {
          const rerunRequest = await rerunRuntimeInteractionControl(
            updatedRequest || current,
            nextInteraction,
            normalizedActorId,
          );
          return rerunRequest;
        }
      } catch (error) {
        console.error('[actions] interact refresh failed after chat message', {
          requestId: normalizedRequestId,
          message: error && error.message ? error.message : String(error),
        });
      }
    }
    if (interpretedIntent.proceed === true) {
      return resolveActionRequest(
        normalizedRequestId,
        normalizedActorId,
        ACTION_DECISIONS.CONFIRM,
        normalizedChannel,
      );
    }
    return normalizeRequestForClient(updatedRequest || current);
  }
  const existingResponse = await ActionResponses.findOneAsync({
    requestId: normalizedRequestId,
    actorId: normalizedActorId,
  });
  if (existingResponse) {
    throw new AppError('conflict', 'Actor has already resolved this request');
  }

  const responseDoc = {
    requestId: normalizedRequestId,
    actorId: normalizedActorId,
    decision: normalizedDecision,
    channel: normalizedChannel,
    deliveryId: '',
    meta: {},
  };
  await ActionResponses.insertAsync(responseDoc);
  await markActionDeliveriesActed(
    normalizedRequestId,
    normalizedActorId,
    normalizedChannel,
  );
  const aggregate = await buildRequestResolutionAggregate(
    normalizedRequestId,
    current.resolutionPolicy,
  );
  const kind = normalizeText(current.kind).toLowerCase() || ACTION_DECISIONS.CONFIRM;
  const aggregateConfirmed =
    aggregate.status === ACTION_REQUEST_STATUSES.CONFIRMED;
  const aggregateCancelled =
    aggregate.status === ACTION_REQUEST_STATUSES.CANCELLED;
  const aggregateTerminal = aggregateConfirmed || aggregateCancelled;
  const aggregateDecision = aggregateConfirmed
    ? ACTION_DECISIONS.CONFIRM
    : ACTION_DECISIONS.CANCEL;
  const interactResolvedResult =
    isInteractionRequestKind(kind) && aggregateConfirmed
      ? buildInteractResolvedResult(current)
      : null;
  await ActionRequests.updateAsync(
    normalizedRequestId,
    {
      $set: {
        status: aggregate.status,
        statusText: aggregate.statusText,
        resolvedAt: aggregateTerminal ? new Date() : null,
        aggregate: {
          approvalsCount: aggregate.approvalsCount,
          rejectionsCount: aggregate.rejectionsCount,
          pendingActorsCount: aggregate.pendingActorsCount,
          respondedActorsCount: aggregate.respondedActorsCount,
        },
        result: {
          booleanValue:
            interactResolvedResult &&
            typeof interactResolvedResult.booleanValue !== 'undefined'
              ? interactResolvedResult.booleanValue
              : aggregate.booleanValue,
          resolvedBy:
            aggregateTerminal ? normalizedActorId : '',
          resolvedVia: aggregateTerminal ? normalizedChannel : '',
          resolutionReason: aggregate.resolutionReason,
          finalValue:
            interactResolvedResult && interactResolvedResult.finalValue
              ? interactResolvedResult.finalValue
              : '',
          finalRawValue:
            interactResolvedResult && interactResolvedResult.finalRawValue
              ? interactResolvedResult.finalRawValue
              : '',
          finalDisplayValue:
            interactResolvedResult && interactResolvedResult.finalDisplayValue
              ? interactResolvedResult.finalDisplayValue
              : '',
          finalPreviewKind:
            interactResolvedResult && interactResolvedResult.finalPreviewKind
              ? interactResolvedResult.finalPreviewKind
              : '',
          finalAttachment:
            interactResolvedResult && interactResolvedResult.finalAttachment
              ? interactResolvedResult.finalAttachment
              : null,
          finalFormulaSource:
            interactResolvedResult && interactResolvedResult.finalFormulaSource
              ? interactResolvedResult.finalFormulaSource
              : '',
          executionError: '',
        },
      },
    },
  );
  let updated = await ActionRequests.findOneAsync(normalizedRequestId);
  let normalizedUpdated = normalizeRequestForClient(updated || current);
  if (aggregateConfirmed) {
    normalizedUpdated = await ensureConfirmedDeferredActionResolved(updated || current);
    updated = await ActionRequests.findOneAsync(normalizedRequestId);
  }
  if (updated && aggregateTerminal) {
    await syncActionRequestMessagesFromRequest(updated, aggregate.status);
    await appendActionRequestSystemMessage(updated, {
      role: 'system',
      kind: 'resolution',
      text:
        aggregateConfirmed
          ? 'Confirmed. Execution can continue.'
          : 'Cancelled. Execution stopped.',
      externalId:
        aggregateConfirmed
          ? 'resolution:confirmed'
          : 'resolution:cancelled',
      payload: {
        decision: aggregateDecision,
        actorId: normalizedActorId,
        channel: normalizedChannel,
      },
    });
    try {
      await finalizeRuntimeInteractionControl(
        updated,
        aggregateDecision,
      );
    } catch (error) {
      console.error('[actions] failed to finalize runtime interaction control', {
        requestId: normalizedRequestId,
        message: error && error.message ? error.message : String(error),
      });
    }
    try {
      await finalizeLinkedVirtualFormulaRunRequest(
        updated,
        aggregateDecision,
      );
    } catch (error) {
      console.error('[actions] failed to finalize linked virtual-formula run', {
        requestId: normalizedRequestId,
        message: error && error.message ? error.message : String(error),
      });
    }
  }
  publishActionsEvent(
    aggregateTerminal
      ? 'actions.request.resolved'
      : 'actions.request.updated',
    {
      request: normalizedUpdated,
    },
  );
  if (updated && aggregateTerminal) {
    try {
      await sendMobilePushForActionResolution(updated);
    } catch (error) {
      console.error('[actions] failed to send mobile push for resolved request', {
        requestId: normalizedRequestId,
        status: aggregate.status,
        message: error && error.message ? error.message : String(error),
      });
    }
    await notifyResolutionHandlers(updated);
  }
  return normalizedUpdated;
}

registerMethods({
  async 'actions.listPending'(input) {
    check(input, Match.Maybe(Object));
    const source = asPlainObject(input);
    return withActionQueryCache(
      `actions.listPending:${buildPendingActionScopeKey(source.actorId, source)}`,
      250,
      () => listPendingActionRequestsForActor(source.actorId, source),
    );
  },

  async 'actions.listHistory'(input) {
    check(input, Match.Maybe(Object));
    const source = asPlainObject(input);
    return listHistoricalActionRequestsForActor(source.actorId, source);
  },

  async 'actions.listMessages'(input) {
    check(input, Object);
    return listActionRequestMessages(input);
  },

  async 'actions.respond'(input) {
    check(input, Object);
    const source = asPlainObject(input);
    return resolveActionRequest(
      source.requestId,
      source.actorId,
      source.decision,
      source.channel,
      source.message,
    );
  },
});
