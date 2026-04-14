import crypto from 'crypto';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { defineModel } from '../../../lib/orm.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import { FormulaEngine } from '../../engine/formula-engine.js';
import { AIService } from '../../ui/metacell/runtime/ai-service.js';
import { WorkbookStorageAdapter } from '../../engine/workbook-storage-adapter.js';
import { StorageService } from '../../engine/storage-service.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import { loadInstalledVirtualFormulaDefinitions } from '../virtual-formulas/index.js';
import {
  listWorkbookSheetIds,
  listWorkbookSheetCellEntries,
  setWorkbookCellRecord,
} from '../sheets/cell-snapshot-facade.js';
import {
  getWorkbookCellRecord,
  getCellSourceText,
  getCellStateText,
  listWorkbookCellEntries,
} from '../sheets/cell-record-helpers.js';
import { resolveChannelFormulaInvocation } from '../channels/formula-runtime.js';
import { getRegisteredChannelFormulaDefinitions } from '../channels/extensions/formulas.js';
import { resolveActionFormulaInvocation } from './formula-runtime.js';
import {
  buildInteractPreviewFromValue,
  buildInteractSpec,
} from '../../engine/formulas/INTERACT.js';

export const ActionRequests = defineModel('action_requests');
export const ActionResponses = defineModel('action_responses');
export const ActionDeliveries = defineModel('action_deliveries');
const Sheets = defineModel('sheets');

const resolutionHandlers = new Set();
const pendingDeferredActionExecutions = new Map();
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

function sha1(value) {
  return crypto.createHash('sha1').update(String(value || '')).digest('hex');
}

