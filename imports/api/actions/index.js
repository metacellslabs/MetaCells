import crypto from 'crypto';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { defineModel } from '../../../lib/orm.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import { FormulaEngine } from '../../engine/formula-engine.js';
import { WorkbookStorageAdapter } from '../../engine/workbook-storage-adapter.js';
import { StorageService } from '../../engine/storage-service.js';
import { decodeWorkbookDocument } from '../sheets/workbook-codec.js';
import {
  getCellSourceText,
  getCellStateText,
  listWorkbookCellEntries,
} from '../sheets/cell-record-helpers.js';
import { resolveActionFormulaInvocation } from './formula-runtime.js';

export const ActionRequests = defineModel('action_requests');
export const ActionResponses = defineModel('action_responses');
export const ActionDeliveries = defineModel('action_deliveries');
const Sheets = defineModel('sheets');

const resolutionHandlers = new Set();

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

function buildInputFingerprint({ message, media }) {
  return sha1(
    JSON.stringify({
      message: normalizeText(message),
      media: normalizeMediaPayload(media),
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
  };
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
          }
        : {
            booleanValue: null,
            resolvedBy: '',
            resolvedVia: '',
            resolutionReason: '',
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
    const pendingConfirmCells = listWorkbookCellEntries(workbook).filter(
      ({ cell }) => {
        const raw = getCellSourceText(cell);
        const state = normalizeText(getCellStateText(cell)).toLowerCase();
        return (
          state === 'pending' &&
          /^=/.test(String(raw || '').trim()) &&
          /(^|[^A-Za-z0-9_])CONFIRM\s*\(/i.test(String(raw || ''))
        );
      },
    );
    if (normalizeId(opts.sheetId)) {
      const targetSheetId = normalizeId(opts.sheetId);
      pendingConfirmCells.splice(
        0,
        pendingConfirmCells.length,
        ...pendingConfirmCells.filter(
          ({ sheetId }) => normalizeId(sheetId) === targetSheetId,
        ),
      );
    }
    if (normalizeText(opts.cellId)) {
      const targetCellId = normalizeText(opts.cellId).toUpperCase();
      pendingConfirmCells.splice(
        0,
        pendingConfirmCells.length,
        ...pendingConfirmCells.filter(
          ({ cellId }) => normalizeText(cellId).toUpperCase() === targetCellId,
        ),
      );
    }
    if (!pendingConfirmCells.length) continue;

    const { formulaEngine } = buildWorkbookFormulaEngine(workbook);
    for (
      let cellIndex = 0;
      cellIndex < pendingConfirmCells.length && materializedCount < 10;
      cellIndex += 1
    ) {
      const entry = pendingConfirmCells[cellIndex];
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

export async function ensureActionRequest(input) {
  const source = asPlainObject(input);
  const actorId = normalizeId(source.actorId) || 'local-user';
  const formulaName = normalizeText(source.formulaName).toUpperCase() || 'CONFIRM';
  const payload = buildRequestPayload({
    message: source.message,
    media: source.media,
    title: source.title,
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
  });
  const resolutionPolicy = buildResolutionPolicy({
    eligibleActors:
      source.eligibleActors && source.eligibleActors.length
        ? source.eligibleActors
        : [actorId],
  });
  const deliveryPolicy = buildDeliveryPolicy(source.deliveryPolicy, resolutionPolicy);
  const existing = await findLatestRequestByKey(requestKey);
  if (
    existing &&
    normalizeText(existing.inputFingerprint) === inputFingerprint &&
    ['pending', 'partially-approved', 'confirmed', 'cancelled'].includes(
      normalizeText(existing.status),
    )
  ) {
    return normalizeRequestForClient(existing);
  }
  if (existing) {
    await supersedeRequestsForKey(requestKey);
  }

  const doc = {
    kind: normalizeText(source.kind) || 'confirm',
    scope: normalizeText(source.scope) || 'cell-evaluation',
    sheetDocumentId: normalizeId(source.sheetDocumentId),
    sheetId: normalizeId(source.sheetId),
    cellId: normalizeText(source.cellId).toUpperCase(),
    formulaName,
    actorId,
    requestKey,
    inputFingerprint,
    status: 'pending',
    statusText: normalizeText(source.statusText) || 'Waiting for confirmation',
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
    },
  };
  const requestId = await ActionRequests.insertAsync(doc);
  const created = await ActionRequests.findOneAsync(requestId);
  await ensureActionDeliveriesForRequest(created || { ...doc, _id: requestId });
  publishActionsEvent('actions.request.created', {
    request: normalizeRequestForClient(created || { ...doc, _id: requestId }),
  });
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

export async function resolveActionRequest(requestId, actorId, decision, channel = 'api') {
  const normalizedRequestId = normalizeId(requestId);
  const normalizedActorId = normalizeId(actorId) || 'local-user';
  const normalizedDecision = normalizeText(decision).toLowerCase();
  const normalizedChannel = normalizeText(channel).toLowerCase() || 'api';
  if (!normalizedRequestId) {
    throw new AppError('invalid-request', 'Action request id is required');
  }
  if (normalizedDecision !== 'confirm' && normalizedDecision !== 'cancel') {
    throw new AppError('invalid-request', 'Action decision must be confirm or cancel');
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
          booleanValue: aggregate.booleanValue,
          resolvedBy:
            aggregate.status === 'confirmed' || aggregate.status === 'cancelled'
              ? normalizedActorId
              : '',
          resolvedVia:
            aggregate.status === 'confirmed' || aggregate.status === 'cancelled'
              ? normalizedChannel
              : '',
          resolutionReason: aggregate.resolutionReason,
        },
      },
    },
  );
  const updated = await ActionRequests.findOneAsync(normalizedRequestId);
  const normalizedUpdated = normalizeRequestForClient(updated || current);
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

  async 'actions.respond'(input) {
    check(input, Object);
    const source = asPlainObject(input);
    return resolveActionRequest(
      source.requestId,
      source.actorId,
      source.decision,
      source.channel,
    );
  },
});