function parseAttachmentSource(rawValue) {
  const raw = String(rawValue == null ? '' : rawValue);
  const prefix = raw.startsWith('__ATTACHMENT__:')
    ? '__ATTACHMENT__:'
    : raw.startsWith('ATTACHMENT:')
      ? 'ATTACHMENT:'
      : '';
  if (!prefix) return null;
  try {
    const parsed = JSON.parse(raw.slice(prefix.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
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
    kind: normalizeText(item.kind) || 'message',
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
    status: normalizeText(preview.status) || 'ready',
    kind: normalizeText(preview.kind) || 'text',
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
    pending: preview.pending === true,
  };
}

function normalizeInteractPayload(source) {
  const interaction = asPlainObject(source);
  return {
    sourceKind: normalizeText(interaction.sourceKind),
    wrappedFormulaSource: String(interaction.wrappedFormulaSource || ''),
    effectiveFormulaSource: String(interaction.effectiveFormulaSource || ''),
    slots: Array.isArray(interaction.slots)
      ? interaction.slots.map((slot) => cloneJsonValue(slot)).filter(Boolean)
      : [],
    revisions: Array.isArray(interaction.revisions)
      ? interaction.revisions.map((item) => cloneJsonValue(item)).filter(Boolean)
      : [],
    chat: normalizeChatThread(interaction.chat),
    preview: normalizeInteractionPreview(interaction.preview),
    rewriteStrategy: normalizeText(interaction.rewriteStrategy) || 'self_contained_formula',
  };
}

function normalizeDeferredActionPayload(source) {
  const deferred = asPlainObject(source);
  const formulaName = normalizeText(deferred.formulaName).toUpperCase();
  const kind = normalizeText(deferred.kind).toLowerCase();
  const normalizedSource = String(deferred.source || '').trim().replace(/^=\s*/, '');
  if (!normalizedSource) return null;
  return {
    kind: kind || 'channel',
    source: normalizedSource,
    formulaName,
    preview: normalizeText(deferred.preview),
  };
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
  const attachment = parseAttachmentSource(raw);
  if (attachment) {
    return {
      kind: 'attachment',
      name: normalizeText(attachment.name),
      type: normalizeText(attachment.type),
      contentArtifactId: normalizeText(attachment.contentArtifactId),
      binaryArtifactId: normalizeText(attachment.binaryArtifactId),
      previewUrl: normalizeText(attachment.previewUrl),
      url: normalizeText(attachment.url || attachment.downloadUrl),
      generatedAs: normalizeText(attachment.generatedAs),
      contentHash: sha1(
        JSON.stringify({
          name: normalizeText(attachment.name),
          type: normalizeText(attachment.type),
          contentArtifactId: normalizeText(attachment.contentArtifactId),
          binaryArtifactId: normalizeText(attachment.binaryArtifactId),
          previewUrl: normalizeText(attachment.previewUrl),
          url: normalizeText(attachment.url || attachment.downloadUrl),
          generatedAs: normalizeText(attachment.generatedAs),
          content: String(attachment.content == null ? '' : attachment.content),
        }),
      ),
    };
  }
  return {
    kind: raw == null ? 'empty' : typeof raw,
    text: String(raw == null ? '' : raw),
  };
}

function buildInputFingerprint({ message, media, interaction, deferredAction }) {
  return sha1(
    JSON.stringify({
      message: normalizeText(message),
      media: normalizeMediaPayload(media),
      interaction:
        interaction && typeof interaction === 'object'
          ? {
              sourceKind: normalizeText(interaction.sourceKind),
              wrappedFormulaSource: String(interaction.wrappedFormulaSource || ''),
              effectiveFormulaSource: String(interaction.effectiveFormulaSource || ''),
              rewriteStrategy: normalizeText(interaction.rewriteStrategy),
            }
          : null,
      deferredAction: normalizeDeferredActionPayload(deferredAction),
    }),
  );
}

function buildRequestKey({
  sheetDocumentId,
  sheetId,
  cellId,
  formulaName,
  actorId,
}) {
  return [
    normalizeId(sheetDocumentId),
    normalizeId(sheetId),
    normalizeText(cellId).toUpperCase(),
    normalizeText(formulaName).toUpperCase() || 'CONFIRM',
    normalizeId(actorId) || 'local-user',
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

function mergeRuntimeWorkbook(documentWorkbookValue, runtimeWorkbookValue) {
  const documentWorkbook = decodeWorkbookDocument(documentWorkbookValue || {});
  const runtimeWorkbook = decodeWorkbookDocument(runtimeWorkbookValue || {});
  const mergedWorkbook = decodeWorkbookDocument(documentWorkbook);

  listWorkbookSheetIds(runtimeWorkbook).forEach((sheetId) => {
    listWorkbookSheetCellEntries(runtimeWorkbook, sheetId).forEach(
      ({ cellId, cell: runtimeCell }) => {
        const runtimeCellWithoutSource = { ...runtimeCell };
        if (!String(runtimeCell.generatedBy || '').toUpperCase()) {
          delete runtimeCellWithoutSource.source;
        }
        const previousCell =
          getWorkbookCellRecord(mergedWorkbook, sheetId, cellId) || {};
        const previousCellWithoutRuntimeFields = { ...previousCell };
        delete previousCellWithoutRuntimeFields.value;
        delete previousCellWithoutRuntimeFields.displayValue;
        delete previousCellWithoutRuntimeFields.state;
        delete previousCellWithoutRuntimeFields.error;
        delete previousCellWithoutRuntimeFields.generatedBy;
        delete previousCellWithoutRuntimeFields.computedVersion;
        delete previousCellWithoutRuntimeFields.dependencyVersion;
        delete previousCellWithoutRuntimeFields.dependencySignature;
        const mergedCell = {
          ...previousCellWithoutRuntimeFields,
          ...runtimeCellWithoutSource,
          runtime: {
            ...runtimeCellWithoutSource,
          },
        };
        setWorkbookCellRecord(mergedWorkbook, sheetId, cellId, mergedCell);
      },
    );
  });

  if (
    runtimeWorkbook.dependencyGraph &&
    typeof runtimeWorkbook.dependencyGraph === 'object'
  ) {
    mergedWorkbook.dependencyGraph = runtimeWorkbook.dependencyGraph;
  }
  mergedWorkbook.caches = {
    ...(documentWorkbook.caches || {}),
    ...(runtimeWorkbook.caches || {}),
  };
  mergedWorkbook.globals = {
    ...(documentWorkbook.globals || {}),
    ...(runtimeWorkbook.globals || {}),
  };
  return mergedWorkbook;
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
    kind: 'channel',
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
  const storageService = new StorageService(new WorkbookStorageAdapter(workbook));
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
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    cellIds,
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');

  const runtimeMeta = {};
  evaluateExpression(
    formulaEngine,
    current.sheetId,
    current.cellId,
    deferredAction.source,
    {
      runtimeMeta,
      actionActorId: normalizeId(current.actorId) || 'local-user',
    },
  );
  const invocation = asPlainObject(runtimeMeta.channelFormulaInvocation);
  if (invocation.pending !== true || !normalizeText(invocation.connectorId)) {
    throw new Error('Deferred CONFIRM action did not produce a channel invocation');
  }

  const channelResult = await resolveChannelFormulaInvocation({
    ...invocation,
    sheetDocumentId: normalizeId(current.sheetDocumentId),
    activeSheetId: normalizeId(current.sheetId),
    rootCellId: normalizeText(current.cellId).toUpperCase(),
  });
  const output = asPlainObject(channelResult);
  if (
    normalizeText(output.state).toLowerCase() === 'error' ||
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
    normalizeText(current.status).toLowerCase() !== 'confirmed' ||
    normalizeText(current.kind).toLowerCase() !== 'confirm' ||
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
      const message = normalizeText(error && error.message ? error.message : error) || '#ERROR';
      await ActionRequests.updateAsync(requestId, {
        $set: {
          statusText: '',
          updatedAt: new Date(),
          result: {
            ...asPlainObject(current.result),
            booleanValue: true,
            finalValue: '#ERROR',
            finalRawValue: '#ERROR',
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
    kind: normalizeText(source.kind) || 'confirm',
    scope: normalizeText(source.scope) || 'cell-evaluation',
    sheetDocumentId: normalizeId(source.sheetDocumentId),
    sheetId: normalizeId(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    formulaName: normalizeText(source.formulaName).toUpperCase(),
    requestKey: normalizeText(source.requestKey),
    inputFingerprint: normalizeText(source.inputFingerprint),
    status: normalizeText(source.status) || 'pending',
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
    status: normalizeText(source.status) || 'pending',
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

async function notifyResolutionHandlers(request) {
  const handlers = Array.from(resolutionHandlers);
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
      status: { $in: ['pending', 'partially-approved', 'confirmed', 'cancelled'] },
    },
    { sort: { updatedAt: -1, createdAt: -1 } },
  );
}

async function supersedeRequestsForKey(requestKey) {
  if (!requestKey) return 0;
  const updatedCount = await ActionRequests.updateAsync(
    {
      requestKey,
      status: { $in: ['pending', 'partially-approved', 'confirmed', 'cancelled'] },
    },
    {
      $set: {
        status: 'superseded',
        supersededAt: new Date(),
      },
    },
    { multi: true },
  );
  await ActionDeliveries.updateAsync(
    {
      requestKey,
      status: { $in: ['pending', 'delivered'] },
    },
    {
      $set: {
        status: 'superseded',
        supersededAt: new Date(),
      },
    },
    { multi: true },
  );
  return updatedCount;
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
      status: { $in: ['pending', 'delivered'] },
    },
    {
      $set: {
        status: 'acted',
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
      },
    },
  };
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
  live.formulaEngine.evaluateCell(
    normalizeId(source.sheetId),
    normalizeText(source.cellId).toUpperCase(),
    {},
    {
      runtimeMeta,
      actionActorId: normalizeId(source.actorId) || 'local-user',
      forceRefreshAI: options.forceRefreshAI === true,
      manualTriggerAI: true,
      interactionStateByCell: buildInteractionStateByCell({
        ...source,
        payload: {
          ...payload,
          interaction,
        },
      }),
      interactionQueueMeta: {
        requestId,
        sheetDocumentId: normalizeId(source.sheetDocumentId),
        activeSheetId: normalizeId(source.sheetId),
        sourceCellId: normalizeText(source.cellId).toUpperCase(),
        progressText: 'Preview updated',
      },
    },
  );
  const invocation = asPlainObject(runtimeMeta.actionFormulaInvocation);
  const nextInteraction = normalizeInteractPayload(
    invocation.interactionSpec || interaction,
  );
  if (!nextInteraction.preview || !nextInteraction.preview.kind) {
    nextInteraction.preview = normalizeInteractionPreview(
      buildInteractPreviewFromValue(live.formulaEngine, ''),
    );
  }
  return {
    interaction: nextInteraction,
    statusText:
      nextInteraction.preview.pending === true
        ? normalizeText(nextInteraction.preview.displayValue) || 'Generating preview'
        : 'Waiting for review',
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
      if (normalizeText(normalizedCurrent.kind).toLowerCase() !== 'interact') {
        return normalizedCurrent;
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
                  nextInteraction.preview.pending === true
                    ? normalizeText(nextInteraction.preview.displayValue) || 'Generating preview'
                    : 'Waiting for review',
              },
            });
            const updated = await ActionRequests.findOneAsync(normalizedRequestId);
            publishActionsEvent('actions.request.updated', {
              request: normalizeRequestForClient(updated || refreshed),
              reason: 'runtime-progress',
            });
            return scheduleInteractRequestRefresh(normalizedRequestId, 'runtime-progress');
          },
        },
      );
      const payload = normalizeStoredPayload(current.payload);
      const nextPayload = {
        ...payload,
        interaction: previewResult.interaction,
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
        const state = normalizeText(getCellStateText(cell)).toLowerCase();
        return (
          state === 'pending' &&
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
          !runtimeMeta.actionFormulaInvocation ||
          runtimeMeta.actionFormulaInvocation.pending !== true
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
    if (decision !== 'confirm' && decision !== 'cancel') continue;
    latestDecisionByActor.set(actorId, decision);
  }

  let approvalsCount = 0;
  let rejectionsCount = 0;
  for (const decision of latestDecisionByActor.values()) {
    if (decision === 'confirm') approvalsCount += 1;
    if (decision === 'cancel') rejectionsCount += 1;
  }
  const respondedActorsCount = latestDecisionByActor.size;
  const pendingActorsCount = Math.max(0, eligibleActors.length - respondedActorsCount);
  const rejectionPolicy = normalizeText(policy.rejectionPolicy).toLowerCase();
  const confirmationsPossible = approvalsCount + pendingActorsCount;

  if (approvalsCount >= requiredApprovals) {
    return {
      status: 'confirmed',
      statusText: '',
      booleanValue: true,
      resolutionReason: 'confirm',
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
      status: 'cancelled',
      statusText: '',
      booleanValue: false,
      resolutionReason:
        confirmationsPossible < requiredApprovals ? 'impossible' : 'cancel',
      approvalsCount,
      rejectionsCount,
      pendingActorsCount,
      respondedActorsCount,
    };
  }

  return {
    status: approvalsCount > 0 ? 'partially-approved' : 'pending',
    statusText:
      approvalsCount > 0
        ? `Waiting for confirmation (${approvalsCount}/${requiredApprovals})`
        : 'Waiting for confirmation',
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
    resolutionReason: 'confirm',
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
  const formulaName = normalizeText(source.formulaName).toUpperCase() || 'CONFIRM';
  const kind = normalizeText(source.kind).toLowerCase() || 'confirm';
  const effectiveDeferredAction =
    normalizeDeferredActionPayload(source.deferredAction) ||
    (kind === 'confirm'
      ? await resolveDeferredActionFromWorkbookFormula(source)
      : null);
  const payload = buildRequestPayload({
    message: source.message,
    media: source.media,
    interaction: source.interactionSpec || source.interaction,
    title: source.title,
    deferredAction: effectiveDeferredAction,
    originLabel:
      source.originLabel ||
      `${normalizeId(source.sheetId)}!${normalizeText(source.cellId).toUpperCase()}`,
  });
  const requestKey = buildRequestKey({
    sheetDocumentId: source.sheetDocumentId,
    sheetId: source.sheetId,
    cellId: source.cellId,
    formulaName,
    actorId,
  });
  const inputFingerprint = buildInputFingerprint({
    message: payload.text,
    media: source.media,
    interaction: payload.interaction,
    deferredAction: payload.deferredAction,
  });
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
    kind === 'confirm' &&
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
      publishActionsEvent('actions.request.updated', {
        request: normalizeRequestForClient(existing),
        reason: 'deferred-action-backfill',
      });
    }
  }
  if (
    existing &&
    normalizeText(existing.inputFingerprint) === inputFingerprint &&
    ['pending', 'partially-approved', 'confirmed', 'cancelled'].includes(
      normalizeText(existing.status),
    )
  ) {
    if (
      kind === 'interact' &&
      existing.payload &&
      (!existing.payload.interaction ||
        !existing.payload.interaction.preview ||
        !String(existing.payload.interaction.preview.kind || '').trim())
    ) {
      void scheduleInteractRequestRefresh(existing._id, 'materialize');
    }
    return ensureConfirmedDeferredActionResolved(existing);
  }
  if (existing) {
    await supersedeRequestsForKey(requestKey);
  }

  const doc = {
    kind,
    scope: normalizeText(source.scope) || 'cell-evaluation',
    sheetDocumentId: normalizeId(source.sheetDocumentId),
    sheetId: normalizeId(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    formulaName,
    actorId,
    requestKey,
    inputFingerprint,
    status: 'pending',
    statusText:
      normalizeText(source.statusText) ||
      (kind === 'interact' ? 'Waiting for review' : 'Waiting for confirmation'),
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
  publishActionsEvent('actions.request.created', {
    request: normalizeRequestForClient(created || { ...doc, _id: requestId }),
  });
  if (kind === 'interact') {
    void scheduleInteractRequestRefresh(requestId, 'created');
  }
  return normalizeRequestForClient(created || { ...doc, _id: requestId });
}

export async function listPendingActionRequestsForActor(actorId, options = {}) {
  const normalizedActorId = normalizeId(actorId) || 'local-user';
  const opts = asPlainObject(options);
  const query = {
    status: { $in: ['pending', 'partially-approved'] },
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
  if (!rows.length) {
    await materializePendingActionRequestsForActor(normalizedActorId, opts);
    rows = (await ActionRequests.find(query, {
      sort,
      limit: Math.max(limit * 4, 50),
    }).fetchAsync()).filter(matchesActor);
  }
  return rows.slice(0, limit).map((row) => normalizeRequestForClient(row));
}

export async function listHistoricalActionRequestsForActor(actorId, options = {}) {
  const normalizedActorId = normalizeId(actorId) || 'local-user';
  const opts = asPlainObject(options);
  const requestedStatuses = normalizeStringArray(
    Array.isArray(opts.statuses) && opts.statuses.length
      ? opts.statuses
      : [opts.status || 'confirmed'],
  )
    .map((value) => normalizeText(value).toLowerCase())
    .filter((value) => value === 'confirmed' || value === 'cancelled');
  const statuses = requestedStatuses.length ? requestedStatuses : ['confirmed'];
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
    normalizedDecision !== 'confirm' &&
    normalizedDecision !== 'cancel' &&
    normalizedDecision !== 'message'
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
  if (
    !['pending', 'partially-approved'].includes(normalizeText(current.status))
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
  if (normalizedDecision === 'message') {
    if (normalizeText(current.kind).toLowerCase() !== 'interact') {
      throw new AppError('invalid-request', 'Only interact requests accept chat messages');
    }
    const payload = normalizeStoredPayload(current.payload);
    const interaction = appendInteractionChatMessage(payload.interaction, {
      role: 'user',
      kind: 'message',
      text: message,
    });
    const { operations, interaction: nextInteraction } = buildInteractOperationsFromMessage(
      interaction,
      message,
    );
    const describedInteraction = appendInteractionChatMessage(nextInteraction, {
      role: 'assistant',
      kind: 'applied_changes',
      text: operations.length
        ? operations
            .map((item) =>
              item.type === 'slot_patch'
                ? `Updated ${item.slotId} -> ${item.value}`
                : `Added instruction -> ${item.text}`,
            )
            .join('\n')
        : 'No changes applied',
    });
    const nextPayload = {
      ...payload,
      interaction: describedInteraction,
    };
    await ActionRequests.updateAsync(normalizedRequestId, {
      $set: {
        payload: nextPayload,
        statusText: 'Updating preview',
        updatedAt: new Date(),
      },
    });
    const updatedRequest = await ActionRequests.findOneAsync(normalizedRequestId);
    publishActionsEvent('actions.request.updated', {
      request: normalizeRequestForClient(updatedRequest || current),
      reason: 'chat-message',
    });
    await scheduleInteractRequestRefresh(normalizedRequestId, 'chat-message');
    const refreshed = await ActionRequests.findOneAsync(normalizedRequestId);
    return normalizeRequestForClient(refreshed || updatedRequest || current);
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
  const kind = normalizeText(current.kind).toLowerCase() || 'confirm';
  const interactResolvedResult =
    kind === 'interact' && aggregate.status === 'confirmed'
      ? buildInteractResolvedResult(current)
      : null;
  await ActionRequests.updateAsync(
    normalizedRequestId,
    {
      $set: {
        status: aggregate.status,
        statusText: aggregate.statusText,
        resolvedAt:
          aggregate.status === 'confirmed' || aggregate.status === 'cancelled'
            ? new Date()
            : null,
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
            aggregate.status === 'confirmed' || aggregate.status === 'cancelled'
              ? normalizedActorId
              : '',
          resolvedVia:
            aggregate.status === 'confirmed' || aggregate.status === 'cancelled'
              ? normalizedChannel
              : '',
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
  if (aggregate.status === 'confirmed') {
    normalizedUpdated = await ensureConfirmedDeferredActionResolved(updated || current);
    updated = await ActionRequests.findOneAsync(normalizedRequestId);
  }
  publishActionsEvent(
    aggregate.status === 'confirmed' || aggregate.status === 'cancelled'
      ? 'actions.request.resolved'
      : 'actions.request.updated',
    {
      request: normalizedUpdated,
    },
  );
  if (
    updated &&
    (aggregate.status === 'confirmed' || aggregate.status === 'cancelled')
  ) {
    await notifyResolutionHandlers(updated);
  }
  return normalizedUpdated;
}

registerMethods({
  async 'actions.listPending'(input) {
    check(input, Match.Maybe(Object));
    const source = asPlainObject(input);
    return listPendingActionRequestsForActor(source.actorId, source);
  },

  async 'actions.listHistory'(input) {
    check(input, Match.Maybe(Object));
    const source = asPlainObject(input);
    return listHistoricalActionRequestsForActor(source.actorId, source);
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
