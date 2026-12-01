import crypto from 'node:crypto';
import { defineModel } from '../../../lib/orm.js';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { logOperationalEvent } from '../../../lib/operational-log.js';
import { getPublicAppBaseUrl } from '../../../lib/service-defaults.js';
import { getAppAuthConfig } from '../auth/index.js';
import {
  isRuntimeV2ExecutionMode,
  isRuntimeV2OnlyWorkbook,
  readRuntimeV2Rollout,
} from '../runtime-v2/rollout.js';
import { writeRuntimeV2CellSources } from '../runtime-v2/core.js';
import { inferRuntimeV2LegacySource } from '../runtime-v2/compatibility.js';
import { signHs256Token } from '../auth/token.js';
import {
  buildExplicitTargetCellMap,
  buildTargetCellMap,
  collectAffectedCellKeysFromSignals,
  computeSheetSnapshot,
  createDependencyCollector,
  evaluateCellWithSearchEmbeddings,
  invalidateWorkbookDependencies,
  isDependencyGraphAuthoritative,
  rebuildWorkbookDependencyGraph,
} from './server/compute.js';
import {
  assertWorkbookHasNoInlineAttachmentContent,
  buildArtifactPath,
  Artifacts,
  externalizeAttachmentPayloadContent,
  externalizeWorkbookAttachmentArtifacts,
  hydrateWorkbookAttachmentArtifacts,
  buildAttachmentSourceValue,
  createTextArtifact,
  getArtifactById,
  getArtifactBinary,
  getArtifactText,
  parseAttachmentSourceValue,
  stripWorkbookAttachmentInlineData,
} from '../artifacts/index.js';
import { createImageAttachmentThumbnails } from '../files/image-thumbnail-pipeline.js';
import {
  assertWorkbookHasNoInlineCacheEntries,
  externalizeWorkbookCacheEntriesAsync,
  hydrateWorkbookCacheEntriesAsync,
} from '../workbook-cache/index.js';
import { normalizeAttachmentThumbnails } from '../../lib/attachment-thumbnails.js';
import { normalizeComputePolicy } from '../../lib/compute-policy.js';
import {
  ARTIFACT_LIFECYCLES,
  ARTIFACT_STATUSES,
  CELL_STATUSES,
  CONTENT_KINDS,
  FORMULA_RESULT_KINDS,
  RUNTIME_STATUS_CODES,
  VIRTUAL_FORMULA_STEP_KINDS,
  WORKBOOK_OBJECT_KINDS,
  WORKBOOK_RECOMPUTE_STATUSES,
  WORKBOOK_SIGNAL_KINDS,
  getArtifactStatusText,
  getAttachmentLifecycle,
  getCellStatusName,
  isRuntimeInvocationPending,
  isRuntimePendingPlaceholder,
  isRuntimeWaitingText,
  normalizeArtifactStatus,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../lib/cell-state.js';
import {
  attachCalcGraphRuntimeSnapshot,
  readCalcGraphRuntimeSnapshot,
} from './calc-graph/in-memory-calc-graph.js';
import { decodeStorageMap } from './storage-codec.js';
import { getAIResultMode, isExplicitAsyncAIFormula } from '../../lib/ai-formula.js';
import {
  applyClientWorkbookPatch,
  buildClientWorkbookSnapshot,
  buildWorkbookFromFlatStorage,
  decodeSheetDocumentStorage,
  decodeWorkbookDocument,
  encodeWorkbookForDocument,
} from './workbook-codec.js';
import {
  getCellDisplayValueText,
  getCellErrorText,
  getCellGeneratedByText,
  getCellRuntimeValueText,
  getCellStateText,
  buildWorkbookCellPatchRecordFromCell,
  buildRuntimeCellSnapshotFromRecord,
  getCellSourceText,
  getWorkbookCellRecord,
  hasRuntimeCellFields,
  listWorkbookCellEntries,
  compactWorkbookResponseCellRecord,
  normalizeDocumentPersistCellRecord,
  normalizeRuntimeCellForDiffRecord,
} from './cell-record-helpers.js';
import {
  deleteWorkbookCellRecord,
  getWorkbookSheetRecord,
  listWorkbookSheetCellEntries,
  listWorkbookSheetIds,
  setWorkbookCellRecord,
} from './cell-snapshot-facade.js';
import {
  compactWorkbookCellRecordPayload,
  compactWorkbookCellTextPayloads,
  getWorkbookCellRecordHydrated,
  getWorkbookCellTextFieldHydrated,
  hydrateWorkbookCellTextPayloads,
  setWorkbookCellRecordCompact,
  setWorkbookCellSourceCompact,
} from './cell-payload-store.js';
import {
  buildCellRunToken,
  checkCellRunTokenForWorkbook,
} from './cell-run-token.js';
import { getMissingAttachmentJobMessage } from './attachment-recovery-messages.js';
import {
  isRuntimeDependencyTokenRegression,
  mergeRuntimeWorkbookIntoDocumentWorkbook,
} from './runtime-workbook-merge.js';
import {
  updateSheetDocumentFields,
  updateSheetRuntimeFields,
} from './sheet-update-helpers.js';
import { normalizeImportedWorkbook } from './imported-workbook.js';

export {
  assertCurrentCellRun,
  buildCellRunToken,
  checkCellRunTokenForWorkbook,
} from './cell-run-token.js';
import {
  enqueueAIChatRequestAccepted,
  notifyQueuedSheetDependenciesChanged,
  registerAIQueueSheetRuntimeHooks,
  enqueueAIChatRequest,
} from '../ai/index.js';
import { recordAIProfileEvent } from '../ai/profile-events.js';
import { registerFileQueueSheetRuntimeHooks } from '../files/index.js';
import {
  backfillImageAttachmentThumbnails,
  backfillWorkbookImageAttachmentThumbnails,
} from './attachment-thumbnail-backfill.js';
import {
  ASYNC_CONTINUATION_KIND,
  registerAsyncContinuationHandler,
  continueAsyncContinuationSuccess,
  continueAsyncContinuationFailure,
} from '../async-continuations/index.js';
import { Jobs, JOB_STATUS } from '../jobs/index.js';
import { hydrateJobPayloadValue } from '../jobs/payload-store.js';
import {
  dispatchWatcherSignals as dispatchVirtualFormulaWatcherSignals,
  loadInstalledVirtualFormulaDefinitions,
  normalizeVirtualFormulaPackage,
  registerVirtualFormulaRuntimeHooks,
} from '../virtual-formulas/index.js';
import {
  extractChannelMentionLabels,
  formatChannelEventForPrompt,
  getChannelAttachmentLinkEntries,
  normalizeChannelLabel,
} from '../channels/mentioning.js';
import { getActiveChannelPayloadMap } from '../channels/runtime-state.js';
import {
  buildChannelAttachmentPath,
  ChannelEvents,
} from '../channels/events.js';
import { FormulaEngine } from '../../engine/formula-engine.js';
import { AIService } from '../../ui/metacell/runtime/ai-service.js';
import { StorageService } from '../../engine/storage-service.js';
import { WorkbookStorageAdapter } from '../../engine/server-workbook-storage-adapter.js';
import {
  isSelectFormulaRaw,
  parseSelectDisplayValue,
} from '../../engine/formulas/select-runtime.js';
import { AI_MODE, GRID_COLS, GRID_ROWS } from '../../engine/constants.js';
import { buildAttachmentLinksMarkdown } from '../channels/mentioning.js';
import { createServerCellUpdateProfiler } from '../../lib/cell-update-profile.js';
import {
  buildComputedFinancialModelWorkbook,
  buildComputedFormulaTestWorkbook,
} from './formula-test-workbook.js';
import { publishWorkbookEvent } from './events/events-bus.js';
import { publishServerEvent } from '../../../server/ws-events.js';
import {
  RecomputeTraces,
  clearRecomputeTraces,
  recordRecomputeTrace,
  summarizeRecomputeTraces,
} from '../recompute-traces/index.js';
import {
  AppSettings,
  DEFAULT_SETTINGS_ID,
  getJobSettingsSync,
  getSettingsDoc,
} from '../settings/index.js';
import { debugLog } from '../../lib/debug-log.js';
import { getRegisteredChannelConnectorById } from '../channels/connectors/index.js';
import { getCardProviderBlueprintById } from '../channels/extensions/card-provider/registry.js';
import { getSocialProviderBlueprintById } from '../channels/extensions/social-provider/registry.js';
import {
  ensureActionRequest,
  loadConfirmedActionOverridesForRun,
  registerActionRequestResolutionHandler,
} from '../actions/index.js';
import { AppUsers, isAppAuthEnabled } from '../auth/index.js';
import { resolvePendingRuntimeActionInvocation } from './runtime-action-evaluation.js';

function logSheetsStartupSelfHeal(event, payload) {
  debugLog('sheetsStartupSelfHeal', `[sheets] ${event}`, payload);
}

function logChannelFeed(event, payload) {
  debugLog('channelFeed', `[channel] ${event}`, payload);
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isPendingAttachmentLifecycle(attachment) {
  return getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING;
}

function isMaterializedAttachmentLifecycle(attachment) {
  return getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.MATERIALIZED;
}

function isConvertingAttachmentLifecycle(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : null;
  return (
    isPendingAttachmentLifecycle(source) &&
    normalizeArtifactStatus(source && source.artifactStatus) ===
      ARTIFACT_STATUSES.CONVERTING
  );
}

function buildActionEnsureRequest(input) {
  return ensureActionRequest(input);
}

function mergeVirtualFormulaOverrides(...sources) {
  const result = {};
  sources.forEach((source) => {
    const overrides = source && typeof source === 'object' ? source : {};
    Object.entries(overrides).forEach(([sheetId, cells]) => {
      if (!cells || typeof cells !== 'object' || Array.isArray(cells)) return;
      if (!result[sheetId]) result[sheetId] = {};
      Object.entries(cells).forEach(([cellId, value]) => {
        result[sheetId][String(cellId || '').toUpperCase()] = value;
      });
    });
  });
  return result;
}

function runSerializedRuntimeMutation(sheetDocumentId, fn) {
  const key = String(sheetDocumentId || '').trim();
  if (!key) {
    return Promise.resolve().then(() => (typeof fn === 'function' ? fn() : null));
  }
  const previous = runtimeMutationQueueBySheetId.get(key) || Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => (typeof fn === 'function' ? fn() : null));
  runtimeMutationQueueBySheetId.set(
    key,
    next.finally(() => {
      if (runtimeMutationQueueBySheetId.get(key) === next) {
        runtimeMutationQueueBySheetId.delete(key);
      }
    }),
  );
  return next;
}

function resolveChannelBlueprintForConnector(connectorId) {
  const target = String(connectorId || '').trim();
  if (!target) return null;
  return getCardProviderBlueprintById(target) || getSocialProviderBlueprintById(target) || null;
}

async function recomputeSheetCellForResolvedActionRequest(request) {
  const source = request && typeof request === 'object' ? request : {};
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  const activeSheetId = String(source.sheetId || '').trim();
  const cellId = String(source.cellId || '').trim().toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !cellId) return false;

  const sheetDocument = await normalizeSheetDocument(sheetDocumentId);
  if (!sheetDocument) return false;
  const persistedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
  const repairedWorkbook = isDependencyGraphAuthoritative(persistedWorkbook)
    ? persistedWorkbook
    : rebuildWorkbookDependencyGraph(persistedWorkbook);
  const hydratedWorkbook = await hydrateWorkbookRuntimePayloads(repairedWorkbook);
  const explicitTargetCellMap = buildExplicitTargetCellMap(activeSheetId, [cellId]);
  const channelPayloads = await getActiveChannelPayloadMapForWorkbookTargets(
    hydratedWorkbook,
    explicitTargetCellMap,
  );
  await computeSheetSnapshot({
    sheetDocumentId,
    workbookData: hydratedWorkbook,
    activeSheetId,
    channelPayloads,
    forceRefreshAI: false,
    manualTriggerAI: false,
    computeReasonAI: 'action-response',
    waitForPendingAI: false,
    changedSignals: [{ kind: WORKBOOK_OBJECT_KINDS.CELL, sheetId: activeSheetId, cellId }],
    explicitTargetCellMap,
    persistWorkbook: async (nextWorkbook) => {
      const latestSheetDocument = await Sheets.findOneAsync(
        { _id: sheetDocumentId },
        { fields: { workbook: 1, runtimeWorkbook: 1 } },
      );
      const latestPersistedWorkbook =
        getMergedWorkbookFromSheetDocument(latestSheetDocument);
      await applyRuntimeWorkbookMutation({
        sheetDocumentId,
        activeSheetId,
        previousWorkbook: latestPersistedWorkbook,
        nextWorkbook: decodeWorkbookDocument(nextWorkbook),
        mutationPath: 'action-response:compute-persist',
      });
    },
  });
  return true;
}

registerActionRequestResolutionHandler(async (request) => {
  try {
    await recomputeSheetCellForResolvedActionRequest(request);
  } catch (error) {
    console.error('[actions] failed to recompute resolved request', error);
  }
});

async function resolveRequiredChannelsForFormula(sheetDocument, activeSheetId, cellId) {
  const ownerUserId = getSheetDocumentOwnerUserId(sheetDocument);
  const settingsDoc = await getSettingsDoc(
    ownerUserId ? { userId: ownerUserId } : null,
  );
  const configuredChannels = Array.isArray(settingsDoc && settingsDoc.communicationChannels)
    ? settingsDoc.communicationChannels
    : [];
  const workbook = decodeWorkbookDocument(
    getMergedWorkbookFromSheetDocument(sheetDocument) || {},
  );
  const storage = new WorkbookStorageAdapter(workbook, {
    sheetDocumentId: String(sheetDocument && sheetDocument._id ? sheetDocument._id : ''),
  });
  const dependencies = storage.getCellDependencies(
    String(activeSheetId || '').trim(),
    String(cellId || '').trim().toUpperCase(),
  );
  const labels = Array.isArray(dependencies && dependencies.channelLabels)
    ? dependencies.channelLabels
    : [];
  const seen = new Set();

  return labels
    .map((entry) => normalizeChannelLabel(entry && typeof entry === 'object' ? entry.label : entry))
    .filter(Boolean)
    .map((label) => {
      const configuredChannel =
        configuredChannels.find(
          (channel) =>
            channel &&
            normalizeChannelLabel(channel.label) === label,
        ) || null;
      const connectorId = String(
        (configuredChannel && configuredChannel.connectorId) || label,
      ).trim();
      const connector = getRegisteredChannelConnectorById(connectorId);
      const blueprint = resolveChannelBlueprintForConnector(connectorId);
      return {
        id: connectorId || label,
        label,
        connectorId,
        channelId: String((configuredChannel && configuredChannel.id) || '').trim(),
        packageId: String((configuredChannel && configuredChannel.packageId) || '').trim(),
        blueprintId: String((blueprint && blueprint.id) || connectorId).trim(),
        providerTemplate: String(
          (blueprint && blueprint.providerTemplate) ||
            (connector && connector.providerTemplate) ||
            'channel',
        ).trim(),
        provider: String(
          (blueprint && blueprint.provider) ||
            (connector && connector.name) ||
            connectorId,
        ).trim(),
        oauth: !!(connector && connector.capabilities && connector.capabilities.oauth),
        authKind:
          connector && connector.capabilities && connector.capabilities.oauth
            ? 'oauth'
            : '',
        summary: String(
          (blueprint && blueprint.summary) ||
            (connector && connector.description) ||
            '',
        ).trim(),
      };
    })
    .filter((entry) => {
      const key = `${String(entry.connectorId || '').trim()}::${String(entry.label || '').trim()}`;
      if (!entry.connectorId || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export const Sheets = defineModel('sheets');
const runtimeMutationQueueBySheetId = new Map();
const attachmentRecoveryJobQueryCache = new Map();
const ATTACHMENT_RECOVERY_JOB_QUERY_HIT_TTL_MS = 500;
const ATTACHMENT_RECOVERY_JOB_QUERY_MISS_TTL_MS = 10000;
const PENDING_ATTACHMENT_MISSING_JOB_GRACE_MS = 5000;
export { RecomputeTraces };

function withAttachmentRecoveryJobQueryCache(key, ttlMs, load, ttlResolver = null) {
  const normalizedKey = String(key || '').trim();
  if (!normalizedKey) {
    return Promise.resolve().then(load);
  }
  const now = Date.now();
  const current = attachmentRecoveryJobQueryCache.get(normalizedKey);
  if (current && current.expiresAt > now && current.data !== undefined) {
    return Promise.resolve({ value: current.data, cacheHit: true });
  }
  if (current && current.promise) {
    return current.promise.then((value) => ({ value, cacheHit: true }));
  }
  const promise = Promise.resolve()
    .then(load)
    .then((value) => {
      const resolvedTtlMs =
        typeof ttlResolver === 'function'
          ? ttlResolver(value, ttlMs)
          : ttlMs;
      attachmentRecoveryJobQueryCache.set(normalizedKey, {
        data: value,
        promise: null,
        expiresAt: Date.now() + Math.max(50, Number(resolvedTtlMs) || 250),
      });
      return value;
    })
    .catch((error) => {
      attachmentRecoveryJobQueryCache.delete(normalizedKey);
      throw error;
    });
  attachmentRecoveryJobQueryCache.set(normalizedKey, {
    data: undefined,
    promise,
    expiresAt: now + Math.max(50, Number(ttlMs) || 250),
  });
  return promise.then((value) => ({ value, cacheHit: false }));
}

function collectChangedSignalKinds(signals) {
  const result = {};
  const items = Array.isArray(signals) ? signals : [];
  for (let index = 0; index < items.length; index += 1) {
    const signal = items[index] && typeof items[index] === 'object' ? items[index] : {};
    const kind = String(signal.kind || '').trim().toLowerCase() || 'unknown';
    result[kind] = (Number(result[kind]) || 0) + 1;
  }
  return result;
}

function isFormulaSourceValue(rawValue, metaValue = null) {
  const raw = String(rawValue == null ? '' : rawValue);
  if (!raw) return false;
  return !!(getAIResultMode(raw, metaValue) || /^=/.test(raw));
}

function cloneDebugValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => cloneDebugValue(item));
  }
  if (value && typeof value === 'object') {
    const next = {};
    Object.keys(value).forEach((key) => {
      next[key] = cloneDebugValue(value[key]);
    });
    return next;
  }
  return value;
}

function normalizeDebugCellIdList(cellIds) {
  return (Array.isArray(cellIds) ? cellIds : [])
    .map((cellId) => String(cellId || '').trim().toUpperCase())
    .filter(Boolean);
}

function normalizeSheetOwnerUserId(value) {
  return String(value || '').trim();
}

function getMethodUserId(context) {
  const source = context && typeof context === 'object' ? context : {};
  return normalizeSheetOwnerUserId(
    source.userId ||
      (source.user && (source.user.id || source.user._id)) ||
      '',
  );
}

async function getStoredWorkbookRuntimeAuthority(workbookId, context) {
  const normalizedWorkbookId = String(workbookId || '').trim();
  if (!normalizedWorkbookId) return 'legacy';
  const actorId = getMethodUserId(context) || 'system';
  const rollout = await readRuntimeV2Rollout({
    tenantId: actorId === 'system' ? 'system' : `user:${actorId}`,
    workspaceId: `workbook:${normalizedWorkbookId}`,
    workbookId: normalizedWorkbookId,
  });
  if (!rollout) return 'legacy';
  if (rollout.mode === 'v2-only') return 'v2-only';
  if (rollout.killSwitch === true) return 'legacy';
  return rollout.source === 'stored' &&
    isRuntimeV2ExecutionMode(rollout.mode)
    ? 'v2'
    : 'legacy';
}

async function syncWorkbookAuthoringToRuntimeV2(
  workbookId,
  workbook,
  context,
) {
  const normalizedWorkbookId = String(workbookId || '').trim();
  const actorId = getMethodUserId(context) || 'system';
  const tenantId = actorId === 'system' ? 'system' : `user:${actorId}`;
  const workspaceId = `workbook:${normalizedWorkbookId}`;
  const cellsBySheet = new Map();

  for (const entry of listWorkbookCellEntries(workbook)) {
    if (getCellGeneratedByText(entry.cell)) continue;
    const inferred = inferRuntimeV2LegacySource(entry.cell);
    if (
      !String(inferred.source || '').trim() &&
      !String(inferred.sourceType || '').startsWith('ai-')
    ) {
      continue;
    }
    const sheetId = String(entry.sheetId || '').trim();
    const cells = cellsBySheet.get(sheetId) || [];
    cells.push({
      cellId: String(entry.cellId || '').trim().toUpperCase(),
      ...inferred,
    });
    cellsBySheet.set(sheetId, cells);
  }

  const writes = [];
  for (const [sheetId, cells] of cellsBySheet.entries()) {
    const result = await writeRuntimeV2CellSources({
      workbookId: normalizedWorkbookId,
      sheetId,
      cells,
      actorId,
      tenantId,
      workspaceId,
    });
    writes.push({ sheetId, count: result.cells.length });
  }
  return {
    workbookId: normalizedWorkbookId,
    count: writes.reduce((total, write) => total + write.count, 0),
    writes,
  };
}

function isSystemSheetAccessContext(context) {
  const source = context && typeof context === 'object' ? context : {};
  return source.system === true;
}

function isSheetOwnershipEnforced(context) {
  return isAppAuthEnabled() && !isSystemSheetAccessContext(context);
}

function assertSheetMethodContext(
  context,
  message = 'Workbook access requires an authenticated user',
) {
  if (isSheetOwnershipEnforced(context) && !getMethodUserId(context)) {
    throw new AppError('forbidden', message);
  }
}

function getSheetDocumentOwnerUserId(sheetDocument) {
  return normalizeSheetOwnerUserId(
    sheetDocument &&
      typeof sheetDocument === 'object' &&
      Object.prototype.hasOwnProperty.call(sheetDocument, 'ownerUserId')
      ? sheetDocument.ownerUserId
      : '',
  );
}

function normalizeMediaLibraryLimit(value) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 500;
  return Math.min(Math.max(parsed, 1), 1000);
}

function normalizeMediaLibrarySize(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
}

function getArtifactMediaKind(artifact) {
  const mimeType = String(artifact && artifact.mimeType || '').trim().toLowerCase();
  const fileName = String(artifact && artifact.fileName || '').trim().toLowerCase();
  if (mimeType.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(fileName)) {
    return 'image';
  }
  if (mimeType.indexOf('video/') === 0 || /\.(mp4|mov|webm|m4v)$/i.test(fileName)) {
    return 'video';
  }
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(fileName)) {
    return 'pdf';
  }
  return '';
}

function isMediaLibraryThumbnailArtifact(artifact) {
  const fileName = String(artifact && artifact.fileName || '').trim();
  return /\.(cell|preview)\.(png|jpe?g|webp)$/i.test(fileName);
}

function buildMediaLibraryVariantFileName(fileName, variantKey) {
  const raw = String(fileName || 'attachment').trim() || 'attachment';
  const stem = raw.replace(/\.[^./\\]+$/, '') || 'attachment';
  return `${stem}.${String(variantKey || 'preview').trim() || 'preview'}.png`;
}

function buildAbsoluteAppUrl(pathname) {
  const pathText = String(pathname || '').trim();
  if (/^https?:\/\//i.test(pathText)) return pathText;
  const base = String(getPublicAppBaseUrl() || '').replace(/\/+$/g, '');
  return `${base}${pathText.startsWith('/') ? '' : '/'}${pathText}`;
}

function buildMediaLibraryOwnerQuery(sheetIds, extra = {}) {
  const ids = (Array.isArray(sheetIds) ? sheetIds : [])
    .map((sheetId) => String(sheetId || '').trim())
    .filter(Boolean);
  if (!ids.length) return null;
  return {
    ...extra,
    ownerType: 'workbook-cell',
    $or: ids.map((sheetId) => ({ ownerId: { $startsWith: `${sheetId}:` } })),
  };
}

function splitWorkbookCellOwnerId(ownerId) {
  const parts = String(ownerId || '').split(':');
  return {
    sheetDocumentId: String(parts[0] || '').trim(),
    sheetId: String(parts[1] || '').trim(),
    cellId: String(parts[2] || '').trim().toUpperCase(),
  };
}

function getPromptArtifactKey(ownerId, fileName) {
  return `${String(ownerId || '').trim()}\n${String(fileName || '').trim()}.prompt.txt`;
}

async function maybeCreateMediaLibraryThumbnail(artifact) {
  const source = artifact && typeof artifact === 'object' ? artifact : null;
  if (!source) return null;
  const ownerId = String(source.ownerId || '').trim();
  if (!ownerId) return null;
  try {
    const binary = await getArtifactBinary(String(source._id || ''));
    const buffer = binary && Buffer.isBuffer(binary.buffer) ? binary.buffer : null;
    if (!buffer || !buffer.length) return null;
    return await createImageAttachmentThumbnails({
      buffer,
      mimeType: String(binary.mimeType || source.mimeType || 'application/octet-stream'),
      fileName: String(binary.fileName || source.fileName || 'artifact'),
      owner: {
        ownerType: 'workbook-cell',
        ownerId,
      },
    });
  } catch (_error) {
    return null;
  }
}

async function requireAccessibleMediaArtifact(context, artifactId) {
  assertSheetMethodContext(
    context,
    'Media library access requires an authenticated user',
  );
  await maybeClaimLegacySheetsForContext(context);
  const normalizedArtifactId = String(artifactId || '').trim();
  if (!normalizedArtifactId) {
    throw new AppError('artifact-required', 'Media artifact id is required');
  }
  const artifact = await Artifacts.findOneAsync(
    { _id: normalizedArtifactId },
    {
      fields: {
        _id: 1,
        kind: 1,
        mimeType: 1,
        fileName: 1,
        ownerId: 1,
        ownerType: 1,
      },
    },
  );
  if (!artifact || String(artifact.kind || '') !== 'binary') {
    throw new AppError('artifact-not-found', 'Media artifact was not found');
  }
  if (String(artifact.ownerType || '') !== 'workbook-cell') {
    throw new AppError('forbidden', 'Media artifact is not part of a workbook');
  }
  if (!getArtifactMediaKind(artifact) || isMediaLibraryThumbnailArtifact(artifact)) {
    throw new AppError('unsupported-artifact', 'Media artifact cannot be shared');
  }
  const owner = splitWorkbookCellOwnerId(artifact.ownerId);
  const sheetDocument = await Sheets.findOneAsync(
    { _id: owner.sheetDocumentId },
    { fields: { _id: 1, ownerUserId: 1 } },
  );
  if (!canAccessSheetDocument(sheetDocument, context)) {
    throw new AppError('forbidden', 'Media artifact access is forbidden');
  }
  return artifact;
}

export async function createMediaPublicLink(context, artifactId) {
  const artifact = await requireAccessibleMediaArtifact(context, artifactId);
  const config = getAppAuthConfig();
  const secret = String(config && config.secret || '').trim();
  if (!secret) {
    throw new AppError(
      'public-link-unavailable',
      'Public media links require app auth secret configuration',
    );
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  const token = signHs256Token(
    {
      iss: 'metacells-app',
      typ: 'metacells-artifact-public',
      artifactId: String(artifact._id || ''),
      iat: nowSeconds,
      exp: nowSeconds + 30 * 24 * 60 * 60,
    },
    secret,
  );
  const path = `${buildArtifactPath(artifact._id)}?public_token=${encodeURIComponent(token)}`;
  return {
    artifactId: String(artifact._id || ''),
    publicUrl: buildAbsoluteAppUrl(path),
    expiresAt: new Date((nowSeconds + 30 * 24 * 60 * 60) * 1000),
  };
}

async function listMediaLibraryArtifacts(context, options = {}) {
  assertSheetMethodContext(
    context,
    'Media library access requires an authenticated user',
  );
  await maybeClaimLegacySheetsForContext(context);
  const ownerUserId = getMethodUserId(context);
  const sheetRows = await Sheets.find(
    isSheetOwnershipEnforced(context) ? { ownerUserId } : {},
    {
      fields: { _id: 1, name: 1, ownerUserId: 1, createdAt: 1, updatedAt: 1 },
      sort: { updatedAt: -1, createdAt: -1 },
    },
  ).fetchAsync();
  const sheetIds = sheetRows
    .map((row) => String(row && row._id || '').trim())
    .filter(Boolean);
  if (!sheetIds.length) return [];

  const sheetNameById = new Map(
    sheetRows.map((row) => [
      String(row && row._id || '').trim(),
      String(row && row.name || 'Untitled').trim() || 'Untitled',
    ]),
  );
  const limit = normalizeMediaLibraryLimit(options && options.limit);
  const mediaQuery = buildMediaLibraryOwnerQuery(sheetIds, { kind: 'binary' });
  const promptQuery = buildMediaLibraryOwnerQuery(sheetIds, { kind: 'text' });
  const [binaryArtifacts, promptArtifacts] = await Promise.all([
    Artifacts.find(mediaQuery, {
      fields: {
        _id: 1,
        kind: 1,
        mimeType: 1,
        fileName: 1,
        size: 1,
        ownerId: 1,
        ownerType: 1,
        createdAt: 1,
        updatedAt: 1,
      },
      sort: { createdAt: -1 },
      limit,
    }).fetchAsync(),
    Artifacts.find(promptQuery, {
      fields: {
        _id: 1,
        fileName: 1,
        ownerId: 1,
        text: 1,
        createdAt: 1,
      },
      sort: { createdAt: -1 },
      limit: Math.max(limit * 2, 1000),
    }).fetchAsync(),
  ]);
  const promptByOwnerAndName = new Map();
  (Array.isArray(promptArtifacts) ? promptArtifacts : []).forEach((artifact) => {
    const fileName = String(artifact && artifact.fileName || '').trim();
    if (!/\.prompt\.txt$/i.test(fileName)) return;
    const key = `${String(artifact && artifact.ownerId || '').trim()}\n${fileName}`;
    if (!promptByOwnerAndName.has(key)) {
      promptByOwnerAndName.set(key, String(artifact && artifact.text || ''));
    }
  });

  const thumbnailByOwnerAndName = new Map();
  (Array.isArray(binaryArtifacts) ? binaryArtifacts : []).forEach((artifact) => {
    if (!isMediaLibraryThumbnailArtifact(artifact)) return;
    const key = `${String(artifact && artifact.ownerId || '').trim()}\n${String(artifact && artifact.fileName || '').trim()}`;
    if (!thumbnailByOwnerAndName.has(key)) {
      thumbnailByOwnerAndName.set(key, {
        _id: String(artifact && artifact._id || ''),
        url: buildArtifactPath(artifact && artifact._id),
        name: String(artifact && artifact.fileName || '').trim(),
        type: String(artifact && artifact.mimeType || 'image/png').trim(),
      });
    }
  });

  const originalArtifacts = (Array.isArray(binaryArtifacts) ? binaryArtifacts : [])
    .filter((artifact) => !isMediaLibraryThumbnailArtifact(artifact));
  const missingThumbnailArtifacts = originalArtifacts
    .filter((artifact) => {
      const mediaKind = getArtifactMediaKind(artifact);
      if (mediaKind !== 'image' && mediaKind !== 'video') return false;
      const name = String(artifact && artifact.fileName || 'artifact').trim() || 'artifact';
      return !thumbnailByOwnerAndName.has(
        `${String(artifact && artifact.ownerId || '').trim()}\n${buildMediaLibraryVariantFileName(name, 'preview')}`,
      );
    })
    .slice(0, 24);
  for (const artifact of missingThumbnailArtifacts) {
    const thumbnails = await maybeCreateMediaLibraryThumbnail(artifact);
    const preview = normalizeAttachmentThumbnails(thumbnails)?.preview || null;
    if (!preview) continue;
    const key = `${String(artifact && artifact.ownerId || '').trim()}\n${String(preview.name || '').trim()}`;
    thumbnailByOwnerAndName.set(key, {
      _id: String(preview.binaryArtifactId || ''),
      url: String(preview.url || ''),
      name: String(preview.name || ''),
      type: String(preview.type || 'image/png'),
    });
  }

  return originalArtifacts
    .map((artifact) => {
      const fileType = getArtifactMediaKind(artifact);
      if (!fileType) return null;
      const owner = splitWorkbookCellOwnerId(artifact && artifact.ownerId);
      const name = String(artifact && artifact.fileName || 'artifact').trim() || 'artifact';
      const previewThumbnail = thumbnailByOwnerAndName.get(
        `${String(artifact && artifact.ownerId || '').trim()}\n${buildMediaLibraryVariantFileName(name, 'preview')}`,
      );
      return {
        _id: String(artifact && artifact._id || ''),
        name,
        type: String(artifact && artifact.mimeType || 'application/octet-stream').trim(),
        fileType,
        size: normalizeMediaLibrarySize(artifact && artifact.size),
        createdAt: artifact && artifact.createdAt ? new Date(artifact.createdAt) : null,
        updatedAt: artifact && artifact.updatedAt ? new Date(artifact.updatedAt) : null,
        ownerId: String(artifact && artifact.ownerId || '').trim(),
        sheetDocumentId: owner.sheetDocumentId,
        sheetId: owner.sheetId,
        cellId: owner.cellId,
        workbookName: sheetNameById.get(owner.sheetDocumentId) || 'Untitled',
        prompt: promptByOwnerAndName.get(getPromptArtifactKey(artifact && artifact.ownerId, name)) || '',
        url: buildArtifactPath(artifact && artifact._id),
        thumbnailUrl: String(previewThumbnail && previewThumbnail.url || ''),
      };
    })
    .filter(Boolean);
}

function canAccessSheetDocument(sheetDocument, context) {
  if (!sheetDocument) return false;
  if (!isSheetOwnershipEnforced(context)) return true;
  return getSheetDocumentOwnerUserId(sheetDocument) === getMethodUserId(context);
}

function buildPublicWebsiteCellKey(activeSheetId, cellId) {
  return [
    String(activeSheetId || '').trim(),
    String(cellId || '').trim().toUpperCase(),
  ].join(':');
}

function isPublicWebsiteCellEnabled(sheetDocument, activeSheetId, cellId) {
  const access =
    sheetDocument &&
    sheetDocument.publicAccess &&
    typeof sheetDocument.publicAccess === 'object'
      ? sheetDocument.publicAccess
      : {};
  const websiteCells =
    access.websiteCells && typeof access.websiteCells === 'object'
      ? access.websiteCells
      : {};
  return websiteCells[buildPublicWebsiteCellKey(activeSheetId, cellId)] === true;
}

function getPublicWebsiteCellSnapshot(sheetDocument, activeSheetId, cellId) {
  const access =
    sheetDocument &&
    sheetDocument.publicAccess &&
    typeof sheetDocument.publicAccess === 'object'
      ? sheetDocument.publicAccess
      : {};
  const snapshots =
    access.websiteCellSnapshots && typeof access.websiteCellSnapshots === 'object'
      ? access.websiteCellSnapshots
      : {};
  const snapshot = snapshots[buildPublicWebsiteCellKey(activeSheetId, cellId)];
  return snapshot && typeof snapshot === 'object' ? snapshot : null;
}

function getPublicWebsiteShortLink(sheetDocument, code) {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const access =
    sheetDocument &&
    sheetDocument.publicAccess &&
    typeof sheetDocument.publicAccess === 'object'
      ? sheetDocument.publicAccess
      : {};
  const links =
    access.websiteLinks && typeof access.websiteLinks === 'object'
      ? access.websiteLinks
      : {};
  const link = links[normalizedCode];
  return link && typeof link === 'object' ? link : null;
}

function normalizePublicWebsiteShortCode(value) {
  const code = String(value || '').trim().toUpperCase();
  return /^[A-Z0-9]{8}$/.test(code) ? code : '';
}

function generatePublicWebsiteShortCode() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (let index = 0; index < 8; index += 1) {
    code += alphabet[bytes[index] % alphabet.length];
  }
  return code;
}

async function createUniquePublicWebsiteShortCode(existingLinks) {
  const localLinks = existingLinks && typeof existingLinks === 'object' ? existingLinks : {};
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const code = generatePublicWebsiteShortCode();
    if (localLinks[code]) continue;
    const existing = await Sheets.findOneAsync(
      { [`publicAccess.websiteLinks.${code}`]: { $exists: true } },
      { fields: { _id: 1 } },
    );
    if (!existing) return code;
  }
  throw new AppError('short-link-collision', 'Could not allocate a public website link');
}

function normalizeWebsiteFileName(value, fallback = 'website.html') {
  const source = String(value || '').trim();
  const base = source
    .replace(/[\\/]/g, '-')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const normalized = base || String(fallback || 'website.html').trim() || 'website.html';
  return /\.html?$/i.test(normalized) ? normalized : `${normalized}.html`;
}

function isWebsiteFormulaSource(value) {
  return /^=\s*(?:WEBSITE|WEBPAGE|PAGE)\s*\(/i.test(
    String(value == null ? '' : value).trim(),
  );
}

function normalizeWebsiteHtml(value) {
  const source = String(value == null ? '' : value).trim();
  if (!source) return '';
  const withoutScripts = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\1/gi, '');
  if (/<!doctype|<html[\s>]/i.test(withoutScripts)) return withoutScripts;
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
    '<meta name="viewport" content="width=device-width, initial-scale=1" />' +
    '<title>Website</title></head><body>' +
    withoutScripts +
    '</body></html>'
  );
}

function escapePublicPreviewHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getPublicPreviewKindFromAttachment(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const type = String(source.type || '').trim().toLowerCase();
  const name = String(source.name || '').trim().toLowerCase();
  const generatedAs = String(source.generatedAs || '').trim().toUpperCase();
  if (
    generatedAs === 'WEBSITE' ||
    type.indexOf('text/html') === 0 ||
    /\.html?$/.test(name)
  ) {
    return 'html';
  }
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) {
    return 'image';
  }
  if (type.indexOf('video/') === 0 || /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(name)) {
    return 'video';
  }
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
    return 'pdf';
  }
  if (type.indexOf('text/') === 0 || /\.(txt|md|csv|tsv|json|log)$/i.test(name)) {
    return 'text';
  }
  if (String(source.content || '').trim() || String(source.contentArtifactId || '').trim()) {
    return 'text';
  }
  return '';
}

function extractPublicPreviewArtifactIdFromUrl(value) {
  const source = String(value || '').trim();
  const match = source.match(/\/(?:api\/)?artifacts\/([^/?#]+)/i);
  return match ? decodeURIComponent(match[1]) : '';
}

async function resolvePublicPreviewCellAttachmentFromWorkbook(
  workbook,
  activeSheetId,
  cellId,
) {
  const cell = await getWorkbookCellRecordHydrated(
    workbook,
    String(activeSheetId || '').trim(),
    String(cellId || '').trim().toUpperCase(),
  );
  if (!cell) return null;
  const attachment =
    parseAttachmentSourceValue(getCellRuntimeValueText(cell)) ||
    parseAttachmentSourceValue(getCellDisplayValueText(cell)) ||
    parseAttachmentSourceValue(getCellSourceText(cell));
  if (!attachment) return null;
  const previewKind = getPublicPreviewKindFromAttachment(attachment);
  if (!previewKind) return null;
  return attachment;
}

function buildPublicPreviewAssetPath(snapshot, assetArtifactId) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const sheetId = encodeURIComponent(String(source.sheetId || '').trim());
  const activeSheetId = encodeURIComponent(String(source.activeSheetId || '').trim());
  const cellId = encodeURIComponent(String(source.cellId || '').trim().toUpperCase());
  const artifactId = encodeURIComponent(String(assetArtifactId || '').trim());
  if (!sheetId || !activeSheetId || !cellId || !artifactId) return '';
  return `/public/website-asset/${sheetId}/${activeSheetId}/${cellId}/${artifactId}`;
}

function buildPublicPreviewPageHtml(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const previewKind = String(source.previewKind || 'text').trim().toLowerCase();
  const title = String(source.fileName || source.cellId || 'MetaCells preview').trim();
  const escapedTitle = escapePublicPreviewHtml(title);
  const description = 'Created with MetaCells';
  const ctaHref = '/';
  const ctaText = 'Sign up and try MetaCells';
  const assetArtifactId = String(
    source.binaryArtifactId || source.contentArtifactId || '',
  ).trim();
  const assetPath = buildPublicPreviewAssetPath(source, assetArtifactId);
  const externalUrl = /^https?:\/\//i.test(String(source.previewUrl || source.downloadUrl || ''))
    ? String(source.previewUrl || source.downloadUrl || '').trim()
    : '';
  const mediaSrc = assetPath || externalUrl;
  let previewMarkup = '';
  if (previewKind === 'html') {
    previewMarkup = mediaSrc
      ? `<iframe class="mc-preview-frame" src="${escapePublicPreviewHtml(mediaSrc)}" title="${escapedTitle}" sandbox="allow-scripts allow-forms allow-popups"></iframe>`
      : '<div class="mc-preview-empty">Preview is unavailable.</div>';
  } else if (previewKind === 'image') {
    previewMarkup = mediaSrc
      ? `<img class="mc-preview-image" src="${escapePublicPreviewHtml(mediaSrc)}" alt="${escapedTitle}" />`
      : '<div class="mc-preview-empty">Image preview is unavailable.</div>';
  } else if (previewKind === 'video') {
    previewMarkup = mediaSrc
      ? `<video class="mc-preview-video" src="${escapePublicPreviewHtml(mediaSrc)}" controls playsinline preload="metadata"></video>`
      : '<div class="mc-preview-empty">Video preview is unavailable.</div>';
  } else if (previewKind === 'pdf') {
    previewMarkup = mediaSrc
      ? `<iframe class="mc-preview-frame" src="${escapePublicPreviewHtml(mediaSrc)}" title="${escapedTitle}"></iframe>`
      : '<div class="mc-preview-empty">PDF preview is unavailable.</div>';
  } else {
    const inlineText = String(source.text || '');
    previewMarkup = mediaSrc
      ? `<iframe class="mc-preview-frame" src="${escapePublicPreviewHtml(mediaSrc)}" title="${escapedTitle}"></iframe>`
      : `<pre class="mc-preview-text">${escapePublicPreviewHtml(inlineText)}</pre>`;
  }
  const ogImage = previewKind === 'image' && mediaSrc ? mediaSrc : '/logo.png';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapedTitle} | Created with MetaCells</title>
  <meta name="description" content="${description}" />
  <meta property="og:title" content="Created with MetaCells" />
  <meta property="og:description" content="${description}" />
  <meta property="og:type" content="website" />
  <meta property="og:image" content="${escapePublicPreviewHtml(ogImage)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="Created with MetaCells" />
  <meta name="twitter:description" content="${description}" />
  <style>
    :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f6f7f9; color: #16181d; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: #f6f7f9; }
    .mc-share-bar { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 18px; border-bottom: 1px solid #d9dde5; background: rgba(255,255,255,0.96); backdrop-filter: blur(12px); }
    .mc-brand { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .mc-brand strong { font-size: 14px; line-height: 1.2; }
    .mc-brand span { font-size: 12px; color: #596170; line-height: 1.3; }
    .mc-cta { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; min-height: 34px; padding: 0 13px; border-radius: 7px; background: #0f172a; color: #fff; text-decoration: none; font-size: 13px; font-weight: 700; }
    .mc-preview-shell { min-height: calc(100vh - 59px); padding: 18px; display: flex; align-items: stretch; justify-content: center; }
    .mc-preview-surface { width: min(1180px, 100%); min-height: 420px; display: flex; align-items: center; justify-content: center; border: 1px solid #d9dde5; border-radius: 8px; background: #fff; overflow: hidden; }
    .mc-preview-frame { width: 100%; height: calc(100vh - 96px); min-height: 420px; border: 0; background: #fff; }
    .mc-preview-image, .mc-preview-video { display: block; width: 100%; max-width: 100%; max-height: calc(100vh - 118px); object-fit: contain; background: #fff; }
    .mc-preview-text { align-self: stretch; width: 100%; margin: 0; padding: 24px; overflow: auto; white-space: pre-wrap; word-break: break-word; font: 13px/1.55 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; }
    .mc-preview-empty { padding: 28px; color: #596170; font-size: 14px; }
    @media (max-width: 640px) {
      .mc-share-bar { align-items: stretch; flex-direction: column; gap: 10px; padding: 12px; }
      .mc-cta { width: 100%; }
      .mc-preview-shell { padding: 10px; min-height: calc(100vh - 104px); }
      .mc-preview-frame { height: calc(100vh - 124px); }
    }
  </style>
</head>
<body>
  <header class="mc-share-bar">
    <div class="mc-brand"><strong>Created with MetaCells</strong><span>${escapedTitle}</span></div>
    <a class="mc-cta" href="${ctaHref}">${ctaText}</a>
  </header>
  <main class="mc-preview-shell">
    <section class="mc-preview-surface" aria-label="${escapedTitle}">
      ${previewMarkup}
    </section>
  </main>
</body>
</html>`;
}

function isSupersededAIResultAttachment(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const message = String(source.error || source.statusText || '')
    .trim()
    .toLowerCase();
  return !!message && message.indexOf('superseded by newer ai job') !== -1;
}

function isSupersededAIMessage(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .indexOf('superseded by newer ai job') !== -1;
}

function isAIControlCancellationMessage(value) {
  const message = String(value || '').trim().toLowerCase();
  if (!message) return false;
  return (
    message === 'job cancelled' ||
    message === 'job canceled' ||
    message.indexOf('superseded by newer ai job') !== -1 ||
    message.indexOf('cancelled as duplicate of completed job') !== -1 ||
    message.indexOf('canceled as duplicate of completed job') !== -1
  );
}

async function resolveWebsiteCellAttachmentFromWorkbook(workbook, activeSheetId, cellId) {
  const cell = await getWorkbookCellRecordHydrated(
    workbook,
    String(activeSheetId || '').trim(),
    String(cellId || '').trim().toUpperCase(),
  );
  if (!cell || !isWebsiteFormulaSource(getCellSourceText(cell))) return null;
  const attachment =
    parseAttachmentSourceValue(getCellRuntimeValueText(cell)) ||
    parseAttachmentSourceValue(getCellDisplayValueText(cell)) ||
    parseAttachmentSourceValue(getCellSourceText(cell));
  if (!attachment) return null;
  const generatedAs = String(attachment.generatedAs || '').trim().toUpperCase();
  const type = String(attachment.type || '').trim().toLowerCase();
  if (generatedAs !== 'WEBSITE' && type.indexOf('text/html') !== 0) return null;
  return attachment;
}

async function resolveWebsiteCellSnapshotHtml(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const artifactId = String(source.contentArtifactId || '').trim();
  const html = artifactId ? await getArtifactText(artifactId) : String(source.html || '');
  return normalizeWebsiteHtml(html);
}

async function resolveWebsiteCellHtmlFromWorkbook(workbook, activeSheetId, cellId) {
  const attachment = await resolveWebsiteCellAttachmentFromWorkbook(
    workbook,
    activeSheetId,
    cellId,
  );
  if (!attachment) return '';
  const artifactId = String(attachment.contentArtifactId || '').trim();
  const html = artifactId
    ? await getArtifactText(artifactId)
    : String(attachment.content || '');
  return normalizeWebsiteHtml(html);
}

async function resolveWebsiteCellStaticSnapshotFromWorkbook(
  workbook,
  activeSheetId,
  cellId,
) {
  const normalizedActiveSheetId = String(activeSheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const attachment = await resolvePublicPreviewCellAttachmentFromWorkbook(
    workbook,
    normalizedActiveSheetId,
    normalizedCellId,
  );
  if (!attachment) return null;
  const previewKind = getPublicPreviewKindFromAttachment(attachment);
  if (!previewKind) return null;
  const contentArtifactId = String(attachment.contentArtifactId || '').trim();
  const binaryArtifactId =
    String(attachment.binaryArtifactId || '').trim() ||
    extractPublicPreviewArtifactIdFromUrl(attachment.previewUrl) ||
    extractPublicPreviewArtifactIdFromUrl(attachment.downloadUrl) ||
    extractPublicPreviewArtifactIdFromUrl(attachment.url);
  let normalizedHtml = '';
  let text = '';
  let snapshotContentArtifactId = contentArtifactId;
  if (previewKind === 'html') {
    const html = contentArtifactId
      ? await getArtifactText(contentArtifactId)
      : String(attachment.content || '');
    normalizedHtml = normalizeWebsiteHtml(html);
    if (!normalizedHtml) return null;
  } else if (previewKind === 'text') {
    text = contentArtifactId
      ? await getArtifactText(contentArtifactId)
      : String(attachment.content || '');
    if (!snapshotContentArtifactId && text) {
      const textArtifact = await createTextArtifact({
        text,
        mimeType: String(attachment.type || 'text/plain; charset=utf-8'),
        fileName: String(attachment.name || `${normalizedCellId.toLowerCase()}.txt`),
      });
      snapshotContentArtifactId = String((textArtifact && textArtifact._id) || '').trim();
    }
  } else if (!binaryArtifactId && !/^https?:\/\//i.test(String(attachment.previewUrl || attachment.downloadUrl || attachment.url || ''))) {
    return null;
  }
  return {
    html: normalizedHtml,
    text,
    fileName: String(
      attachment.name ||
        (previewKind === 'html'
          ? normalizeWebsiteFileName('', `${normalizedCellId || 'website'}.html`)
          : `${normalizedCellId || 'preview'}`),
    ),
    type: String(attachment.type || (previewKind === 'text' ? 'text/plain; charset=utf-8' : '')),
    previewKind,
    contentArtifactId: snapshotContentArtifactId,
    binaryArtifactId,
    previewUrl: String(attachment.previewUrl || attachment.url || ''),
    downloadUrl: String(attachment.downloadUrl || attachment.url || ''),
    websiteContextArtifacts: Array.isArray(attachment.websiteContextArtifacts)
      ? attachment.websiteContextArtifacts
      : [],
  };
}

const LEGACY_SHEET_OWNER_CLAIMED_AT_SETTINGS_PATH =
  'migrations.legacySheetOwnerClaimedAt';
let legacySheetOwnerClaimComplete = false;
let legacySheetOwnerClaimPromise = null;

async function maybeClaimLegacySheetsForContextOnce(context) {
  const userId = getMethodUserId(context);
  if (!isSheetOwnershipEnforced(context) || !userId) return;

  const settings = await AppSettings.findOneAsync(DEFAULT_SETTINGS_ID, {
    fields: {
      [LEGACY_SHEET_OWNER_CLAIMED_AT_SETTINGS_PATH]: 1,
    },
  });
  if (
    settings &&
    settings.migrations &&
    settings.migrations.legacySheetOwnerClaimedAt
  ) {
    legacySheetOwnerClaimComplete = true;
    return;
  }

  const appUsers = await AppUsers.find(
    {},
    {
      fields: { _id: 1, createdAt: 1 },
      sort: { createdAt: 1, _id: 1 },
    },
  ).fetchAsync();
  const primaryUserId = normalizeSheetOwnerUserId(
    appUsers && appUsers[0] ? appUsers[0]._id : '',
  );
  if (!primaryUserId || primaryUserId !== userId) return;

  const legacySheets = await Sheets.find(
    {},
    {
      fields: { _id: 1, ownerUserId: 1 },
    },
  ).fetchAsync();
  for (let index = 0; index < legacySheets.length; index += 1) {
    const sheet = legacySheets[index];
    if (getSheetDocumentOwnerUserId(sheet)) continue;
    await updateSheetDocumentFields(String(sheet && sheet._id ? sheet._id : ''), {
      set: { ownerUserId: userId },
    });
  }
  await AppSettings.updateAsync(
    DEFAULT_SETTINGS_ID,
    {
      $set: {
        [LEGACY_SHEET_OWNER_CLAIMED_AT_SETTINGS_PATH]: new Date(),
      },
    },
    { upsert: true },
  );
  legacySheetOwnerClaimComplete = true;
}

async function maybeClaimLegacySheetsForContext(context) {
  if (legacySheetOwnerClaimComplete) return;
  if (!legacySheetOwnerClaimPromise) {
    legacySheetOwnerClaimPromise = maybeClaimLegacySheetsForContextOnce(context)
      .catch((error) => {
        legacySheetOwnerClaimComplete = false;
        throw error;
      })
      .finally(() => {
        legacySheetOwnerClaimPromise = null;
      });
  }
  await legacySheetOwnerClaimPromise;
}

async function findAccessibleSheetDocument(sheetId, context) {
  await maybeClaimLegacySheetsForContext(context);
  const sheetDocument = await normalizeSheetDocument(sheetId);
  if (!sheetDocument) return null;
  return canAccessSheetDocument(sheetDocument, context) ? sheetDocument : null;
}

async function requireAccessibleSheetDocument(sheetId, context) {
  const sheetDocument = await findAccessibleSheetDocument(sheetId, context);
  if (!sheetDocument) {
    throw new AppError('not-found', 'Workbook not found');
  }
  return sheetDocument;
}

export async function canUserAccessSheetDocument(sheetId, userId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedUserId = normalizeSheetOwnerUserId(userId);
  if (!normalizedSheetId) return false;
  if (!isAppAuthEnabled()) return true;
  if (!normalizedUserId) return false;
  const sheetDocument = await Sheets.findOneAsync(
    { _id: normalizedSheetId },
    { fields: { ownerUserId: 1 } },
  );
  if (!sheetDocument) return false;
  return getSheetDocumentOwnerUserId(sheetDocument) === normalizedUserId;
}

export async function readPublicWebsiteCellHtml(sheetId, activeSheetId, cellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedActiveSheetId = String(activeSheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetId || !normalizedActiveSheetId || !normalizedCellId) return '';
  const sheetDocument = await normalizeSheetDocument(normalizedSheetId);
  if (
    !sheetDocument ||
    !isPublicWebsiteCellEnabled(sheetDocument, normalizedActiveSheetId, normalizedCellId)
  ) {
    return '';
  }
  const snapshot = getPublicWebsiteCellSnapshot(
    sheetDocument,
    normalizedActiveSheetId,
    normalizedCellId,
  );
  if (snapshot) {
    const snapshotHtml = buildPublicPreviewPageHtml({
      ...snapshot,
      sheetId: normalizedSheetId,
      activeSheetId: normalizedActiveSheetId,
      cellId: normalizedCellId,
    });
    if (snapshotHtml) return snapshotHtml;
  }
  const snapshotFromWorkbook = await resolveWebsiteCellStaticSnapshotFromWorkbook(
    getMergedWorkbookFromSheetDocument(sheetDocument),
    normalizedActiveSheetId,
    normalizedCellId,
  );
  return snapshotFromWorkbook
    ? buildPublicPreviewPageHtml({
        ...snapshotFromWorkbook,
        sheetId: normalizedSheetId,
        activeSheetId: normalizedActiveSheetId,
        cellId: normalizedCellId,
      })
    : '';
}

export async function readPublicWebsiteLinkHtml(code) {
  const normalizedCode = normalizePublicWebsiteShortCode(code);
  if (!normalizedCode) return '';
  const sheetDocument = await Sheets.findOneAsync(
    { [`publicAccess.websiteLinks.${normalizedCode}`]: { $exists: true } },
    { fields: { publicAccess: 1 } },
  );
  if (!sheetDocument) return '';
  const link = getPublicWebsiteShortLink(sheetDocument, normalizedCode);
  if (!link || link.enabled === false) return '';
  return buildPublicPreviewPageHtml(link);
}

export async function canReadPublicWebsiteCellAsset(
  sheetId,
  activeSheetId,
  cellId,
  artifactId,
) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedActiveSheetId = String(activeSheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const normalizedArtifactId = String(artifactId || '').trim();
  if (
    !normalizedSheetId ||
    !normalizedActiveSheetId ||
    !normalizedCellId ||
    !normalizedArtifactId
  ) {
    return false;
  }
  const sheetDocument = await normalizeSheetDocument(normalizedSheetId);
  if (
    !sheetDocument ||
    !isPublicWebsiteCellEnabled(sheetDocument, normalizedActiveSheetId, normalizedCellId)
  ) {
    return false;
  }
  const snapshot = getPublicWebsiteCellSnapshot(
    sheetDocument,
    normalizedActiveSheetId,
    normalizedCellId,
  );
  if (
    String(snapshot && snapshot.contentArtifactId || '').trim() === normalizedArtifactId ||
    String(snapshot && snapshot.binaryArtifactId || '').trim() === normalizedArtifactId
  ) {
    return true;
  }
  const snapshotArtifacts = Array.isArray(snapshot && snapshot.websiteContextArtifacts)
    ? snapshot.websiteContextArtifacts
    : [];
  if (
    snapshotArtifacts.some((item) => {
      if (!item || typeof item !== 'object') return false;
      return String(item.artifactId || '').trim() === normalizedArtifactId;
    })
  ) {
    return true;
  }
  const attachment = await resolveWebsiteCellAttachmentFromWorkbook(
    getMergedWorkbookFromSheetDocument(sheetDocument),
    normalizedActiveSheetId,
    normalizedCellId,
  );
  const previewAttachment =
    attachment ||
    (await resolvePublicPreviewCellAttachmentFromWorkbook(
      getMergedWorkbookFromSheetDocument(sheetDocument),
      normalizedActiveSheetId,
      normalizedCellId,
    ));
  if (
    String(previewAttachment && previewAttachment.contentArtifactId || '').trim() === normalizedArtifactId ||
    String(previewAttachment && previewAttachment.binaryArtifactId || '').trim() === normalizedArtifactId
  ) {
    return true;
  }
  const artifacts = Array.isArray(attachment && attachment.websiteContextArtifacts)
    ? attachment.websiteContextArtifacts
    : [];
  return artifacts.some((item) => {
    if (!item || typeof item !== 'object') return false;
    return String(item.artifactId || '').trim() === normalizedArtifactId;
  });
}

function buildServerCellDebugState(workbook, sheetId, cellId) {
  const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
  const runtimeSnapshot = buildRuntimeCellSnapshotFromRecord(cell);
  return {
    sheetId: String(sheetId || ''),
    cellId: String(cellId || '').toUpperCase(),
    present: !!cell,
    effective: {
      source: getCellSourceText(cell),
      displayValue: getCellDisplayValueText(cell),
      value: getCellRuntimeValueText(cell),
      state: getCellStateText(cell),
      error: getCellErrorText(cell),
      generatedBy: getCellGeneratedByText(cell),
    },
    runtimeSnapshot: runtimeSnapshot ? cloneDebugValue(runtimeSnapshot) : null,
    rawRecord: cell ? cloneDebugValue(cell) : null,
  };
}

function makeDependencyDebugKey(sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  return normalizedSheetId && normalizedCellId
    ? `${normalizedSheetId}:${normalizedCellId}`
    : '';
}

function parseDependencySignatureValue(signature) {
  const raw = String(signature || '').trim();
  if (!raw) {
    return {
      raw: '',
      parsed: null,
      parseError: '',
    };
  }
  try {
    const parsed = JSON.parse(raw);
    return {
      raw,
      parsed: parsed && typeof parsed === 'object' ? parsed : null,
      parseError: '',
    };
  } catch (error) {
    return {
      raw,
      parsed: null,
      parseError: error instanceof Error ? error.message : String(error || 'Invalid JSON'),
    };
  }
}

function listUniqueStringValues(values) {
  const seen = new Set();
  return (Array.isArray(values) ? values : [])
    .map((value) => String(value || '').trim())
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    });
}

function listUniqueDependencyCellRefs(values) {
  const seen = new Set();
  const result = [];
  (Array.isArray(values) ? values : []).forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const sheetId = String(item.sheetId || '').trim();
    const cellId = String(item.cellId || '').trim().toUpperCase();
    const key = makeDependencyDebugKey(sheetId, cellId);
    if (!key || seen.has(key)) return;
    seen.add(key);
    result.push({ sheetId, cellId, key });
  });
  return result;
}

function buildDependencyGraphValidation(workbook, sheetId, cellId) {
  const storage = new WorkbookStorageAdapter(workbook || {}, {});
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const sourceKey = makeDependencyDebugKey(normalizedSheetId, normalizedCellId);
  const graph = storage.getDependencyGraph();
  const graphMeta =
    graph && typeof graph === 'object' && graph.meta && typeof graph.meta === 'object'
      ? cloneDebugValue(graph.meta)
      : {};
  const directDependencies = cloneDebugValue(
    storage.getCellDependencies(normalizedSheetId, normalizedCellId),
  );
  const reverseDependents = {
    byCell: cloneDebugValue(
      (graph && graph.dependentsByCell && graph.dependentsByCell[sourceKey]) || [],
    ),
    byGeneratedCells: storage
      .listGeneratedCellsBySource(normalizedSheetId, normalizedCellId)
      .map((generatedCellId) => makeDependencyDebugKey(normalizedSheetId, generatedCellId)),
  };
  const versionInfo = storage.getCellVersionInfo(normalizedSheetId, normalizedCellId);
  const signatureInfo = parseDependencySignatureValue(versionInfo.dependencySignature);
  const signatureParsed =
    signatureInfo.parsed && typeof signatureInfo.parsed === 'object'
      ? signatureInfo.parsed
      : {};
  const signatureRefs = {
    cells: listUniqueDependencyCellRefs(signatureParsed.cells),
    attachments: listUniqueDependencyCellRefs(signatureParsed.attachments),
    namedRefs: listUniqueStringValues(signatureParsed.namedRefs || []).map((name) => ({
      name,
    })),
    channelLabels: listUniqueStringValues(
      (Array.isArray(signatureParsed.channelLabels) ? signatureParsed.channelLabels : []).map(
        (entry) => (entry && typeof entry === 'object' ? entry.label : entry),
      ),
    ).map((label) => ({ label })),
  };
  const findings = [];
  const directCellKeys = new Set(
    listUniqueDependencyCellRefs(directDependencies.cells).map((item) => item.key),
  );
  const directAttachmentKeys = new Set(
    listUniqueDependencyCellRefs(directDependencies.attachments).map((item) => item.key),
  );
  const directNamedRefs = new Set(listUniqueStringValues(directDependencies.namedRefs));
  const directChannelLabels = new Set(listUniqueStringValues(directDependencies.channelLabels));
  const reverseByCell = new Set(
    Array.isArray(reverseDependents.byCell) ? reverseDependents.byCell.map(String) : [],
  );
  const generatedByCell = new Set(
    Array.isArray(reverseDependents.byGeneratedCells)
      ? reverseDependents.byGeneratedCells.map(String)
      : [],
  );

  if (signatureInfo.parseError) {
    findings.push({
      level: 'error',
      code: 'dependency-signature-invalid-json',
      message: `Dependency signature is not valid JSON: ${signatureInfo.parseError}`,
    });
  }

  signatureRefs.cells.forEach((ref) => {
    if (!directCellKeys.has(ref.key)) {
      findings.push({
        level: 'warn',
        code: 'signature-cell-missing-from-graph',
        message: `Dependency signature references ${ref.key}, but dependencyGraph.byCell does not`,
        ref,
      });
    }
  });

  signatureRefs.attachments.forEach((ref) => {
    if (!directAttachmentKeys.has(ref.key)) {
      findings.push({
        level: 'warn',
        code: 'signature-attachment-missing-from-graph',
        message: `Dependency signature attachment ${ref.key} is missing from dependencyGraph.byCell`,
        ref,
      });
    }
  });

  signatureRefs.namedRefs.forEach((ref) => {
    if (!directNamedRefs.has(ref.name)) {
      findings.push({
        level: 'warn',
        code: 'signature-named-ref-missing-from-graph',
        message: `Dependency signature named ref ${ref.name} is missing from dependencyGraph.byCell`,
        ref,
      });
    }
  });

  signatureRefs.channelLabels.forEach((ref) => {
    if (!directChannelLabels.has(ref.label)) {
      findings.push({
        level: 'warn',
        code: 'signature-channel-missing-from-graph',
        message: `Dependency signature channel ${ref.label} is missing from dependencyGraph.byCell`,
        ref,
      });
    }
  });

  listUniqueDependencyCellRefs(directDependencies.cells).forEach((ref) => {
    const dependents =
      (graph && graph.dependentsByCell && graph.dependentsByCell[ref.key]) || [];
    if (!Array.isArray(dependents) || dependents.indexOf(sourceKey) === -1) {
      findings.push({
        level: 'error',
        code: 'reverse-cell-edge-missing',
        message: `Missing reverse cell edge ${ref.key} -> ${sourceKey}`,
        ref,
      });
    }
  });

  listUniqueDependencyCellRefs(directDependencies.attachments).forEach((ref) => {
    const dependents =
      (graph && graph.dependentsByAttachment && graph.dependentsByAttachment[ref.key]) || [];
    if (!Array.isArray(dependents) || dependents.indexOf(sourceKey) === -1) {
      findings.push({
        level: 'error',
        code: 'reverse-attachment-edge-missing',
        message: `Missing reverse attachment edge ${ref.key} -> ${sourceKey}`,
        ref,
      });
    }
  });

  listUniqueStringValues(directDependencies.namedRefs).forEach((name) => {
    const dependents =
      (graph && graph.dependentsByNamedRef && graph.dependentsByNamedRef[name]) || [];
    if (!Array.isArray(dependents) || dependents.indexOf(sourceKey) === -1) {
      findings.push({
        level: 'error',
        code: 'reverse-named-ref-edge-missing',
        message: `Missing reverse named-ref edge ${name} -> ${sourceKey}`,
        ref: { name },
      });
    }
  });

  listUniqueStringValues(directDependencies.channelLabels).forEach((label) => {
    const dependents =
      (graph && graph.dependentsByChannel && graph.dependentsByChannel[label]) || [];
    if (!Array.isArray(dependents) || dependents.indexOf(sourceKey) === -1) {
      findings.push({
        level: 'error',
        code: 'reverse-channel-edge-missing',
        message: `Missing reverse channel edge ${label} -> ${sourceKey}`,
        ref: { label },
      });
    }
  });

  reverseByCell.forEach((dependentKey) => {
    const dependentEntry =
      graph && graph.byCell && typeof graph.byCell === 'object' ? graph.byCell[dependentKey] : null;
    const dependentCells = listUniqueDependencyCellRefs(
      dependentEntry && typeof dependentEntry === 'object' ? dependentEntry.cells : [],
    );
    const mentionsSource = dependentCells.some((ref) => ref.key === sourceKey);
    const [dependentSheetId, dependentCellId] = String(dependentKey || '').split(':');
    const dependentGeneratedBy = storage.getGeneratedCellSource(dependentSheetId, dependentCellId);
    if (!mentionsSource && String(dependentGeneratedBy || '').toUpperCase() !== normalizedCellId) {
      findings.push({
        level: 'warn',
        code: 'reverse-edge-without-forward-source',
        message: `Reverse edge ${sourceKey} <- ${dependentKey} exists, but dependent entry does not point back`,
        ref: { dependentKey },
      });
    }
  });

  generatedByCell.forEach((dependentKey) => {
    if (!reverseByCell.has(dependentKey)) {
      findings.push({
        level: 'warn',
        code: 'generated-cell-missing-from-reverse-index',
        message: `Generated cell ${dependentKey} depends on ${sourceKey}, but reverse cell index is missing it`,
        ref: { dependentKey },
      });
    }
  });

  return {
    sourceKey,
    graphMeta,
    versionInfo: cloneDebugValue(versionInfo),
    directDependencies,
    reverseDependents,
    dependencySignature: {
      raw: signatureInfo.raw,
      parsed: cloneDebugValue(signatureInfo.parsed),
      parseError: signatureInfo.parseError,
      refs: signatureRefs,
    },
    findings,
  };
}

function isExplicitAsyncFormulaSourceValue(rawValue) {
  return isExplicitAsyncAIFormula(rawValue, null);
}

function collectStaleExplicitAsyncTargetCellMap(workbook) {
  const normalizedWorkbook = decodeWorkbookDocument(workbook || {});
  const targetMap = {};
  listWorkbookCellEntries(normalizedWorkbook).forEach(({ sheetId, cellId, cell }) => {
    const raw = getCellSourceText(cell);
    if (!isExplicitAsyncFormulaSourceValue(raw)) return;
    const state = normalizeCellStatusCode(getCellStateText(cell), CELL_STATUSES.EMPTY);
    if (state !== CELL_STATUSES.STALE) return;
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedSheetId || !normalizedCellId) return;
    if (!targetMap[normalizedSheetId]) targetMap[normalizedSheetId] = {};
    targetMap[normalizedSheetId][normalizedCellId] = true;
  });
  return targetMap;
}

function isExplicitAIFormulaSourceValue(rawValue, metaValue) {
  const raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return false;
  if (getAIResultMode(raw, metaValue)) return true;
  return (
    raw.charAt(0) === '=' &&
    /(^|[^A-Za-z0-9_])(askAI|listAI|tableAI)\s*\(/i.test(raw.substring(1))
  );
}

function getPendingExplicitAIMaterializationTimeoutMs() {
  const settings = getJobSettingsSync();
  const baseTimeout = Math.max(
    1000,
    Number(settings && settings.aiChatTimeoutMs) || 180000,
  );
  const leaseTimeout = Math.max(
    1000,
    Number(settings && settings.aiChatLeaseTimeoutMs) || 60000,
  );
  const retryDelay = Math.max(
    250,
    Number(settings && settings.aiChatRetryDelayMs) || 1000,
  );
  const maxAttempts = Math.max(
    1,
    Number(settings && settings.aiChatMaxAttempts) || 3,
  );
  return Math.max(
    30000,
    baseTimeout + leaseTimeout + retryDelay * Math.max(1, maxAttempts),
  );
}

function collectExpiredPendingExplicitAITargetMap(sheetDocument, workbook) {
  const normalizedWorkbook = decodeWorkbookDocument(workbook || {});
  const runtimeUpdatedAt = sheetDocument && sheetDocument.runtimeUpdatedAt
    ? new Date(sheetDocument.runtimeUpdatedAt)
    : null;
  const updatedAt = sheetDocument && sheetDocument.updatedAt
    ? new Date(sheetDocument.updatedAt)
    : null;
  const referenceDate =
    runtimeUpdatedAt && !Number.isNaN(runtimeUpdatedAt.getTime())
      ? runtimeUpdatedAt
      : updatedAt && !Number.isNaN(updatedAt.getTime())
        ? updatedAt
        : null;
  if (!referenceDate) return {};
  const ageMs = Date.now() - referenceDate.getTime();
  if (!(ageMs > getPendingExplicitAIMaterializationTimeoutMs())) {
    return {};
  }

  const targetMap = {};
  listWorkbookCellEntries(normalizedWorkbook).forEach(({ sheetId, cellId, cell }) => {
    const raw = getCellSourceText(cell);
    if (!isExplicitAIFormulaSourceValue(raw, cell && cell.meta)) return;
    const state = normalizeCellStatusCode(getCellStateText(cell), CELL_STATUSES.EMPTY);
    if (state !== CELL_STATUSES.PENDING) return;
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedSheetId || !normalizedCellId) return;
    if (!targetMap[normalizedSheetId]) targetMap[normalizedSheetId] = {};
    targetMap[normalizedSheetId][normalizedCellId] = true;
  });
  return targetMap;
}

async function hasActiveAIJobForSourceCell(sheetDocumentId, activeSheetId, sourceCellId) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const normalizedActiveSheetId = String(activeSheetId || '').trim();
  const normalizedSourceCellId = String(sourceCellId || '').trim().toUpperCase();
  if (!normalizedSheetDocumentId || !normalizedActiveSheetId || !normalizedSourceCellId) {
    return false;
  }
  const activeJob = await Jobs.findOneAsync(
    {
      type: 'ai.request_chat',
      'payload.queueMeta.sheetDocumentId': normalizedSheetDocumentId,
      'payload.queueMeta.activeSheetId': normalizedActiveSheetId,
      'payload.queueMeta.sourceCellId': normalizedSourceCellId,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
        ],
      },
    },
    {
      fields: {
        _id: 1,
      },
    },
  );
  return !!(activeJob && activeJob._id);
}

async function materializeExpiredPendingExplicitAIForSheetDocument(
  sheetDocumentId,
  sheetDocument,
  workbook,
) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  if (!normalizedSheetDocumentId) {
    return { materializedSheets: 0, materializedCells: 0, workbook: decodeWorkbookDocument(workbook || {}) };
  }
  const mergedWorkbook = decodeWorkbookDocument(workbook || {});
  const pendingTargetMap = collectExpiredPendingExplicitAITargetMap(
    sheetDocument,
    mergedWorkbook,
  );
  const sheetIds = Object.keys(pendingTargetMap);
  if (!sheetIds.length) {
    return { materializedSheets: 0, materializedCells: 0, workbook: mergedWorkbook };
  }

  const rawStorage = new WorkbookStorageAdapter(mergedWorkbook, {
    sheetDocumentId: String(sheetDocument && sheetDocument._id ? sheetDocument._id : ''),
  });
  const storageService = new StorageService(rawStorage);
  let materializedSheets = 0;
  let materializedCells = 0;

  for (let index = 0; index < sheetIds.length; index += 1) {
    const activeSheetId = String(sheetIds[index] || '').trim();
    const cellMap =
      pendingTargetMap[activeSheetId] &&
      typeof pendingTargetMap[activeSheetId] === 'object'
        ? pendingTargetMap[activeSheetId]
        : null;
    const cellIds = cellMap ? Object.keys(cellMap) : [];
    if (!activeSheetId || !cellIds.length) continue;
    let sheetChanged = false;
    for (let cellIndex = 0; cellIndex < cellIds.length; cellIndex += 1) {
      const sourceCellId = String(cellIds[cellIndex] || '').toUpperCase();
      if (!sourceCellId) continue;
      const hasActiveJob = await hasActiveAIJobForSourceCell(
        normalizedSheetDocumentId,
        activeSheetId,
        sourceCellId,
      );
      if (hasActiveJob) continue;
      storageService.setComputedCellValue(
        activeSheetId,
        sourceCellId,
        '',
        'error',
        'AI request timed out',
        {
          displayValue: '',
        },
      );
      sheetChanged = true;
      materializedCells += 1;
    }
    if (sheetChanged) materializedSheets += 1;
  }

  const nextWorkbook = rawStorage.snapshot();
  if (materializedCells > 0) {
    const primarySheetId = String(sheetIds[0] || '').trim();
    await applyRuntimeWorkbookMutation({
      sheetDocumentId: normalizedSheetDocumentId,
      activeSheetId: primarySheetId,
      previousWorkbook: workbook,
      nextWorkbook,
      mutationPath: 'pending-ai-timeout:materialize-error',
    });
  }
  return { materializedSheets, materializedCells, workbook: nextWorkbook };
}

export function isValidPendingAIReconcileValue(value, sourceValue = '') {
  if (value && typeof value === 'object') return false;
  const normalizedValue = String(value == null ? '' : value).trim();
  if (
    !normalizedValue ||
    normalizedValue === '(empty response)' ||
    isRuntimePendingPlaceholder(normalizedValue)
  ) {
    return false;
  }
  if (
    normalizedValue === '[object Object]' ||
    normalizedValue === '[object Promise]' ||
    normalizedValue === '[object AsyncFunction]' ||
    normalizedValue === '[object Function]'
  ) {
    return false;
  }
  const normalizedSource = String(sourceValue == null ? '' : sourceValue).trim();
  if (normalizedSource && normalizedValue === normalizedSource) return false;
  if (/^@@?[A-Za-z_][A-Za-z0-9_]*(\s|$)/.test(normalizedValue)) return false;
  return true;
}

function isEmptyAITextResult(value) {
  const normalized = String(value == null ? '' : value).trim();
  return !normalized || normalized === '(empty response)';
}

function listWorkbookCellEntriesForTargetMap(workbook, targetCellMap = null) {
  const normalizedTargetCellMap =
    targetCellMap && typeof targetCellMap === 'object' ? targetCellMap : null;
  if (!normalizedTargetCellMap) return listWorkbookCellEntries(workbook);
  const entries = [];
  Object.keys(normalizedTargetCellMap).forEach((sheetId) => {
    const normalizedSheetId = String(sheetId || '').trim();
    if (!normalizedSheetId) return;
    const sheetTargets = normalizedTargetCellMap[normalizedSheetId];
    if (sheetTargets === true) {
      listWorkbookSheetCellEntries(workbook, normalizedSheetId).forEach((entry) => {
        entries.push({
          sheetId: normalizedSheetId,
          cellId: String(entry && entry.cellId ? entry.cellId : '').toUpperCase(),
          cell: entry && entry.cell ? entry.cell : null,
        });
      });
      return;
    }
    if (!sheetTargets || typeof sheetTargets !== 'object') return;
    Object.keys(sheetTargets).forEach((cellId) => {
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedCellId || sheetTargets[normalizedCellId] === false) return;
      const cell = getWorkbookCellRecord(
        workbook,
        normalizedSheetId,
        normalizedCellId,
      );
      if (cell) {
        entries.push({
          sheetId: normalizedSheetId,
          cellId: normalizedCellId,
          cell,
        });
      }
    });
  });
  return entries;
}

async function reconcilePendingExplicitAIFromCacheForSheetDocument(
  sheetDocumentId,
  workbook,
  targetCellMap = null,
) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const mergedWorkbook = decodeWorkbookDocument(workbook || {});
  if (!normalizedSheetDocumentId) {
    return { reconciledSheets: 0, reconciledCells: 0, workbook: mergedWorkbook };
  }
  const normalizedTargetCellMap =
    targetCellMap && typeof targetCellMap === 'object' ? targetCellMap : null;

  const pendingTargets = {};
  const candidateEntries = listWorkbookCellEntriesForTargetMap(
    mergedWorkbook,
    normalizedTargetCellMap,
  ).filter(
    ({ sheetId, cellId, cell }) => {
      const raw = getCellSourceText(cell);
      if (!isExplicitAIFormulaSourceValue(raw, cell && cell.meta)) return false;
      const state = normalizeCellStatusCode(getCellStateText(cell), CELL_STATUSES.EMPTY);
      if (state !== CELL_STATUSES.PENDING && state !== CELL_STATUSES.STALE) {
        return false;
      }
      const normalizedSheetId = String(sheetId || '').trim();
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedSheetId || !normalizedCellId) return false;
      if (normalizedTargetCellMap) {
        const sheetTargets = normalizedTargetCellMap[normalizedSheetId];
        if (!sheetTargets) return false;
        if (
          sheetTargets !== true &&
          typeof sheetTargets === 'object' &&
          Object.keys(sheetTargets).length &&
          !sheetTargets[normalizedCellId]
        ) {
          return false;
        }
      }
      return true;
    },
  );
  if (!candidateEntries.length) {
    return { reconciledSheets: 0, reconciledCells: 0, workbook: mergedWorkbook };
  }

  for (let index = 0; index < candidateEntries.length; index += 1) {
    const entry = candidateEntries[index];
    const activeSheetId = String(entry.sheetId || '').trim();
    const sourceCellId = String(entry.cellId || '').trim().toUpperCase();
    const hasActiveJob = await hasActiveAIJobForSourceCell(
      normalizedSheetDocumentId,
      activeSheetId,
      sourceCellId,
    );
    if (hasActiveJob) continue;
    if (!pendingTargets[activeSheetId]) pendingTargets[activeSheetId] = {};
    pendingTargets[activeSheetId][sourceCellId] = true;
  }

  const targetSheetIds = Object.keys(pendingTargets);
  if (!targetSheetIds.length) {
    return { reconciledSheets: 0, reconciledCells: 0, workbook: mergedWorkbook };
  }

  let latestWorkbook = await hydrateWorkbookRuntimePayloads(mergedWorkbook);
  const channelPayloads = await getActiveChannelPayloadMapForWorkbookTargets(
    latestWorkbook,
    pendingTargets,
  );
  let reconciledSheets = 0;
  let reconciledCells = 0;

  for (let index = 0; index < targetSheetIds.length; index += 1) {
    const activeSheetId = String(targetSheetIds[index] || '').trim();
    const cellIds = Object.keys(pendingTargets[activeSheetId] || {});
    if (!activeSheetId || !cellIds.length) continue;

    const latestRawStorage = new WorkbookStorageAdapter(latestWorkbook, {
      sheetDocumentId: normalizedSheetDocumentId,
    });
    const latestStorageService = new StorageService(latestRawStorage);
    const fallbackAIService = new AIService(
      latestStorageService,
      async () => {},
      {
        sheetDocumentId: normalizedSheetDocumentId,
        getActiveSheetId: () => activeSheetId,
      },
    );
    const fallbackFormulaEngine = new FormulaEngine(
      latestStorageService,
      fallbackAIService,
      () => latestStorageService.readTabs(),
      buildWorkbookCellIds(latestWorkbook),
    );
    fallbackFormulaEngine.installedVirtualFormulaDefinitions =
      await loadInstalledVirtualFormulaDefinitions('local-runtime');

    let sheetChanged = false;
    for (let cellIndex = 0; cellIndex < cellIds.length; cellIndex += 1) {
      const sourceCellId = String(cellIds[cellIndex] || '').toUpperCase();
      const fallbackRuntimeMeta = {};
      const previousSuppressRequests = fallbackAIService.suppressRequests;
      fallbackAIService.suppressRequests = true;
      let fallbackValue;
      try {
        fallbackValue = await evaluateCellWithSearchEmbeddings(
          fallbackFormulaEngine,
          latestStorageService,
          activeSheetId,
          sourceCellId,
          {},
          {
            forceRefreshAI: false,
            computeReasonAI: 'pending-cache-reconcile',
            channelPayloads,
            dependencyCollector: createDependencyCollector(),
            runtimeMeta: fallbackRuntimeMeta,
          },
        );
      } finally {
        fallbackAIService.suppressRequests = previousSuppressRequests;
      }
      const sourceValue = latestStorageService.getCellValue(activeSheetId, sourceCellId);
      if (!isValidPendingAIReconcileValue(fallbackValue, sourceValue)) {
        continue;
      }
      latestStorageService.setComputedCellValue(
        activeSheetId,
        sourceCellId,
        fallbackValue,
        'resolved',
        '',
        {
          displayValue: Object.prototype.hasOwnProperty.call(
            fallbackRuntimeMeta,
            'displayValue',
          )
            ? String(
                fallbackRuntimeMeta.displayValue == null
                  ? fallbackValue
                  : fallbackRuntimeMeta.displayValue,
              )
            : String(fallbackValue),
        },
      );
      sheetChanged = true;
      reconciledCells += 1;
    }

    if (!sheetChanged) continue;
    reconciledSheets += 1;
    const nextWorkbook = latestRawStorage.snapshot();
    await applyRuntimeWorkbookMutation({
      sheetDocumentId: normalizedSheetDocumentId,
      activeSheetId,
      previousWorkbook: latestWorkbook,
      nextWorkbook,
      mutationPath: 'pending-ai-cache-reconcile:persist',
    });
    latestWorkbook = decodeWorkbookDocument(nextWorkbook);
  }

  return { reconciledSheets, reconciledCells, workbook: latestWorkbook };
}

function getPendingAttachmentRecoveryTimeoutMs() {
  const settings = getJobSettingsSync();
  const baseTimeout = Math.max(
    1000,
    Number(settings && settings.fileExtractTimeoutMs) || 180000,
  );
  const leaseTimeout = Math.max(
    1000,
    Number(settings && settings.fileExtractLeaseTimeoutMs) || 60000,
  );
  const retryDelay = Math.max(
    250,
    Number(settings && settings.fileExtractRetryDelayMs) || 1000,
  );
  const maxAttempts = Math.max(
    1,
    Number(settings && settings.fileExtractMaxAttempts) || 3,
  );
  return Math.max(
    30000,
    baseTimeout + leaseTimeout + retryDelay * Math.max(1, maxAttempts),
  );
}

function parseAttachmentStartedAt(attachment, sheetDocument) {
  const startedAtText = String(
    attachment && attachment.startedAt ? attachment.startedAt : '',
  ).trim();
  if (startedAtText) {
    const startedAt = new Date(startedAtText);
    if (!Number.isNaN(startedAt.getTime())) return startedAt;
  }
  const updatedAt =
    sheetDocument && sheetDocument.updatedAt
      ? new Date(sheetDocument.updatedAt)
      : null;
  if (updatedAt && !Number.isNaN(updatedAt.getTime())) return updatedAt;
  return null;
}

function cloneAttachmentFailurePayload(
  attachment,
  message,
  sheetDocumentId,
  sheetId,
  cellId,
  failurePayload = null,
) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const failure =
    failurePayload && typeof failurePayload === 'object' ? failurePayload : {};
  const binaryArtifactId = String(
    failure.binaryArtifactId || source.binaryArtifactId || '',
  ).trim();
  const mimeType = String(failure.mimeType || failure.type || source.type || '').trim();
  return {
    ...source,
    name: String(failure.fileName || failure.name || source.name || '').trim(),
    type: mimeType,
    binaryArtifactId,
    downloadUrl:
      String(failure.downloadUrl || source.downloadUrl || '').trim() ||
      (binaryArtifactId ? buildArtifactPath(binaryArtifactId) : ''),
    previewUrl:
      String(failure.previewUrl || source.previewUrl || '').trim() ||
      (binaryArtifactId && mimeType.toLowerCase().indexOf('image/') === 0
        ? buildArtifactPath(binaryArtifactId)
        : ''),
    error: String(message || 'File conversion failed').trim(),
    statusText: '',
    pending: false,
    converting: false,
    attachmentRequestId: '',
    sheetDocumentId: String(source.sheetDocumentId || sheetDocumentId || '').trim(),
    sheetId: String(source.sheetId || sheetId || '').trim(),
    cellId: String(source.cellId || cellId || '').trim().toUpperCase(),
  };
}

async function buildResolvedAttachmentPayloadFromCompletedJob(
  attachment,
  job,
  sheetDocumentId,
  sheetId,
  cellId,
  options = {},
) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const payload = job && job.payload && typeof job.payload === 'object' ? job.payload : {};
  const resultAttachment = parseAttachmentSourceValue(job && job.result);
  const result =
    job && job.result && typeof job.result === 'object'
      ? job.result
      : resultAttachment || {};
  const binaryArtifactId = String(
    result.binaryArtifactId || payload.binaryArtifactId || '',
  ).trim();
  if (!binaryArtifactId) return null;
  const extractedContent =
    resultAttachment
      ? String(resultAttachment.content || '')
      : job && Object.prototype.hasOwnProperty.call(job, 'result')
      ? typeof job.result === 'object' && job.result
        ? String(job.result.content || '')
        : String(job.result == null ? '' : job.result)
      : '';
  let contentArtifactId = String(result.contentArtifactId || '').trim();
  let binaryArtifact = null;
  if (!contentArtifactId || !String(result.downloadUrl || '').trim()) {
    binaryArtifact = await getArtifactById(binaryArtifactId);
    if (!binaryArtifact) return null;
  }
  const infoMessage =
    String(result.info || '').trim()
      ? String(result.info || '').trim()
      : '';
  const thumbnails =
    normalizeAttachmentThumbnails(result.thumbnails);
  if (!contentArtifactId && extractedContent) {
    const textArtifact = await createTextArtifact({
        text: extractedContent,
        mimeType: 'text/plain; charset=utf-8',
        fileName: `${String(
          result.name ||
            (binaryArtifact && binaryArtifact.fileName) ||
            source.name ||
            'attachment',
        )}.txt`,
        owner: {
          ownerType: 'workbook-cell',
          ownerId: [
            String(sheetDocumentId || '').trim(),
            String(sheetId || '').trim(),
            String(cellId || '').trim().toUpperCase(),
          ].join(':'),
        },
      });
    contentArtifactId = String((textArtifact && textArtifact._id) || '').trim();
  }
  const mimeType = String(
    result.type || (binaryArtifact && binaryArtifact.mimeType) || source.type || '',
  ).trim();
  return externalizeAttachmentPayloadContent(
    {
    ...source,
    name: String(
      source.name || result.name || (binaryArtifact && binaryArtifact.fileName) || '',
    ).trim(),
    type: mimeType,
    content: extractedContent,
    contentArtifactId,
    binaryArtifactId,
    downloadUrl: String(result.downloadUrl || '').trim() || buildArtifactPath(binaryArtifactId),
    previewUrl:
      String(result.previewUrl || '').trim() ||
      (mimeType.toLowerCase().indexOf('image/') === 0
        ? buildArtifactPath(binaryArtifactId)
        : ''),
    ...(thumbnails ? { thumbnails } : {}),
    statusText: '',
    error: '',
    info: infoMessage,
    pending: false,
    converting: false,
    attachmentRequestId: '',
    sheetDocumentId: String(source.sheetDocumentId || sheetDocumentId || '').trim(),
    sheetId: String(source.sheetId || sheetId || '').trim(),
    cellId: String(source.cellId || cellId || '').trim().toUpperCase(),
    },
    {
      owner: {
        ownerType: 'workbook-cell',
        ownerId: [
          String(sheetDocumentId || '').trim(),
          String(sheetId || '').trim(),
          String(cellId || '').trim().toUpperCase(),
          String(options.ownerField || 'source').trim() || 'source',
        ].join(':'),
      },
      fileName: `${String(
        (binaryArtifact && binaryArtifact.fileName) ||
          result.name ||
          source.name ||
          'attachment',
      )}.txt`,
    },
  );
}

async function findLatestAttachmentJob(
  sheetDocumentId,
  sheetId,
  cellId,
  statuses,
  attachmentRequestIdInput = '',
) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetDocumentId || !normalizedSheetId || !normalizedCellId) {
    return null;
  }
  const statusList = Array.isArray(statuses) ? statuses : [];
  const selector = {
    type: 'files.extract_content',
    'payload.queueMeta.sheetDocumentId': normalizedSheetDocumentId,
    'payload.queueMeta.activeSheetId': normalizedSheetId,
    'payload.queueMeta.sourceCellId': normalizedCellId,
    status: { $in: statusList },
  };
  const attachmentRequestId = String(attachmentRequestIdInput || '').trim();
  if (attachmentRequestId) {
    selector['payload.queueMeta.attachmentRequestId'] = attachmentRequestId;
  }
  return Jobs.findOneAsync(
    selector,
    {
      sort: { updatedAt: -1, completedAt: -1, createdAt: -1 },
    },
  );
}

async function findLatestAttachmentJobsForRecovery(
  sheetDocumentId,
  sheetId,
  cellId,
  attachmentRequestIdInput = '',
) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetDocumentId || !normalizedSheetId || !normalizedCellId) {
    return {
      activeJob: null,
      completedJob: null,
      failedJob: null,
      matchedJobCount: 0,
    };
  }
  const selector = {
    type: {
      $in: ['files.extract_content', 'ai.generate_image', 'ai.generate_video'],
    },
    'payload.queueMeta.sheetDocumentId': normalizedSheetDocumentId,
    'payload.queueMeta.activeSheetId': normalizedSheetId,
    'payload.queueMeta.sourceCellId': normalizedCellId,
    status: {
      $in: [
        JOB_STATUS.QUEUED,
        JOB_STATUS.LEASED,
        JOB_STATUS.RUNNING,
        JOB_STATUS.RETRYING,
        JOB_STATUS.COMPLETED,
        JOB_STATUS.FAILED,
        JOB_STATUS.CANCELLED,
      ],
    },
  };
  const attachmentRequestId = String(attachmentRequestIdInput || '').trim();
  if (attachmentRequestId) {
    selector['payload.queueMeta.attachmentRequestId'] = attachmentRequestId;
  }
  const cacheKey = [
    normalizedSheetDocumentId,
    normalizedSheetId,
    normalizedCellId,
    attachmentRequestId,
  ].join(':');
  const cachedLookup = await withAttachmentRecoveryJobQueryCache(
    cacheKey,
    ATTACHMENT_RECOVERY_JOB_QUERY_HIT_TTL_MS,
    () =>
      Jobs.find(selector, {
        sort: { updatedAt: -1, completedAt: -1, createdAt: -1 },
        fields: {
          _id: 1,
          status: 1,
          payload: 1,
          result: 1,
          lastError: 1,
          updatedAt: 1,
          completedAt: 1,
          createdAt: 1,
        },
      }).fetchAsync(),
    (jobs) =>
      Array.isArray(jobs) && jobs.length
        ? ATTACHMENT_RECOVERY_JOB_QUERY_HIT_TTL_MS
        : ATTACHMENT_RECOVERY_JOB_QUERY_MISS_TTL_MS,
  );
  const jobs = Array.isArray(cachedLookup.value) ? cachedLookup.value : [];
  let activeJob = null;
  let completedJob = null;
  let failedJob = null;
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    const status = String((job && job.status) || '').trim();
    if (
      !activeJob &&
      (
        status === JOB_STATUS.QUEUED ||
        status === JOB_STATUS.LEASED ||
        status === JOB_STATUS.RUNNING ||
        status === JOB_STATUS.RETRYING
      )
    ) {
      activeJob = job;
      break;
    }
    if (!completedJob && status === JOB_STATUS.COMPLETED) {
      completedJob = job;
      continue;
    }
    if (
      !failedJob &&
      (status === JOB_STATUS.FAILED || status === JOB_STATUS.CANCELLED)
    ) {
      failedJob = job;
    }
  }
  return {
    activeJob,
    completedJob,
    failedJob,
    matchedJobCount: jobs.length,
    cacheHit: cachedLookup.cacheHit === true,
  };
}

function getPendingAttachmentRecoveryCandidate(cell) {
  const sourceAttachment = parseAttachmentSourceValue(getCellSourceText(cell));
  if (
    sourceAttachment &&
    (
      isPendingAttachmentLifecycle(sourceAttachment) ||
      isRecoverableAttachmentJobFailure(sourceAttachment)
    )
  ) {
    return {
      attachment: sourceAttachment,
      field: 'source',
    };
  }
  const valueAttachment = parseAttachmentSourceValue(getCellRuntimeValueText(cell));
  if (
    valueAttachment &&
    (
      isPendingAttachmentLifecycle(valueAttachment) ||
      isRecoverableAttachmentJobFailure(valueAttachment)
    )
  ) {
    return {
      attachment: valueAttachment,
      field: 'value',
    };
  }
  return null;
}

function isRecoverableAttachmentJobFailure(attachment) {
  if (!attachment || typeof attachment !== 'object') return false;
  if (isPendingAttachmentLifecycle(attachment)) return false;
  const error = String(attachment.error || '').trim().toLowerCase();
  if (!error) return false;
  return (
    error.includes('timed out waiting for job') ||
    error.includes('worker stopped before completion')
  );
}

async function reconcilePendingAttachmentJobsForSheetDocument(
  sheetDocumentId,
  sheetDocument,
  workbook,
  targetCellMap = null,
) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const mergedWorkbook = decodeWorkbookDocument(workbook || {});
  if (!normalizedSheetDocumentId) {
    return { recoveredSheets: 0, recoveredCells: 0, workbook: mergedWorkbook };
  }

  const timeoutMs = getPendingAttachmentRecoveryTimeoutMs();
  const normalizedTargetCellMap =
    targetCellMap && typeof targetCellMap === 'object' ? targetCellMap : null;
  const candidateEntries = listWorkbookCellEntriesForTargetMap(
    mergedWorkbook,
    normalizedTargetCellMap,
  ).filter(
    ({ sheetId, cellId, cell }) => {
      if (normalizedTargetCellMap) {
        const normalizedSheetId = String(sheetId || '').trim();
        const normalizedCellId = String(cellId || '').trim().toUpperCase();
        const sheetTargets = normalizedTargetCellMap[normalizedSheetId];
        if (!sheetTargets) return false;
        if (
          sheetTargets !== true &&
          typeof sheetTargets === 'object' &&
          Object.keys(sheetTargets).length &&
          !sheetTargets[normalizedCellId]
        ) {
          return false;
        }
      }
      return !!getPendingAttachmentRecoveryCandidate(cell);
    },
  );
  if (!candidateEntries.length) {
    return { recoveredSheets: 0, recoveredCells: 0, workbook: mergedWorkbook };
  }

  let nextWorkbook = decodeWorkbookDocument(mergedWorkbook);
  let recoveredSheets = 0;
  let recoveredCells = 0;
  const changedSheetIds = {};
  let jobLookupMs = 0;
  let payloadBuildMs = 0;
  let cellWriteMs = 0;
  let persistMutationMs = 0;
  let matchedJobCount = 0;
  let jobQueryCount = 0;
  let jobCacheHitCount = 0;
  let candidateWithStartedAtCount = 0;
  let candidateWithAttachmentRequestIdCount = 0;
  let missingStartedAtNoJobCount = 0;

  for (let index = 0; index < candidateEntries.length; index += 1) {
    const entry = candidateEntries[index];
    const currentSheetId = String(entry.sheetId || '').trim();
    const currentCellId = String(entry.cellId || '').trim().toUpperCase();
    if (!currentSheetId || !currentCellId) continue;
    const currentCell = getWorkbookCellRecord(nextWorkbook, currentSheetId, currentCellId);
    if (!currentCell) continue;
    const candidate = getPendingAttachmentRecoveryCandidate(currentCell);
    const attachment = candidate ? candidate.attachment : null;
    const recoveryField = candidate ? String(candidate.field || 'source') : 'source';
    if (
      !attachment ||
      (
        !isPendingAttachmentLifecycle(attachment) &&
        !isRecoverableAttachmentJobFailure(attachment)
      )
    ) {
      continue;
    }

    const queueSheetId = String(attachment.sheetId || currentSheetId).trim();
    const queueCellId = String(attachment.cellId || currentCellId).trim().toUpperCase();
    const queueWorkbookId = String(
      attachment.sheetDocumentId || normalizedSheetDocumentId,
    ).trim();
    const attachmentRequestId = String(
      attachment.attachmentRequestId || '',
    ).trim();
    const attachmentStartedAt = parseAttachmentStartedAt(attachment, null);
    if (attachmentStartedAt) {
      candidateWithStartedAtCount += 1;
    }
    if (attachmentRequestId) {
      candidateWithAttachmentRequestIdCount += 1;
    }

    const lookupStartedAt = Date.now();
    const jobMatches = await findLatestAttachmentJobsForRecovery(
      queueWorkbookId,
      queueSheetId,
      queueCellId,
      attachmentRequestId,
    );
    jobLookupMs += Date.now() - lookupStartedAt;
    matchedJobCount += Number(jobMatches && jobMatches.matchedJobCount) || 0;
    jobQueryCount += 1;
    if (jobMatches && jobMatches.cacheHit === true) {
      jobCacheHitCount += 1;
    }
    const activeJob = jobMatches ? jobMatches.activeJob : null;
    if (activeJob && activeJob._id) continue;

    let nextAttachment = null;
    const completedJob = jobMatches ? jobMatches.completedJob : null;
    if (completedJob && completedJob._id) {
      const payloadStartedAt = Date.now();
      nextAttachment = await buildResolvedAttachmentPayloadFromCompletedJob(
        attachment,
        completedJob,
        normalizedSheetDocumentId,
        currentSheetId,
        currentCellId,
        { ownerField: recoveryField === 'value' ? 'value' : 'source' },
      );
      payloadBuildMs += Date.now() - payloadStartedAt;
    }

    if (!nextAttachment) {
      const failedJob = jobMatches ? jobMatches.failedJob : null;
      if (failedJob && failedJob._id) {
        nextAttachment = cloneAttachmentFailurePayload(
          attachment,
          String(failedJob.lastError || 'File conversion failed'),
          normalizedSheetDocumentId,
          currentSheetId,
          currentCellId,
          failedJob.payload,
        );
      }
    }

    if (!nextAttachment) {
      const artifactMatch = await findLatestWorkbookCellOwnedArtifacts(
        normalizedSheetDocumentId,
        currentSheetId,
        currentCellId,
      );
      if (artifactMatch) {
        nextAttachment = buildRecoveredAttachmentFromOwnedArtifacts({
          sheetDocumentId: normalizedSheetDocumentId,
          sheetId: currentSheetId,
          cellId: currentCellId,
          currentAttachment: attachment,
          textArtifact: artifactMatch.textArtifact,
          binaryArtifact: artifactMatch.binaryArtifact,
        });
      }
    }

    if (!nextAttachment) {
      const ageMs = attachmentStartedAt ? Date.now() - attachmentStartedAt.getTime() : null;
      if (
        !(jobMatches && jobMatches.matchedJobCount) &&
        !attachmentStartedAt
      ) {
        missingStartedAtNoJobCount += 1;
        nextAttachment = cloneAttachmentFailurePayload(
          attachment,
          getMissingAttachmentJobMessage(attachment, true),
          normalizedSheetDocumentId,
          currentSheetId,
          currentCellId,
        );
      }
    }

    if (!nextAttachment) {
      const ageMs = attachmentStartedAt ? Date.now() - attachmentStartedAt.getTime() : null;
      if (
        !(jobMatches && jobMatches.matchedJobCount) &&
        ageMs != null &&
        ageMs > PENDING_ATTACHMENT_MISSING_JOB_GRACE_MS
      ) {
        nextAttachment = cloneAttachmentFailurePayload(
          attachment,
          getMissingAttachmentJobMessage(attachment, false),
          normalizedSheetDocumentId,
          currentSheetId,
          currentCellId,
        );
      }
    }

    if (!nextAttachment) {
      const ageMs = attachmentStartedAt ? Date.now() - attachmentStartedAt.getTime() : timeoutMs + 1;
      if (!(ageMs > timeoutMs)) continue;
      nextAttachment = cloneAttachmentFailurePayload(
        attachment,
        'File conversion timed out or worker stopped before completion',
        normalizedSheetDocumentId,
        currentSheetId,
        currentCellId,
      );
    }

    if (!nextWorkbook.sheets[currentSheetId] || !nextWorkbook.sheets[currentSheetId].cells) {
      continue;
    }
    const cellWriteStartedAt = Date.now();
    const nextAttachmentSource = buildAttachmentSourceValue(nextAttachment);
    if (recoveryField === 'value') {
      const adapter = new WorkbookStorageAdapter(nextWorkbook, {
        sheetDocumentId: normalizedSheetDocumentId,
      });
      adapter.setComputedCellValue(
        currentSheetId,
        currentCellId,
        nextAttachmentSource,
        nextAttachment.error
          ? getCellStatusName(CELL_STATUSES.FAILED)
          : getCellStatusName(CELL_STATUSES.RESOLVED),
        String(nextAttachment.error || ''),
        {
          displayValue: String(nextAttachment.name || '').trim(),
        },
      );
      nextWorkbook = adapter.snapshot();
    } else {
      await setWorkbookCellSourceCompact(
        nextWorkbook,
        currentSheetId,
        currentCellId,
        nextAttachmentSource,
        {
          sheetDocumentId: normalizedSheetDocumentId,
          scope: 'runtime-workbook',
        },
      );
    }
    cellWriteMs += Date.now() - cellWriteStartedAt;
    if (!changedSheetIds[currentSheetId]) {
      changedSheetIds[currentSheetId] = true;
      recoveredSheets += 1;
    }
    recoveredCells += 1;
  }

  if (!recoveredCells) {
    return {
      recoveredSheets: 0,
      recoveredCells: 0,
      workbook: mergedWorkbook,
      candidateCellCount: candidateEntries.length,
      jobQueryCount,
      matchedJobCount,
      jobCacheHitCount,
      candidateWithStartedAtCount,
      candidateWithAttachmentRequestIdCount,
      missingStartedAtNoJobCount,
      timings: {
        jobLookupMs,
        payloadBuildMs,
        cellWriteMs,
        persistMutationMs,
      },
    };
  }

  const persistStartedAt = Date.now();
  await applyRuntimeWorkbookMutation({
    sheetDocumentId: normalizedSheetDocumentId,
    activeSheetId: String(Object.keys(changedSheetIds)[0] || '').trim(),
    previousWorkbook: workbook,
    nextWorkbook,
    mutationPath: 'pending-attachment-recovery:persist',
  });
  persistMutationMs += Date.now() - persistStartedAt;

  return {
    recoveredSheets,
    recoveredCells,
    workbook: nextWorkbook,
    candidateCellCount: candidateEntries.length,
    jobQueryCount,
    matchedJobCount,
    jobCacheHitCount,
    candidateWithStartedAtCount,
    candidateWithAttachmentRequestIdCount,
    missingStartedAtNoJobCount,
    timings: {
      jobLookupMs,
      payloadBuildMs,
      cellWriteMs,
      persistMutationMs,
    },
  };
}

function publishSheetsEvent(type, payload = {}) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return publishServerEvent({
    type,
    scope: 'sheets',
    sheetId: String(source.sheetId || source._id || ''),
    payload: {
      sheetId: String(source.sheetId || source._id || ''),
      name: String(source.name || ''),
      ownerUserId: getSheetDocumentOwnerUserId(source),
      createdAt: source.createdAt || null,
      updatedAt: source.updatedAt || null,
      runtimeUpdatedAt: source.runtimeUpdatedAt || null,
    },
  });
}

const isPlainObject = Match.Where((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Match.Error('Expected a plain object');
  }
  return true;
});

function startOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function columnIndexToLabel(index) {
  let result = '';
  let value = Number(index) || 0;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function columnLabelToIndex(label) {
  let result = 0;
  const source = String(label || '').toUpperCase();
  for (let index = 0; index < source.length; index += 1) {
    result = result * 26 + (source.charCodeAt(index) - 64);
  }
  return result;
}

function parseA1CellId(cellId) {
  const match = /^([A-Za-z]+)([0-9]+)$/.exec(String(cellId || '').trim());
  if (!match) return null;
  const col = columnLabelToIndex(match[1]);
  const row = parseInt(match[2], 10);
  if (!col || Number.isNaN(row) || row <= 0) return null;
  return { col, row };
}

function enumerateA1RegionCellIds(startCellId, endCellId) {
  const start = parseA1CellId(startCellId);
  const end = parseA1CellId(endCellId);
  if (!start || !end) return [];
  const rowStart = Math.min(start.row, end.row);
  const rowEnd = Math.max(start.row, end.row);
  const colStart = Math.min(start.col, end.col);
  const colEnd = Math.max(start.col, end.col);
  const rows = [];
  for (let row = rowStart; row <= rowEnd; row += 1) {
    const cells = [];
    for (let col = colStart; col <= colEnd; col += 1) {
      cells.push(`${columnIndexToLabel(col)}${row}`);
    }
    rows.push(cells);
  }
  return rows;
}

function buildWorkbookCellIds(workbookValue) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const entries = listWorkbookCellEntries(workbook);
  const ids = [];
  let maxRow = GRID_ROWS;
  let maxCol = GRID_COLS;

  entries.forEach(({ cellId }) => {
    const match = /^([A-Za-z]+)([0-9]+)$/.exec(String(cellId || '').toUpperCase());
    if (!match) return;
    const col = columnLabelToIndex(match[1]);
    const row = parseInt(match[2], 10);
    if (!Number.isNaN(col) && col > maxCol) maxCol = col;
    if (!Number.isNaN(row) && row > maxRow) maxRow = row;
  });

  for (let row = 1; row <= maxRow; row += 1) {
    for (let col = 1; col <= maxCol; col += 1) {
      ids.push(`${columnIndexToLabel(col)}${row}`);
    }
  }

  return ids;
}

function toWorkbookRevision(value) {
  if (!value) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value || '') : parsed.toISOString();
}

function getDocumentRevisionFromSheetDocument(sheetDocument) {
  return toWorkbookRevision(sheetDocument && sheetDocument.updatedAt);
}

function getRuntimeRevisionFromSheetDocument(sheetDocument) {
  return toWorkbookRevision(sheetDocument && sheetDocument.runtimeUpdatedAt);
}

export function assertRuntimeRevisionUnchangedForCompute(
  latestSheetDocument,
  expectedRuntimeRevision,
) {
  const expected = String(expectedRuntimeRevision || '').trim();
  if (!expected) return;
  const latestRuntimeRevision =
    getRuntimeRevisionFromSheetDocument(latestSheetDocument);
  if (!latestRuntimeRevision || latestRuntimeRevision === expected) return;
  const latestDocumentRevision =
    getDocumentRevisionFromSheetDocument(latestSheetDocument);
  throw new AppError('conflict', 'Workbook runtime changed during compute', {
    revision: latestRuntimeRevision || latestDocumentRevision,
    documentRevision: latestDocumentRevision,
    runtimeRevision: latestRuntimeRevision,
  });
}

function stripChannelMentionsFromPrompt(text) {
  return String(text == null ? '' : text)
    .replace(/(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function inferChannelFeedFilterMode(promptText) {
  const prompt = String(promptText || '').trim().toLowerCase();
  if (!prompt) return 'pass-through';
  if (
    /\b(only|include only|filter|matching|matches|if\b|when\b|where\b|unless|exclude|skip|payment request|invoice|urgent|overdue|requirement|criteria)\b/.test(
      prompt,
    )
  ) {
    return 'ai-filter';
  }
  return 'pass-through';
}

function inferChannelFeedExpectedFields(promptText) {
  const prompt = String(promptText || '').trim().toLowerCase();
  const fields = [];
  const add = (name, meaning) => {
    if (!name) return;
    if (fields.some((item) => item && item.name === name)) return;
    fields.push({ name, meaning });
  };

  add('summary', 'Short human-readable summary of the matching event');

  if (/\b(payment request|invoice|billing|pay|overdue|amount|bank|iban)\b/.test(prompt)) {
    add('requestType', 'Type of payment-related request, such as invoice or payment reminder');
    add('amount', 'Requested amount if present');
    add('currency', 'Currency code or symbol if present');
    add('dueDate', 'Due date if mentioned');
    add('invoiceNumber', 'Invoice or billing reference if present');
    add('counterparty', 'Sender, vendor, or customer requesting payment');
    add('reason', 'Why the event matched the payment-related criteria');
  }

  if (/\b(urgent|priority|asap|immediately|important|critical)\b/.test(prompt)) {
    add('priority', 'Priority level inferred from the message');
    add('urgencyReason', 'Why the message should be treated as urgent');
    add('deadline', 'Deadline or time sensitivity if mentioned');
  }

  if (/\b(action item|todo|task|follow up|follow-up|next step)\b/.test(prompt)) {
    add('actionItem', 'Concrete next action extracted from the event');
    add('owner', 'Likely owner or responsible person if identifiable');
    add('deadline', 'Deadline for the action if present');
    add('status', 'Initial task status such as new or pending');
  }

  if (/\b(lead|prospect|sales|deal|opportunity)\b/.test(prompt)) {
    add('company', 'Company or account name');
    add('contact', 'Primary contact name or email if present');
    add('stage', 'Sales stage or inferred opportunity stage');
    add('interest', 'What the lead is interested in');
  }

  if (/\b(support|incident|bug|issue|ticket|complaint)\b/.test(prompt)) {
    add('issueType', 'Type of issue or support request');
    add('severity', 'Severity or impact level');
    add('customer', 'Customer or reporter');
    add('product', 'Affected product or area if present');
  }

  if (/\b(meeting|call|appointment|schedule)\b/.test(prompt)) {
    add('meetingDate', 'Meeting or appointment date');
    add('meetingTime', 'Meeting or appointment time');
    add('participants', 'Participants if present');
    add('location', 'Meeting location or link');
  }

  if (!fields.some((item) => item.name === 'reason')) {
    add('reason', 'Why the event matched or was included');
  }

  return fields;
}

function normalizeExportedVirtualFormulaName(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, '_')
    .toUpperCase();
}

function getAnyCellFormulaSource(cellValue) {
  const cell =
    cellValue && typeof cellValue === 'object' && !Array.isArray(cellValue)
      ? cellValue
      : null;
  if (!cell) return '';
  const candidates = [
    cell['source'],
    cell['formula'],
    cell['input'],
    cell['raw'],
    cell['expression'],
  ];
  for (let index = 0; index < candidates.length; index += 1) {
    const next = String(candidates[index] == null ? '' : candidates[index]);
    if (next) return next;
  }
  return '';
}

function fallbackParseRuntimeVirtualFormulaDefinition(
  formulaEngine,
  sheetId,
  cellId,
  rawValue,
) {
  const engine = formulaEngine && typeof formulaEngine === 'object' ? formulaEngine : null;
  const raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw || !/^=NEWFORMULA\s*\(/i.test(raw) || !engine) return null;
  const body = raw.replace(/^=\s*/u, '');
  const openParen = body.indexOf('(');
  const closeParen = body.lastIndexOf(')');
  if (openParen === -1 || closeParen <= openParen) return null;
  if (
    typeof engine.splitFormulaArgumentList !== 'function' ||
    typeof engine.normalizeNewFormulaLiteral !== 'function' ||
    typeof engine.resolveVirtualFormulaInputTargets !== 'function' ||
    typeof engine.resolveVirtualFormulaOutputTarget !== 'function'
  ) {
    return null;
  }

  const args = engine.splitFormulaArgumentList(body.slice(openParen + 1, closeParen));
  if (!Array.isArray(args) || args.length < 3) return null;

  const nameArg = engine.normalizeNewFormulaLiteral(args[0]);
  const inputsArg = engine.normalizeNewFormulaLiteral(args[1]);
  const outputArg = engine.normalizeNewFormulaLiteral(args[2]);
  const descriptionArg = engine.normalizeNewFormulaLiteral(args[3] || '');
  const name = normalizeExportedVirtualFormulaName(nameArg);
  if (!name) return null;

  const inputs = engine.resolveVirtualFormulaInputTargets(sheetId, inputsArg);
  const output = engine.resolveVirtualFormulaOutputTarget(sheetId, outputArg);
  if (!Array.isArray(inputs) || !inputs.length || !output) return null;

  return {
    name,
    description: String(descriptionArg || '').trim(),
    sheetId: String(sheetId || ''),
    cellId: String(cellId || '').toUpperCase(),
    inputSpec: String(inputsArg || '').trim(),
    outputSpec: String(outputArg || '').trim(),
    inputs,
    output,
  };
}

function buildChannelFeedWindowStart(days) {
  const totalDays = Math.max(1, parseInt(days, 10) || 1);
  if (totalDays <= 1) return startOfToday();
  const now = new Date();
  return new Date(now.getTime() - (totalDays - 1) * 24 * 60 * 60 * 1000);
}

async function hydrateChannelEventForPrompt(doc) {
  const eventDoc = doc && typeof doc === 'object' ? doc : null;
  if (!eventDoc) return null;

  const attachments = Array.isArray(eventDoc.attachments)
    ? await Promise.all(
        eventDoc.attachments.map(async (item, index) => {
          const attachmentId = String(
            item && (item.id || item.attachmentId)
              ? item.id || item.attachmentId
              : `legacy-${index}`,
          );
          const content =
            item && item.contentArtifactId
              ? await getArtifactText(String(item.contentArtifactId || ''))
              : String((item && item.content) || '');
          return {
            ...(item && typeof item === 'object' ? item : {}),
            id: attachmentId,
            downloadUrl: buildChannelAttachmentPath(
              eventDoc._id || '',
              attachmentId,
            ),
            content: content,
          };
        }),
      )
    : [];

  return {
    ...eventDoc,
    _id: String(eventDoc._id || ''),
    eventId: String(eventDoc._id || ''),
    label: String(eventDoc.label || ''),
    attachments,
  };
}

async function loadChannelEventsForWindow(label, days, afterCreatedAt) {
  const target = normalizeChannelLabel(label);
  if (!target) return [];

  const selector = {
    createdAt: {
      $gte: buildChannelFeedWindowStart(days),
    },
    $or: [
      { labelNormalized: target },
      { label: target },
    ],
  };
  if (afterCreatedAt instanceof Date) {
    selector.createdAt.$gt = afterCreatedAt;
  }

  const docs = await ChannelEvents.find(selector, {
    sort: { createdAt: 1, _id: 1 },
  }).fetchAsync();
  return Promise.all(docs.map((doc) => hydrateChannelEventForPrompt(doc)));
}

async function normalizeSheetDocument(sheetId) {
  const sheetDocument = await Sheets.findOneAsync(
    { _id: sheetId },
    {
      fields: {
        name: 1,
        ownerUserId: 1,
        publicAccess: 1,
        workbook: 1,
        runtimeWorkbook: 1,
        runtimeUpdatedAt: 1,
        storage: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  );
  if (!sheetDocument) return null;
  if (await isRuntimeV2OnlyWorkbook(sheetId)) {
    const {
      runtimeWorkbook: _omittedRuntimeWorkbook,
      runtimeUpdatedAt: _omittedRuntimeUpdatedAt,
      ...authoringDocument
    } = sheetDocument;
    return authoringDocument;
  }

  const existingWorkbook =
    sheetDocument.workbook && typeof sheetDocument.workbook === 'object'
      ? decodeWorkbookDocument(sheetDocument.workbook)
      : null;
  const existingRuntimeWorkbook =
    sheetDocument.runtimeWorkbook && typeof sheetDocument.runtimeWorkbook === 'object'
      ? decodeWorkbookDocument(sheetDocument.runtimeWorkbook)
      : null;
  const legacyStorage =
    sheetDocument.storage && typeof sheetDocument.storage === 'object'
      ? decodeStorageMap(sheetDocument.storage)
      : null;

  let workbook = null;
  if (legacyStorage && Object.keys(legacyStorage).length) {
    workbook = buildWorkbookFromFlatStorage(legacyStorage, existingWorkbook);
  } else if (existingWorkbook) {
    workbook = existingWorkbook;
  } else {
    workbook = buildWorkbookFromFlatStorage(
      decodeSheetDocumentStorage(sheetDocument),
      null,
    );
  }
  workbook = await externalizeWorkbookAttachmentArtifacts(workbook, {
    sheetDocumentId: sheetId,
    scope: 'document-workbook',
  });
  workbook = await backfillWorkbookImageAttachmentThumbnails(workbook, {
    sheetDocumentId: sheetId,
  });
  workbook = await externalizeWorkbookCacheEntriesAsync(workbook, {
    sheetDocumentId: sheetId,
  });
  const runtimeWorkbook = await externalizeWorkbookAttachmentArtifacts(
    buildRuntimeWorkbookSnapshot(
      mergeRuntimeWorkbookIntoDocumentWorkbook(workbook, existingRuntimeWorkbook || {}),
    ),
    {
      sheetDocumentId: sheetId,
      scope: 'runtime-workbook',
    },
  );
  const runtimeWorkbookWithThumbnails =
    await backfillWorkbookImageAttachmentThumbnails(runtimeWorkbook, {
      sheetDocumentId: sheetId,
    });
  const textCompactedRuntimeWorkbook = await compactWorkbookCellTextPayloads(
    runtimeWorkbookWithThumbnails,
    {
      sheetDocumentId: sheetId,
      scope: 'runtime-workbook',
    },
  );
  const compactRuntimeWorkbook = await externalizeWorkbookCacheEntriesAsync(
    textCompactedRuntimeWorkbook,
    {
      sheetDocumentId: sheetId,
    },
  );
  assertWorkbookHasNoInlineAttachmentContent(workbook, {
    label: `normalizeSheetDocument:${sheetId}:workbook`,
  });
  assertWorkbookHasNoInlineAttachmentContent(compactRuntimeWorkbook, {
    label: `normalizeSheetDocument:${sheetId}:runtimeWorkbook`,
  });
  assertWorkbookHasNoInlineCacheEntries(workbook, {
    label: `normalizeSheetDocument:${sheetId}:workbook`,
  });
  assertWorkbookHasNoInlineCacheEntries(compactRuntimeWorkbook, {
    label: `normalizeSheetDocument:${sheetId}:runtimeWorkbook`,
  });

  const encodedWorkbook = encodeWorkbookForDocument(
    stripWorkbookRuntimeStateForDocumentPersist(
      stripWorkbookCachesForPersist(
        stripDependencyGraphFromDocumentWorkbook(workbook, 'document-persist'),
      ),
    ),
  );
  const encodedRuntimeWorkbook = encodeWorkbookForDocument(
    stripWorkbookCachesForPersist(compactRuntimeWorkbook, {
      preserveRuntimeCalcGraph: true,
    }),
  );
  const shouldUpdateWorkbook =
    JSON.stringify(sheetDocument.workbook || null) !==
    JSON.stringify(encodedWorkbook);
  const shouldUpdateRuntimeWorkbook =
    JSON.stringify(sheetDocument.runtimeWorkbook || null) !==
    JSON.stringify(encodedRuntimeWorkbook);
  const shouldUnsetStorage = typeof sheetDocument.storage !== 'undefined';
  const normalizedUpdatedAt =
    shouldUpdateWorkbook || shouldUnsetStorage
      ? sheetDocument.updatedAt || new Date()
      : sheetDocument.updatedAt;

  if (shouldUpdateWorkbook || shouldUpdateRuntimeWorkbook || shouldUnsetStorage) {
    await updateSheetDocumentFields(sheetId, {
      set: {
        workbook: encodedWorkbook,
        runtimeWorkbook: encodedRuntimeWorkbook,
        ...buildSheetChannelIndexFields(workbook),
        updatedAt: normalizedUpdatedAt,
      },
      unset: {
        storage: '',
      },
    });
  }

  return {
    ...sheetDocument,
    workbook: encodedWorkbook,
    runtimeWorkbook: encodedRuntimeWorkbook,
    updatedAt: normalizedUpdatedAt,
    runtimeUpdatedAt: sheetDocument.runtimeUpdatedAt || null,
  };
}

function mergeRuntimeWorkbook(documentWorkbookValue, runtimeWorkbookValue) {
  return mergeRuntimeWorkbookIntoDocumentWorkbook(
    documentWorkbookValue,
    runtimeWorkbookValue,
  );
}

async function hydrateWorkbookRuntimePayloads(workbookValue) {
  return hydrateWorkbookCellTextPayloads(
    await backfillWorkbookImageAttachmentThumbnails(
      await hydrateWorkbookCacheEntriesAsync(
        await hydrateWorkbookAttachmentArtifacts(workbookValue),
      ),
    ),
  );
}

function getMergedWorkbookFromSheetDocument(sheetDocument) {
  if (!sheetDocument || typeof sheetDocument !== 'object') {
    return decodeWorkbookDocument({});
  }
  return mergeRuntimeWorkbook(
    sheetDocument.workbook || {},
    sheetDocument.runtimeWorkbook || {},
  );
}

function getDateValueMs(value) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === 'object' && value.__metacellsDate) {
    const parsed = Date.parse(String(value.__metacellsDate || ''));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isDerivedAttachmentArtifactName(fileName) {
  const normalized = String(fileName || '').toLowerCase();
  return /\.(?:cell|preview)\.[a-z0-9]+$/i.test(normalized);
}

function normalizeRecoveredAttachmentName(binaryArtifact, textArtifact, cellId) {
  const binaryName = String(binaryArtifact && binaryArtifact.fileName || '').trim();
  if (binaryName) return binaryName;
  const textName = String(textArtifact && textArtifact.fileName || '').trim();
  if (textName) return textName.replace(/\.txt$/i, '') || textName;
  return `Attachment ${String(cellId || '').toUpperCase()}`;
}

async function findLatestWorkbookCellOwnedArtifacts(sheetDocumentId, sheetId, cellId) {
  const ownerId = [
    String(sheetDocumentId || '').trim(),
    String(sheetId || '').trim(),
    String(cellId || '').trim().toUpperCase(),
  ].join(':');
  if (!ownerId.replace(/:/g, '')) return null;
  const artifacts = await Artifacts.find(
    {
      ownerType: 'workbook-cell',
      ownerId,
      kind: { $in: ['binary', 'text'] },
    },
    { sort: { createdAt: -1 }, limit: 12 },
  ).fetchAsync();
  const rows = Array.isArray(artifacts) ? artifacts : [];
  const textArtifact = rows.find((artifact) => String(artifact && artifact.kind || '') === 'text') || null;
  const binaryArtifact =
    rows.find((artifact) => {
      if (String(artifact && artifact.kind || '') !== 'binary') return false;
      return !isDerivedAttachmentArtifactName(artifact.fileName);
    }) ||
    rows.find((artifact) => String(artifact && artifact.kind || '') === 'binary') ||
    null;
  if (!textArtifact && !binaryArtifact) return null;
  return { ownerId, textArtifact, binaryArtifact };
}

function buildRecoveredAttachmentFromOwnedArtifacts({
  sheetDocumentId,
  sheetId,
  cellId,
  currentAttachment = null,
  textArtifact = null,
  binaryArtifact = null,
}) {
  const mimeType = String(
    (binaryArtifact && binaryArtifact.mimeType) ||
      (currentAttachment && currentAttachment.type) ||
      (textArtifact && textArtifact.mimeType) ||
      '',
  ).trim();
  const binaryArtifactId = String(binaryArtifact && binaryArtifact._id || '').trim();
  return {
    ...(currentAttachment && typeof currentAttachment === 'object'
      ? currentAttachment
      : {}),
    name: normalizeRecoveredAttachmentName(binaryArtifact, textArtifact, cellId),
    type: mimeType,
    content: '',
    contentArtifactId: String(textArtifact && textArtifact._id || '').trim(),
    binaryArtifactId,
    downloadUrl: binaryArtifactId ? buildArtifactPath(binaryArtifactId) : '',
    previewUrl:
      binaryArtifactId && mimeType.toLowerCase().indexOf('image/') === 0
        ? buildArtifactPath(binaryArtifactId)
        : '',
    info: '',
    statusText: '',
    error: '',
    startedAt: '',
    sheetDocumentId: String(sheetDocumentId || '').trim(),
    sheetId: String(sheetId || '').trim(),
    cellId: String(cellId || '').trim().toUpperCase(),
    attachmentRequestId: '',
    pending: false,
    converting: false,
  };
}

function shouldRecoverAttachmentFromOwnedArtifacts(sourceText, attachment) {
  const normalizedSource = String(sourceText || '').trim();
  if (!normalizedSource) return true;
  const source = attachment && typeof attachment === 'object' ? attachment : null;
  if (!source) return false;
  if (isPendingAttachmentLifecycle(source)) return true;
  if (!String(source.error || '').trim()) return false;
  return (
    !String(source.binaryArtifactId || '').trim() &&
    !String(source.contentArtifactId || '').trim()
  );
}

async function recoverWorkbookAttachmentsFromOwnedArtifacts(
  sheetDocumentId,
  sheetDocument,
  workbookValue,
) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const workbook = decodeWorkbookDocument(workbookValue || {});
  if (!normalizedSheetDocumentId) return { workbook, changed: false };
  const documentUpdatedMs = getDateValueMs(sheetDocument && sheetDocument.updatedAt);
  const candidateKeys = new Set();

  listWorkbookCellEntries(workbook).forEach(({ sheetId, cellId, cell }) => {
    const sourceText = getCellSourceText(cell);
    const attachment = parseAttachmentSourceValue(sourceText);
    if (shouldRecoverAttachmentFromOwnedArtifacts(sourceText, attachment)) {
      candidateKeys.add(`${String(sheetId || '').trim()}:${String(cellId || '').trim().toUpperCase()}`);
    }
  });

  const recentArtifacts = await Artifacts.find(
    {
      ownerType: 'workbook-cell',
      kind: { $in: ['binary', 'text'] },
      createdAt: { $gt: sheetDocument && sheetDocument.updatedAt ? sheetDocument.updatedAt : new Date(0) },
    },
    { sort: { createdAt: -1 }, limit: 50 },
  ).fetchAsync();
  (Array.isArray(recentArtifacts) ? recentArtifacts : []).forEach((artifact) => {
    const ownerId = String(artifact && artifact.ownerId || '');
    const parts = ownerId.split(':');
    if (parts.length !== 3) return;
    if (parts[0] !== normalizedSheetDocumentId) return;
    const createdMs = getDateValueMs(artifact.createdAt);
    if (documentUpdatedMs && createdMs && createdMs <= documentUpdatedMs) return;
    candidateKeys.add(`${parts[1]}:${String(parts[2] || '').toUpperCase()}`);
  });

  if (!candidateKeys.size) return { workbook, changed: false };
  let changed = false;
  for (const key of candidateKeys) {
    const [sheetId, cellId] = String(key || '').split(':');
    if (!sheetId || !cellId) continue;
    const currentCell = getWorkbookCellRecord(workbook, sheetId, cellId);
    const currentSource = getCellSourceText(currentCell);
    const currentAttachment = parseAttachmentSourceValue(currentSource);
    if (!shouldRecoverAttachmentFromOwnedArtifacts(currentSource, currentAttachment)) {
      continue;
    }
    const artifactMatch = await findLatestWorkbookCellOwnedArtifacts(
      normalizedSheetDocumentId,
      sheetId,
      cellId,
    );
    if (!artifactMatch) continue;
    const nextAttachment = buildRecoveredAttachmentFromOwnedArtifacts({
      sheetDocumentId: normalizedSheetDocumentId,
      sheetId,
      cellId,
      currentAttachment,
      textArtifact: artifactMatch.textArtifact,
      binaryArtifact: artifactMatch.binaryArtifact,
    });
    const nextSource = buildAttachmentSourceValue(nextAttachment);
    await setWorkbookCellRecordCompact(
      workbook,
      sheetId,
      cellId,
      {
        ...(currentCell && typeof currentCell === 'object' ? currentCell : {}),
        source: nextSource,
        value: nextSource,
        displayValue: String(nextAttachment.name || '').trim(),
        state: getCellStatusName(CELL_STATUSES.RESOLVED),
        error: '',
        sourceType: 'raw',
        generatedBy: '',
        sourceVersion:
          Math.max(
            Number(currentCell && currentCell.sourceVersion) || 0,
            Number(currentCell && currentCell.version) || 0,
          ) + 1,
      },
      {
        sheetDocumentId: normalizedSheetDocumentId,
        scope: 'document-workbook',
      },
    );
    changed = true;
  }
  return { workbook, changed };
}

function hasOwnObjectKeys(value) {
  return !!(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length
  );
}

function hasMeaningfulDependencyGraph(graphValue) {
  const graph =
    graphValue && typeof graphValue === 'object' && !Array.isArray(graphValue)
      ? graphValue
      : null;
  if (!graph) return false;
  if (hasOwnObjectKeys(graph.byCell)) return true;
  if (hasOwnObjectKeys(graph.dependentsByCell)) return true;
  if (hasOwnObjectKeys(graph.dependentsByNamedRef)) return true;
  if (hasOwnObjectKeys(graph.dependentsByChannel)) return true;
  if (hasOwnObjectKeys(graph.dependentsByAttachment)) return true;
  const meta =
    graph.meta && typeof graph.meta === 'object' && !Array.isArray(graph.meta)
      ? graph.meta
      : null;
  if (!meta) return false;
  return !!(
    meta.authoritative === true ||
    String(meta.repairedAt || '').trim() ||
    String(meta.reason || '').trim()
  );
}

function compactWorkbookForClientResponse(workbookValue) {
  const workbook = cloneDebugValue(
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {},
  );
  listWorkbookCellEntries(workbook).forEach(({ sheetId, cellId, cell }) => {
    setWorkbookCellRecord(
      workbook,
      sheetId,
      cellId,
      compactWorkbookResponseCellRecord(cell),
    );
  });

  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object' ? workbook.sheets : {};
  Object.keys(sheets).forEach((sheetId) => {
    const sheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object' ? sheets[sheetId] : null;
    if (!sheet) return;
    if (!hasOwnObjectKeys(sheet.columnWidths)) {
      delete sheet.columnWidths;
    }
    if (!hasOwnObjectKeys(sheet.rowHeights)) {
      delete sheet.rowHeights;
    }
    if (!String(sheet.reportContent || '')) {
      delete sheet.reportContent;
    }
  });

  if (!hasOwnObjectKeys(workbook.namedCells)) {
    delete workbook.namedCells;
  }
  if (!hasOwnObjectKeys(workbook.caches)) {
    delete workbook.caches;
  }
  if (!hasOwnObjectKeys(workbook.globals)) {
    delete workbook.globals;
  }
  if (!hasMeaningfulDependencyGraph(workbook.dependencyGraph)) {
    delete workbook.dependencyGraph;
  }

  return workbook;
}

function createEmptyRuntimeDependencyGraph(reason) {
  return {
    byCell: {},
    dependentsByCell: {},
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: {
      authoritative: false,
      version: 1,
      repairedAt: '',
      reason: String(reason || 'runtime-snapshot'),
    },
  };
}

function collectWorkbookChannelLabels(workbookValue) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const seen = new Set();
  const dependencyGraph =
    workbook.dependencyGraph && typeof workbook.dependencyGraph === 'object'
      ? workbook.dependencyGraph
      : null;
  const byCell =
    dependencyGraph &&
    dependencyGraph.byCell &&
    typeof dependencyGraph.byCell === 'object'
      ? dependencyGraph.byCell
      : null;

  if (byCell) {
    Object.keys(byCell).forEach((cellKey) => {
      const entry =
        byCell[cellKey] && typeof byCell[cellKey] === 'object'
          ? byCell[cellKey]
          : null;
      const labels =
        entry && Array.isArray(entry.channelLabels) ? entry.channelLabels : [];
      labels.forEach((label) => {
        const normalized = normalizeChannelLabel(label);
        if (normalized) seen.add(normalized);
      });
    });
  }

  if (!seen.size) {
    listWorkbookCellEntries(workbook).forEach(({ cell }) => {
      const source = getCellSourceText(cell);
      if (!source) return;
      extractChannelMentionLabels(source).forEach((label) => {
        const normalized = normalizeChannelLabel(label);
        if (normalized) seen.add(normalized);
      });
    });
  }

  return Array.from(seen.values()).sort();
}

function buildSheetChannelIndexFields(workbookValue) {
  return {
    channelLabelIndex: collectWorkbookChannelLabels(workbookValue),
  };
}

function stripDependencyGraphFromDocumentWorkbook(workbookValue, reason) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const nextWorkbook = decodeWorkbookDocument(workbook);
  nextWorkbook.dependencyGraph = createEmptyRuntimeDependencyGraph(
    reason || 'document-normalize',
  );
  return nextWorkbook;
}

function buildRuntimeCacheSnapshot(cachesValue) {
  const caches =
    cachesValue && typeof cachesValue === 'object' ? cachesValue : {};
  const nextCaches = {};
  if (typeof caches.calcGraph !== 'undefined') {
    nextCaches.calcGraph = caches.calcGraph;
  }
  return nextCaches;
}

function stripWorkbookCachesForPersist(workbookValue, options = {}) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  workbook.caches =
    options && options.preserveRuntimeCalcGraph
      ? buildRuntimeCacheSnapshot(workbook.caches)
      : {};
  return workbook;
}

function updateRuntimeCalcGraphDocumentRevision(workbookValue, documentRevision) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const graph = readCalcGraphRuntimeSnapshot(workbook);
  const normalizedDocumentRevision = String(documentRevision || '').trim();
  if (!graph || !normalizedDocumentRevision) return workbook;
  return attachCalcGraphRuntimeSnapshot(workbook, {
    ...graph,
    documentRevision: normalizedDocumentRevision,
  });
}

function omitWorkbookCachesForClient(workbookValue) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  workbook.caches = {};
  return workbook;
}

export function buildRuntimeWorkbookSnapshot(workbookValue) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const nextWorkbook = {
    version: workbook.version,
    aiMode: workbook.aiMode,
    sheets: {},
    namedCells:
      workbook.namedCells && typeof workbook.namedCells === 'object'
        ? { ...workbook.namedCells }
        : {},
    dependencyGraph:
      workbook.dependencyGraph && typeof workbook.dependencyGraph === 'object'
        ? workbook.dependencyGraph
        : createEmptyRuntimeDependencyGraph('runtime-snapshot'),
    caches: buildRuntimeCacheSnapshot(workbook.caches),
    globals: {
      ...(workbook.globals || {}),
    },
  };
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};

  Object.keys(sheets).forEach((sheetId) => {
    const sourceSheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object'
        ? sheets[sheetId]
        : null;
    const sourceCells =
      sourceSheet && sourceSheet.cells && typeof sourceSheet.cells === 'object'
        ? sourceSheet.cells
        : {};
    const runtimeCells = {};

    Object.keys(sourceCells).forEach((cellId) => {
      const normalizedCellId = String(cellId || '').toUpperCase();
      const cell =
        sourceCells[cellId] && typeof sourceCells[cellId] === 'object'
          ? sourceCells[cellId]
          : null;
      if (!cell || !hasRuntimeCellFields(cell)) return;
      const runtimeCell = buildRuntimeCellSnapshotFromRecord(cell);
      if (!runtimeCell) return;
      runtimeCells[normalizedCellId] = runtimeCell;
    });

    if (Object.keys(runtimeCells).length) {
      nextWorkbook.sheets[sheetId] = {
        cells: runtimeCells,
      };
    }
  });

  return nextWorkbook;
}

function getStoredWorkbookByteLength(value) {
  return Buffer.byteLength(
    JSON.stringify(value == null ? null : encodeWorkbookForDocument(value)),
    'utf8',
  );
}

function getStoredWorkbookCellCount(value) {
  return listWorkbookCellEntries(decodeWorkbookDocument(value || {})).length;
}

async function migrateAllSheetsToWorkbook() {
  const docs = await Sheets.find({}, { fields: { _id: 1 } }).fetchAsync();
  let migrated = 0;

  for (let i = 0; i < docs.length; i += 1) {
    const before = await Sheets.findOneAsync(
      { _id: docs[i]._id },
      { fields: { workbook: 1, storage: 1 } },
    );
    await normalizeSheetDocument(docs[i]._id);
    const after = await Sheets.findOneAsync(
      { _id: docs[i]._id },
      { fields: { workbook: 1, storage: 1 } },
    );

    const hadLegacyStorage = !!(
      before && typeof before.storage !== 'undefined'
    );
    const createdWorkbook = !before?.workbook && !!after?.workbook;
    const changedWorkbook =
      JSON.stringify(before?.workbook || null) !==
      JSON.stringify(after?.workbook || null);
    if (hadLegacyStorage || createdWorkbook || changedWorkbook) {
      migrated += 1;
    }
  }

  return {
    total: docs.length,
    migrated,
  };
}

export async function migrateSheetAttachmentPayloads(sheetId) {
  const normalizedSheetId = String(sheetId || '').trim();
  if (!normalizedSheetId) {
    return {
      sheetId: '',
      found: false,
      changed: false,
      documentSavedBytes: 0,
      runtimeSavedBytes: 0,
    };
  }
  const before = await Sheets.findOneAsync(
    { _id: normalizedSheetId },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  if (!before) {
    return {
      sheetId: normalizedSheetId,
      found: false,
      changed: false,
      documentSavedBytes: 0,
      runtimeSavedBytes: 0,
    };
  }
  const beforeWorkbookBytes = getStoredWorkbookByteLength(before.workbook || {});
  const beforeRuntimeBytes = getStoredWorkbookByteLength(
    before.runtimeWorkbook || {},
  );
  await normalizeSheetDocument(normalizedSheetId);
  const after = await Sheets.findOneAsync(
    { _id: normalizedSheetId },
    { fields: { workbook: 1, runtimeWorkbook: 1 } },
  );
  const afterWorkbookBytes = getStoredWorkbookByteLength(after?.workbook || {});
  const afterRuntimeBytes = getStoredWorkbookByteLength(
    after?.runtimeWorkbook || {},
  );
  return {
    sheetId: normalizedSheetId,
    found: true,
    changed:
      beforeWorkbookBytes !== afterWorkbookBytes ||
      beforeRuntimeBytes !== afterRuntimeBytes,
    beforeWorkbookBytes,
    afterWorkbookBytes,
    beforeRuntimeBytes,
    afterRuntimeBytes,
    documentSavedBytes: Math.max(0, beforeWorkbookBytes - afterWorkbookBytes),
    runtimeSavedBytes: Math.max(0, beforeRuntimeBytes - afterRuntimeBytes),
  };
}

export async function migrateAllSheetAttachmentPayloads(options = {}) {
  const source = options && typeof options === 'object' ? options : {};
  const requestedSheetIds = Array.isArray(source.sheetIds)
    ? source.sheetIds.map((sheetId) => String(sheetId || '').trim()).filter(Boolean)
    : [];
  const limit = Math.max(0, parseInt(source.limit, 10) || 0);
  const docs = requestedSheetIds.length
    ? requestedSheetIds.map((sheetId) => ({ _id: sheetId }))
    : await Sheets.find({}, { fields: { _id: 1 } }).fetchAsync();
  const targetDocs = limit > 0 ? docs.slice(0, limit) : docs;
  let changedSheets = 0;
  let documentSavedBytes = 0;
  let runtimeSavedBytes = 0;
  const results = [];

  for (let index = 0; index < targetDocs.length; index += 1) {
    const result = await migrateSheetAttachmentPayloads(
      targetDocs[index] && targetDocs[index]._id,
    );
    results.push(result);
    if (result.changed) changedSheets += 1;
    documentSavedBytes += Math.max(0, Number(result.documentSavedBytes) || 0);
    runtimeSavedBytes += Math.max(0, Number(result.runtimeSavedBytes) || 0);
  }

  return {
    total: targetDocs.length,
    changedSheets,
    documentSavedBytes,
    runtimeSavedBytes,
    totalSavedBytes: documentSavedBytes + runtimeSavedBytes,
    results,
  };
}

export async function migrateSheetWorkbookPayloads(sheetId) {
  return migrateSheetAttachmentPayloads(sheetId);
}

export async function migrateAllSheetWorkbookPayloads(options = {}) {
  return migrateAllSheetAttachmentPayloads(options);
}

export async function migrateSheetWorkbookCaches(sheetId) {
  return migrateSheetAttachmentPayloads(sheetId);
}

export async function migrateAllSheetWorkbookCaches(options = {}) {
  return migrateAllSheetAttachmentPayloads(options);
}

async function buildCompactedRuntimeWorkbookForSheetDocument(
  sheetDocument,
  options = {},
) {
  const source = sheetDocument && typeof sheetDocument === 'object' ? sheetDocument : {};
  const normalizedSheetId = String(source._id || options.sheetId || '').trim();
  const dryRun = options && options.dryRun === true;
  const mergedWorkbook = getMergedWorkbookFromSheetDocument(source);

  if (dryRun) {
    const strippedWorkbook = stripWorkbookAttachmentInlineData(mergedWorkbook);
    return {
      workbookForIndex: mergedWorkbook,
      runtimeWorkbook: buildRuntimeWorkbookSnapshot(strippedWorkbook),
      payloadExternalizationSkipped: true,
    };
  }

  const attachmentCompactedWorkbook = await externalizeWorkbookAttachmentArtifacts(
    mergedWorkbook,
    {
      sheetDocumentId: normalizedSheetId,
      scope: 'runtime-workbook',
    },
  );
  const cacheCompactedWorkbook = await externalizeWorkbookCacheEntriesAsync(
    attachmentCompactedWorkbook,
    {
      sheetDocumentId: normalizedSheetId,
    },
  );
  await compactWorkbookCellTextPayloads(cacheCompactedWorkbook, {
    sheetDocumentId: normalizedSheetId,
    scope: 'runtime-workbook',
  });
  assertWorkbookHasNoInlineAttachmentContent(cacheCompactedWorkbook, {
    label: `migrateSheetRuntimeWorkbookCompaction:${normalizedSheetId}`,
  });
  assertWorkbookHasNoInlineCacheEntries(cacheCompactedWorkbook, {
    label: `migrateSheetRuntimeWorkbookCompaction:${normalizedSheetId}`,
  });

  return {
    workbookForIndex: cacheCompactedWorkbook,
    runtimeWorkbook: buildRuntimeWorkbookSnapshot(
      stripWorkbookAttachmentInlineData(cacheCompactedWorkbook),
    ),
    payloadExternalizationSkipped: false,
  };
}

export async function migrateSheetRuntimeWorkbookCompaction(
  sheetId,
  options = {},
) {
  const normalizedSheetId = String(sheetId || '').trim();
  const dryRun = options && options.dryRun === true;
  if (!normalizedSheetId) {
    return {
      sheetId: '',
      found: false,
      dryRun,
      changed: false,
      beforeWorkbookBytes: 0,
      afterWorkbookBytes: 0,
      documentSavedBytes: 0,
      beforeRuntimeBytes: 0,
      afterRuntimeBytes: 0,
      runtimeSavedBytes: 0,
      beforeRuntimeCells: 0,
      afterRuntimeCells: 0,
      removedRuntimeCells: 0,
      payloadExternalizationSkipped: dryRun,
    };
  }

  const before = await Sheets.findOneAsync(
    { _id: normalizedSheetId },
    {
      fields: {
        _id: 1,
        workbook: 1,
        runtimeWorkbook: 1,
        runtimeUpdatedAt: 1,
        storage: 1,
      },
    },
  );
  if (!before) {
    return {
      sheetId: normalizedSheetId,
      found: false,
      dryRun,
      changed: false,
      beforeWorkbookBytes: 0,
      afterWorkbookBytes: 0,
      documentSavedBytes: 0,
      beforeRuntimeBytes: 0,
      afterRuntimeBytes: 0,
      runtimeSavedBytes: 0,
      beforeRuntimeCells: 0,
      afterRuntimeCells: 0,
      removedRuntimeCells: 0,
      payloadExternalizationSkipped: dryRun,
    };
  }

  const beforeWorkbook = decodeWorkbookDocument(before.workbook || {});
  const beforeWorkbookBytes = getStoredWorkbookByteLength(beforeWorkbook);
  const beforeRuntimeWorkbook = decodeWorkbookDocument(before.runtimeWorkbook || {});
  const beforeRuntimeBytes = getStoredWorkbookByteLength(beforeRuntimeWorkbook);
  const beforeRuntimeCells = getStoredWorkbookCellCount(beforeRuntimeWorkbook);

  const hasEmbeddedWorkbook =
    (before.workbook && typeof before.workbook === 'object') ||
    (before.runtimeWorkbook && typeof before.runtimeWorkbook === 'object');
  const baseSheetDocument =
    !dryRun &&
    !hasEmbeddedWorkbook &&
    before.storage &&
    typeof before.storage === 'object'
      ? (await normalizeSheetDocument(normalizedSheetId)) || before
      : before;
  const {
    workbookForIndex,
    runtimeWorkbook: nextRuntimeWorkbook,
    payloadExternalizationSkipped,
  } = await buildCompactedRuntimeWorkbookForSheetDocument(baseSheetDocument, {
    sheetId: normalizedSheetId,
    dryRun,
  });
  const nextDocumentWorkbook = stripWorkbookRuntimeStateForDocumentPersist(
    stripWorkbookAttachmentInlineData(workbookForIndex),
  );
  const encodedWorkbook = encodeWorkbookForDocument(
    stripWorkbookCachesForPersist(nextDocumentWorkbook),
  );
  const encodedRuntimeWorkbook = encodeWorkbookForDocument(
    stripWorkbookCachesForPersist(nextRuntimeWorkbook, {
      preserveRuntimeCalcGraph: true,
    }),
  );
  const afterWorkbookBytes = getStoredWorkbookByteLength(nextDocumentWorkbook);
  const afterRuntimeBytes = getStoredWorkbookByteLength(nextRuntimeWorkbook);
  const afterRuntimeCells = getStoredWorkbookCellCount(nextRuntimeWorkbook);
  const workbookChanged =
    JSON.stringify(before.workbook || null) !== JSON.stringify(encodedWorkbook);
  const runtimeChanged =
    JSON.stringify(before.runtimeWorkbook || null) !==
    JSON.stringify(encodedRuntimeWorkbook);
  const changed = workbookChanged || runtimeChanged;

  if (!dryRun && changed) {
    const persistedAt = new Date();
    await updateSheetDocumentFields(normalizedSheetId, {
      set: {
        workbook: encodedWorkbook,
        runtimeWorkbook: encodedRuntimeWorkbook,
        ...buildSheetChannelIndexFields(workbookForIndex),
        updatedAt: persistedAt,
        runtimeUpdatedAt: persistedAt,
      },
      unset: {
        storage: '',
      },
    });
  }

  return {
    sheetId: normalizedSheetId,
    found: true,
    dryRun,
    changed,
    beforeWorkbookBytes,
    afterWorkbookBytes,
    documentSavedBytes: Math.max(0, beforeWorkbookBytes - afterWorkbookBytes),
    beforeRuntimeBytes,
    afterRuntimeBytes,
    runtimeSavedBytes: Math.max(0, beforeRuntimeBytes - afterRuntimeBytes),
    beforeRuntimeCells,
    afterRuntimeCells,
    removedRuntimeCells: Math.max(0, beforeRuntimeCells - afterRuntimeCells),
    payloadExternalizationSkipped,
  };
}

export async function migrateAllSheetRuntimeWorkbookCompaction(options = {}) {
  const source = options && typeof options === 'object' ? options : {};
  const requestedSheetIds = Array.isArray(source.sheetIds)
    ? source.sheetIds.map((sheetId) => String(sheetId || '').trim()).filter(Boolean)
    : [];
  const limit = Math.max(0, parseInt(source.limit, 10) || 0);
  const dryRun = source.dryRun === true;
  const docs = requestedSheetIds.length
    ? requestedSheetIds.map((sheetId) => ({ _id: sheetId }))
    : await Sheets.find({}, { fields: { _id: 1 } }).fetchAsync();
  const targetDocs = limit > 0 ? docs.slice(0, limit) : docs;
  let changedSheets = 0;
  let documentSavedBytes = 0;
  let runtimeSavedBytes = 0;
  let removedRuntimeCells = 0;
  const results = [];

  for (let index = 0; index < targetDocs.length; index += 1) {
    const result = await migrateSheetRuntimeWorkbookCompaction(
      targetDocs[index] && targetDocs[index]._id,
      { dryRun },
    );
    results.push(result);
    if (result.changed) changedSheets += 1;
    documentSavedBytes += Math.max(0, Number(result.documentSavedBytes) || 0);
    runtimeSavedBytes += Math.max(0, Number(result.runtimeSavedBytes) || 0);
    removedRuntimeCells += Math.max(0, Number(result.removedRuntimeCells) || 0);
  }

  return {
    total: targetDocs.length,
    dryRun,
    changedSheets,
    documentSavedBytes,
    runtimeSavedBytes,
    totalSavedBytes: documentSavedBytes + runtimeSavedBytes,
    removedRuntimeCells,
    results,
  };
}

async function rebuildSheetDependencyGraph(sheetId) {
  const sheetDocument = await normalizeSheetDocument(sheetId);
  if (!sheetDocument) return null;

  const workbook = getMergedWorkbookFromSheetDocument(sheetDocument);
  const rebuiltWorkbook = rebuildWorkbookDependencyGraph(workbook);
  const compactedWorkbook = await externalizeWorkbookAttachmentArtifacts(
    rebuiltWorkbook,
    {
      sheetDocumentId: sheetId,
      scope: 'runtime-workbook',
    },
  );
  const persistedAt = new Date();
    await updateSheetRuntimeFields(sheetId, {
      set: {
        runtimeWorkbook: encodeWorkbookForDocument(
          stripWorkbookCachesForPersist(
            buildRuntimeWorkbookSnapshot(compactedWorkbook),
          ),
        ),
        ...buildSheetChannelIndexFields(compactedWorkbook),
        runtimeUpdatedAt: persistedAt,
      },
    unset: {
      storage: '',
    },
  });

  return compactedWorkbook;
}

async function rebuildAllSheetDependencyGraphs() {
  const docs = await Sheets.find({}, { fields: { _id: 1 } }).fetchAsync();
  let rebuilt = 0;

  for (let i = 0; i < docs.length; i += 1) {
    const nextWorkbook = await rebuildSheetDependencyGraph(docs[i]._id);
    if (nextWorkbook) rebuilt += 1;
  }

  return {
    total: docs.length,
    rebuilt,
  };
}

async function healStaleExplicitAsyncCellsForSheetDocument(sheetDocumentId) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  if (!normalizedSheetDocumentId) {
    return { healedSheets: 0, healedCells: 0, skipped: true };
  }
  const startupAsyncSelfHealEnabled = /^(1|true|yes|on)$/i.test(
    String(process.env.METACELLS_ENABLE_STARTUP_ASYNC_SELF_HEAL || '').trim(),
  );
  if (!startupAsyncSelfHealEnabled) {
    return { healedSheets: 0, healedCells: 0, skipped: true };
  }

  const sheetDocument = await normalizeSheetDocument(normalizedSheetDocumentId);
  if (!sheetDocument) {
    return { healedSheets: 0, healedCells: 0, skipped: true };
  }

  const persistedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
  const staleAsyncTargetMap = collectStaleExplicitAsyncTargetCellMap(
    persistedWorkbook,
  );
  const targetSheetIds = Object.keys(staleAsyncTargetMap);
  if (!targetSheetIds.length) {
    return { healedSheets: 0, healedCells: 0, skipped: true };
  }

  let latestWorkbook = await hydrateWorkbookRuntimePayloads(persistedWorkbook);
  const channelPayloads = await getActiveChannelPayloadMapForWorkbookTargets(
    latestWorkbook,
    staleAsyncTargetMap,
  );
  let healedSheets = 0;
  let healedCells = 0;

  for (let index = 0; index < targetSheetIds.length; index += 1) {
    const activeSheetId = String(targetSheetIds[index] || '').trim();
    const sheetTargetMap =
      staleAsyncTargetMap[activeSheetId] &&
      typeof staleAsyncTargetMap[activeSheetId] === 'object'
        ? staleAsyncTargetMap[activeSheetId]
        : null;
    const targetCellIds = sheetTargetMap ? Object.keys(sheetTargetMap) : [];
    if (!activeSheetId || !targetCellIds.length) continue;

    await computeSheetSnapshot({
      sheetDocumentId: normalizedSheetDocumentId,
      workbookData: latestWorkbook,
      activeSheetId,
      reloadWorkbookData: async () => {
        const latestSheetDocument = await Sheets.findOneAsync(
          { _id: normalizedSheetDocumentId },
          { fields: { workbook: 1, runtimeWorkbook: 1 } },
        );
        return hydrateWorkbookRuntimePayloads(
          getMergedWorkbookFromSheetDocument(latestSheetDocument),
        );
      },
      channelPayloads,
      forceRefreshAI: false,
      manualTriggerAI: false,
      computeReasonAI: 'startup-self-heal',
      waitForPendingAI: false,
      changedSignals: targetCellIds.map((cellId) => ({
        kind: WORKBOOK_OBJECT_KINDS.CELL,
        sheetId: activeSheetId,
        cellId: String(cellId || '').toUpperCase(),
      })),
      explicitTargetCellMap: {
        [activeSheetId]: targetCellIds.reduce((accumulator, cellId) => {
          const normalizedCellId = String(cellId || '').toUpperCase();
          if (normalizedCellId) accumulator[normalizedCellId] = true;
          return accumulator;
        }, {}),
      },
      persistWorkbook: async (nextWorkbook) => {
        const latestSheetDocument = await Sheets.findOneAsync(
          { _id: normalizedSheetDocumentId },
          { fields: { workbook: 1, runtimeWorkbook: 1 } },
        );
        const previousWorkbook =
          getMergedWorkbookFromSheetDocument(latestSheetDocument);
        const mutation = await applyRuntimeWorkbookMutation({
          sheetDocumentId: normalizedSheetDocumentId,
            activeSheetId,
            previousWorkbook,
            nextWorkbook: decodeWorkbookDocument(nextWorkbook),
            mutationPath: 'startup-self-heal:compute-persist',
          });
        latestWorkbook =
          mutation && mutation.workbook
            ? decodeWorkbookDocument(mutation.workbook)
            : decodeWorkbookDocument(nextWorkbook);
      },
    });

    healedSheets += 1;
    healedCells += targetCellIds.length;
  }

  return { healedSheets, healedCells, skipped: false };
}

let startupSelfHealPromise = null;

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

function yieldToEventLoop() {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 0);
    unrefTimer(timer);
  });
}

async function runSheetsStartupSelfHeal() {
  const docs = await Sheets.find({}, { fields: { _id: 1 } }).fetchAsync();
  const summary = {
    total: Array.isArray(docs) ? docs.length : 0,
    reconciledSheets: 0,
    reconciledCells: 0,
    recoveredAttachmentSheets: 0,
    recoveredAttachmentCells: 0,
    healedSheets: 0,
    healedCells: 0,
    materializedSheets: 0,
    materializedCells: 0,
    failed: 0,
  };

  logSheetsStartupSelfHeal('startup.self_heal.begin', {
    total: summary.total,
  });

  for (let index = 0; index < summary.total; index += 1) {
    await yieldToEventLoop();
    const doc = docs[index] || {};
    try {
      let sheetDocument = await normalizeSheetDocument(doc._id);
      await yieldToEventLoop();
      let mergedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
      const reconciled = await reconcilePendingExplicitAIFromCacheForSheetDocument(
        doc._id,
        mergedWorkbook,
      );
      await yieldToEventLoop();
      summary.reconciledSheets += Number(reconciled && reconciled.reconciledSheets) || 0;
      summary.reconciledCells += Number(reconciled && reconciled.reconciledCells) || 0;
      if (reconciled && reconciled.reconciledCells > 0) {
        sheetDocument = await normalizeSheetDocument(doc._id);
        mergedWorkbook =
          reconciled.workbook && typeof reconciled.workbook === 'object'
            ? decodeWorkbookDocument(reconciled.workbook)
            : getMergedWorkbookFromSheetDocument(sheetDocument);
      }
      const materialized = await materializeExpiredPendingExplicitAIForSheetDocument(
        doc._id,
        sheetDocument,
        mergedWorkbook,
      );
      await yieldToEventLoop();
      summary.materializedSheets += Number(materialized && materialized.materializedSheets) || 0;
      summary.materializedCells += Number(materialized && materialized.materializedCells) || 0;
      if (materialized && materialized.materializedCells > 0) {
        sheetDocument = await normalizeSheetDocument(doc._id);
        mergedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
      }
      const recoveredAttachments = await reconcilePendingAttachmentJobsForSheetDocument(
        doc._id,
        sheetDocument,
        mergedWorkbook,
      );
      await yieldToEventLoop();
      summary.recoveredAttachmentSheets +=
        Number(recoveredAttachments && recoveredAttachments.recoveredSheets) || 0;
      summary.recoveredAttachmentCells +=
        Number(recoveredAttachments && recoveredAttachments.recoveredCells) || 0;
      if (recoveredAttachments && recoveredAttachments.recoveredCells > 0) {
        sheetDocument = await normalizeSheetDocument(doc._id);
        mergedWorkbook =
          recoveredAttachments.workbook &&
          typeof recoveredAttachments.workbook === 'object'
            ? decodeWorkbookDocument(recoveredAttachments.workbook)
            : getMergedWorkbookFromSheetDocument(sheetDocument);
      }
      const result = await healStaleExplicitAsyncCellsForSheetDocument(doc._id);
      await yieldToEventLoop();
      summary.healedSheets += Number(result && result.healedSheets) || 0;
      summary.healedCells += Number(result && result.healedCells) || 0;
    } catch (error) {
      summary.failed += 1;
      console.warn('[sheets] startup.self_heal.sheet_failed', {
        sheetDocumentId: String(doc && doc._id ? doc._id : ''),
        message: error && error.message ? error.message : String(error),
      });
    }
  }

  logSheetsStartupSelfHeal('startup.self_heal.complete', summary);
  return summary;
}

function scheduleSheetsStartupSelfHeal() {
  if (startupSelfHealPromise) return startupSelfHealPromise;
  startupSelfHealPromise = Promise.resolve()
    .then(() => runSheetsStartupSelfHeal())
    .catch((error) => {
      console.warn('[sheets] startup.self_heal.failed', {
        message: error && error.message ? error.message : String(error),
      });
      return null;
    });
  return startupSelfHealPromise;
}

export function startSheetsStartupSelfHealBackground(delayMs = 15000) {
  const waitMs = Math.max(1000, parseInt(delayMs, 10) || 15000);
  const timer = setTimeout(() => {
    void scheduleSheetsStartupSelfHeal();
  }, waitMs);
  unrefTimer(timer);
}

function collectChangedDependencySignals(previousWorkbook, nextWorkbook) {
  const previous =
    previousWorkbook && typeof previousWorkbook === 'object'
      ? previousWorkbook
      : {};
  const next =
    nextWorkbook && typeof nextWorkbook === 'object' ? nextWorkbook : {};
  const changes = [];
  const namedRefChanges = {};
  const seenCellKeys = Object.create(null);
  const sheetIds = new Set([
    ...listWorkbookSheetIds(previous),
    ...listWorkbookSheetIds(next),
  ]);

  sheetIds.forEach((sheetId) => {
    const previousSheet = getWorkbookSheetRecord(previous, sheetId);
    const nextSheet = getWorkbookSheetRecord(next, sheetId);
    const previousCells =
      previousSheet &&
      previousSheet.cells &&
      typeof previousSheet.cells === 'object'
        ? previousSheet.cells
        : {};
    const nextCells =
      nextSheet &&
      nextSheet.cells &&
      typeof nextSheet.cells === 'object'
        ? nextSheet.cells
        : {};
    const cellIds = new Set([
      ...Object.keys(previousCells),
      ...Object.keys(nextCells),
    ]);

    cellIds.forEach((cellId) => {
      const normalizedCellId = String(cellId || '').toUpperCase();
      const previousCell =
        previousCells[cellId] && typeof previousCells[cellId] === 'object'
          ? previousCells[cellId]
          : null;
      const nextCell =
        nextCells[cellId] && typeof nextCells[cellId] === 'object'
          ? nextCells[cellId]
          : null;
      const previousSource = String(
        previousCell && Object.prototype.hasOwnProperty.call(previousCell, 'source')
          ? previousCell.source
          : '',
      );
      const nextSource = String(
        nextCell && Object.prototype.hasOwnProperty.call(nextCell, 'source')
          ? nextCell.source
          : '',
      );
      const previousGeneratedBy = String(
        previousCell && Object.prototype.hasOwnProperty.call(previousCell, 'generatedBy')
          ? previousCell.generatedBy
          : '',
      );
      const nextGeneratedBy = String(
        nextCell && Object.prototype.hasOwnProperty.call(nextCell, 'generatedBy')
          ? nextCell.generatedBy
          : '',
      );
      const previousMeta =
        previousCell && previousCell.meta && typeof previousCell.meta === 'object'
          ? previousCell.meta
          : null;
      const nextMeta =
        nextCell && nextCell.meta && typeof nextCell.meta === 'object'
          ? nextCell.meta
          : null;
      const formulaRelevantMetaChanged =
        JSON.stringify(previousMeta || null) !== JSON.stringify(nextMeta || null) &&
        (isFormulaSourceValue(previousSource, previousMeta) ||
          isFormulaSourceValue(nextSource, nextMeta));
      if (
        previousSource === nextSource &&
        previousGeneratedBy === nextGeneratedBy &&
        !formulaRelevantMetaChanged
      ) {
        return;
      }
      const key = `${String(sheetId || '')}:${normalizedCellId}`;
      if (seenCellKeys[key]) return;
      seenCellKeys[key] = true;
      changes.push({
        kind: WORKBOOK_OBJECT_KINDS.CELL,
        sheetId: String(sheetId || ''),
        cellId: normalizedCellId,
      });
    });
  });

  const previousNamedCells =
    previous.namedCells && typeof previous.namedCells === 'object'
      ? previous.namedCells
      : {};
  const nextNamedCells =
    next.namedCells && typeof next.namedCells === 'object'
      ? next.namedCells
      : {};
  const allNames = new Set([
    ...Object.keys(previousNamedCells),
    ...Object.keys(nextNamedCells),
  ]);
  allNames.forEach((name) => {
    if (
      JSON.stringify(previousNamedCells[name] || null) ===
      JSON.stringify(nextNamedCells[name] || null)
    ) {
      return;
    }
    namedRefChanges[String(name)] = true;
  });

  Object.keys(namedRefChanges).forEach((name) => {
    changes.push({ kind: WORKBOOK_SIGNAL_KINDS.NAMED_REF, name });
  });

  return changes;
}

function buildCellCompletionDependencySignals(workbook, sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const signals = [];
  if (normalizedSheetId && normalizedCellId) {
    signals.push({
      kind: WORKBOOK_OBJECT_KINDS.CELL,
      sheetId: normalizedSheetId,
      cellId: normalizedCellId,
    });
  }
  const namedCells =
    workbook && workbook.namedCells && typeof workbook.namedCells === 'object'
      ? workbook.namedCells
      : {};
  Object.keys(namedCells).forEach((name) => {
    const target = namedCells[name] && typeof namedCells[name] === 'object'
      ? namedCells[name]
      : null;
    if (!target) return;
    if (
      String(target.sheetId || '').trim() === normalizedSheetId &&
      String(target.cellId || '').trim().toUpperCase() === normalizedCellId
    ) {
      signals.push({
        kind: WORKBOOK_SIGNAL_KINDS.NAMED_REF,
        name: String(name || ''),
      });
    }
  });
  return signals;
}

function buildTargetedSourceResultWorkbook(baseWorkbook, resultWorkbook, sheetId, sourceCellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedSourceCellId = String(sourceCellId || '').trim().toUpperCase();
  if (!normalizedSheetId || !normalizedSourceCellId) {
    return decodeWorkbookDocument(resultWorkbook || baseWorkbook || {});
  }
  const nextWorkbook = decodeWorkbookDocument(baseWorkbook || {});
  const sourceWorkbook = decodeWorkbookDocument(resultWorkbook || {});
  listWorkbookCellEntries(sourceWorkbook).forEach(({ sheetId: entrySheetId, cellId, cell }) => {
    const normalizedEntrySheetId = String(entrySheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (normalizedEntrySheetId !== normalizedSheetId || !normalizedCellId) return;
    const generatedBy = getCellGeneratedByText(cell).trim().toUpperCase();
    if (
      normalizedCellId !== normalizedSourceCellId &&
      generatedBy !== normalizedSourceCellId
    ) {
      return;
    }
    setWorkbookCellRecord(
      nextWorkbook,
      normalizedEntrySheetId,
      normalizedCellId,
      JSON.parse(JSON.stringify(cell || {})),
    );
  });
  return nextWorkbook;
}

function normalizeRuntimeCellMutationFingerprint(cellValue) {
  const snapshot = normalizeRuntimeCellForDiffRecord(cellValue);
  return JSON.stringify(snapshot || null);
}

function truncateRuntimeLogValue(value) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (text.length <= 240) return text;
  return `${text.slice(0, 237)}...`;
}

function getRuntimeMutationCaller() {
  const stack = String(new Error().stack || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    stack.find(
      (line) =>
        line &&
        line !== 'Error' &&
        !line.includes('getRuntimeMutationCaller') &&
        !line.includes('logRuntimeWorkbookValueChanges') &&
        !line.includes('applyRuntimeWorkbookMutation'),
    ) || ''
  );
}

function buildRuntimeCellChangeLogRecord(cell) {
  const source = cell && typeof cell === 'object' ? cell : {};
  return {
    state: getCellStateText(source),
    value: truncateRuntimeLogValue(getCellRuntimeValueText(source)),
    displayValue: truncateRuntimeLogValue(getCellDisplayValueText(source)),
    sourceVersion:
      Number(source.sourceVersion) ||
      Number(source.version) ||
      Number(source.runtime && source.runtime.sourceVersion) ||
      0,
    computedVersion:
      Number(source.computedVersion) ||
      Number(source.runtime && source.runtime.computedVersion) ||
      0,
    dependencyVersion:
      Number(source.dependencyVersion) ||
      Number(source.runtime && source.runtime.dependencyVersion) ||
      0,
    dependencySignature: truncateRuntimeLogValue(
      source.dependencySignature ||
        (source.runtime && source.runtime.dependencySignature) ||
        '',
    ),
    hasValuePayloadRef: !!source.valuePayloadRef,
    hasDisplayValuePayloadRef: !!source.displayValuePayloadRef,
  };
}

function parseA1CellRefForDependencySignature(cellId) {
  const match = /^([A-Z]+)([1-9][0-9]*)$/.exec(
    String(cellId || '').trim().toUpperCase(),
  );
  if (!match) return null;
  let column = 0;
  const letters = match[1];
  for (let index = 0; index < letters.length; index += 1) {
    column = column * 26 + (letters.charCodeAt(index) - 64);
  }
  return { column, row: Number(match[2]) || 0 };
}

function formatA1CellRefForDependencySignature(column, row) {
  let value = Number(column) || 0;
  let letters = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    value = Math.floor((value - 1) / 26);
  }
  return `${letters}${Number(row) || 0}`;
}

function normalizeDependenciesForRuntimeSignature(dependencies) {
  if (!Array.isArray(dependencies)) {
    return dependencies && typeof dependencies === 'object' ? dependencies : {};
  }
  const normalized = {
    cells: [],
    namedRefs: [],
    channelLabels: [],
    attachments: [],
  };
  const seenCells = new Set();
  const pushCell = (sheetId, cellId) => {
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedSheetId || !normalizedCellId) return;
    const key = `${normalizedSheetId}:${normalizedCellId}`;
    if (seenCells.has(key)) return;
    seenCells.add(key);
    normalized.cells.push({
      sheetId: normalizedSheetId,
      cellId: normalizedCellId,
    });
  };
  dependencies.forEach((dependency) => {
    if (!dependency || typeof dependency !== 'object') return;
    const kind = String(dependency.kind || '').trim().toLowerCase();
    if (kind === 'cell') {
      pushCell(dependency.sheetId, dependency.cellId);
      return;
    }
    if (kind === 'region') {
      const start = parseA1CellRefForDependencySignature(dependency.startCellId);
      const end = parseA1CellRefForDependencySignature(dependency.endCellId);
      const sheetId = String(dependency.sheetId || '').trim();
      if (!sheetId || !start || !end) return;
      const minColumn = Math.min(start.column, end.column);
      const maxColumn = Math.max(start.column, end.column);
      const minRow = Math.min(start.row, end.row);
      const maxRow = Math.max(start.row, end.row);
      for (let row = minRow; row <= maxRow; row += 1) {
        for (let column = minColumn; column <= maxColumn; column += 1) {
          pushCell(sheetId, formatA1CellRefForDependencySignature(column, row));
        }
      }
      return;
    }
    if (kind === 'attachment') {
      normalized.attachments.push({
        sheetId: String(dependency.sheetId || '').trim(),
        cellId: String(dependency.cellId || '').trim().toUpperCase(),
      });
      return;
    }
    if (kind === 'named_ref' || kind === 'named-ref' || kind === 'namedref') {
      const name = String(dependency.name || dependency.ref || '').trim();
      if (name) normalized.namedRefs.push(name);
      return;
    }
    if (kind === 'channel') {
      const label = String(dependency.label || dependency.channelLabel || '').trim();
      if (label) normalized.channelLabels.push(label);
    }
  });
  return normalized;
}

function buildDependencySignatureForRuntimeCell(storageService, dependencies) {
  const entry = normalizeDependenciesForRuntimeSignature(dependencies);
  const normalized = {
    cells: [],
    namedRefs: [],
    channelLabels: [],
    attachments: [],
  };
  (Array.isArray(entry.cells) ? entry.cells : []).forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const versionInfo = storageService.getCellVersionInfo(
      item.sheetId,
      item.cellId,
    );
    normalized.cells.push({
      sheetId: String(item.sheetId || ''),
      cellId: String(item.cellId || '').toUpperCase(),
      sourceVersion: Number(versionInfo.sourceVersion) || 0,
      computedVersion: Number(versionInfo.computedVersion) || 0,
      dependencyVersion: Number(versionInfo.dependencyVersion) || 0,
    });
  });
  (Array.isArray(entry.attachments) ? entry.attachments : []).forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const versionInfo = storageService.getCellVersionInfo(
      item.sheetId,
      item.cellId,
    );
    normalized.attachments.push({
      sheetId: String(item.sheetId || ''),
      cellId: String(item.cellId || '').toUpperCase(),
      sourceVersion: Number(versionInfo.sourceVersion) || 0,
      computedVersion: Number(versionInfo.computedVersion) || 0,
    });
  });
  (Array.isArray(entry.namedRefs) ? entry.namedRefs : []).forEach((name) => {
    const normalizedName = String(name || '').trim();
    if (!normalizedName) return;
    const resolved = storageService.resolveNamedCell(normalizedName) || null;
    normalized.namedRefs.push({
      name: normalizedName,
      target: resolved ? JSON.stringify(resolved) : '',
    });
  });
  (Array.isArray(entry.channelLabels) ? entry.channelLabels : []).forEach((label) => {
    const normalizedLabel = String(label || '').trim();
    if (!normalizedLabel) return;
    normalized.channelLabels.push({
      label: normalizedLabel,
      eventId: '',
    });
  });
  return JSON.stringify(normalized);
}

function logRuntimeWorkbookValueChanges({
  sheetDocumentId,
  activeSheetId,
  previousWorkbook,
  nextWorkbook,
  path,
  debugTraceId,
  channelLabel,
  skipAppliedAIJobOverlay,
}) {
  try {
    const normalizedSheetId = String(activeSheetId || '').trim();
    const previous = decodeWorkbookDocument(previousWorkbook || {});
    const next = decodeWorkbookDocument(nextWorkbook || {});
    const caller = getRuntimeMutationCaller();
    const loggedAt = new Date().toISOString();
    const entries = normalizedSheetId
      ? listWorkbookSheetCellEntries(next, normalizedSheetId)
      : listWorkbookCellEntries(next);
    entries.forEach(({ sheetId, cellId, cell }) => {
      const oldCell = getWorkbookCellRecord(previous, sheetId, cellId);
      const oldFingerprint = normalizeRuntimeCellMutationFingerprint(oldCell);
      const nextFingerprint = normalizeRuntimeCellMutationFingerprint(cell);
      if (oldFingerprint === nextFingerprint) return;
      console.log(
        JSON.stringify({
          scope: 'runtime-cell-change',
          event: 'cell_change',
          at: loggedAt,
          sheetDocumentId: String(sheetDocumentId || ''),
          activeSheetId: normalizedSheetId,
          sheetId: String(sheetId || ''),
          cellId: String(cellId || '').toUpperCase(),
          path: String(path || ''),
          debugTraceId: String(debugTraceId || ''),
          channelLabel: String(channelLabel || ''),
          skipAppliedAIJobOverlay: skipAppliedAIJobOverlay === true,
          caller,
          from: buildRuntimeCellChangeLogRecord(oldCell),
          to: buildRuntimeCellChangeLogRecord(cell),
        }),
      );
    });
  } catch (error) {
    console.log(
      JSON.stringify({
        scope: 'runtime-cell-change',
        event: 'log_error',
        at: new Date().toISOString(),
        sheetDocumentId: String(sheetDocumentId || ''),
        message: error && error.message ? error.message : String(error),
      }),
    );
  }
}

function getRuntimeMutationVersionInfo(cellValue) {
  const cell = cellValue && typeof cellValue === 'object' ? cellValue : {};
  const runtime = cell.runtime && typeof cell.runtime === 'object' ? cell.runtime : {};
  return {
    sourceVersion:
      Number(runtime.sourceVersion) ||
      Number(cell.sourceVersion) ||
      Number(cell.version) ||
      0,
    computedVersion:
      Number(runtime.computedVersion) ||
      Number(cell.computedVersion) ||
      0,
    dependencyVersion:
      Number(runtime.dependencyVersion) ||
      Number(cell.dependencyVersion) ||
      0,
  };
}

function isStaleRuntimeMutationDowngrade(nextCell, latestCell) {
  if (!nextCell || !latestCell) return false;
  const nextVersion = getRuntimeMutationVersionInfo(nextCell);
  const latestVersion = getRuntimeMutationVersionInfo(latestCell);
  if (
    nextVersion.sourceVersion &&
    latestVersion.sourceVersion &&
    nextVersion.sourceVersion !== latestVersion.sourceVersion
  ) {
    return false;
  }
  if (
    nextVersion.computedVersion > latestVersion.computedVersion ||
    nextVersion.dependencyVersion > latestVersion.dependencyVersion
  ) {
    return false;
  }
  const latestState = getCellStateText(latestCell).trim().toLowerCase();
  const nextState = getCellStateText(nextCell).trim().toLowerCase();
  return (
    latestState === getCellStatusName(CELL_STATUSES.RESOLVED) &&
    nextState !== getCellStatusName(CELL_STATUSES.RESOLVED) &&
    getCellRuntimeValueText(latestCell).trim()
  );
}

function normalizeRuntimeMutationProtectedCellKeys(cellKeys) {
  const normalized = new Set();
  if (!Array.isArray(cellKeys)) return normalized;
  cellKeys.forEach((key) => {
    const parts = String(key || '').split(':');
    const sheetId = String(parts[0] || '').trim();
    const cellId = String(parts[1] || '').trim().toUpperCase();
    if (sheetId && cellId) normalized.add(`${sheetId}:${cellId}`);
  });
  return normalized;
}

function preserveUnchangedRuntimeCellsFromLatest(
  nextWorkbookValue,
  previousWorkbookValue,
  latestWorkbookValue,
  options = {},
) {
  const nextWorkbook = decodeWorkbookDocument(nextWorkbookValue || {});
  const previousWorkbook = decodeWorkbookDocument(previousWorkbookValue || {});
  const latestWorkbook = decodeWorkbookDocument(latestWorkbookValue || {});
  const protectedCellKeys = normalizeRuntimeMutationProtectedCellKeys(
    options && Array.isArray(options.protectedCellKeys)
      ? options.protectedCellKeys
      : [],
  );
  listWorkbookCellEntries(latestWorkbook).forEach(({ sheetId, cellId, cell: latestCell }) => {
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    const cellKey = `${sheetId}:${normalizedCellId}`;
    const previousCell = getWorkbookCellRecord(previousWorkbook, sheetId, normalizedCellId);
    const nextCell = getWorkbookCellRecord(nextWorkbook, sheetId, normalizedCellId);
    if (!nextCell) return;
    const previousFingerprint =
      normalizeRuntimeCellMutationFingerprint(previousCell);
    const nextFingerprint = normalizeRuntimeCellMutationFingerprint(nextCell);
    const latestFingerprint = normalizeRuntimeCellMutationFingerprint(latestCell);
    if (isRuntimeDependencyTokenRegression(nextCell, latestCell)) {
      setWorkbookCellRecord(
        nextWorkbook,
        sheetId,
        cellId,
        JSON.parse(JSON.stringify(latestCell || {})),
      );
      return;
    }
    if (
      protectedCellKeys.has(cellKey) &&
      previousFingerprint !== nextFingerprint
    ) {
      return;
    }
    if (
      previousFingerprint !== nextFingerprint &&
      latestFingerprint === previousFingerprint &&
      !isStaleRuntimeMutationDowngrade(nextCell, latestCell)
    ) {
      return;
    }
    if (latestFingerprint === nextFingerprint) return;
    setWorkbookCellRecord(
      nextWorkbook,
      sheetId,
      cellId,
      JSON.parse(JSON.stringify(latestCell || {})),
    );
  });
  return nextWorkbook;
}

function preserveAppliedAIResultCells(nextWorkbookValue, persistedWorkbookValue, appliedAIResultsByCell) {
  const applied =
    appliedAIResultsByCell && typeof appliedAIResultsByCell === 'object'
      ? appliedAIResultsByCell
      : null;
  if (!applied || !Object.keys(applied).length) {
    return decodeWorkbookDocument(nextWorkbookValue || {});
  }
  const nextWorkbook = decodeWorkbookDocument(nextWorkbookValue || {});
  const persistedWorkbook = decodeWorkbookDocument(persistedWorkbookValue || {});
  const protectedSourcesBySheet = {};
  Object.keys(applied).forEach((key) => {
    const parts = String(key || '').split(':');
    const sheetId = String(parts[0] || '').trim();
    const sourceCellId = String(parts[1] || '').trim().toUpperCase();
    if (!sheetId || !sourceCellId) return;
    if (!protectedSourcesBySheet[sheetId]) protectedSourcesBySheet[sheetId] = {};
    protectedSourcesBySheet[sheetId][sourceCellId] = true;
  });
  Object.keys(protectedSourcesBySheet).forEach((sheetId) => {
    const protectedSources = protectedSourcesBySheet[sheetId] || {};
    listWorkbookSheetCellEntries(persistedWorkbook, sheetId).forEach(({ cellId, cell }) => {
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedCellId) return;
      const generatedBy = getCellGeneratedByText(cell).trim().toUpperCase();
      if (!protectedSources[normalizedCellId] && !protectedSources[generatedBy]) {
        return;
      }
      if (protectedSources[normalizedCellId]) {
        const appliedValue = String(applied[`${sheetId}:${normalizedCellId}`] || '');
        debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
          event: 'preserveAppliedAIResultCells.source',
          sheetId,
          cellId: normalizedCellId,
          appliedLength: appliedValue.length,
          persistedPreview: getCellRuntimeValueText(cell).slice(0, 120),
        });
        if (appliedValue) {
          const existingNext = getWorkbookCellRecord(nextWorkbook, sheetId, normalizedCellId);
          const persistedBase =
            cell && typeof cell === 'object'
              ? JSON.parse(JSON.stringify(cell))
              : {};
          const nextRuntime =
            existingNext && typeof existingNext === 'object'
              ? JSON.parse(JSON.stringify(existingNext))
              : {};
          const baseCell = {
            ...persistedBase,
            value:
              Object.prototype.hasOwnProperty.call(nextRuntime, 'value')
                ? nextRuntime.value
                : persistedBase.value,
            displayValue:
              Object.prototype.hasOwnProperty.call(nextRuntime, 'displayValue')
                ? nextRuntime.displayValue
                : persistedBase.displayValue,
            displayShort:
              Object.prototype.hasOwnProperty.call(nextRuntime, 'displayShort')
                ? nextRuntime.displayShort
                : persistedBase.displayShort,
            displayTruncated:
              Object.prototype.hasOwnProperty.call(nextRuntime, 'displayTruncated')
                ? nextRuntime.displayTruncated
                : persistedBase.displayTruncated,
            state:
              Object.prototype.hasOwnProperty.call(nextRuntime, 'state')
                ? nextRuntime.state
                : persistedBase.state,
            error:
              Object.prototype.hasOwnProperty.call(nextRuntime, 'error')
                ? nextRuntime.error
                : persistedBase.error,
            computedVersion:
              persistedBase.computedVersion,
            dependencyVersion:
              persistedBase.dependencyVersion,
            dependencySignature:
              persistedBase.dependencySignature,
            runtime:
              persistedBase.runtime,
          };
          const sourceVersion =
            Number(baseCell.sourceVersion) || Number(baseCell.version) || 1;
          const computedVersion = Math.max(
            sourceVersion,
            Number(baseCell.computedVersion) || 0,
            Number(baseCell.dependencyVersion) || 0,
          );
          const nextCell = {
            ...JSON.parse(JSON.stringify(baseCell || {})),
            value: appliedValue,
            displayValue: appliedValue,
            state: getCellStatusName(CELL_STATUSES.RESOLVED),
            error: '',
            generatedBy: '',
            computedVersion,
            dependencyVersion: Math.max(
              sourceVersion,
              Number(baseCell.dependencyVersion) || 0,
            ),
            runtime: {
              ...(baseCell.runtime && typeof baseCell.runtime === 'object'
                ? JSON.parse(JSON.stringify(baseCell.runtime))
                : {}),
              value: appliedValue,
              displayValue: appliedValue,
              state: getCellStatusName(CELL_STATUSES.RESOLVED),
              error: '',
              generatedBy: '',
              computedVersion,
              dependencyVersion: Math.max(
                sourceVersion,
                Number(baseCell.dependencyVersion) || 0,
              ),
              dependencySignature: String(baseCell.dependencySignature || ''),
            },
          };
          delete nextCell.valuePayloadRef;
          delete nextCell.displayValuePayloadRef;
          delete nextCell.displayShort;
          delete nextCell.displayTruncated;
          if (nextCell.runtime && typeof nextCell.runtime === 'object') {
            delete nextCell.runtime.valuePayloadRef;
            delete nextCell.runtime.displayValuePayloadRef;
            delete nextCell.runtime.displayShort;
            delete nextCell.runtime.displayTruncated;
          }
          setWorkbookCellRecord(nextWorkbook, sheetId, normalizedCellId, nextCell);
          debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
            event: 'preserveAppliedAIResultCells.source.applied',
            sheetId,
            cellId: normalizedCellId,
            nextPreview: appliedValue.slice(0, 120),
          });
          return;
        }
      }
      setWorkbookCellRecord(
        nextWorkbook,
        sheetId,
        normalizedCellId,
        JSON.parse(JSON.stringify(cell || {})),
      );
    });
  });
  return nextWorkbook;
}

function isCellIncludedInTargetCellMap(targetCellMap, sheetId, cellId) {
  if (!targetCellMap || typeof targetCellMap !== 'object') return false;
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return false;
  const sheetTargets = targetCellMap[normalizedSheetId];
  if (sheetTargets === true) return true;
  return !!(
    sheetTargets &&
    typeof sheetTargets === 'object' &&
    sheetTargets[normalizedCellId]
  );
}

function addCellIdsToTargetCellMap(targetCellMapValue, sheetId, cellIds) {
  const targetCellMap =
    targetCellMapValue && typeof targetCellMapValue === 'object'
      ? { ...targetCellMapValue }
      : {};
  const normalizedSheetId = String(sheetId || '').trim();
  if (!normalizedSheetId) return targetCellMap;
  const existingTargets = targetCellMap[normalizedSheetId];
  if (existingTargets === true) return targetCellMap;
  const nextSheetTargets =
    existingTargets && typeof existingTargets === 'object'
      ? { ...existingTargets }
      : {};
  (Array.isArray(cellIds) ? cellIds : []).forEach((cellId) => {
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (normalizedCellId) nextSheetTargets[normalizedCellId] = true;
  });
  targetCellMap[normalizedSheetId] = nextSheetTargets;
  return targetCellMap;
}

function removeCellKeysFromTargetCellMap(targetCellMapValue, cellKeysValue = []) {
  const targetCellMap =
    targetCellMapValue && typeof targetCellMapValue === 'object'
      ? { ...targetCellMapValue }
      : {};
  const cellKeys = normalizeRuntimeMutationProtectedCellKeys(cellKeysValue);
  cellKeys.forEach((cellKey) => {
    const parts = String(cellKey || '').split(':');
    const sheetId = String(parts[0] || '').trim();
    const cellId = String(parts[1] || '').trim().toUpperCase();
    if (!sheetId || !cellId) return;
    const sheetTargets = targetCellMap[sheetId];
    if (sheetTargets === true) return;
    if (!sheetTargets || typeof sheetTargets !== 'object') return;
    const nextSheetTargets = { ...sheetTargets };
    delete nextSheetTargets[cellId];
    targetCellMap[sheetId] = nextSheetTargets;
  });
  return targetCellMap;
}

function preserveCellsOutsideTargetMap(
  nextWorkbookValue,
  persistedWorkbookValue,
  targetCellMap,
  additionalProtectedKeys = [],
) {
  const nextWorkbook = decodeWorkbookDocument(nextWorkbookValue || {});
  const persistedWorkbook = decodeWorkbookDocument(persistedWorkbookValue || {});
  const protectedKeys = normalizeRuntimeMutationProtectedCellKeys(
    additionalProtectedKeys,
  );
  listWorkbookCellEntries(persistedWorkbook).forEach(({ sheetId, cellId, cell }) => {
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    const cellKey = `${sheetId}:${normalizedCellId}`;
    if (
      protectedKeys.has(cellKey) ||
      isCellIncludedInTargetCellMap(targetCellMap, sheetId, normalizedCellId)
    ) {
      return;
    }
    setWorkbookCellRecord(
      nextWorkbook,
      sheetId,
      normalizedCellId,
      JSON.parse(JSON.stringify(cell || {})),
    );
  });
  return nextWorkbook;
}

function normalizeDependencySignaturesForStableDependencies(
  nextWorkbookValue,
  persistedWorkbookValue,
  targetCellMap,
  stableDependencyKeysValue = [],
) {
  const nextWorkbook = decodeWorkbookDocument(nextWorkbookValue || {});
  const persistedWorkbook = decodeWorkbookDocument(persistedWorkbookValue || {});
  const persistedStorage = new WorkbookStorageAdapter(persistedWorkbook, {});
  const stableDependencyKeys = normalizeRuntimeMutationProtectedCellKeys(
    stableDependencyKeysValue,
  );
  let changedCount = 0;
  listWorkbookCellEntries(nextWorkbook).forEach(({ sheetId, cellId, cell }) => {
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!isCellIncludedInTargetCellMap(targetCellMap, sheetId, normalizedCellId)) {
      return;
    }
    const signature = String(
      (cell && cell.runtime && cell.runtime.dependencySignature) ||
        (cell && cell.dependencySignature) ||
        '',
    );
    const snapshot = parseDependencySnapshotValue(signature);
    if (!snapshot || typeof snapshot !== 'object') return;
    let signatureChanged = false;
    const normalizeEntry = (entry, includeDependencyVersion = false) => {
      if (!entry || typeof entry !== 'object') return entry;
      const dependencySheetId = String(entry.sheetId || '').trim();
      const dependencyCellId = String(entry.cellId || '').trim().toUpperCase();
      const dependencyKey = `${dependencySheetId}:${dependencyCellId}`;
      if (
        !dependencySheetId ||
        !dependencyCellId ||
        (
          isCellIncludedInTargetCellMap(targetCellMap, dependencySheetId, dependencyCellId) &&
          !stableDependencyKeys.has(dependencyKey)
        )
      ) {
        return entry;
      }
      const versionInfo = persistedStorage.getCellVersionInfo(
        dependencySheetId,
        dependencyCellId,
      );
      const normalized = {
        ...entry,
        sheetId: dependencySheetId,
        cellId: dependencyCellId,
        sourceVersion: Number(versionInfo.sourceVersion) || 0,
        computedVersion: Number(versionInfo.computedVersion) || 0,
      };
      if (includeDependencyVersion) {
        normalized.dependencyVersion = Number(versionInfo.dependencyVersion) || 0;
      }
      if (
        String(entry.sheetId || '').trim() !== normalized.sheetId ||
        String(entry.cellId || '').trim().toUpperCase() !== normalized.cellId ||
        Number(entry.sourceVersion) !== normalized.sourceVersion ||
        Number(entry.computedVersion) !== normalized.computedVersion ||
        (includeDependencyVersion &&
          Number(entry.dependencyVersion) !== normalized.dependencyVersion)
      ) {
        signatureChanged = true;
      }
      return normalized;
    };
    const normalizedSnapshot = {
      ...snapshot,
      cells: Array.isArray(snapshot.cells)
        ? snapshot.cells.map((entry) => normalizeEntry(entry, true))
        : snapshot.cells,
      attachments: Array.isArray(snapshot.attachments)
        ? snapshot.attachments.map((entry) => normalizeEntry(entry, false))
        : snapshot.attachments,
    };
    if (!signatureChanged) return;
    const nextSignature = JSON.stringify(normalizedSnapshot);
    const nextCell = {
      ...(cell && typeof cell === 'object' ? cell : {}),
      dependencySignature: nextSignature,
      runtime: {
        ...(cell && cell.runtime && typeof cell.runtime === 'object'
          ? cell.runtime
          : {}),
        dependencySignature: nextSignature,
      },
    };
    setWorkbookCellRecord(nextWorkbook, sheetId, normalizedCellId, nextCell);
    changedCount += 1;
  });
  if (changedCount) {
    debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
      event: 'normalizeDependencySignaturesForStableDependencies',
      changedCount,
    });
  }
  return nextWorkbook;
}

function restoreDocumentSourcesForTargetCells(
  workbookValue,
  documentWorkbookValue,
  activeSheetId,
  targetCellIds,
) {
  const normalizedSheetId = String(activeSheetId || '').trim();
  const targets = normalizeRepairTargetCellIds(targetCellIds);
  if (!normalizedSheetId || !targets.length) {
    return decodeWorkbookDocument(workbookValue || {});
  }
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const documentWorkbook = decodeWorkbookDocument(documentWorkbookValue || {});
  targets.forEach((cellId) => {
    const documentCell = getWorkbookCellRecord(
      documentWorkbook,
      normalizedSheetId,
      cellId,
    );
    const source = getCellSourceText(documentCell);
    if (!source) return;
    const runtimeCell = getWorkbookCellRecord(
      workbook,
      normalizedSheetId,
      cellId,
    );
    setWorkbookCellRecord(workbook, normalizedSheetId, cellId, {
      ...(runtimeCell && typeof runtimeCell === 'object' ? runtimeCell : {}),
      source,
      formula:
        documentCell && Object.prototype.hasOwnProperty.call(documentCell, 'formula')
          ? documentCell.formula
          : runtimeCell && runtimeCell.formula,
    });
  });
  return workbook;
}

export function buildWatcherSignalsFromDependencyChanges(changes) {
  const source = Array.isArray(changes) ? changes : [];
  const seen = {};
  const signals = [];
  const push = (signal) => {
    const item = signal && typeof signal === 'object' ? signal : null;
    if (!item || !item.kind) return;
    const key =
      item.kind === WORKBOOK_SIGNAL_KINDS.CHANNEL
        ? `${WORKBOOK_SIGNAL_KINDS.CHANNEL}:${String(item.label || '').trim()}`
        : item.kind === WORKBOOK_SIGNAL_KINDS.RESOURCE
          ? `${WORKBOOK_SIGNAL_KINDS.RESOURCE}:${String(item.ref || '').trim()}`
          : item.kind === WORKBOOK_OBJECT_KINDS.CELL
            ? `${WORKBOOK_OBJECT_KINDS.CELL}:${String(item.sheetId || '').trim()}:${String(item.cellId || '')
                .trim()
                .toUpperCase()}`
            : '';
    if (!key || seen[key]) return;
    seen[key] = true;
    signals.push(item);
  };

  for (let index = 0; index < source.length; index += 1) {
    const change = source[index] || {};
    if (change.kind === WORKBOOK_SIGNAL_KINDS.CHANNEL) {
      push({
        kind: WORKBOOK_SIGNAL_KINDS.CHANNEL,
        label: String(change.label || '').trim(),
      });
      continue;
    }
    if (change.kind === WORKBOOK_SIGNAL_KINDS.NAMED_REF) {
      push({
        kind: WORKBOOK_SIGNAL_KINDS.RESOURCE,
        ref: `named:${String(change.name || '').trim()}`,
      });
      continue;
    }
    if (change.kind === WORKBOOK_OBJECT_KINDS.CELL) {
      const sheetId = String(change.sheetId || '').trim();
      const cellId = String(change.cellId || '').trim().toUpperCase();
      if (!sheetId || !cellId) continue;
      push({
        kind: WORKBOOK_OBJECT_KINDS.CELL,
        sheetId,
        cellId,
      });
      push({
        kind: WORKBOOK_SIGNAL_KINDS.RESOURCE,
        ref: `attachment:${sheetId}:${cellId}`,
      });
    }
  }

  return signals;
}

async function dispatchVirtualFormulaWatchersForSheetChanges(sheetDocumentId, changes, triggerKind) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  if (!normalizedSheetDocumentId) return { matchedWatcherIds: [], triggered: [] };
  const signals = buildWatcherSignalsFromDependencyChanges(changes);
  if (!signals.length) return { matchedWatcherIds: [], triggered: [] };
  try {
    return (
      (await dispatchVirtualFormulaWatcherSignals({
        sheetDocumentId: normalizedSheetDocumentId,
        signals,
        triggerKind: String(triggerKind || 'sheet-change').trim().toLowerCase() || 'sheet-change',
      })) || { matchedWatcherIds: [], triggered: [] }
    );
  } catch (error) {
    console.warn('[virtual-formulas] watcher dispatch from sheet changes failed', {
      sheetDocumentId: normalizedSheetDocumentId,
      message: error && error.message ? error.message : String(error),
    });
    return { matchedWatcherIds: [], triggered: [] };
  }
}

async function refreshRuntimeVirtualFormulaInvocationContext(input) {
  const source = input && typeof input === 'object' ? input : {};
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  const activeSheetId = String(source.activeSheetId || '').trim();
  const rootCellId = String(source.rootCellId || '').trim().toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !rootCellId) return null;

  const sheetDocument = await normalizeSheetDocument(sheetDocumentId);
  if (!sheetDocument) return null;
  const workbook = await hydrateWorkbookRuntimePayloads(
    getMergedWorkbookFromSheetDocument(sheetDocument),
  );
  const channelPayloads = await getActiveChannelPayloadMapForWorkbookTargets(
    workbook,
    buildExplicitTargetCellMap(activeSheetId, [rootCellId]),
  );
  const rawStorage = new WorkbookStorageAdapter(workbook, {
    sheetDocumentId: normalizedSheetDocumentId,
  });
  const storageService = new StorageService(rawStorage);
  const aiService = new AIService(storageService, () => {}, {
    sheetDocumentId,
    getActiveSheetId: () => activeSheetId,
  });
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildWorkbookCellIds(workbook),
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');
  const dependencyCollector = createDependencyCollector();
  const runtimeMeta = {};

  try {
    await evaluateCellWithSearchEmbeddings(
      formulaEngine,
      storageService,
      activeSheetId,
      rootCellId,
      {},
      {
        forceRefreshAI: false,
        channelPayloads,
        dependencyCollector,
        runtimeMeta,
      },
    );
  } catch (_error) {
    return null;
  }

  if (
    !runtimeMeta.virtualFormulaInvocation ||
    !isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)
  ) {
    return null;
  }

  const dependencySnapshot = dependencyCollector.snapshot();
  return {
    ...runtimeMeta.virtualFormulaInvocation,
    pending: true,
    sheetDocumentId,
    activeSheetId,
    rootCellId,
    dependencySnapshot,
    snapshot: {
      workbookRevision:
        getRuntimeRevisionFromSheetDocument(sheetDocument) ||
        getDocumentRevisionFromSheetDocument(sheetDocument),
      cells: Array.isArray(dependencySnapshot.cells) ? dependencySnapshot.cells : [],
      channels: Array.isArray(dependencySnapshot.channelLabels)
        ? dependencySnapshot.channelLabels.map((label) => ({ label }))
        : [],
      resources: []
        .concat(
          Array.isArray(dependencySnapshot.attachments)
            ? dependencySnapshot.attachments.map((item) => ({
                kind: 'attachment',
                sheetId: item && item.sheetId ? item.sheetId : '',
                cellId: item && item.cellId ? item.cellId : '',
              }))
            : [],
        )
        .concat(
          Array.isArray(dependencySnapshot.namedRefs)
            ? dependencySnapshot.namedRefs.map((name) => ({
                kind: WORKBOOK_SIGNAL_KINDS.NAMED_REF,
                name,
              }))
            : [],
        ),
      configurableCells: [],
    },
  };
}

async function registerRuntimeScheduleFormulaInvocation(runtimeMeta, context = {}) {
  const meta = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : {};
  const scheduleInvocation =
    meta.scheduleFormulaInvocation && typeof meta.scheduleFormulaInvocation === 'object'
      ? meta.scheduleFormulaInvocation
      : null;
  if (!scheduleInvocation) return null;
  const sheetDocumentId = normalizeText(context.sheetDocumentId);
  const sheetId = normalizeText(context.sheetId);
  const cellId = normalizeText(context.cellId).toUpperCase();
  if (!sheetDocumentId || !sheetId || !cellId) return null;
  const module = await import('../schedules/index.js');
  if (!module || typeof module.registerRuntimeScheduleInvocation !== 'function') {
    return null;
  }
  const result = await module.registerRuntimeScheduleInvocation({
    sheetDocumentId,
    workbook: context.workbook || {},
    sheetId,
    cellId,
    cell:
      context.cell ||
      getWorkbookCellRecord(context.workbook || {}, sheetId, cellId) ||
      null,
    scheduleInvocation,
    queueMeta: context.queueMeta || {},
  });
  if (result && normalizeText(result.statusText)) {
    meta.displayValue = normalizeText(result.statusText);
  }
  return result;
}

function buildWorkbookFromPortableSnapshot(snapshotValue) {
  const snapshot = snapshotValue && typeof snapshotValue === 'object' ? snapshotValue : {};
  const tabs = Array.isArray(snapshot.tabs)
    ? snapshot.tabs.map((tab, index) => ({
        id: String(tab && tab.id ? tab.id : `sheet-${index + 1}`).trim(),
        name: String(tab && tab.name ? tab.name : `Sheet ${index + 1}`).trim(),
        type: String(tab && tab.type ? tab.type : 'sheet').trim(),
      }))
    : [];
  const workbook = {
    version: 1,
    activeTabId: tabs[0] && tabs[0].id ? tabs[0].id : 'sheet-1',
    aiMode: AI_MODE.auto,
    tabs: tabs.length ? tabs : [{ id: 'sheet-1', name: 'Sheet 1', type: 'sheet' }],
    sheets: {},
    namedCells:
      snapshot.namedRefs && typeof snapshot.namedRefs === 'object'
        ? { ...snapshot.namedRefs }
        : {},
    dependencyGraph: createEmptyRuntimeDependencyGraph('portable-formula-snapshot'),
    caches: {},
    globals: {},
  };
  const ensureSheet = (sheetId) => {
    const normalizedSheetId = String(sheetId || '').trim() || 'sheet-1';
    if (!workbook.sheets[normalizedSheetId]) {
      workbook.sheets[normalizedSheetId] = {
        cells: {},
        columnWidths: {},
        rowHeights: {},
        reportContent: '',
      };
    }
    if (!workbook.tabs.some((tab) => tab && tab.id === normalizedSheetId)) {
      workbook.tabs.push({
        id: normalizedSheetId,
        name: normalizedSheetId,
        type: 'sheet',
      });
    }
    return workbook.sheets[normalizedSheetId];
  };
  (Array.isArray(snapshot.cells) ? snapshot.cells : []).forEach((entry) => {
    const snapshotCell = entry && typeof entry === 'object' ? entry : {};
    const sheetId = String(snapshotCell.sheetId || '').trim();
    const cellId = String(snapshotCell.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) return;
    const versionInfo =
      snapshotCell.versionInfo && typeof snapshotCell.versionInfo === 'object'
        ? snapshotCell.versionInfo
        : {};
    ensureSheet(sheetId);
    setWorkbookCellRecord(workbook, sheetId, cellId, {
      source: String(snapshotCell.source || ''),
      value: '',
      displayValue: String(snapshotCell.displayPreview || ''),
      state: '',
      meta:
        snapshotCell.meta && typeof snapshotCell.meta === 'object'
          ? { ...snapshotCell.meta }
          : null,
      format: String(snapshotCell.format || 'text').trim() || 'text',
      sourceVersion: Number(versionInfo.sourceVersion) || 1,
      version: Number(versionInfo.sourceVersion) || 1,
      computedVersion: 0,
      dependencyVersion: Number(versionInfo.dependencyVersion) || 0,
      dependencySignature: String(versionInfo.dependencySignature || ''),
    });
  });
  return workbook;
}

async function evaluateRuntimeVirtualFormulaCell(input) {
  const source = input && typeof input === 'object' ? input : {};
  const sheetDocumentId = String(source.sheetDocumentId || '').trim();
  const activeSheetId = String(source.activeSheetId || '').trim();
  const rootCellId = String(source.rootCellId || '').trim().toUpperCase();
  const step = source.step && typeof source.step === 'object' ? source.step : {};
  const stepConfig = step.config && typeof step.config === 'object' ? step.config : {};
  const targetSheetId = String(stepConfig.sheetId || activeSheetId || '').trim();
  const targetCellId = String(stepConfig.cellId || rootCellId || '').trim().toUpperCase();
  if (!targetSheetId || !targetCellId) return null;

  const definition = source.definition && typeof source.definition === 'object'
    ? source.definition
    : {};
  const metadata = source.metadata && typeof source.metadata === 'object'
    ? source.metadata
    : {};
  const defaults = definition.defaults && typeof definition.defaults === 'object'
    ? definition.defaults
    : {};
  const runtimeInputCells = Array.isArray(defaults.runtimeInputCells)
    ? defaults.runtimeInputCells
    : [];
  const runtimeResourceCells = Array.isArray(defaults.runtimeResourceCells)
    ? defaults.runtimeResourceCells
    : [];
  const runtimeResourceCellKeys = new Set(
    runtimeResourceCells
      .map((entry) => {
        const sheetId = String(entry && entry.sheetId ? entry.sheetId : '').trim();
        const cellId = String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase();
        return sheetId && cellId ? `${sheetId}:${cellId}` : '';
      })
      .filter(Boolean),
  );
  const invocationArgs = Array.isArray(source.invocationArgs) ? source.invocationArgs : [];
  const inputOverrides = {};
  runtimeInputCells.forEach((entry, index) => {
    const sheetId = String(entry && entry.sheetId ? entry.sheetId : '').trim();
    const cellId = String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase();
    if (!sheetId || !cellId) return;
    if (runtimeResourceCellKeys.has(`${sheetId}:${cellId}`)) return;
    if (!inputOverrides[sheetId]) inputOverrides[sheetId] = {};
    inputOverrides[sheetId][cellId] = index < invocationArgs.length ? invocationArgs[index] : '';
  });
  const resolvedActionOverrides = await loadConfirmedActionOverridesForRun(source.runId);
  const virtualFormulaOverrides = mergeVirtualFormulaOverrides(
    inputOverrides,
    resolvedActionOverrides,
  );
  const externalResumeOutput =
    source.externalResumeOutput && typeof source.externalResumeOutput === 'object'
      ? source.externalResumeOutput
      : {};
  const externalAppliedAIResultsByCell =
    externalResumeOutput.appliedAIResultsByCell &&
    typeof externalResumeOutput.appliedAIResultsByCell === 'object'
      ? externalResumeOutput.appliedAIResultsByCell
      : {};
  const externalResultContent = String(externalResumeOutput.resultContent || '');
  const externalSourceSheetId = String(externalResumeOutput.sourceSheetId || '').trim();
  const externalSourceCellId = String(externalResumeOutput.sourceCellId || '').trim().toUpperCase();
  if (
    externalResultContent &&
    externalSourceSheetId &&
    externalSourceCellId &&
    !Object.prototype.hasOwnProperty.call(
      externalAppliedAIResultsByCell,
      `${externalSourceSheetId}:${externalSourceCellId}`,
    )
  ) {
    externalAppliedAIResultsByCell[`${externalSourceSheetId}:${externalSourceCellId}`] =
      externalResultContent;
  }

  const portableWorkbookSnapshot =
    defaults.portableWorkbookSnapshot && typeof defaults.portableWorkbookSnapshot === 'object'
      ? defaults.portableWorkbookSnapshot
      : null;
  const usesPortableWorkbookSnapshot = !!portableWorkbookSnapshot;
  if (!sheetDocumentId && !usesPortableWorkbookSnapshot) return null;
  const evaluationSheetDocumentId = usesPortableWorkbookSnapshot
    ? sheetDocumentId || `virtual-formula-run:${String(source.runId || '').trim()}`
    : String(metadata.sourceWorkbookId || sheetDocumentId || '').trim();
  const invocationSheetDocument = sheetDocumentId
    ? await normalizeSheetDocument(sheetDocumentId)
    : null;
  const sheetDocument = usesPortableWorkbookSnapshot
    ? null
    : await normalizeSheetDocument(evaluationSheetDocumentId);
  if (!usesPortableWorkbookSnapshot && !sheetDocument) return null;
  const invocationWorkbook = invocationSheetDocument
    ? await hydrateWorkbookRuntimePayloads(
        getMergedWorkbookFromSheetDocument(invocationSheetDocument),
      )
    : {};
  const workbook = usesPortableWorkbookSnapshot
    ? buildWorkbookFromPortableSnapshot(portableWorkbookSnapshot)
    : await hydrateWorkbookRuntimePayloads(
        getMergedWorkbookFromSheetDocument(sheetDocument),
      );
  await applyRuntimeFileDependencyBindings({
    templateWorkbook: workbook,
    invocationWorkbook,
    definition,
    installation:
      source.installation && typeof source.installation === 'object'
        ? source.installation
        : {},
    snapshotResources: asPlainObject(source.snapshot).resources,
  });
  const invalidationSignals = []
    .concat(
      runtimeInputCells.map((entry) => ({
        kind: WORKBOOK_OBJECT_KINDS.CELL,
        sheetId: String(entry && entry.sheetId ? entry.sheetId : '').trim(),
        cellId: String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase(),
      })),
    )
    .concat(
      runtimeResourceCells.map((entry) => ({
        kind: WORKBOOK_OBJECT_KINDS.CELL,
        sheetId: String(entry && entry.sheetId ? entry.sheetId : '').trim(),
        cellId: String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase(),
      })),
    )
    .filter((entry) => entry.sheetId && entry.cellId);
  const channelTargetCellMap =
    buildExplicitTargetCellMap(targetSheetId, [targetCellId]) ||
    buildTargetCellMap(workbook, invalidationSignals);
  const channelPayloads = await getActiveChannelPayloadMapForWorkbookTargets(
    workbook,
    channelTargetCellMap,
  );
  const recalculationWorkbook = rebuildWorkbookDependencyGraph(workbook, channelPayloads);
  const invalidatedWorkbook = decodeWorkbookDocument(
    invalidateWorkbookDependencies(recalculationWorkbook, invalidationSignals),
  );
  const preparedWorkbook = rebuildWorkbookDependencyGraph(invalidatedWorkbook, channelPayloads);
  const rawStorage = new WorkbookStorageAdapter(preparedWorkbook, {
    sheetDocumentId: String(sheetDocumentId || ''),
  });
  const storageService = new StorageService(rawStorage);
  const aiService = new AIService(storageService, () => {}, {
    sheetDocumentId: evaluationSheetDocumentId,
    getActiveSheetId: () => activeSheetId,
    acceptedOnlyTransport: true,
  });
  aiService.requestChatAccepted = (messages, queueMeta) =>
    enqueueAIChatRequestAccepted(messages, queueMeta || null);
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildWorkbookCellIds(workbook),
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');
  const runtimeQueueMeta = {
    runId: String(source.runId || '').trim(),
    definitionId: String(source.definitionId || definition.id || '').trim(),
    installationId: String(source.installationId || '').trim(),
    definitionName: String(definition.name || '').trim(),
    packageRevisionId: String(
      source.packageRevisionId || definition.packageRevisionId || '',
    ).trim(),
    formulaVersion: String(
      source.formulaVersion || definition.formulaVersion || definition.version || '',
    ).trim(),
    snapshotFormatVersion: Math.max(
      1,
      Number(source.snapshotFormatVersion || definition.snapshotFormatVersion) || 1,
    ),
    selfContained: usesPortableWorkbookSnapshot,
    portableWorkbookSnapshot: portableWorkbookSnapshot
      ? { ...portableWorkbookSnapshot }
      : null,
    inputOverrides: virtualFormulaOverrides,
    args: invocationArgs.slice(),
    definitionSheetId: String(
      defaults.runtimeDefinitionCell && defaults.runtimeDefinitionCell.sheetId
        ? defaults.runtimeDefinitionCell.sheetId
        : definition.sheetId || '',
    ).trim(),
    definitionCellId: String(
      defaults.runtimeDefinitionCell && defaults.runtimeDefinitionCell.cellId
        ? defaults.runtimeDefinitionCell.cellId
        : definition.cellId || '',
    )
      .trim()
      .toUpperCase(),
    sheetDocumentId,
    activeSheetId,
    rootCellId,
    statusText: runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE),
    appliedAIResultsByCell: { ...externalAppliedAIResultsByCell },
  };
  const shouldForceRefreshAI = source.resumeNoForceRefreshAI === true ? false : true;
  const activeRuntimeAIJobStatuses = [
    JOB_STATUS.QUEUED,
    JOB_STATUS.LEASED,
    JOB_STATUS.RUNNING,
    JOB_STATUS.RETRYING,
  ];
  const runtimeOutputsForResult = Array.isArray(defaults.runtimeOutputs)
    ? defaults.runtimeOutputs.map((entry) =>
        entry && typeof entry === 'object' ? { ...entry } : entry,
      )
    : [];
  const getRuntimeOutputForTarget = (sheetId, cellId) => {
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    const matched = runtimeOutputsForResult.find((entry) => {
      const output = entry && typeof entry === 'object' ? entry : {};
      return (
        String(output.kind || '').trim().toLowerCase() === WORKBOOK_OBJECT_KINDS.CELL &&
        String(output.sheetId || '').trim() === normalizedSheetId &&
        String(output.cellId || '').trim().toUpperCase() === normalizedCellId
      );
    });
    if (matched && typeof matched === 'object') return { ...matched };
    return defaults.runtimeOutput && typeof defaults.runtimeOutput === 'object'
      ? { ...defaults.runtimeOutput }
      : null;
  };

  let dependencyCollector = createDependencyCollector();
  let runtimeMeta = {};
  let computedValue = null;
  const scheduleInvocationResults = [];
  const evaluateTargetCell = async (
    forceRefreshAI,
    nextTargetSheetId = targetSheetId,
    nextTargetCellId = targetCellId,
  ) => {
    const nextDependencyCollector = createDependencyCollector();
    const nextRuntimeMeta = {};
    dependencyCollector = nextDependencyCollector;
    runtimeMeta = nextRuntimeMeta;
    const nextComputedValue = await evaluateCellWithSearchEmbeddings(
      formulaEngine,
      storageService,
      nextTargetSheetId,
      nextTargetCellId,
      {},
      {
        forceRefreshAI,
        channelPayloads,
        dependencyCollector: nextDependencyCollector,
        runtimeMeta: nextRuntimeMeta,
        virtualFormulaOverrides,
        virtualFormulaQueueMeta: runtimeQueueMeta,
        appliedAIResultsByCell: externalAppliedAIResultsByCell,
      },
    );
    const scheduleResult = await registerRuntimeScheduleFormulaInvocation(
      nextRuntimeMeta,
      {
        sheetDocumentId: evaluationSheetDocumentId,
        workbook,
        sheetId: nextTargetSheetId,
        cellId: nextTargetCellId,
        cell: getWorkbookCellRecord(workbook, nextTargetSheetId, nextTargetCellId),
        queueMeta: {
          ...runtimeQueueMeta,
          sheetDocumentId: evaluationSheetDocumentId,
          activeSheetId: nextTargetSheetId,
          sourceCellId: nextTargetCellId,
          queueIdentity: `${evaluationSheetDocumentId}:${nextTargetSheetId}:${nextTargetCellId}:runtime-schedule`,
        },
      },
    );
    if (scheduleResult) {
      scheduleInvocationResults.push(scheduleResult);
    }
    computedValue = nextComputedValue;
  };
  const evaluateAndSettleCell = async (nextTargetSheetId, nextTargetCellId) => {
    await evaluateTargetCell(shouldForceRefreshAI, nextTargetSheetId, nextTargetCellId);
    const firstPassAttachment = parseAttachmentSourceValue(computedValue);
    if (firstPassAttachment && isPendingAttachmentLifecycle(firstPassAttachment)) {
      return;
    }
    const MAX_AI_SETTLE_ROUNDS = 10;
    let aiSettleRound = 0;
    while (
      aiSettleRound < MAX_AI_SETTLE_ROUNDS &&
      typeof aiService.hasPendingRequests === 'function' &&
      aiService.hasPendingRequests()
    ) {
      aiSettleRound += 1;
      await aiService.waitForPendingRequests();
      await evaluateTargetCell(false, nextTargetSheetId, nextTargetCellId);
    }
  };
  try {
    const runtimeOutput =
      defaults.runtimeOutput && typeof defaults.runtimeOutput === 'object'
        ? defaults.runtimeOutput
        : {};
    const runtimeDefinitionCell =
      defaults.runtimeDefinitionCell && typeof defaults.runtimeDefinitionCell === 'object'
        ? defaults.runtimeDefinitionCell
        : {};
    const shouldEvaluateRegionOutputs = !!(
      String(stepConfig.role || '').trim() === 'output-source' &&
      String(runtimeOutput.kind || '').trim().toLowerCase() === WORKBOOK_OBJECT_KINDS.REGION &&
      String(runtimeOutput.sheetId || targetSheetId || '').trim() &&
      String(runtimeOutput.startCellId || '').trim() &&
      String(runtimeOutput.endCellId || '').trim() &&
      String(runtimeDefinitionCell.cellId || '').trim().toUpperCase() === targetCellId
    );
    if (shouldEvaluateRegionOutputs) {
      const outputSheetId = String(runtimeOutput.sheetId || targetSheetId || '').trim();
      const regionRows = enumerateA1RegionCellIds(
        runtimeOutput.startCellId,
        runtimeOutput.endCellId,
      );
      const spillMatrix = [];
      for (let rowIndex = 0; rowIndex < regionRows.length; rowIndex += 1) {
        const row = regionRows[rowIndex];
        const matrixRow = [];
        for (let colIndex = 0; colIndex < row.length; colIndex += 1) {
          const outputCellId = row[colIndex];
          await evaluateAndSettleCell(outputSheetId, outputCellId);
          const evaluatedWorkbook = rawStorage.snapshot();
          const evaluatedCellRecord =
            getWorkbookCellRecord(evaluatedWorkbook, outputSheetId, outputCellId) || {};
          const computedCandidate = Object.prototype.hasOwnProperty.call(
            evaluatedCellRecord,
            'computedValue',
          )
            ? evaluatedCellRecord.computedValue
            : storageService.getCellComputedValue(outputSheetId, outputCellId);
          const valueCandidate = Object.prototype.hasOwnProperty.call(
            evaluatedCellRecord,
            'value',
          )
            ? evaluatedCellRecord.value
            : storageService.getCellValue(outputSheetId, outputCellId);
          const displayCandidate = Object.prototype.hasOwnProperty.call(
            evaluatedCellRecord,
            'displayValue',
          )
            ? evaluatedCellRecord.displayValue
            : storageService.getCellDisplayValue(outputSheetId, outputCellId);
          const runtimeDisplayCandidate = normalizeText(runtimeMeta.displayValue);
          if (parseAttachmentSourceValue(computedCandidate)) {
            matrixRow.push(computedCandidate);
          } else if (parseAttachmentSourceValue(valueCandidate)) {
            matrixRow.push(valueCandidate);
          } else if (runtimeDisplayCandidate) {
            matrixRow.push(runtimeDisplayCandidate);
          } else if (normalizeText(computedCandidate)) {
            matrixRow.push(computedCandidate);
          } else if (normalizeText(valueCandidate)) {
            matrixRow.push(valueCandidate);
          } else {
            matrixRow.push(displayCandidate);
          }
        }
        spillMatrix.push(matrixRow);
      }
      return {
        pending: false,
        statusText: '',
        computedValue: null,
        displayValue: '',
        spillMatrix,
        runtimeOutputs: runtimeOutputsForResult.map((entry) =>
          entry && typeof entry === 'object' ? { ...entry } : entry,
        ),
        runtimeOutput: getRuntimeOutputForTarget(outputSheetId, evalTargetCellId),
        dependencySnapshot: dependencyCollector.snapshot(),
        scheduleInvocations: scheduleInvocationResults,
        pendingInvocation: null,
      };
    }
    await evaluateAndSettleCell(targetSheetId, targetCellId);
  } catch (error) {
    return {
      pending: false,
      statusText: String(
        (error && (error.reason || error.message)) || error || 'Cell evaluation failed',
      ).trim(),
      computedValue: null,
      displayValue: null,
      dependencySnapshot: dependencyCollector.snapshot(),
      scheduleInvocations: scheduleInvocationResults,
      pendingInvocation: null,
    };
  }
  const evaluatedWorkbook = rawStorage.snapshot();
  const evaluatedCellRecord =
    getWorkbookCellRecord(evaluatedWorkbook, targetSheetId, targetCellId) || {};
  const resolvedComputedValue = Object.prototype.hasOwnProperty.call(
    evaluatedCellRecord,
    'computedValue',
  )
    ? evaluatedCellRecord.computedValue
    : computedValue;
  const resolvedDisplayValue = Object.prototype.hasOwnProperty.call(
    evaluatedCellRecord,
    'displayValue',
  )
    ? evaluatedCellRecord.displayValue
    : storageService.getCellDisplayValue(targetSheetId, targetCellId);

  let effectiveComputedValue = resolvedComputedValue;
  let effectiveDisplayValue = resolvedDisplayValue;
  const actionResult = await resolvePendingRuntimeActionInvocation(runtimeMeta, {
    runId: String(source.runId || '').trim(),
    stepId: String(step.stepId || '').trim(),
    sheetDocumentId,
    sheetId: targetSheetId,
    cellId: targetCellId,
    ensureRequest: buildActionEnsureRequest,
  });
  if (actionResult && Object.prototype.hasOwnProperty.call(actionResult, 'computedValue')) {
    effectiveComputedValue = actionResult.computedValue;
  }
  if (normalizeText(runtimeMeta.displayValue)) {
    effectiveDisplayValue = normalizeText(runtimeMeta.displayValue);
  }

  let dependencySnapshot = dependencyCollector.snapshot();
  const enqueueRuntimeAIFromSnapshot = async (
    snapshotValue,
    depth = 0,
    seenKeys = new Set(),
  ) => {
    if (depth > 8) return null;
    const snapshot = parseDependencySnapshotValue(snapshotValue) || {};
    const dependencyCells = Array.isArray(snapshot.cells) ? snapshot.cells : [];
    for (let index = 0; index < dependencyCells.length; index += 1) {
      const dependency = dependencyCells[index] && typeof dependencyCells[index] === 'object'
        ? dependencyCells[index]
        : {};
      const dependencySheetId = String(dependency.sheetId || '').trim();
      const dependencyCellId = String(dependency.cellId || '').trim().toUpperCase();
      const dependencyKey = buildPortableSnapshotCellKey(dependencySheetId, dependencyCellId);
      if (!dependencyKey || seenKeys.has(dependencyKey)) continue;
      if (
        !isAIPromptSourceValue(
          storageService.getCellValue(dependencySheetId, dependencyCellId),
          storageService.getCellMeta(dependencySheetId, dependencyCellId),
        )
      ) {
        continue;
      }
      seenKeys.add(dependencyKey);

      const dependencyCollector = createDependencyCollector();
      const dependencyRuntimeMeta = {};
      const dependencySource = String(
        storageService.getCellValue(dependencySheetId, dependencyCellId) || '',
      );
      const dependencyPromptOptions = {
        channelPayloads,
        aiPromptSourceCellId: dependencyCellId,
        aiOutputFormatMode: CONTENT_KINDS.VALUE,
        virtualFormulaOverrides,
      };
      const dependencyPromptDependencies =
        formulaEngine.collectAIPromptDependencies(
          dependencySheetId,
          dependencySource,
          dependencyPromptOptions,
        );
      if (
        Object.prototype.hasOwnProperty.call(
          externalAppliedAIResultsByCell,
          dependencyKey,
        ) &&
        normalizeText(externalAppliedAIResultsByCell[dependencyKey]) &&
        !isRuntimePendingPlaceholderValue(externalAppliedAIResultsByCell[dependencyKey])
      ) {
        continue;
      }
      const directQueueMeta = {
        ...runtimeQueueMeta,
        sheetDocumentId: evaluationSheetDocumentId,
        activeSheetId: dependencySheetId,
        sourceCellId: dependencyCellId,
        formulaKind: FORMULA_RESULT_KINDS.ASK,
        triggeredBy: 'auto',
        promptTemplate: dependencySource,
        dependencies: dependencyPromptDependencies,
        queueIdentity: [
          evaluationSheetDocumentId,
          dependencySheetId,
          dependencyCellId,
          FORMULA_RESULT_KINDS.ASK,
          'vf',
          String(runtimeQueueMeta.runId || '').trim(),
        ].filter(Boolean).join(':'),
        virtualFormula: {
          ...runtimeQueueMeta,
          appliedAIResultsByCell: { ...externalAppliedAIResultsByCell },
        },
      };
      const hasQueuedRuntimeAIJob = async () => {
        const runId = String(runtimeQueueMeta.runId || '').trim();
        if (!runId) return false;
        const queueIdentity = String(directQueueMeta.queueIdentity || '').trim();
        const exactJob = await Jobs.findOneAsync(
          {
            type: 'ai.request_chat',
            status: { $in: activeRuntimeAIJobStatuses },
            'payload.queueMeta.virtualFormula.runId': runId,
            'payload.queueMeta.activeSheetId': dependencySheetId,
            'payload.queueMeta.sourceCellId': dependencyCellId,
          },
          { fields: { _id: 1 } },
        );
        if (exactJob && exactJob._id) return true;
        if (queueIdentity) {
          const identityJob = await Jobs.findOneAsync(
            {
              type: 'ai.request_chat',
              status: { $in: activeRuntimeAIJobStatuses },
              'payload.queueMeta.queueIdentity': queueIdentity,
            },
            { fields: { _id: 1 } },
          );
          if (identityJob && identityJob._id) return true;
        }
        const candidateJobs = await Jobs.find(
          {
            type: 'ai.request_chat',
            status: { $in: activeRuntimeAIJobStatuses },
            'payload.queueMeta.sheetDocumentId': evaluationSheetDocumentId,
          },
          {
            fields: {
              _id: 1,
              'payload.queueMeta.queueIdentity': 1,
            },
          },
        ).fetchAsync();
        return candidateJobs.some((candidate) => {
          const candidateQueueIdentity = String(
            candidate && candidate.payload && candidate.payload.queueMeta
              ? candidate.payload.queueMeta.queueIdentity || ''
              : '',
          );
          return candidateQueueIdentity === queueIdentity;
        });
      };
      try {
        await evaluateCellWithSearchEmbeddings(
          formulaEngine,
          storageService,
          dependencySheetId,
          dependencyCellId,
          {},
          {
            forceRefreshAI: shouldForceRefreshAI,
            channelPayloads,
            dependencyCollector,
            runtimeMeta: dependencyRuntimeMeta,
            virtualFormulaOverrides,
            virtualFormulaQueueMeta: runtimeQueueMeta,
            appliedAIResultsByCell: externalAppliedAIResultsByCell,
          },
        );
        if (
          typeof aiService.hasPendingRequests === 'function' &&
          aiService.hasPendingRequests()
        ) {
          await aiService.waitForPendingRequests();
        }
        if (await hasQueuedRuntimeAIJob()) {
          return { sheetId: dependencySheetId, cellId: dependencyCellId };
        }
        const dependenciesResolved = formulaEngine.arePromptDependenciesResolved(
          dependencySheetId,
          dependencySource,
          dependencyPromptOptions,
        );
        if (dependenciesResolved) {
          const preparedPrompt = formulaEngine.prepareAIPrompt(
            dependencySheetId,
            dependencySource,
            {},
            dependencyPromptOptions,
          );
          const preparedUserPrompt = normalizeText(preparedPrompt.userPrompt);
          if (preparedUserPrompt) {
            const userContent =
              typeof aiService.buildUserMessageContent === 'function'
                ? aiService.buildUserMessageContent(
                    preparedUserPrompt,
                    preparedPrompt.userContent,
                  )
                : preparedUserPrompt;
            const messages = [];
            if (normalizeText(preparedPrompt.systemPrompt)) {
              messages.push({
                role: 'system',
                content: normalizeText(preparedPrompt.systemPrompt),
              });
            }
            messages.push({ role: 'user', content: userContent });
            await enqueueAIChatRequestAccepted(messages, {
              ...directQueueMeta,
              attachmentLinks: preparedPrompt.attachmentLinks,
            });
            if (await hasQueuedRuntimeAIJob()) {
              return { sheetId: dependencySheetId, cellId: dependencyCellId };
            }
          }
        }
        const nested = await enqueueRuntimeAIFromSnapshot(
          dependencyCollector.snapshot(),
          depth + 1,
          seenKeys,
        );
        if (nested) return nested;
        const mentionRefs = collectPortableSnapshotMentionRefs(
          workbook,
          dependencySource,
          dependencySheetId,
        );
        if (mentionRefs.length) {
          const mentionNested = await enqueueRuntimeAIFromSnapshot(
            { cells: mentionRefs },
            depth + 1,
            seenKeys,
          );
          if (mentionNested) return mentionNested;
        }
      } catch (_error) {}
    }
    return null;
  };
  const enqueueRuntimeAIForPromptCell = async (promptSheetId, promptCellId) => {
    const normalizedPromptSheetId = String(promptSheetId || '').trim();
    const normalizedPromptCellId = String(promptCellId || '').trim().toUpperCase();
    const promptKey = buildPortableSnapshotCellKey(
      normalizedPromptSheetId,
      normalizedPromptCellId,
    );
    if (!normalizedPromptSheetId || !normalizedPromptCellId) return null;
    if (
      Object.prototype.hasOwnProperty.call(externalAppliedAIResultsByCell, promptKey) &&
      normalizeText(externalAppliedAIResultsByCell[promptKey]) &&
      !isRuntimePendingPlaceholderValue(externalAppliedAIResultsByCell[promptKey])
    ) {
      return null;
    }
    const promptSource = String(
      storageService.getCellValue(normalizedPromptSheetId, normalizedPromptCellId) || '',
    );
    if (
      !isAIPromptSourceValue(
        promptSource,
        storageService.getCellMeta(normalizedPromptSheetId, normalizedPromptCellId),
      ) &&
      !/@[A-Za-z]+[0-9]+/.test(promptSource)
    ) {
      return null;
    }
    const promptOptions = {
      channelPayloads,
      aiPromptSourceCellId: normalizedPromptCellId,
      aiOutputFormatMode: CONTENT_KINDS.VALUE,
      virtualFormulaOverrides,
    };
    const promptDependencies = formulaEngine.collectAIPromptDependencies(
      normalizedPromptSheetId,
      promptSource,
      promptOptions,
    );
    const queueIdentity = [
      evaluationSheetDocumentId,
      normalizedPromptSheetId,
      normalizedPromptCellId,
      FORMULA_RESULT_KINDS.ASK,
      'vf',
      String(runtimeQueueMeta.runId || '').trim(),
    ].filter(Boolean).join(':');
    const hasQueuedPromptJob = async () => {
      const runId = String(runtimeQueueMeta.runId || '').trim();
      if (!runId) return false;
      const exactJob = await Jobs.findOneAsync(
        {
          type: 'ai.request_chat',
          status: { $in: activeRuntimeAIJobStatuses },
          'payload.queueMeta.virtualFormula.runId': runId,
          'payload.queueMeta.activeSheetId': normalizedPromptSheetId,
          'payload.queueMeta.sourceCellId': normalizedPromptCellId,
        },
        { fields: { _id: 1 } },
      );
      if (exactJob && exactJob._id) return true;
      const identityJob = await Jobs.findOneAsync(
        {
          type: 'ai.request_chat',
          status: { $in: activeRuntimeAIJobStatuses },
          'payload.queueMeta.queueIdentity': queueIdentity,
        },
        { fields: { _id: 1 } },
      );
      return !!(identityJob && identityJob._id);
    };
    if (await hasQueuedPromptJob()) {
      return { sheetId: normalizedPromptSheetId, cellId: normalizedPromptCellId };
    }
    const upstream = await enqueueRuntimeAIFromSnapshot(promptDependencies);
    if (upstream) return upstream;
    if (
      !formulaEngine.arePromptDependenciesResolved(
        normalizedPromptSheetId,
        promptSource,
        promptOptions,
      )
    ) {
      const mentionRefs = collectPortableSnapshotMentionRefs(
        workbook,
        promptSource,
        normalizedPromptSheetId,
      );
      return enqueueRuntimeAIFromSnapshot({ cells: mentionRefs });
    }
    const preparedPrompt = formulaEngine.prepareAIPrompt(
      normalizedPromptSheetId,
      promptSource,
      {},
      promptOptions,
    );
    const preparedUserPrompt = normalizeText(preparedPrompt.userPrompt);
    if (!preparedUserPrompt) return null;
    const userContent =
      typeof aiService.buildUserMessageContent === 'function'
        ? aiService.buildUserMessageContent(
            preparedUserPrompt,
            preparedPrompt.userContent,
          )
        : preparedUserPrompt;
    const messages = [];
    if (normalizeText(preparedPrompt.systemPrompt)) {
      messages.push({
        role: 'system',
        content: normalizeText(preparedPrompt.systemPrompt),
      });
    }
    messages.push({ role: 'user', content: userContent });
    await enqueueAIChatRequestAccepted(messages, {
      ...runtimeQueueMeta,
      sheetDocumentId: evaluationSheetDocumentId,
      activeSheetId: normalizedPromptSheetId,
      sourceCellId: normalizedPromptCellId,
      formulaKind: FORMULA_RESULT_KINDS.ASK,
      triggeredBy: 'auto',
      promptTemplate: promptSource,
      dependencies: promptDependencies,
      queueIdentity,
      attachmentLinks: preparedPrompt.attachmentLinks,
      virtualFormula: {
        ...runtimeQueueMeta,
        appliedAIResultsByCell: { ...externalAppliedAIResultsByCell },
      },
    });
    return { sheetId: normalizedPromptSheetId, cellId: normalizedPromptCellId };
  };
  const targetAppliedKey = buildPortableSnapshotCellKey(targetSheetId, targetCellId);
  if (
    usesPortableWorkbookSnapshot &&
    String(stepConfig.role || '').trim() === 'output-source' &&
    !Object.prototype.hasOwnProperty.call(externalAppliedAIResultsByCell, targetAppliedKey) &&
    (
      isAIPromptSourceValue(
        storageService.getCellValue(targetSheetId, targetCellId),
        storageService.getCellMeta(targetSheetId, targetCellId),
      ) ||
      /@[A-Za-z]+[0-9]+/.test(String(storageService.getCellValue(targetSheetId, targetCellId) || ''))
    )
  ) {
    const pendingTargetAI = await enqueueRuntimeAIForPromptCell(targetSheetId, targetCellId);
    if (pendingTargetAI && pendingTargetAI.sheetId && pendingTargetAI.cellId) {
      const pendingStatusText =
        normalizeText(effectiveDisplayValue) ||
        normalizeText(resolvedDisplayValue) ||
        runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE);
      return {
        pending: true,
        statusText: pendingStatusText,
        computedValue: effectiveComputedValue,
        displayValue: pendingStatusText,
        spillMatrix: Array.isArray(runtimeMeta.spillMatrix) ? runtimeMeta.spillMatrix : [],
        runtimeOutputs: runtimeOutputsForResult.map((entry) =>
          entry && typeof entry === 'object' ? { ...entry } : entry,
        ),
        runtimeOutput: getRuntimeOutputForTarget(targetSheetId, targetCellId),
        dependencySnapshot,
        scheduleInvocations: scheduleInvocationResults,
        pendingInvocation: {
          ...runtimeQueueMeta,
          pending: true,
          waitingOn: ['ai.request_chat'],
          statusText: pendingStatusText,
          upstreamSheetId: String(pendingTargetAI.sheetId || '').trim(),
          upstreamCellId: String(pendingTargetAI.cellId || '').trim().toUpperCase(),
          dependencySnapshot,
        },
      };
    }
  }
  if (
    isRuntimePendingPlaceholderValue(effectiveComputedValue) &&
    !(
      (Array.isArray(dependencySnapshot.cells) && dependencySnapshot.cells.length) ||
      (Array.isArray(dependencySnapshot.attachments) && dependencySnapshot.attachments.length)
    )
  ) {
    const storedTargetCell =
      getWorkbookCellRecord(workbook, targetSheetId, targetCellId) || {};
    const storedRuntime =
      storedTargetCell.runtime && typeof storedTargetCell.runtime === 'object'
        ? storedTargetCell.runtime
        : {};
    const storedDependencySnapshot = parseDependencySnapshotValue(
      storedRuntime.dependencySignature || storedTargetCell.dependencySignature,
    );
    dependencySnapshot = {
      ...dependencySnapshot,
      ...(storedDependencySnapshot || {
        cells: [{ sheetId: targetSheetId, cellId: targetCellId }],
      }),
    };
  }
  if (isRuntimePendingPlaceholderValue(effectiveComputedValue)) {
    const attachmentDependencies = Array.isArray(dependencySnapshot.attachments)
      ? dependencySnapshot.attachments
      : [];
    const cellDependencies = Array.isArray(dependencySnapshot.cells)
      ? dependencySnapshot.cells
      : [];
    const attachmentAIDependency = attachmentDependencies.length
      ? await enqueueRuntimeAIFromSnapshot({ cells: attachmentDependencies })
      : null;
    const aiDependency =
      attachmentAIDependency ||
      await enqueueRuntimeAIFromSnapshot(dependencySnapshot);
    const pendingDependency =
      attachmentDependencies[0] && typeof attachmentDependencies[0] === 'object'
        ? attachmentDependencies[0]
        : aiDependency ||
          (cellDependencies[0] && typeof cellDependencies[0] === 'object'
          ? cellDependencies[0]
          : null);
    if (pendingDependency && pendingDependency.sheetId && pendingDependency.cellId) {
      const pendingStatusText =
        normalizeText(effectiveDisplayValue) ||
        normalizeText(resolvedDisplayValue) ||
        runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_DEPENDENCY_RECOMPUTE);
      return {
        pending: true,
        statusText: pendingStatusText,
        computedValue: effectiveComputedValue,
        displayValue: pendingStatusText,
        spillMatrix: Array.isArray(runtimeMeta.spillMatrix) ? runtimeMeta.spillMatrix : [],
        runtimeOutputs: runtimeOutputsForResult.map((entry) =>
          entry && typeof entry === 'object' ? { ...entry } : entry,
        ),
        runtimeOutput: getRuntimeOutputForTarget(targetSheetId, targetCellId),
        dependencySnapshot,
        scheduleInvocations: scheduleInvocationResults,
        pendingInvocation: {
          ...runtimeQueueMeta,
          pending: true,
          kind: 'attachment',
          waitingOn: ['ai.request_chat'],
          statusText: pendingStatusText,
          upstreamSheetId: String(pendingDependency.sheetId || '').trim(),
          upstreamCellId: String(pendingDependency.cellId || '').trim().toUpperCase(),
          dependencySnapshot,
        },
      };
    }
  }
  const outputAttachment =
    parseAttachmentSourceValue(effectiveComputedValue) ||
    parseAttachmentSourceValue(resolvedComputedValue) ||
    parseAttachmentSourceValue(effectiveDisplayValue) ||
    parseAttachmentSourceValue(resolvedDisplayValue);
  if (
    outputAttachment &&
    isPendingAttachmentLifecycle(outputAttachment)
  ) {
    const outputWaitingOn = outputAttachment.generated === true
      ? ['ai.request_chat']
      : ['attachment.processing'];
    const pendingStatusText =
      getArtifactStatusText(outputAttachment.artifactStatus, outputAttachment.generatedAs) ||
      normalizeText(outputAttachment.statusText) ||
      normalizeText(effectiveDisplayValue) ||
      runtimeStatusText(RUNTIME_STATUS_CODES.ADD_FILE);
    return {
      pending: true,
      statusText: pendingStatusText,
      computedValue: effectiveComputedValue,
      displayValue: pendingStatusText,
      spillMatrix: Array.isArray(runtimeMeta.spillMatrix) ? runtimeMeta.spillMatrix : [],
      runtimeOutputs: runtimeOutputsForResult.map((entry) =>
        entry && typeof entry === 'object' ? { ...entry } : entry,
      ),
      runtimeOutput: getRuntimeOutputForTarget(targetSheetId, targetCellId),
      dependencySnapshot,
      scheduleInvocations: scheduleInvocationResults,
      pendingInvocation: {
        ...runtimeQueueMeta,
        pending: true,
        kind: 'attachment',
        waitingOn: outputWaitingOn,
        statusText: pendingStatusText,
        upstreamSheetId: targetSheetId,
        upstreamCellId: targetCellId,
        attachment: {
          name: String(outputAttachment.name || '').trim(),
          type: String(outputAttachment.type || '').trim(),
          pending: true,
          converting: isConvertingAttachmentLifecycle(outputAttachment),
          binaryArtifactId: String(outputAttachment.binaryArtifactId || '').trim(),
          contentArtifactId: String(outputAttachment.contentArtifactId || '').trim(),
        },
        dependencySnapshot,
      },
    };
  }
  const directAttachmentEntries = (
    Array.isArray(dependencySnapshot.attachments) ? dependencySnapshot.attachments : []
  )
    .map((entry) => {
      const item = entry && typeof entry === 'object' ? entry : {};
      const dependencySheetId = String(item.sheetId || '').trim();
      const dependencyCellId = String(item.cellId || '').trim().toUpperCase();
      if (!dependencySheetId || !dependencyCellId) return null;
      const workbookCell = getWorkbookCellRecord(workbook, dependencySheetId, dependencyCellId);
      const attachment =
        parseAttachmentSourceValue(
          storageService.getCellComputedValue(dependencySheetId, dependencyCellId),
        ) ||
        parseAttachmentSourceValue(storageService.getCellValue(dependencySheetId, dependencyCellId)) ||
        parseAttachmentSourceValue(workbookCell && workbookCell.value) ||
        parseAttachmentSourceValue(workbookCell && workbookCell.source);
      if (!attachment) return null;
      return {
        sheetId: dependencySheetId,
        cellId: dependencyCellId,
        attachment,
      };
    })
    .filter(Boolean);
  const attachmentDependencyEntries = directAttachmentEntries.length
    ? directAttachmentEntries
    : await collectAttachmentDependencyEntries(
        formulaEngine,
        storageService,
        dependencySnapshot,
      );
  const pendingAttachmentEntry = attachmentDependencyEntries.find((entry) => {
    const attachment = entry && typeof entry === 'object' ? entry.attachment : null;
    return !!(
      attachment &&
      isPendingAttachmentLifecycle(attachment) &&
      (
        attachment.name ||
        attachment.content ||
        attachment.contentArtifactId ||
        attachment.binaryArtifactId
      )
    );
  });
  if (pendingAttachmentEntry) {
    const pendingAttachment =
      pendingAttachmentEntry && pendingAttachmentEntry.attachment
        ? pendingAttachmentEntry.attachment
        : {};
    const pendingStatusText =
      getArtifactStatusText(pendingAttachment.artifactStatus, pendingAttachment.generatedAs) ||
      normalizeText(pendingAttachment.statusText) ||
      normalizeText(effectiveDisplayValue) ||
      runtimeStatusText(RUNTIME_STATUS_CODES.ADD_FILE);
    const pendingWaitingOn = pendingAttachment.generated === true
      ? ['ai.request_chat']
      : ['attachment.processing'];
    return {
      pending: true,
      statusText: pendingStatusText,
      computedValue: effectiveComputedValue,
      displayValue: pendingStatusText,
      spillMatrix: Array.isArray(runtimeMeta.spillMatrix) ? runtimeMeta.spillMatrix : [],
      runtimeOutputs: runtimeOutputsForResult.map((entry) =>
        entry && typeof entry === 'object' ? { ...entry } : entry,
      ),
      runtimeOutput: getRuntimeOutputForTarget(targetSheetId, targetCellId),
      dependencySnapshot,
      pendingInvocation: {
        pending: true,
        kind: 'attachment',
        waitingOn: pendingWaitingOn,
        statusText: pendingStatusText,
        upstreamSheetId: String(pendingAttachmentEntry.sheetId || '').trim(),
        upstreamCellId: String(pendingAttachmentEntry.cellId || '').trim().toUpperCase(),
        attachment: {
          name: String(pendingAttachment.name || '').trim(),
          type: String(pendingAttachment.type || '').trim(),
          pending: true,
          converting: isConvertingAttachmentLifecycle(pendingAttachment),
          binaryArtifactId: String(pendingAttachment.binaryArtifactId || '').trim(),
          contentArtifactId: String(pendingAttachment.contentArtifactId || '').trim(),
        },
      },
    };
  }
  const dependencyCells = Array.isArray(dependencySnapshot.cells)
    ? dependencySnapshot.cells
    : [];
  if (isRuntimePendingPlaceholderValue(effectiveComputedValue) && dependencyCells.length) {
    for (let index = 0; index < dependencyCells.length; index += 1) {
      const dependency = dependencyCells[index] && typeof dependencyCells[index] === 'object'
        ? dependencyCells[index]
        : {};
      const dependencySheetId = String(dependency.sheetId || '').trim();
      const dependencyCellId = String(dependency.cellId || '').trim().toUpperCase();
      if (!dependencySheetId || !dependencyCellId) continue;
      if (dependencySheetId === targetSheetId && dependencyCellId === targetCellId) continue;
      if (
        !isAIPromptSourceValue(
          storageService.getCellValue(dependencySheetId, dependencyCellId),
          storageService.getCellMeta(dependencySheetId, dependencyCellId),
        )
      ) {
        continue;
      }

      const dependencyCollector = createDependencyCollector();
      const dependencyRuntimeMeta = {};
      try {
        await evaluateCellWithSearchEmbeddings(
          formulaEngine,
          storageService,
          dependencySheetId,
          dependencyCellId,
          {},
          {
            forceRefreshAI: shouldForceRefreshAI,
            channelPayloads,
            dependencyCollector,
            runtimeMeta: dependencyRuntimeMeta,
            virtualFormulaOverrides,
            virtualFormulaQueueMeta: runtimeQueueMeta,
            appliedAIResultsByCell: externalAppliedAIResultsByCell,
          },
        );
        if (
          typeof aiService.hasPendingRequests === 'function' &&
          aiService.hasPendingRequests()
        ) {
          await aiService.waitForPendingRequests();
        }
      } catch (_error) {
        continue;
      }

      const dependencyStatusText =
        normalizeText(dependencyRuntimeMeta.displayValue) ||
        normalizeText(effectiveDisplayValue) ||
        runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_AI_RESPONSE);
      return {
        pending: true,
        statusText: dependencyStatusText,
        computedValue: effectiveComputedValue,
        displayValue: dependencyStatusText,
        spillMatrix: Array.isArray(runtimeMeta.spillMatrix) ? runtimeMeta.spillMatrix : [],
        runtimeOutputs: runtimeOutputsForResult.map((entry) =>
          entry && typeof entry === 'object' ? { ...entry } : entry,
        ),
        runtimeOutput: getRuntimeOutputForTarget(targetSheetId, targetCellId),
        dependencySnapshot,
        scheduleInvocations: scheduleInvocationResults,
        pendingInvocation: {
          ...runtimeQueueMeta,
          pending: true,
          waitingOn: ['ai.request_chat'],
          upstreamSheetId: dependencySheetId,
          upstreamCellId: dependencyCellId,
          dependencySnapshot,
          statusText: dependencyStatusText,
        },
      };
    }
  }
  if (
    isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation) &&
    dependencyCells.length
  ) {
    for (let index = 0; index < dependencyCells.length; index += 1) {
      const dependency = dependencyCells[index] && typeof dependencyCells[index] === 'object'
        ? dependencyCells[index]
        : {};
      const dependencySheetId = String(dependency.sheetId || '').trim();
      const dependencyCellId = String(dependency.cellId || '').trim().toUpperCase();
      if (!dependencySheetId || !dependencyCellId) continue;
      if (dependencySheetId === targetSheetId && dependencyCellId === targetCellId) continue;

      const dependencyCollector = createDependencyCollector();
      const dependencyRuntimeMeta = {};
      try {
        await evaluateCellWithSearchEmbeddings(
          formulaEngine,
          storageService,
          dependencySheetId,
          dependencyCellId,
          {},
          {
            forceRefreshAI: shouldForceRefreshAI,
            channelPayloads,
            dependencyCollector,
            runtimeMeta: dependencyRuntimeMeta,
            virtualFormulaOverrides,
            virtualFormulaQueueMeta: runtimeQueueMeta,
          },
        );
      } catch (_error) {
        continue;
      }

      const dependencyActionResult = await resolvePendingRuntimeActionInvocation(
        dependencyRuntimeMeta,
        {
          runId: String(source.runId || '').trim(),
          stepId: String(step.stepId || '').trim(),
          sheetDocumentId,
          sheetId: dependencySheetId,
          cellId: dependencyCellId,
          ensureRequest: buildActionEnsureRequest,
        },
      );
      if (
        isRuntimeInvocationPending(dependencyRuntimeMeta.actionFormulaInvocation)
      ) {
        return {
          pending: true,
          statusText:
            normalizeText(dependencyRuntimeMeta.displayValue) ||
            runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
          computedValue:
            dependencyActionResult &&
            Object.prototype.hasOwnProperty.call(dependencyActionResult, 'computedValue')
              ? dependencyActionResult.computedValue
              : null,
          displayValue:
            normalizeText(dependencyRuntimeMeta.displayValue) ||
            runtimeStatusText(RUNTIME_STATUS_CODES.CHECK_RESULT),
          spillMatrix: Array.isArray(dependencyRuntimeMeta.spillMatrix)
            ? dependencyRuntimeMeta.spillMatrix
            : [],
          runtimeOutputs: runtimeOutputsForResult.map((entry) =>
            entry && typeof entry === 'object' ? { ...entry } : entry,
          ),
          runtimeOutput: getRuntimeOutputForTarget(targetSheetId, targetCellId),
          dependencySnapshot: dependencyCollector.snapshot(),
          pendingInvocation: {
            ...dependencyRuntimeMeta.actionFormulaInvocation,
            sheetDocumentId,
            activeSheetId,
            rootCellId,
            dependencySnapshot: dependencyCollector.snapshot(),
          },
        };
      }
    }
  }

  const pendingAIPrompt = !!(
    !(
      isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation)
    ) &&
    !(
      isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)
    ) &&
    aiService.hasPendingRequests() &&
    isAIPromptSourceValue(
      storageService.getCellValue(targetSheetId, targetCellId),
      storageService.getCellMeta(targetSheetId, targetCellId),
    )
  );

  return {
    pending: !!(
      (isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation)) ||
      (isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)) ||
      pendingAIPrompt
    ),
    statusText: String(
      (pendingAIPrompt ? runtimeQueueMeta.statusText : '') ||
      runtimeMeta.displayValue ||
      resolvedDisplayValue ||
      '',
    ).trim(),
    computedValue: effectiveComputedValue,
    displayValue: effectiveDisplayValue,
    spillMatrix: Array.isArray(runtimeMeta.spillMatrix) ? runtimeMeta.spillMatrix : [],
    runtimeOutputs: runtimeOutputsForResult.map((entry) =>
      entry && typeof entry === 'object' ? { ...entry } : entry,
    ),
    runtimeOutput: getRuntimeOutputForTarget(targetSheetId, targetCellId),
    dependencySnapshot,
    scheduleInvocations: scheduleInvocationResults,
    pendingInvocation:
      isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation)
        ? {
            ...runtimeMeta.actionFormulaInvocation,
            sheetDocumentId,
            activeSheetId,
            rootCellId,
            dependencySnapshot: dependencyCollector.snapshot(),
          }
        : isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)
        ? {
            ...runtimeMeta.virtualFormulaInvocation,
            sheetDocumentId,
            activeSheetId,
            rootCellId,
            dependencySnapshot: dependencyCollector.snapshot(),
          }
        : pendingAIPrompt
          ? {
              ...runtimeQueueMeta,
              pending: true,
              waitingOn: ['ai.request_chat'],
              upstreamSheetId: targetSheetId,
              upstreamCellId: targetCellId,
              dependencySnapshot: dependencyCollector.snapshot(),
            }
        : null,
  };
}

function prettifyVirtualFormulaTitle(value) {
  return String(value || '')
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b([a-z])/g, (match) => match.toUpperCase());
}

function normalizeVirtualFormulaPublishFieldMetadata(list, count, prefix) {
  const source = Array.isArray(list) ? list : [];
  const next = [];
  for (let index = 0; index < count; index += 1) {
    const item = source[index] && typeof source[index] === 'object' ? source[index] : {};
    next.push({
      id: String(item.id || `${prefix}-${index + 1}`).trim() || `${prefix}-${index + 1}`,
      name: String(item.name || '').trim(),
      description: String(item.description || '').trim(),
      type: String(item.type || '').trim().toLowerCase(),
    });
  }
  return next;
}

function inferVirtualFormulaOutputFieldType(output) {
  const item = output && typeof output === 'object' ? output : {};
  const kind = String(item.kind || '').trim().toLowerCase();
  if (kind === WORKBOOK_OBJECT_KINDS.REGION) return FORMULA_RESULT_KINDS.TABLE;
  if (kind === WORKBOOK_OBJECT_KINDS.REPORT) return WORKBOOK_OBJECT_KINDS.REPORT;
  return 'string';
}

function isPortableRegionRef(ref) {
  const item = ref && typeof ref === 'object' ? ref : {};
  return String(item.kind || '').trim().toLowerCase().includes(WORKBOOK_OBJECT_KINDS.REGION);
}

function buildVirtualFormulaMobileFieldMetadata(ref, type, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const normalizedType = String(type || '').trim().toLowerCase();
  if (normalizedType === 'select' || normalizedType === 'choice') {
    return {
      kind: 'select',
      acceptsText: true,
      acceptsFiles: false,
      multipleFiles: false,
      options: Array.isArray(opts.options) ? opts.options.slice() : [],
    };
  }
  if (
    isPortableRegionRef(ref) ||
    normalizedType === WORKBOOK_OBJECT_KINDS.REGION ||
    normalizedType === FORMULA_RESULT_KINDS.TABLE
  ) {
    return {
      kind: WORKBOOK_OBJECT_KINDS.REGION,
      acceptsText: true,
      acceptsFiles: true,
      multipleFiles: true,
    };
  }
  if (
    normalizedType.includes('file') ||
    normalizedType.includes('image') ||
    normalizedType.includes('attachment') ||
    normalizedType.includes('document') ||
    normalizedType.includes('pdf')
  ) {
    return {
      kind: 'file',
      acceptsText: false,
      acceptsFiles: true,
      multipleFiles: false,
    };
  }
  return {
    kind: 'text',
    acceptsText: true,
    acceptsFiles: false,
    multipleFiles: false,
  };
}

function resolveSelectInputControl(formulaEngine, storageService, sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetId || !normalizedCellId || !storageService) return null;
  const displayControl = parseSelectDisplayValue(
    typeof storageService.getCellDisplayValue === 'function'
      ? storageService.getCellDisplayValue(normalizedSheetId, normalizedCellId)
      : '',
  );
  if (displayControl) {
    const selectedValue = String(
      (typeof storageService.getCellComputedValue === 'function'
        ? storageService.getCellComputedValue(normalizedSheetId, normalizedCellId)
        : '') ||
        displayControl.selectedValue ||
        '',
    );
    const selectedItem =
      displayControl.optionItems.find((option) => option.value === selectedValue) ||
      displayControl.optionItems.find((option) => option.label === displayControl.selected) ||
      displayControl.optionItems[0] ||
      null;
    return {
      options: displayControl.options,
      optionItems: displayControl.optionItems,
      selected: selectedItem ? selectedItem.label : displayControl.selected,
      selectedValue: selectedItem ? selectedItem.value : selectedValue,
    };
  }

  const raw = String(
    typeof storageService.getCellValue === 'function'
      ? storageService.getCellValue(normalizedSheetId, normalizedCellId)
      : '',
  );
  if (!isSelectFormulaRaw(raw) || !formulaEngine) return null;
  const runtimeMeta = {};
  try {
    const selected = formulaEngine.evaluateCell(
      normalizedSheetId,
      normalizedCellId,
      {},
      { forceRefreshAI: false, runtimeMeta },
    );
    const evaluatedControl = parseSelectDisplayValue(runtimeMeta.displayValue);
    if (!evaluatedControl) return null;
    const selectedValue = String(selected || evaluatedControl.selectedValue || '');
    const selectedItem =
      evaluatedControl.optionItems.find((option) => option.value === selectedValue) ||
      evaluatedControl.optionItems[0] ||
      null;
    return {
      options: evaluatedControl.options,
      optionItems: evaluatedControl.optionItems,
      selected: selectedItem ? selectedItem.label : evaluatedControl.selected,
      selectedValue: selectedItem ? selectedItem.value : selectedValue,
    };
  } catch (_error) {
    return null;
  }
}

function buildVirtualFormulaFieldSourceRef(ref) {
  return ref && typeof ref === 'object' ? { ...ref } : null;
}

async function exportRuntimeVirtualFormulaPackage(sheetDocumentId, activeSheetId, cellId, options = {}) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const normalizedActiveSheetId = String(activeSheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetDocumentId || !normalizedActiveSheetId || !normalizedCellId) {
    return null;
  }

  const sheetDocument = await normalizeSheetDocument(normalizedSheetDocumentId);
  if (!sheetDocument) return null;
  const persistedWorkbook = decodeWorkbookDocument(sheetDocument.workbook || {});
  const mergedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
  const workbook = persistedWorkbook;
  const rawStorage = new WorkbookStorageAdapter(workbook, {
    sheetDocumentId: String(sheetDocumentId || ''),
  });
  const storageService = new StorageService(rawStorage);
  const aiService = new AIService(storageService, () => {}, {
    sheetDocumentId: normalizedSheetDocumentId,
    getActiveSheetId: () => normalizedActiveSheetId,
  });
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildWorkbookCellIds(workbook),
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');
  let definition = null;
  const debug = {
    sheetDocumentId: normalizedSheetDocumentId,
    activeSheetId: normalizedActiveSheetId,
    cellId: normalizedCellId,
    storageValue: '',
    persistedCell: null,
    mergedCell: null,
    rawCandidates: [],
    engineParseAttempts: [],
    fallbackParseAttempts: [],
    runtimeDefinitions: [],
  };
  const rawDefinitionCandidates = [];
  const pushRawCandidate = (value) => {
    const next = String(value || '');
    if (!next) return;
    if (rawDefinitionCandidates.indexOf(next) !== -1) return;
    rawDefinitionCandidates.push(next);
  };
  const persistedCellRecord = getWorkbookCellRecord(
    persistedWorkbook,
    normalizedActiveSheetId,
    normalizedCellId,
  );
  const mergedCellRecord = getWorkbookCellRecord(
    mergedWorkbook,
    normalizedActiveSheetId,
    normalizedCellId,
  );
  const storageValue = storageService.getCellValue(
    normalizedActiveSheetId,
    normalizedCellId,
  );
  debug.storageValue = String(storageValue == null ? '' : storageValue);
  debug.persistedCell = persistedCellRecord
    ? {
        keys: Object.keys(persistedCellRecord),
        source: String(persistedCellRecord.source || ''),
        value: String(persistedCellRecord.value || ''),
        displayValue: String(persistedCellRecord.displayValue || ''),
        generatedBy: String(persistedCellRecord.generatedBy || ''),
        state: String(persistedCellRecord.state || ''),
      }
    : null;
  debug.mergedCell = mergedCellRecord
    ? {
        keys: Object.keys(mergedCellRecord),
        source: String(mergedCellRecord.source || ''),
        value: String(mergedCellRecord.value || ''),
        displayValue: String(mergedCellRecord.displayValue || ''),
        generatedBy: String(mergedCellRecord.generatedBy || ''),
        state: String(mergedCellRecord.state || ''),
      }
    : null;

  pushRawCandidate(storageValue);
  pushRawCandidate(getCellSourceText(persistedCellRecord));
  pushRawCandidate(getCellSourceText(mergedCellRecord));
  pushRawCandidate(getAnyCellFormulaSource(persistedCellRecord));
  pushRawCandidate(getAnyCellFormulaSource(mergedCellRecord));
  debug.rawCandidates = rawDefinitionCandidates.slice();

  if (
    formulaEngine &&
    typeof formulaEngine.parseNewFormulaDefinitionSource === 'function'
  ) {
    for (let index = 0; index < rawDefinitionCandidates.length; index += 1) {
      const rawCandidate = rawDefinitionCandidates[index];
      definition = formulaEngine.parseNewFormulaDefinitionSource(
        normalizedActiveSheetId,
        normalizedCellId,
        rawCandidate,
      );
      debug.engineParseAttempts.push({
        raw: rawCandidate,
        matched: !!definition,
        name: definition ? String(definition.name || '') : '',
      });
      if (definition) break;
    }
  }

  if (!definition) {
    for (let index = 0; index < rawDefinitionCandidates.length; index += 1) {
      const rawCandidate = rawDefinitionCandidates[index];
      definition = fallbackParseRuntimeVirtualFormulaDefinition(
        formulaEngine,
        normalizedActiveSheetId,
        normalizedCellId,
        rawCandidate,
      );
      debug.fallbackParseAttempts.push({
        raw: rawCandidate,
        matched: !!definition,
        name: definition ? String(definition.name || '') : '',
      });
      if (definition) break;
    }
  }

  if (!definition) {
    const definitions =
      formulaEngine && typeof formulaEngine.getRuntimeFormulaDefinitions === 'function'
        ? formulaEngine.getRuntimeFormulaDefinitions()
        : {};
    const names = Object.keys(definitions || {});
    debug.runtimeDefinitions = names.slice();
    for (let index = 0; index < names.length; index += 1) {
      const candidate = definitions[names[index]];
      if (!candidate) continue;
      if (
        String(candidate.sheetId || '').trim() === normalizedActiveSheetId &&
        String(candidate.cellId || '').trim().toUpperCase() === normalizedCellId
      ) {
        definition = candidate;
        break;
      }
    }
  }
  if (!definition) {
    return { package: null, debug };
  }

  const fileDependencies = await collectRuntimeFormulaFileDependencies(
    formulaEngine,
    storageService,
    definition,
  );
  const publishMetadata =
    options && options.publishMetadata && typeof options.publishMetadata === 'object'
      ? options.publishMetadata
      : {};
  const normalizedFormulaName = String(
    publishMetadata.formulaName || definition.name || '',
  )
    .trim()
    .toUpperCase();
  const normalizedTitle = String(
    publishMetadata.title || prettifyVirtualFormulaTitle(normalizedFormulaName),
  ).trim();
  const normalizedDescription = String(
    publishMetadata.description || definition.description || '',
  ).trim();
  const portableWorkbookSnapshot = await buildPortableWorkbookSnapshot(
    formulaEngine,
    storageService,
    workbook,
    definition,
  );
  assertPortableWorkbookSnapshotIsComplete(portableWorkbookSnapshot);
  const inputTargets = Array.isArray(definition.inputs) ? definition.inputs : [];
  const outputTargets = Array.isArray(definition.outputs)
    ? definition.outputs
    : definition.output
      ? [definition.output]
      : [];
  const portableInputRefs = Array.isArray(definition.portableInputRefs)
    ? definition.portableInputRefs
    : [];
  const portableOutputRefs = Array.isArray(definition.portableOutputRefs)
    ? definition.portableOutputRefs
    : [];
  const logicalInputCount = portableInputRefs.length || inputTargets.length;
  const inputMetadata = normalizeVirtualFormulaPublishFieldMetadata(
    publishMetadata.inputs,
    logicalInputCount,
    'input',
  );
  const outputMetadata = normalizeVirtualFormulaPublishFieldMetadata(
    publishMetadata.outputs,
    outputTargets.length,
    'output',
  );
  const inputSelectControls = inputTargets.map((entry) => {
    const source = entry && typeof entry === 'object' ? entry : {};
    return resolveSelectInputControl(
      formulaEngine,
      storageService,
      source.sheetId,
      source.cellId,
    );
  });
  const requiredChannels = await resolveRequiredChannelsForFormula(
    sheetDocument,
    normalizedActiveSheetId,
    normalizedCellId,
  );
  const exportDefinition = applyRuntimeFileDependencyPackaging(
    {
      id: String(normalizedFormulaName || definition.name || '').trim().toLowerCase(),
      title: normalizedTitle,
      name: String(normalizedFormulaName || definition.name || '').trim(),
      version: 1,
      description: normalizedDescription,
      inputs: Array.from({ length: logicalInputCount }).map((_, index) => {
        const entry = inputTargets[index] && typeof inputTargets[index] === 'object'
          ? inputTargets[index]
          : {};
        const sourceRef =
          buildVirtualFormulaFieldSourceRef(portableInputRefs[index]) ||
          (entry && entry.cellId
            ? {
                kind: 'local-cell',
                token: `@${String(entry.cellId || '').trim().toUpperCase()}`,
                sheetId: String(entry.sheetId || '').trim(),
                cellId: String(entry.cellId || '').trim().toUpperCase(),
              }
            : null);
        const selectControl =
          inputSelectControls[index] && typeof inputSelectControls[index] === 'object'
            ? inputSelectControls[index]
            : null;
        const type = selectControl
          ? 'select'
          : isPortableRegionRef(sourceRef)
          ? WORKBOOK_OBJECT_KINDS.REGION
          : String(inputMetadata[index] && inputMetadata[index].type) || 'string';
        const field = {
          id: `input-${index + 1}`,
          name:
            String(inputMetadata[index] && inputMetadata[index].name) ||
            `${String(entry && entry.cellId ? entry.cellId : `Input ${index + 1}`)}`,
          type,
          required: true,
          description: String(
            (inputMetadata[index] && inputMetadata[index].description) || '',
          ).trim(),
          defaultValue: selectControl
            ? String(selectControl.selectedValue || selectControl.selected || '')
            : '',
          sourceRef,
          mobile: buildVirtualFormulaMobileFieldMetadata(sourceRef, type, {
            options: selectControl ? selectControl.optionItems || selectControl.options : [],
          }),
        };
        if (selectControl) {
          field.options = (selectControl.optionItems || selectControl.options).slice();
        }
        return field;
      }),
      outputs: outputTargets.map((entry, index) => {
        const sourceRef = buildVirtualFormulaFieldSourceRef(portableOutputRefs[index]);
        const type =
          String(outputMetadata[index] && outputMetadata[index].type) ||
          (isPortableRegionRef(sourceRef)
            ? WORKBOOK_OBJECT_KINDS.REGION
            : inferVirtualFormulaOutputFieldType(entry));
        return {
          id: `output-${index + 1}`,
          name:
            String(outputMetadata[index] && outputMetadata[index].name) ||
            String(
              entry && entry.kind
                ? entry.kind
                : `Output ${index + 1}`,
            ).trim(),
          type,
          required: true,
          description: String(
            (outputMetadata[index] && outputMetadata[index].description) || '',
          ).trim(),
          sourceRef,
          mobile: buildVirtualFormulaMobileFieldMetadata(sourceRef, type),
        };
      }),
      sourceRoles: [],
      resourceRoles: [],
      bundledResources: [],
      configurableCells: [],
      requiredChannels,
      defaults: {
        runtimeOutputSourceCellId:
          String(
            outputTargets[0] &&
              String(outputTargets[0].kind || '').trim().toLowerCase() ===
                WORKBOOK_OBJECT_KINDS.REGION &&
              formulaEngine &&
              typeof formulaEngine.findVirtualFormulaRegionSpillSource === 'function'
              ? formulaEngine.findVirtualFormulaRegionSpillSource(definition)
              : '',
          )
            .trim()
            .toUpperCase(),
        runtimeDefinitionCell: {
          sheetId: String(definition.sheetId || '').trim(),
          cellId: String(definition.cellId || '').trim().toUpperCase(),
        },
        portableDefinitionRef:
          definition.portableDefinitionRef &&
          typeof definition.portableDefinitionRef === 'object'
            ? { ...definition.portableDefinitionRef }
            : {
                kind: 'local-cell',
                sheetId: String(definition.sheetId || '').trim(),
                sheetName: String(
                  (
                    (Array.isArray(workbook.tabs) ? workbook.tabs : []).find(
                      (tab) => tab && tab.id === String(definition.sheetId || '').trim(),
                    ) || {}
                  ).name || ''
                ).trim(),
                cellId: String(definition.cellId || '').trim().toUpperCase(),
                token: `@${String(definition.cellId || '').trim().toUpperCase()}`,
              },
        runtimeInputCells: inputTargets.map((entry) => ({
          sheetId: String(entry && entry.sheetId ? entry.sheetId : '').trim(),
          cellId: String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase(),
        })),
        portableInputRefs: portableInputRefs.length
          ? portableInputRefs.map((entry) =>
              entry && typeof entry === 'object' ? { ...entry } : entry,
            )
          : [],
        runtimeOutputs: outputTargets.map((entry) =>
          entry && typeof entry === 'object' ? { ...entry } : entry,
        ),
        runtimeOutput:
          definition.output && typeof definition.output === 'object'
            ? { ...definition.output }
            : null,
        portableOutputRefs: portableOutputRefs.length
          ? portableOutputRefs.map((entry) =>
              entry && typeof entry === 'object' ? { ...entry } : entry,
            )
          : [],
        portableOutputRef:
          definition.portableOutputRef && typeof definition.portableOutputRef === 'object'
            ? { ...definition.portableOutputRef }
            : null,
        portableExecution: buildPortableRuntimeExecutionSpec(
          formulaEngine,
          storageService,
          workbook,
          definition,
        ),
        portableWorkbookSnapshot,
      },
      executionGraph: {
        version: 1,
        nodes: buildPortableRuntimeExecutionNodes(formulaEngine, definition),
      },
    },
    fileDependencies,
    buildRuntimeFileDependencyOptionMap(
      options && typeof options === 'object' ? options.fileDependencies : {},
    ),
    Object.fromEntries(
      (Array.isArray(options && options.fileDependencies) ? options.fileDependencies : []).map(
        (item) => [
          String(item && item.id ? item.id : '').trim(),
          {
            name: String(item && item.name ? item.name : '').trim(),
            description: String(item && item.description ? item.description : '').trim(),
          },
        ],
      ),
    ),
  );

  return {
    package: normalizeVirtualFormulaPackage({
      manifest: {
        title: normalizedTitle,
        description: normalizedDescription,
        tags: ['virtual-formula', 'runtime'],
      },
      definition: exportDefinition,
      metadata: {
        sourceWorkbookId: normalizedSheetDocumentId,
        sourceSheetId: normalizedActiveSheetId,
      },
    }),
    debug,
    fileDependencies: fileDependencies.map((item) => ({
      id: String(item.id || '').trim(),
      sheetId: String(item.sheetId || '').trim(),
      cellId: String(item.cellId || '').trim().toUpperCase(),
      name: String(item.name || '').trim(),
      mimeType: String(item.mimeType || '').trim(),
      description: String(item.description || '').trim(),
      defaultMode: 'bundle',
    })),
  };
}

export function mergeWorkbookDocument(
  persistedWorkbookValue,
  clientWorkbookValue,
  options = {},
) {
  const persistedWorkbook = decodeWorkbookDocument(
    persistedWorkbookValue || {},
  );
  const clientWorkbook = decodeWorkbookDocument(clientWorkbookValue || {});
  const mergedWorkbook = decodeWorkbookDocument(persistedWorkbookValue || {});
  const mergeOptions = options && typeof options === 'object' ? options : {};

  const isGeneratedResultMode = (mode) =>
    mode === FORMULA_RESULT_KINDS.LIST || mode === FORMULA_RESULT_KINDS.TABLE;
  const getCellGeneratedResultMode = (cell) =>
    getAIResultMode(
      getCellSourceText(cell),
      cell && typeof cell === 'object' ? cell.meta || null : null,
    );
  const isDriveSearchFormulaRaw = (rawValue) =>
    /^\s*=\s*(?:GOOGLE_)?DRIVE_SEARCH\s*\(/iu.test(String(rawValue || ''));
  const isFormulaRaw = (rawValue) => /^\s*=/.test(String(rawValue || ''));
  const isActiveGeneratedCellSource = (cell) => {
    if (!cell || typeof cell !== 'object') return false;
    const raw = getCellSourceText(cell);
    if (isGeneratedResultMode(getCellGeneratedResultMode(cell))) return true;
    if (isDriveSearchFormulaRaw(raw)) return true;
    return isFormulaRaw(raw);
  };
  const stableGeneratedSourceMeta = (cell) =>
    JSON.stringify(cell && typeof cell === 'object' ? cell.meta || null : null);
  const shouldPreserveOmittedGeneratedCell = (sheetId, generatedBy) => {
    const normalizedGeneratedBy = String(generatedBy || '').trim().toUpperCase();
    if (!normalizedGeneratedBy) return false;
    const previousSourceCell =
      getWorkbookCellRecord(persistedWorkbook, sheetId, normalizedGeneratedBy) ||
      {};
    const nextSourceCell =
      getWorkbookCellRecord(mergedWorkbook, sheetId, normalizedGeneratedBy) || null;
    if (!nextSourceCell) return false;
    const previousSource = getCellSourceText(previousSourceCell);
    const nextSource = getCellSourceText(nextSourceCell);
    if (previousSource !== nextSource) return false;

    const previousMode = getCellGeneratedResultMode(previousSourceCell);
    const nextMode = getCellGeneratedResultMode(nextSourceCell);
    if (
      (isGeneratedResultMode(previousMode) || isGeneratedResultMode(nextMode)) &&
      previousMode !== nextMode
    ) {
      return false;
    }
    if (
      isGeneratedResultMode(previousMode) &&
      stableGeneratedSourceMeta(previousSourceCell) !==
        stableGeneratedSourceMeta(nextSourceCell)
    ) {
      return false;
    }
    return true;
  };
  const hasMeaningfulPersistedCell = (cellValue) =>
    !!normalizeDocumentPersistCellRecord(cellValue);
  const isBrokenPendingAttachmentCell = (cellValue) => {
    const attachment = parseAttachmentSourceValue(getCellSourceText(cellValue));
    if (!attachment) return false;
    if (!isPendingAttachmentLifecycle(attachment)) {
      return false;
    }
    return !String(attachment.startedAt || '').trim() &&
      !String(attachment.attachmentRequestId || '').trim();
  };
  const isPendingAttachmentRuntimeCell = (cellValue) => {
    const attachment =
      parseAttachmentSourceValue(getCellSourceText(cellValue)) ||
      parseAttachmentSourceValue(
        cellValue && typeof cellValue === 'object' ? cellValue.value : '',
      );
    return !!(
      attachment &&
      isPendingAttachmentLifecycle(attachment)
    );
  };
  const isResolvedAttachmentRuntimeCell = (cellValue) => {
    const attachment =
      parseAttachmentSourceValue(getCellSourceText(cellValue)) ||
      parseAttachmentSourceValue(
        cellValue && typeof cellValue === 'object' ? cellValue.value : '',
    );
    if (!attachment) return false;
    return isMaterializedAttachmentLifecycle(attachment);
  };
  const isResolvedRuntimeCell = (cellValue) => {
    const state = getCellStateText(cellValue).trim().toLowerCase();
    return state === getCellStatusName(CELL_STATUSES.RESOLVED);
  };
  const isPendingOrStaleRuntimeCell = (cellValue) => {
    const state = getCellStateText(cellValue).trim().toLowerCase();
    if (
      state === getCellStatusName(CELL_STATUSES.PENDING) ||
      state === getCellStatusName(CELL_STATUSES.STALE)
    ) {
      return true;
    }
    const display = getCellDisplayValueText(cellValue).trim();
    return isRuntimePendingPlaceholder(display) || isRuntimeWaitingText(display);
  };
  const pruneStaleGeneratedCells = () => {
    let changed = true;
    while (changed) {
      changed = false;
      listWorkbookSheetIds(mergedWorkbook).forEach((sheetId) => {
        listWorkbookSheetCellEntries(mergedWorkbook, sheetId).forEach(
          ({ cellId, cell }) => {
            const generatedBy = getCellGeneratedByText(cell);
            if (!generatedBy) return;
            if (
              isActiveGeneratedCellSource(
                getWorkbookCellRecord(mergedWorkbook, sheetId, generatedBy),
              )
            ) {
              return;
            }
            deleteWorkbookCellRecord(mergedWorkbook, sheetId, cellId);
            changed = true;
          },
        );
      });
    }
  };

  const normalizeMergedDocumentCell = (previousCellValue, mergedCellValue) => {
    const previousCell =
      previousCellValue && typeof previousCellValue === 'object'
        ? previousCellValue
        : {};
    const mergedCell =
      mergedCellValue && typeof mergedCellValue === 'object' ? mergedCellValue : {};
    const source = String(mergedCell.source || '');
    const previousSource = String(previousCell.source || '');
    const sourceChanged = source !== previousSource;
    const isFormula =
      !!source &&
      (getAIResultMode(source, mergedCell && mergedCell.meta ? mergedCell.meta : null) ||
        /^=/.test(source));
    const requestedSourceVersion = Math.max(
      0,
      Number(mergedCell.sourceVersion) || Number(mergedCell.version) || 0,
    );
    const nextSourceVersion = sourceChanged
      ? Math.max(
          1,
          requestedSourceVersion,
          (Number(previousCell.sourceVersion) ||
            Number(previousCell.version) ||
            0) + 1,
        )
      : Math.max(
          1,
          Number(mergedCell.sourceVersion) ||
            Number(previousCell.sourceVersion) ||
            Number(mergedCell.version) ||
            Number(previousCell.version) ||
            1,
        );

    if (!sourceChanged) {
      return {
        ...mergedCell,
        sourceVersion: nextSourceVersion,
        version: nextSourceVersion,
      };
    }

    if (isFormula) {
      return {
        ...mergedCell,
        sourceVersion: nextSourceVersion,
        version: nextSourceVersion,
        value: '',
        displayValue: '',
        state: getCellStatusName(CELL_STATUSES.STALE),
        error: '',
        generatedBy: '',
        lastProcessedChannelEventIds: {},
        channelFeedMeta: null,
        computedVersion: 0,
        dependencyVersion: 0,
        dependencySignature: '',
      };
    }

    return {
      ...mergedCell,
      sourceVersion: nextSourceVersion,
      version: nextSourceVersion,
      value: source,
      displayValue: source,
      state: source ? getCellStatusName(CELL_STATUSES.RESOLVED) : '',
      error: '',
      generatedBy: '',
      lastProcessedChannelEventIds: {},
      channelFeedMeta: null,
      computedVersion: nextSourceVersion,
      dependencyVersion: nextSourceVersion,
      dependencySignature: '',
    };
  };

  mergedWorkbook.tabs = Array.isArray(clientWorkbook.tabs)
    ? clientWorkbook.tabs
    : persistedWorkbook.tabs;
  mergedWorkbook.activeTabId = String(
    clientWorkbook.activeTabId || persistedWorkbook.activeTabId || '',
  );
  mergedWorkbook.aiMode =
    mergeOptions.preservePersistedAiMode === true
      ? persistedWorkbook.aiMode
      : clientWorkbook.aiMode || persistedWorkbook.aiMode;
  mergedWorkbook.namedCells = {
    ...(persistedWorkbook.namedCells || {}),
    ...(clientWorkbook.namedCells || {}),
  };
  mergedWorkbook.sheets = {
    ...(persistedWorkbook.sheets || {}),
  };

  listWorkbookSheetIds(clientWorkbook).forEach((sheetId) => {
    const persistedSheet = getWorkbookSheetRecord(persistedWorkbook, sheetId);
    const clientSheet = getWorkbookSheetRecord(clientWorkbook, sheetId);
    const mergedSheet = {
      ...(persistedSheet && typeof persistedSheet === 'object'
        ? persistedSheet
        : {}),
      ...(clientSheet && typeof clientSheet === 'object' ? clientSheet : {}),
      cells: {},
      columnWidths:
        clientSheet && clientSheet.columnWidths && typeof clientSheet.columnWidths === 'object'
          ? { ...clientSheet.columnWidths }
          : persistedSheet &&
              persistedSheet.columnWidths &&
              typeof persistedSheet.columnWidths === 'object'
            ? { ...persistedSheet.columnWidths }
            : {},
      rowHeights:
        clientSheet && clientSheet.rowHeights && typeof clientSheet.rowHeights === 'object'
          ? { ...clientSheet.rowHeights }
          : persistedSheet &&
              persistedSheet.rowHeights &&
              typeof persistedSheet.rowHeights === 'object'
            ? { ...persistedSheet.rowHeights }
            : {},
      reportContent: String(
        (clientSheet && clientSheet.reportContent) ||
          (persistedSheet && persistedSheet.reportContent) ||
          '',
      ),
    };
    mergedWorkbook.sheets[sheetId] = mergedSheet;

    listWorkbookSheetCellEntries(mergedWorkbook, sheetId).forEach(({ cellId }) => {
      deleteWorkbookCellRecord(mergedWorkbook, sheetId, cellId);
    });

    listWorkbookSheetCellEntries(clientWorkbook, sheetId).forEach(
      ({ cellId, cell: clientCell }) => {
        const normalizedClientCell =
          clientCell && typeof clientCell === 'object' ? { ...clientCell } : {};
        if (
          normalizedClientCell &&
          !Object.prototype.hasOwnProperty.call(normalizedClientCell, 'channelBinding')
        ) {
          normalizedClientCell.channelBinding = null;
        }
        const previousCell =
          getWorkbookCellRecord(persistedWorkbook, sheetId, cellId) || {};
        const mergedCandidateCell = {
          ...previousCell,
          ...normalizedClientCell,
        };
        if (
          mergeOptions.preserveResolvedRuntimeCells === true &&
          getCellSourceText(previousCell) === getCellSourceText(mergedCandidateCell) &&
          isResolvedRuntimeCell(previousCell) &&
          isPendingOrStaleRuntimeCell(mergedCandidateCell)
        ) {
          setWorkbookCellRecord(mergedWorkbook, sheetId, cellId, {
            ...previousCell,
          });
          return;
        }
        if (
          mergeOptions.preserveResolvedRuntimeCells === true &&
          isPendingAttachmentRuntimeCell(mergedCandidateCell) &&
          isResolvedAttachmentRuntimeCell(previousCell)
        ) {
          setWorkbookCellRecord(mergedWorkbook, sheetId, cellId, {
            ...previousCell,
          });
          return;
        }
        if (isBrokenPendingAttachmentCell(mergedCandidateCell)) {
          if (hasMeaningfulPersistedCell(previousCell)) {
            setWorkbookCellRecord(mergedWorkbook, sheetId, cellId, {
              ...previousCell,
            });
          }
          return;
        }
        setWorkbookCellRecord(
          mergedWorkbook,
          sheetId,
          cellId,
          normalizeMergedDocumentCell(previousCell, {
            ...mergedCandidateCell,
          }),
        );
      },
    );

    listWorkbookSheetCellEntries(persistedWorkbook, sheetId).forEach(
      ({ cellId, cell: persistedCell }) => {
        const generatedBy = String(
          persistedCell && typeof persistedCell === 'object'
            ? persistedCell.generatedBy || ''
            : '',
        ).trim();
        if (!generatedBy) return;
        if (getWorkbookCellRecord(clientWorkbook, sheetId, cellId)) return;
        if (getWorkbookCellRecord(mergedWorkbook, sheetId, cellId)) return;
        if (!shouldPreserveOmittedGeneratedCell(sheetId, generatedBy)) return;
        setWorkbookCellRecord(mergedWorkbook, sheetId, cellId, {
          ...(persistedCell && typeof persistedCell === 'object'
            ? persistedCell
            : {}),
        });
      },
    );
  });

  pruneStaleGeneratedCells();

  mergedWorkbook.caches = {
    ...(persistedWorkbook.caches || {}),
  };
  mergedWorkbook.globals = {
    ...(persistedWorkbook.globals || {}),
    ...(clientWorkbook.globals || {}),
  };

  mergedWorkbook.dependencyGraph = {
    byCell: {},
    dependentsByCell: {},
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: {
      authoritative: false,
      version: 1,
      repairedAt: '',
      reason: 'merged-snapshots',
    },
  };
  return mergedWorkbook;
}

function buildPortableRuntimeExecutionNodes(formulaEngine, definition) {
  const source = definition && typeof definition === 'object' ? definition : {};
  const outputTargets = Array.isArray(source.outputs) && source.outputs.length
    ? source.outputs.filter((entry) => entry && typeof entry === 'object')
    : source.output && typeof source.output === 'object'
      ? [source.output]
      : [];
  const primaryOutput = outputTargets[0] && typeof outputTargets[0] === 'object'
    ? outputTargets[0]
    : {};
  const outputKind =
    String(primaryOutput.kind || WORKBOOK_OBJECT_KINDS.CELL).trim().toLowerCase() ||
    WORKBOOK_OBJECT_KINDS.CELL;
  const spillSourceCellId =
    formulaEngine &&
    typeof formulaEngine.findVirtualFormulaRegionSpillSource === 'function'
      ? String(formulaEngine.findVirtualFormulaRegionSpillSource(source) || '')
          .trim()
          .toUpperCase()
      : '';
  const nodes = [
    {
      id: VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS,
      kind: VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS,
      dependsOn: [],
    },
  ];

  const evalNodeIds = [];
  outputTargets.forEach((entry, index) => {
    const output = entry && typeof entry === 'object' ? entry : {};
    const nextOutputKind =
      String(output.kind || WORKBOOK_OBJECT_KINDS.CELL).trim().toLowerCase() ||
      WORKBOOK_OBJECT_KINDS.CELL;
    const evalSheetId = String(output.sheetId || source.sheetId || '').trim();
    const evalCellId = String(
      nextOutputKind === WORKBOOK_OBJECT_KINDS.CELL
        ? output.cellId || ''
        : output.sourceCellId || spillSourceCellId || source.cellId || '',
    )
      .trim()
      .toUpperCase();
    const evalRole =
      nextOutputKind === WORKBOOK_OBJECT_KINDS.CELL ? 'output-cell' : 'output-source';
    if (!evalSheetId || !evalCellId) return;
    const nodeId =
      index === 0
        ? VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE
        : `${VIRTUAL_FORMULA_STEP_KINDS.EVAL_OUTPUT_SOURCE}-${index + 1}`;
    evalNodeIds.push(nodeId);
    nodes.push({
      id: nodeId,
      kind: VIRTUAL_FORMULA_STEP_KINDS.EVAL_CELL,
      dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.CAPTURE_INPUTS],
      config: {
        sheetId: evalSheetId,
        cellId: evalCellId,
        role: evalRole,
      },
    });
  });

  nodes.push({
    id: VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL,
    kind: VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL,
    dependsOn: evalNodeIds.length ? evalNodeIds : [nodes[nodes.length - 1].id],
  });
  nodes.push({
    id: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
    kind: VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT,
    dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.AWAIT_EXTERNAL],
    config: {
      outputKind,
    },
  });
  nodes.push({
    id: VIRTUAL_FORMULA_STEP_KINDS.FINALIZE,
    kind: VIRTUAL_FORMULA_STEP_KINDS.FINALIZE,
    dependsOn: [VIRTUAL_FORMULA_STEP_KINDS.MATERIALIZE_OUTPUT],
  });

  return nodes;
}

function classifyPortableExecutionPrompt(formulaEngine, rawValue, metaValue) {
  const raw = String(rawValue || '').trim();
  const aiResultMode = getAIResultMode(raw, metaValue);
  if (!raw) return null;
  if (aiResultMode === CONTENT_KINDS.VALUE) {
    return {
      mode: FORMULA_RESULT_KINDS.ASK,
      promptTemplate: String(raw).trim(),
    };
  }
  if (
    aiResultMode === FORMULA_RESULT_KINDS.LIST &&
    formulaEngine &&
    typeof formulaEngine.isListShortcutRaw === 'function' &&
    formulaEngine.isListShortcutRaw(raw) &&
    typeof formulaEngine.parseListShortcutPrompt === 'function'
  ) {
    const promptTemplate = String(formulaEngine.parseListShortcutPrompt(raw) || '').trim();
    if (!promptTemplate) return null;
    return {
      mode: FORMULA_RESULT_KINDS.LIST,
      promptTemplate,
    };
  }
  if (
    aiResultMode === FORMULA_RESULT_KINDS.TABLE &&
    formulaEngine &&
    typeof formulaEngine.isTableShortcutRaw === 'function' &&
    formulaEngine.isTableShortcutRaw(raw) &&
    typeof formulaEngine.parseTablePromptSpec === 'function'
  ) {
    const spec = formulaEngine.parseTablePromptSpec(raw);
    if (!spec || !String(spec.prompt || '').trim()) return null;
    return {
      mode: FORMULA_RESULT_KINDS.TABLE,
      promptTemplate: String(spec.prompt || '').trim(),
      colsLimit: Number(spec.cols) || null,
      rowsLimit: Number(spec.rows) || null,
    };
  }
  return null;
}

function buildPortableRefForSheetCell(workbook, sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const tabs = Array.isArray(workbook && workbook.tabs) ? workbook.tabs : [];
  const tab = tabs.find((entry) => entry && entry.id === normalizedSheetId) || {};
  return {
    kind: 'sheet-cell',
    sheetId: normalizedSheetId,
    sheetName: String(tab.name || '').trim(),
    cellId: normalizedCellId,
    token: tab.name
      ? `@'${String(tab.name || '').trim()}'!${normalizedCellId}`
      : `@${normalizedCellId}`,
  };
}

function buildPortableRuntimeExecutionSpec(formulaEngine, storageService, workbook, definition) {
  const source = definition && typeof definition === 'object' ? definition : {};
  const output = source.output && typeof source.output === 'object' ? source.output : {};
  const candidates = [];

  const pushCandidate = (sheetId, cellId, portableRef) => {
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedSheetId || !normalizedCellId) return;
    const raw = String(storageService.getCellValue(normalizedSheetId, normalizedCellId) || '').trim();
    const meta =
      typeof storageService.getCellMeta === 'function'
        ? storageService.getCellMeta(normalizedSheetId, normalizedCellId)
        : null;
    if (!raw) return;
    const parsed = classifyPortableExecutionPrompt(formulaEngine, raw, meta);
    if (!parsed) return;
    candidates.push({
      ...parsed,
      rawSource: raw,
      sourceRef:
        portableRef && typeof portableRef === 'object'
          ? { ...portableRef }
          : buildPortableRefForSheetCell(workbook, normalizedSheetId, normalizedCellId),
    });
  };

  if (String(output.kind || '').trim().toLowerCase() === WORKBOOK_OBJECT_KINDS.CELL) {
    pushCandidate(output.sheetId, output.cellId, source.portableOutputRef || null);
  }

  if (String(output.kind || '').trim().toLowerCase() === WORKBOOK_OBJECT_KINDS.REGION) {
    const spillSourceCellId =
      formulaEngine &&
      typeof formulaEngine.findVirtualFormulaRegionSpillSource === 'function'
        ? String(formulaEngine.findVirtualFormulaRegionSpillSource(source) || '')
            .trim()
            .toUpperCase()
        : '';
    if (spillSourceCellId) {
      pushCandidate(output.sheetId, spillSourceCellId, null);
    }
  }

  const inputs = Array.isArray(source.inputs) ? source.inputs : [];
  const portableInputRefs = Array.isArray(source.portableInputRefs) ? source.portableInputRefs : [];
  for (let index = 0; index < inputs.length; index += 1) {
    const entry = inputs[index] && typeof inputs[index] === 'object' ? inputs[index] : {};
    pushCandidate(
      entry.sheetId,
      entry.cellId,
      portableInputRefs[index] && typeof portableInputRefs[index] === 'object'
        ? portableInputRefs[index]
        : null,
    );
  }

  return candidates.length ? candidates[0] : null;
}

function buildPortableSnapshotCellKey(sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  return normalizedSheetId && normalizedCellId ? `${normalizedSheetId}:${normalizedCellId}` : '';
}

function normalizePortableSnapshotCellRef(value, fallbackSheetId = '') {
  const source = value && typeof value === 'object' ? value : {};
  const sheetId = String(source.sheetId || fallbackSheetId || '').trim();
  const cellId = String(source.cellId || source.sourceCellId || '').trim().toUpperCase();
  if (!sheetId || !cellId) return null;
  return { sheetId, cellId };
}

function collectPortableSnapshotOutputRefs(formulaEngine, definition) {
  const source = definition && typeof definition === 'object' ? definition : {};
  const outputs = Array.isArray(source.outputs)
    ? source.outputs
    : source.output && typeof source.output === 'object'
      ? [source.output]
      : [];
  const refs = [];
  outputs.forEach((entry) => {
    const output = entry && typeof entry === 'object' ? entry : {};
    const kind = String(output.kind || '').trim().toLowerCase();
    const sheetId = String(output.sheetId || source.sheetId || '').trim();
    if (kind === WORKBOOK_OBJECT_KINDS.CELL && output.cellId) {
      refs.push({ sheetId, cellId: String(output.cellId || '').trim().toUpperCase() });
      return;
    }
    if (kind === WORKBOOK_OBJECT_KINDS.REGION) {
      const sourceCellId = String(
        output.sourceCellId ||
          (
            formulaEngine &&
            typeof formulaEngine.findVirtualFormulaRegionSpillSource === 'function'
              ? formulaEngine.findVirtualFormulaRegionSpillSource(source)
              : ''
          ),
      )
        .trim()
        .toUpperCase();
      if (sourceCellId) {
        refs.push({ sheetId, cellId: sourceCellId });
      }
      const regionRows = enumerateA1RegionCellIds(output.startCellId, output.endCellId);
      regionRows.forEach((row) => {
        row.forEach((cellId) => {
          refs.push({ sheetId, cellId: String(cellId || '').trim().toUpperCase() });
        });
      });
    }
  });
  return refs.filter((entry) => entry.sheetId && entry.cellId);
}

function buildPortableSnapshotCellRecord(storageService, workbook, sheetId, cellId, role) {
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return null;
  const workbookCell = getWorkbookCellRecord(workbook, normalizedSheetId, normalizedCellId) || {};
  const versionInfo =
    storageService && typeof storageService.getCellVersionInfo === 'function'
      ? storageService.getCellVersionInfo(normalizedSheetId, normalizedCellId) || {}
      : {};
  const runtimeCell =
    workbookCell.runtime && typeof workbookCell.runtime === 'object'
      ? workbookCell.runtime
      : {};
  const dependencySignature = String(
    versionInfo.dependencySignature ||
      runtimeCell.dependencySignature ||
      workbookCell.dependencySignature ||
      '',
  );
  const sourceValue =
    storageService && typeof storageService.getCellValue === 'function'
      ? storageService.getCellValue(normalizedSheetId, normalizedCellId)
      : getCellSourceText(workbookCell);
  const meta =
    storageService && typeof storageService.getCellMeta === 'function'
      ? storageService.getCellMeta(normalizedSheetId, normalizedCellId)
      : workbookCell.meta && typeof workbookCell.meta === 'object'
        ? workbookCell.meta
        : null;
  const cell = {
    sheetId: normalizedSheetId,
    cellId: normalizedCellId,
    role: String(role || 'derived').trim() || 'derived',
    source: String(sourceValue || ''),
    meta: meta && typeof meta === 'object' ? { ...meta } : null,
    versionInfo: {
      sourceVersion: Number(versionInfo.sourceVersion) || 0,
      dependencyVersion: Number(versionInfo.dependencyVersion) || 0,
      dependencySignature,
    },
  };
  if (Object.prototype.hasOwnProperty.call(workbookCell, 'format')) {
    cell.format = workbookCell.format;
  }
  if (Object.prototype.hasOwnProperty.call(workbookCell, 'displayValue')) {
    cell.displayPreview = String(workbookCell.displayValue || '');
  }
  return cell;
}

function resolvePortableSnapshotMentionSheetId(workbook, sheetName, fallbackSheetId) {
  const normalizedName = String(sheetName || '').trim();
  if (!normalizedName) return String(fallbackSheetId || '').trim();
  const tabs = Array.isArray(workbook && workbook.tabs) ? workbook.tabs : [];
  const match = tabs.find((tab) => {
    const item = tab && typeof tab === 'object' ? tab : {};
    return (
      String(item.id || '').trim() === normalizedName ||
      String(item.name || '').trim().toLowerCase() === normalizedName.toLowerCase()
    );
  });
  return String((match && match.id) || normalizedName || fallbackSheetId || '').trim();
}

function collectPortableSnapshotMentionRefs(workbook, sourceText, fallbackSheetId) {
  const source = String(sourceText || '');
  if (!source) return [];
  const refs = [];
  const seen = new Set();
  const mentionPattern =
    /@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+\d+)(?::([A-Za-z]+\d+))?|@([A-Za-z]+\d+)(?::([A-Za-z]+\d+))?/g;
  let match = null;
  while ((match = mentionPattern.exec(source))) {
    const sheetName = match[1] || match[2] || '';
    const startCellId = String(match[3] || match[5] || '').trim().toUpperCase();
    const endCellId = String(match[4] || match[6] || '').trim().toUpperCase();
    const sheetId = resolvePortableSnapshotMentionSheetId(
      workbook,
      sheetName,
      fallbackSheetId,
    );
    if (!sheetId || !startCellId) continue;
    const cellIds = endCellId
      ? enumerateA1RegionCellIds(startCellId, endCellId).flat()
      : [startCellId];
    cellIds.forEach((cellId) => {
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      const key = buildPortableSnapshotCellKey(sheetId, normalizedCellId);
      if (!key || seen.has(key)) return;
      seen.add(key);
      refs.push({ sheetId, cellId: normalizedCellId });
    });
  }
  return refs;
}

async function buildPortableWorkbookSnapshot(
  formulaEngine,
  storageService,
  workbook,
  definition,
) {
  const source = definition && typeof definition === 'object' ? definition : {};
  const defaults = source.defaults && typeof source.defaults === 'object' ? source.defaults : {};
  const inputRefs = Array.isArray(source.inputs) ? source.inputs : [];
  const resourceRefs = Array.isArray(defaults.runtimeResourceCells)
    ? defaults.runtimeResourceCells
    : [];
  const outputRefs = collectPortableSnapshotOutputRefs(formulaEngine, source);
  const queue = [];
  const cellsByKey = {};
  const rolesByKey = {};
  const warnings = [];
  const namedRefNames = new Set();
  const channelLabels = new Set();
  const attachmentKeys = new Set();

  const markRole = (sheetId, cellId, role) => {
    const key = buildPortableSnapshotCellKey(sheetId, cellId);
    if (!key) return;
    const current = String(rolesByKey[key] || '').trim();
    const nextRole = String(role || 'derived').trim() || 'derived';
    if (current === 'input' || current === 'output') return;
    if (current === 'resource' && nextRole !== 'output' && nextRole !== 'input') return;
    rolesByKey[key] = nextRole;
  };

  const enqueueCell = (sheetId, cellId, role = 'derived') => {
    const key = buildPortableSnapshotCellKey(sheetId, cellId);
    if (!key) return;
    markRole(sheetId, cellId, role);
    if (cellsByKey[key]) return;
    queue.push({ sheetId: String(sheetId || '').trim(), cellId: String(cellId || '').trim().toUpperCase() });
  };

  inputRefs.forEach((entry) => {
    const ref = normalizePortableSnapshotCellRef(entry, source.sheetId);
    if (ref) enqueueCell(ref.sheetId, ref.cellId, 'input');
  });
  resourceRefs.forEach((entry) => {
    const ref = normalizePortableSnapshotCellRef(entry, source.sheetId);
    if (ref) enqueueCell(ref.sheetId, ref.cellId, 'resource');
  });
  outputRefs.forEach((entry) => enqueueCell(entry.sheetId, entry.cellId, 'output'));
  enqueueCell(
    source.sheetId || (defaults.runtimeDefinitionCell || {}).sheetId,
    source.cellId || (defaults.runtimeDefinitionCell || {}).cellId,
    'definition',
  );

  while (queue.length) {
    const next = queue.shift();
    const key = buildPortableSnapshotCellKey(next.sheetId, next.cellId);
    if (!key || cellsByKey[key]) continue;
    const cell = buildPortableSnapshotCellRecord(
      storageService,
      workbook,
      next.sheetId,
      next.cellId,
      rolesByKey[key] || 'derived',
    );
    if (!cell) continue;
    cellsByKey[key] = cell;

    const dependencySnapshot = parseDependencySnapshotValue(cell.versionInfo.dependencySignature);
    const dependencyCells = Array.isArray(dependencySnapshot && dependencySnapshot.cells)
      ? dependencySnapshot.cells
      : [];
    dependencyCells.forEach((entry) => {
      const ref = normalizePortableSnapshotCellRef(entry);
      if (ref) enqueueCell(ref.sheetId, ref.cellId, 'derived');
    });
    const staticMentionRefs = collectPortableSnapshotMentionRefs(
      workbook,
      getCellSourceText(cell),
      next.sheetId,
    );
    staticMentionRefs.forEach((ref) => {
      if (ref) enqueueCell(ref.sheetId, ref.cellId, 'derived');
    });
    const attachmentCells = Array.isArray(dependencySnapshot && dependencySnapshot.attachments)
      ? dependencySnapshot.attachments
      : [];
    attachmentCells.forEach((entry) => {
      const ref = normalizePortableSnapshotCellRef(entry);
      if (!ref) return;
      attachmentKeys.add(buildPortableSnapshotCellKey(ref.sheetId, ref.cellId));
      enqueueCell(ref.sheetId, ref.cellId, 'resource');
    });
    (Array.isArray(dependencySnapshot && dependencySnapshot.namedRefs)
      ? dependencySnapshot.namedRefs
      : []
    ).forEach((name) => {
      const normalizedName = String(name || '').trim();
      if (normalizedName) namedRefNames.add(normalizedName);
    });
    (Array.isArray(dependencySnapshot && dependencySnapshot.channelLabels)
      ? dependencySnapshot.channelLabels
      : []
    ).forEach((label) => {
      const normalizedLabel = String(label || '').trim();
      if (normalizedLabel) channelLabels.add(normalizedLabel);
    });
    const role = String(rolesByKey[key] || cell.role || '').trim();
    const snapshotSource = getCellSourceText(cell).trim();
    const isRuntimeDefinitionOutputCell =
      (role === 'output' || role === 'definition') &&
      /^=NEWFORMULA\s*\(/i.test(snapshotSource);
    if (
      !dependencySnapshot &&
      /^=/.test(snapshotSource) &&
      staticMentionRefs.length === 0 &&
      !isRuntimeDefinitionOutputCell
    ) {
      warnings.push({
        code: 'dependency-signature-missing',
        sheetId: next.sheetId,
        cellId: next.cellId,
        role,
      });
    }
  }

  const namedCells = workbook && workbook.namedCells && typeof workbook.namedCells === 'object'
    ? workbook.namedCells
    : {};
  const namedRefs = {};
  Array.from(namedRefNames).forEach((name) => {
    if (Object.prototype.hasOwnProperty.call(namedCells, name)) {
      namedRefs[name] = namedCells[name];
    }
  });
  const tabsById = {};
  (Array.isArray(workbook && workbook.tabs) ? workbook.tabs : []).forEach((tab) => {
    const tabId = String(tab && tab.id ? tab.id : '').trim();
    if (!tabId) return;
    const hasCells = Object.keys(cellsByKey).some((key) => key.startsWith(`${tabId}:`));
    if (!hasCells) return;
    tabsById[tabId] = {
      id: tabId,
      name: String(tab.name || tabId).trim(),
      type: String(tab.type || 'sheet').trim(),
    };
  });

  return {
    version: 1,
    snapshotFormatVersion: 1,
    complete: warnings.length === 0,
    cells: Object.keys(cellsByKey)
      .sort()
      .map((key) => cellsByKey[key]),
    tabs: Object.keys(tabsById)
      .sort()
      .map((key) => tabsById[key]),
    namedRefs,
    channels: Array.from(channelLabels).sort().map((label) => ({ label })),
    attachments: Array.from(attachmentKeys).sort().map((key) => {
      const [sheetId, cellId] = key.split(':');
      return { sheetId, cellId };
    }),
    inputs: inputRefs
      .map((entry, index) => {
        const ref = normalizePortableSnapshotCellRef(entry, source.sheetId);
        return ref ? { ...ref, index } : null;
      })
      .filter(Boolean),
    outputs: outputRefs.map((entry) => ({ ...entry })),
    warnings,
  };
}

function assertPortableWorkbookSnapshotIsComplete(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const warnings = Array.isArray(source.warnings) ? source.warnings : [];
  if (!warnings.length && source.complete !== false) return;
  const labels = warnings
    .map((warning) => {
      const item = warning && typeof warning === 'object' ? warning : {};
      const code = String(item.code || 'portable-snapshot-warning').trim();
      const sheetId = String(item.sheetId || '').trim();
      const cellId = String(item.cellId || '').trim().toUpperCase();
      return sheetId && cellId ? `${code} at ${sheetId}!${cellId}` : code;
    })
    .filter(Boolean);
  throw new AppError(
    'virtual-formula-portable-snapshot-incomplete',
    labels.length
      ? `Cannot export a self-contained formula: ${labels.join('; ')}`
      : 'Cannot export a self-contained formula because the portable workbook snapshot is incomplete',
  );
}

function buildRuntimeFileDependencyOptionMap(value) {
  const result = {};
  const entries =
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value).map((key) => ({
          id: key,
          mode: value[key],
        }))
      : Array.isArray(value)
        ? value
        : [];
  entries.forEach((entry) => {
    const source = entry && typeof entry === 'object' ? entry : {};
    const id = String(source.id || '').trim();
    if (!id) return;
    const mode = String(source.mode || '').trim().toLowerCase();
    result[id] = mode === 'install' ? 'install' : 'bundle';
  });
  return result;
}

function parseDependencySnapshotValue(value) {
  if (!value) return null;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value;
  }
  try {
    const parsed = JSON.parse(String(value || ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function isAIPromptSourceValue(rawValue, metaValue) {
  const raw = String(rawValue || '').trim();
  if (!raw) return false;
  return !!getAIResultMode(raw, metaValue);
}

function isRuntimePendingPlaceholderValue(value) {
  return isRuntimePendingPlaceholder(value);
}

async function collectAttachmentDependencyEntries(
  formulaEngine,
  storageService,
  initialSnapshot,
) {
  const results = [];
  const seenAttachmentKeys = new Set();
  const seenCellKeys = new Set();
  const pendingSnapshots = [parseDependencySnapshotValue(initialSnapshot) || {}];

  const queueCellSnapshot = async (sheetId, cellId) => {
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedSheetId || !normalizedCellId) return;
    const cellKey = `${normalizedSheetId}:${normalizedCellId}`;
    if (seenCellKeys.has(cellKey)) return;
    seenCellKeys.add(cellKey);

    const rawValue = storageService.getCellValue(normalizedSheetId, normalizedCellId);
    const computedValue = storageService.getCellComputedValue(
      normalizedSheetId,
      normalizedCellId,
    );
    const attachment =
      parseAttachmentSourceValue(computedValue) ||
      parseAttachmentSourceValue(rawValue);
    if (attachment && !seenAttachmentKeys.has(cellKey)) {
      seenAttachmentKeys.add(cellKey);
      results.push({
        sheetId: normalizedSheetId,
        cellId: normalizedCellId,
        attachment,
      });
    }

    let snapshot = parseDependencySnapshotValue(
      storageService.getCellVersionInfo(normalizedSheetId, normalizedCellId).dependencySignature,
    );
    if (
      !snapshot &&
      rawValue &&
      (getAIResultMode(rawValue, storageService.getCellMeta(normalizedSheetId, normalizedCellId)) ||
        /^=/.test(String(rawValue || '').trim()))
    ) {
      const dependencyCollector = createDependencyCollector();
      try {
        await evaluateCellWithSearchEmbeddings(
          formulaEngine,
          storageService,
          normalizedSheetId,
          normalizedCellId,
          {},
          {
            forceRefreshAI: false,
            channelPayloads: {},
            dependencyCollector,
            runtimeMeta: {},
          },
        );
        snapshot = dependencyCollector.snapshot();
      } catch (_error) {
        snapshot = null;
      }
    }
    if (snapshot) pendingSnapshots.push(snapshot);
  };

  while (pendingSnapshots.length) {
    const snapshot = parseDependencySnapshotValue(pendingSnapshots.shift()) || {};
    const attachments = Array.isArray(snapshot.attachments) ? snapshot.attachments : [];
    for (let index = 0; index < attachments.length; index += 1) {
      const entry = attachments[index] && typeof attachments[index] === 'object'
        ? attachments[index]
        : {};
      await queueCellSnapshot(entry.sheetId, entry.cellId);
    }

    const cells = Array.isArray(snapshot.cells) ? snapshot.cells : [];
    for (let index = 0; index < cells.length; index += 1) {
      const entry = cells[index] && typeof cells[index] === 'object' ? cells[index] : {};
      await queueCellSnapshot(entry.sheetId, entry.cellId);
    }
  }

  return results;
}

async function collectRuntimeFormulaFileDependencies(formulaEngine, storageService, definition) {
  const source = definition && typeof definition === 'object' ? definition : null;
  if (!source) return [];

  const dependencyCollector = createDependencyCollector();
  if (source.output && typeof source.output === 'object') {
    const output = source.output;
    const outputKind = String(output.kind || '').trim().toLowerCase();
    const outputSheetId = String(output.sheetId || source.sheetId || '').trim();
    const outputCellId = String(
      outputKind === WORKBOOK_OBJECT_KINDS.CELL
        ? output.cellId || ''
        : outputKind === WORKBOOK_OBJECT_KINDS.REGION &&
            formulaEngine &&
            typeof formulaEngine.findVirtualFormulaRegionSpillSource === 'function'
          ? formulaEngine.findVirtualFormulaRegionSpillSource(source)
          : '',
    )
      .trim()
      .toUpperCase();
    if (outputSheetId && outputCellId) {
      try {
        await evaluateCellWithSearchEmbeddings(
          formulaEngine,
          storageService,
          outputSheetId,
          outputCellId,
          {},
          {
            forceRefreshAI: false,
            channelPayloads: {},
            dependencyCollector,
            runtimeMeta: {},
          },
        );
      } catch (_error) {
        // Best effort only; export can still proceed without dependency hints.
      }
    }
  }

  const dependencyEntries = await collectAttachmentDependencyEntries(
    formulaEngine,
    storageService,
    dependencyCollector.snapshot(),
  );
  const directInputEntries = [];
  const runtimeInputs = Array.isArray(source.inputs) ? source.inputs : [];
  for (let index = 0; index < runtimeInputs.length; index += 1) {
    const entry = runtimeInputs[index] && typeof runtimeInputs[index] === 'object'
      ? runtimeInputs[index]
      : {};
    const sheetId = String(entry.sheetId || source.sheetId || '').trim();
    const cellId = String(entry.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) continue;
    const attachment =
      parseAttachmentSourceValue(storageService.getCellComputedValue(sheetId, cellId)) ||
      parseAttachmentSourceValue(storageService.getCellValue(sheetId, cellId));
    if (!attachment) continue;
    directInputEntries.push({
      sheetId,
      cellId,
      attachment,
    });
  }
  const seen = new Set();
  const results = [];
  const attachmentEntries = dependencyEntries.concat(directInputEntries);
  for (let index = 0; index < attachmentEntries.length; index += 1) {
    const entry = attachmentEntries[index] && typeof attachmentEntries[index] === 'object'
      ? attachmentEntries[index]
      : {};
    const sheetId = String(entry.sheetId || '').trim();
    const cellId = String(entry.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) continue;
    const depKey = `${sheetId}:${cellId}`;
    if (seen.has(depKey)) continue;
    seen.add(depKey);
    const attachment =
      entry.attachment && typeof entry.attachment === 'object'
        ? entry.attachment
        : (
            parseAttachmentSourceValue(storageService.getCellComputedValue(sheetId, cellId)) ||
            parseAttachmentSourceValue(storageService.getCellValue(sheetId, cellId))
          );
    if (!attachment) continue;
    const content = String(
      attachment.content ||
        (attachment.contentArtifactId
          ? await getArtifactText(String(attachment.contentArtifactId || '').trim())
          : ''),
    );
    results.push({
      id: `file-${results.length + 1}`,
      sheetId,
      cellId,
      name: String(attachment.name || cellId || `File ${results.length + 1}`).trim(),
      mimeType: String(attachment.type || '').trim(),
      content,
      description: `${sheetId}!${cellId}`,
      bundlePayload: {
        kind: 'attachment-bundle',
        name: String(attachment.name || cellId || `File ${results.length + 1}`).trim(),
        mimeType: String(attachment.type || '').trim(),
        content,
      },
    });
  }
  return results;
}

function applyRuntimeFileDependencyPackaging(definition, fileDependencies, optionMap, resourceMetadataMap = {}) {
  const source = definition && typeof definition === 'object' ? definition : {};
  const sourceDefaults =
    source.defaults && typeof source.defaults === 'object'
      ? source.defaults
      : {};
  const sourceInputs = Array.isArray(source.inputs) ? source.inputs : [];
  const sourceRuntimeInputCells = Array.isArray(sourceDefaults.runtimeInputCells)
    ? sourceDefaults.runtimeInputCells
    : [];
  const sourcePortableInputRefs = Array.isArray(sourceDefaults.portableInputRefs)
    ? sourceDefaults.portableInputRefs
    : [];
  const nextDefinition = {
    ...source,
    inputs: sourceInputs.slice(),
    resourceRoles: [],
    bundledResources: [],
    defaults: {
      ...sourceDefaults,
      runtimeInputCells: sourceRuntimeInputCells.slice(),
      portableInputRefs: sourcePortableInputRefs.slice(),
    },
  };
  nextDefinition.defaults.runtimeResourceCells = [];

  const resourceCellKeys = new Set(
    (Array.isArray(fileDependencies) ? fileDependencies : [])
      .map((dependency) => {
        const item = dependency && typeof dependency === 'object' ? dependency : {};
        const sheetId = String(item.sheetId || '').trim();
        const cellId = String(item.cellId || '').trim().toUpperCase();
        return sheetId && cellId ? `${sheetId}:${cellId}` : '';
      })
      .filter(Boolean),
  );

  if (resourceCellKeys.size) {
    const keptIndexes = [];
    nextDefinition.inputs = sourceInputs.filter((_entry, index) => {
      const runtimeCell =
        sourceRuntimeInputCells[index] && typeof sourceRuntimeInputCells[index] === 'object'
          ? sourceRuntimeInputCells[index]
          : {};
      const sheetId = String(runtimeCell.sheetId || '').trim();
      const cellId = String(runtimeCell.cellId || '').trim().toUpperCase();
      if (sheetId && cellId && resourceCellKeys.has(`${sheetId}:${cellId}`)) {
        return false;
      }
      keptIndexes.push(index);
      return true;
    });
    nextDefinition.defaults.runtimeInputCells = keptIndexes.map((index) => sourceRuntimeInputCells[index]);
    nextDefinition.defaults.portableInputRefs = keptIndexes.map((index) => sourcePortableInputRefs[index]);
  }

  (Array.isArray(fileDependencies) ? fileDependencies : []).forEach((dependency) => {
    const item = dependency && typeof dependency === 'object' ? dependency : {};
    const id = String(item.id || '').trim();
    const sheetId = String(item.sheetId || '').trim();
    const cellId = String(item.cellId || '').trim().toUpperCase();
    if (!id || !sheetId || !cellId) return;
    const metadata =
      resourceMetadataMap && typeof resourceMetadataMap[id] === 'object'
        ? resourceMetadataMap[id]
        : {};
    const resolvedName = String(metadata.name || item.name || item.cellId || id).trim();
    const resolvedDescription = String(
      metadata.description || `Provide a file for ${String(item.description || `${sheetId}!${cellId}`).trim()}`,
    ).trim();
    const mode = optionMap[id] === 'install' ? 'install' : 'bundle';
    nextDefinition.defaults.runtimeResourceCells.push({
      roleId: id,
      sheetId,
      cellId,
      mode,
    });
    if (mode === 'install') {
      nextDefinition.resourceRoles.push({
        id,
        label: resolvedName,
        kind: WORKBOOK_SIGNAL_KINDS.RESOURCE,
        required: true,
        multiplicity: 'one',
        bindingMode: 'cell-attachment',
        acceptedMimeTypes: [],
        capabilities: [],
        schema: [],
        description: resolvedDescription,
      });
      return;
    }
    nextDefinition.bundledResources.push({
      id,
      name: resolvedName,
      mimeType: 'application/vnd.metacells.attachment-bundle+json',
      encoding: 'utf8',
      content: JSON.stringify(item.bundlePayload || {}),
      description: resolvedDescription,
    });
  });

  return nextDefinition;
}

function buildInjectedAttachmentSourceValueFromBundle(resource) {
  const bundled = resource && typeof resource === 'object' ? resource : {};
  let payload = {};
  try {
    payload = JSON.parse(String(bundled.content || '{}'));
  } catch (_error) {
    payload = {};
  }
  return buildAttachmentSourceValue({
    name: String(payload.name || bundled.name || 'attachment').trim(),
    type: String(payload.mimeType || bundled.mimeType || '').trim(),
    content: String(payload.content || '').trim(),
  });
}

function findInstallationBindingByRoleId(installation, roleId) {
  const bindings = Array.isArray(installation && installation.bindingEntries)
    ? installation.bindingEntries
    : [];
  return (
    bindings.find(
      (entry) => String(entry && entry.roleId ? entry.roleId : '').trim() === String(roleId || '').trim(),
    ) || null
  );
}

async function applyRuntimeFileDependencyBindings({
  templateWorkbook,
  invocationWorkbook,
  definition,
  installation,
  snapshotResources,
}) {
  const workbook =
    templateWorkbook && typeof templateWorkbook === 'object'
      ? templateWorkbook
      : {};
  const defaults =
    definition &&
    definition.defaults &&
    typeof definition.defaults === 'object'
      ? definition.defaults
      : {};
  const resourceCells = Array.isArray(defaults.runtimeResourceCells)
    ? defaults.runtimeResourceCells
    : [];
  const bundledResources = Array.isArray(definition && definition.bundledResources)
    ? definition.bundledResources
    : [];
  const runSnapshotResources = Array.isArray(snapshotResources) ? snapshotResources : [];
  let hasWorkbookMutation = false;

  for (const entry of resourceCells) {
    const roleId = String(entry && entry.roleId ? entry.roleId : '').trim();
    const sheetId = String(entry && entry.sheetId ? entry.sheetId : '').trim();
    const cellId = String(entry && entry.cellId ? entry.cellId : '').trim().toUpperCase();
    if (!roleId || !sheetId || !cellId) continue;
    const bundled = bundledResources.find(
      (item) => String(item && item.id ? item.id : '').trim() === roleId,
    );
    let nextSource = '';
    if (bundled) {
      nextSource = buildInjectedAttachmentSourceValueFromBundle(bundled);
    } else {
      const snapshotResource = runSnapshotResources.find(
        (item) => String(item && item.roleId ? item.roleId : '').trim() === roleId,
      );
      const snapshotCell =
        snapshotResource && snapshotResource.cell && typeof snapshotResource.cell === 'object'
          ? snapshotResource.cell
          : null;
      if (snapshotCell) {
        const existing = getWorkbookCellRecord(workbook, sheetId, cellId);
        const existingSourceVersion = Math.max(
          Number(existing && existing.sourceVersion) || 0,
          Number(existing && existing.version) || 0,
          Number(existing && existing.computedVersion) || 0,
          Number(existing && existing.dependencyVersion) || 0,
        );
        const nextSourceVersion = Math.max(1, existingSourceVersion + 1);
        await setWorkbookCellRecordCompact(
          workbook,
          sheetId,
          cellId,
          {
            ...(existing && typeof existing === 'object' ? existing : {}),
            ...snapshotCell,
            source: String(getCellSourceText(snapshotCell) || '').trim(),
            sourceVersion: nextSourceVersion,
            version: nextSourceVersion,
            computedVersion: nextSourceVersion,
            dependencyVersion: nextSourceVersion,
            dependencySignature: '',
          },
          {
            sheetDocumentId: String(installation && installation.sheetDocumentId ? installation.sheetDocumentId : ''),
            scope: 'runtime-file-binding-snapshot',
          },
        );
        hasWorkbookMutation = true;
        continue;
      }
      const binding = findInstallationBindingByRoleId(installation, roleId);
      const localSheetId = String(binding && binding.localSheetId ? binding.localSheetId : '').trim();
      const localCellId = String(binding && binding.localCellId ? binding.localCellId : '').trim().toUpperCase();
      if (localSheetId && localCellId) {
        const localRecord = getWorkbookCellRecord(invocationWorkbook, localSheetId, localCellId);
        if (localRecord && typeof localRecord === 'object') {
          const existing = getWorkbookCellRecord(workbook, sheetId, cellId);
          const existingSourceVersion = Math.max(
            Number(existing && existing.sourceVersion) || 0,
            Number(existing && existing.version) || 0,
            Number(existing && existing.computedVersion) || 0,
            Number(existing && existing.dependencyVersion) || 0,
          );
          const nextSourceVersion = Math.max(1, existingSourceVersion + 1);
          await setWorkbookCellRecordCompact(
            workbook,
            sheetId,
            cellId,
            {
              ...(existing && typeof existing === 'object' ? existing : {}),
              ...localRecord,
              source: String(getCellSourceText(localRecord) || '').trim(),
              sourceVersion: nextSourceVersion,
              version: nextSourceVersion,
              computedVersion: nextSourceVersion,
              dependencyVersion: nextSourceVersion,
              dependencySignature: '',
            },
            {
              sheetDocumentId: String(installation && installation.sheetDocumentId ? installation.sheetDocumentId : ''),
              scope: 'runtime-file-binding',
            },
          );
          hasWorkbookMutation = true;
          continue;
        }
        nextSource = String(getCellSourceText(localRecord) || '').trim();
      }
    }
    const nextAttachmentSource = parseAttachmentSourceValue(nextSource)
      ? nextSource
      : '';
    await setWorkbookCellSourceCompact(
      workbook,
      sheetId,
      cellId,
      nextAttachmentSource,
      {
        sheetDocumentId: String(installation && installation.sheetDocumentId ? installation.sheetDocumentId : ''),
        scope: 'runtime-file-binding',
      },
    );
    hasWorkbookMutation = true;
  }

  if (hasWorkbookMutation) {
    workbook.dependencyGraph = {
      byCell: {},
      dependentsByCell: {},
      dependentsByNamedRef: {},
      dependentsByChannel: {},
      dependentsByAttachment: {},
      meta: {
        authoritative: false,
        version: 1,
        repairedAt: '',
        reason: 'runtime-file-binding',
      },
    };
  }
}

function stripWorkbookRuntimeStateForDocumentPersist(workbookValue) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const nextWorkbook = {
    ...workbook,
    caches: {},
    sheets: {},
  };
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};

  Object.keys(sheets).forEach((sheetId) => {
    const sourceSheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object'
        ? sheets[sheetId]
        : {};
    const sourceCells =
      sourceSheet.cells && typeof sourceSheet.cells === 'object'
        ? sourceSheet.cells
        : {};
    const nextCells = {};

    Object.keys(sourceCells).forEach((cellId) => {
      const normalizedCellId = String(cellId || '').toUpperCase();
      const normalized = normalizeDocumentPersistCellRecord(sourceCells[cellId]);
      if (!normalized) return;
      nextCells[normalizedCellId] = normalized;
    });

    nextWorkbook.sheets[sheetId] = {
      ...sourceSheet,
      cells: nextCells,
    };
  });

  nextWorkbook.dependencyGraph = {
    byCell: {},
    dependentsByCell: {},
    dependentsByNamedRef: {},
    dependentsByChannel: {},
    dependentsByAttachment: {},
    meta: {
      authoritative: false,
      version: 1,
      repairedAt: '',
      reason: 'document-persist',
    },
  };
  return nextWorkbook;
}

export function workbookMentionsChannel(workbookValue, channelLabel) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const target = normalizeChannelLabel(channelLabel);
  if (!target) return false;

  return listWorkbookCellEntries(workbook).some(({ cell }) => {
      const source = getCellSourceText(cell);
      if (!source) return false;
      const labels = extractChannelMentionLabels(source);
      return labels.indexOf(target) !== -1;
  });
}

function addNormalizedChannelLabel(target, label) {
  const normalized = normalizeChannelLabel(label);
  if (normalized) target.add(normalized);
}

function collectChannelLabelsForWorkbookTargets(workbookValue, targetCellMap = null) {
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const labels = new Set();
  const targetMap =
    targetCellMap && typeof targetCellMap === 'object' ? targetCellMap : null;
  if (!targetMap) {
    listWorkbookCellEntries(workbook).forEach(({ cell }) => {
      extractChannelMentionLabels(getCellSourceText(cell)).forEach((label) =>
        addNormalizedChannelLabel(labels, label),
      );
    });
    return Array.from(labels);
  }

  const storage = new WorkbookStorageAdapter(workbook, {
    sheetDocumentId: String(workbook && workbook._id ? workbook._id : ''),
  });
  Object.keys(targetMap).forEach((sheetId) => {
    const cells = targetMap[sheetId] && typeof targetMap[sheetId] === 'object'
      ? targetMap[sheetId]
      : {};
    Object.keys(cells).forEach((cellId) => {
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedCellId) return;
      const cell = getWorkbookCellRecord(workbook, sheetId, normalizedCellId);
      extractChannelMentionLabels(getCellSourceText(cell)).forEach((label) =>
        addNormalizedChannelLabel(labels, label),
      );
      const dependencies = storage.getCellDependencies(sheetId, normalizedCellId);
      (Array.isArray(dependencies && dependencies.channelLabels)
        ? dependencies.channelLabels
        : []
      ).forEach((entry) =>
        addNormalizedChannelLabel(
          labels,
          entry && typeof entry === 'object' ? entry.label : entry,
        ),
      );
    });
  });
  return Array.from(labels);
}

async function getActiveChannelPayloadMapForWorkbookTargets(
  workbookValue,
  targetCellMap = null,
  contextOrOptions = null,
) {
  if (!targetCellMap) {
    return getActiveChannelPayloadMap(contextOrOptions);
  }
  const labels = collectChannelLabelsForWorkbookTargets(workbookValue, targetCellMap);
  return getActiveChannelPayloadMap({
    ...(contextOrOptions && typeof contextOrOptions === 'object'
      ? contextOrOptions
      : {}),
    labels,
  });
}

function stripJsonFences(text) {
  const source = String(text == null ? '' : text).trim();
  if (!source) return '';
  const fenced = source.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? String(fenced[1] || '').trim() : source;
}

function parseBatchAIResponse(text) {
  return JSON.parse(stripJsonFences(text));
}

function buildChannelBatchSystemPrompt() {
  return [
    'Return only valid JSON.',
    'Return a JSON array with one item per jobId.',
    'Do not include markdown, prose, or code fences.',
    'Each object must include jobId and formulaKind.',
    'For ask formulas return {"jobId":"...","formulaKind":"ask","value":"..."}.',
    'For list formulas return {"jobId":"...","formulaKind":"list","items":["..."]}.',
    'For table formulas return {"jobId":"...","formulaKind":"table","rows":[["..."]]}',
    'Keep every provided jobId exactly unchanged.',
  ].join(' ');
}

function collectChannelBatchTasks(
  sheetDocumentId,
  workbook,
  channelLabel,
  channelPayloads,
  options = {},
) {
  const adapter = new WorkbookStorageAdapter(workbook, {
    sheetDocumentId: String(sheetDocumentId || ''),
  });
  const storageService = new StorageService(adapter);
  const aiService = new AIService(storageService, () => {}, {
    sheetDocumentId,
    getActiveSheetId: () => '',
  });
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildWorkbookCellIds(workbook),
  );
  const target = normalizeChannelLabel(channelLabel);
  const historyOnly = !!(options && options.historyOnly);
  if (historyOnly) {
    return { tasks: [], storageService, formulaEngine };
  }
  const tasks = [];
  listWorkbookSheetIds(workbook).forEach((sheetId) => {
    listWorkbookSheetCellEntries(workbook, sheetId).forEach(({ cellId, cell }) => {
      const source = getCellSourceText(cell);
      if (!source) return;
      const aiResultMode = getAIResultMode(source, cell && cell.meta ? cell.meta : null);
      const listSpec =
        aiResultMode === FORMULA_RESULT_KINDS.LIST
          ? formulaEngine.parseListShortcutSpec(source)
          : null;
      const formulaKind = aiResultMode === CONTENT_KINDS.VALUE
        ? FORMULA_RESULT_KINDS.ASK
        : aiResultMode === FORMULA_RESULT_KINDS.LIST
          ? FORMULA_RESULT_KINDS.LIST
          : aiResultMode === FORMULA_RESULT_KINDS.TABLE
            ? FORMULA_RESULT_KINDS.TABLE
            : '';
      if (!formulaKind) return;
      if (extractChannelMentionLabels(source).indexOf(target) === -1) return;

      let promptTemplate = '';
      let count = null;
      let colsLimit = null;
      let rowsLimit = null;
      let includeAttachments = false;
      if (formulaKind === FORMULA_RESULT_KINDS.ASK) {
        const askSpec =
          typeof formulaEngine.parseFormulaDisplayPlaceholder === 'function'
            ? formulaEngine.parseFormulaDisplayPlaceholder(
                source.charAt(0) === '=' ? source.substring(1) : source,
              )
            : {
                content: source.charAt(0) === '=' ? source.substring(1) : source,
              };
        promptTemplate = formulaEngine.normalizeQueuedPromptTemplate(
          askSpec && askSpec.content
            ? askSpec.content
            : source.charAt(0) === '='
              ? source.substring(1)
              : source,
        );
      } else if (formulaKind === FORMULA_RESULT_KINDS.LIST) {
        promptTemplate = listSpec && listSpec.prompt ? listSpec.prompt : '';
        count = 5;
        includeAttachments = !!(listSpec && listSpec.includeAttachments);
      } else if (formulaKind === FORMULA_RESULT_KINDS.TABLE) {
        const spec = formulaEngine.parseTablePromptSpec(source);
        promptTemplate = spec && spec.prompt ? spec.prompt : '';
        colsLimit = spec && spec.cols ? spec.cols : null;
        rowsLimit = spec && spec.rows ? spec.rows : null;
      }
      if (!promptTemplate) return;

      const prepared = formulaEngine.prepareAIPrompt(
        sheetId,
        promptTemplate,
        {},
        { channelPayloads, includeChannelAttachments: includeAttachments },
      );
      tasks.push({
        jobId: `${sheetId}:${String(cellId || '').toUpperCase()}:${formulaKind}`,
        sheetId,
        cellId: String(cellId || '').toUpperCase(),
        formulaKind,
        promptTemplate,
        prompt: prepared.userPrompt,
        systemPrompt: prepared.systemPrompt,
        attachmentLinks: Array.isArray(prepared.attachmentLinks)
          ? prepared.attachmentLinks
          : [],
        count,
        colsLimit,
        rowsLimit,
        includeAttachments,
        filterMode: 'pass-through',
        expectedFields: [],
      });
    });
  });

  return { tasks, storageService, formulaEngine };
}

async function runChannelBatchForWorkbook({
  sheetDocumentId,
  workbook,
  channelLabel,
  channelPayloads,
  historyOnly = false,
}) {
  const collected = collectChannelBatchTasks(
    sheetDocumentId,
    workbook,
    channelLabel,
    channelPayloads,
    { historyOnly },
  );
  const tasks = collected.tasks;
  if (!tasks.length) return workbook;

  const target = normalizeChannelLabel(channelLabel);
  const storageService = collected.storageService;
  const formulaEngine = collected.formulaEngine;
  const currentPayload =
    channelPayloads && channelPayloads[target] ? channelPayloads[target] : null;
  const currentEventId =
    currentPayload && (currentPayload.eventId || currentPayload._id)
      ? String(currentPayload.eventId || currentPayload._id)
      : '';
  const batchedTasks = tasks.slice();

  if (batchedTasks.length) {
    const messages = [];
    const uniqueSystemPrompts = batchedTasks
    .map((task) => String(task.systemPrompt || '').trim())
    .filter(Boolean)
    .filter((value, index, array) => array.indexOf(value) === index);
    if (uniqueSystemPrompts.length) {
      messages.push({
        role: 'system',
        content: uniqueSystemPrompts.join('\n\n'),
      });
    }
    messages.push({ role: 'system', content: buildChannelBatchSystemPrompt() });
    messages.push({
      role: 'user',
      content: JSON.stringify(
        batchedTasks.map((task) => ({
          jobId: task.jobId,
          formulaKind: task.formulaKind,
          prompt: task.prompt,
          count: task.count,
          colsLimit: task.colsLimit,
          rowsLimit: task.rowsLimit,
        })),
      ),
    });

    // Intentional sync wait: channel-batch computes materialized values for the
    // current server-side workbook mutation and still needs the final AI payload
    // in-process before it can persist the derived cell updates.
    const responseText = await enqueueAIChatRequest(
      messages,
      {
        sheetDocumentId,
        activeSheetId: '',
        sourceCellId: `channel-batch:${target}`,
        formulaKind: 'channel-batch',
        queueIdentity: `${sheetDocumentId}:channel-batch:${target}`,
        dependencies: [{ kind: WORKBOOK_SIGNAL_KINDS.CHANNEL, label: target }],
      },
      { timeoutMs: 180000 },
    );

    const parsed = parseBatchAIResponse(responseText);
    const byJobId = {};
    (Array.isArray(parsed) ? parsed : []).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const jobId = String(item.jobId || '');
      if (!jobId) return;
      byJobId[jobId] = item;
    });

    batchedTasks.forEach((task) => {
      const item = byJobId[task.jobId];
      if (!item) return;
      const previousProcessed =
        storageService.getCellProcessedChannelEventIds(
          task.sheetId,
          task.cellId,
        ) || {};
      const shouldAppend = !!(
        previousProcessed[target] &&
        currentEventId &&
        previousProcessed[target] !== currentEventId
      );

      if (task.formulaKind === FORMULA_RESULT_KINDS.ASK) {
        let value = String(item.value == null ? '' : item.value);
        const markdown = buildAttachmentLinksMarkdown(task.attachmentLinks);
        if (markdown) {
          value = value ? `${value}\n\n${markdown}` : markdown;
        }
        storageService.setComputedCellValue(
          task.sheetId,
          task.cellId,
          value,
          'resolved',
          '',
        );
      } else if (task.formulaKind === FORMULA_RESULT_KINDS.LIST) {
        const values = Array.isArray(item.items)
          ? item.items
              .map((entry) => String(entry == null ? '' : entry))
              .filter(
                (entry) =>
                  entry.trim() !== '' && !isAIControlCancellationMessage(entry),
              )
          : [];
        if (!values.length && Array.isArray(item.items) && item.items.length) {
          storageService.clearGeneratedCellsBySource(task.sheetId, task.cellId);
          return;
        }
        formulaEngine.spillMatrixToSheet(
          task.sheetId,
          task.cellId,
          values.map((value) => [value]),
          {
            preserveSourceCell: true,
            appendBelowExisting: shouldAppend,
          },
        );
        if (!shouldAppend) {
          storageService.clearGeneratedCellsBySource(task.sheetId, task.cellId);
          formulaEngine.fillUnderneathCells(
            task.sheetId,
            task.cellId,
            values,
            0,
          );
        } else {
          const source = formulaEngine.parseCellId(task.cellId);
          const existing =
            storageService.listGeneratedCellsBySource(
              task.sheetId,
              task.cellId,
            ) || [];
          let maxRow = source ? source.row : 0;
          existing.forEach((cellId) => {
            const parsedCell = formulaEngine.parseCellId(cellId);
            if (parsedCell && parsedCell.row > maxRow) maxRow = parsedCell.row;
          });
          const colLabel = source
            ? formulaEngine.columnIndexToLabel(source.col)
            : 'A';
          for (let i = 0; i < values.length; i += 1) {
            const targetCellId = `${colLabel}${maxRow + i + 1}`;
            storageService.setCellValue(task.sheetId, targetCellId, values[i], {
              generatedBy: task.cellId,
            });
          }
        }
      } else if (task.formulaKind === FORMULA_RESULT_KINDS.TABLE) {
        const rows = Array.isArray(item.rows)
          ? item.rows.filter((row) => {
              const rowValues = Array.isArray(row) ? row : [row];
              return !rowValues.some((value) =>
                isAIControlCancellationMessage(value),
              );
            })
          : [];
        if (!rows.length && Array.isArray(item.rows) && item.rows.length) {
          storageService.clearGeneratedCellsBySource(task.sheetId, task.cellId);
          return;
        }
        formulaEngine.spillMatrixToSheet(task.sheetId, task.cellId, rows, {
          preserveSourceCell: true,
          appendBelowExisting: shouldAppend,
        });
      }

      storageService.setCellRuntimeState(task.sheetId, task.cellId, {
        state: getCellStatusName(CELL_STATUSES.RESOLVED),
        error: '',
        lastProcessedChannelEventIds: currentEventId
          ? { [target]: currentEventId }
          : {},
      });
    });
  }

  return storageService.storage &&
    typeof storageService.storage.snapshot === 'function'
    ? storageService.storage.snapshot()
    : workbook;
}

export async function recomputeSheetsMentioningChannel(channelLabel) {
  const target = normalizeChannelLabel(channelLabel);
  const concurrency = 3;
  if (!target) {
    return { matched: 0, recomputed: 0 };
  }

  const channelPayloads = await getActiveChannelPayloadMap({ labels: [target] });
  const docs = await Sheets.find(
    {
      $or: [
        { channelLabelIndex: target },
        { channelLabelIndex: { $exists: false } },
      ],
    },
    { fields: { workbook: 1, runtimeWorkbook: 1, channelLabelIndex: 1 } },
  ).fetchAsync();
  let matched = 0;
  let recomputed = 0;
  let cursor = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, docs.length || 1)) },
    async () => {
      while (cursor < docs.length) {
        const i = cursor;
        cursor += 1;
        const doc = docs[i];
        const workbook = getMergedWorkbookFromSheetDocument(doc);
        const indexedLabels = Array.isArray(doc && doc.channelLabelIndex)
          ? doc.channelLabelIndex
              .map((label) => normalizeChannelLabel(label))
              .filter(Boolean)
          : [];
        const hasIndexedTarget = indexedLabels.indexOf(target) !== -1;
        if (!hasIndexedTarget && !workbookMentionsChannel(workbook, target)) continue;
        if (!hasIndexedTarget) {
          await updateSheetRuntimeFields(doc._id, {
            set: buildSheetChannelIndexFields(workbook),
          });
        }
        matched += 1;

        const tabs = Array.isArray(workbook.tabs) ? workbook.tabs : [];
        const defaultActiveSheetId =
          String(workbook.activeTabId || '') ||
          String(
            (tabs.find((tab) => tab && tab.type === WORKBOOK_OBJECT_KINDS.SHEET) || {}).id ||
              'sheet-1',
          );

        const computeResult = await computeSheetSnapshot({
          sheetDocumentId: doc._id,
          workbookData: workbook,
          activeSheetId: defaultActiveSheetId,
          channelPayloads,
          waitForPendingAI: false,
          changedSignals: [{ kind: WORKBOOK_SIGNAL_KINDS.CHANNEL, label: target }],
          persistWorkbook: async (nextWorkbook) => {
            await applyRuntimeWorkbookMutation({
              sheetDocumentId: doc._id,
              activeSheetId: defaultActiveSheetId,
              previousWorkbook: workbook,
              nextWorkbook,
              channelLabel: target,
              mutationPath: 'channel-refresh:compute-persist',
            });
          },
        });
        const nextWorkbook = await runChannelBatchForWorkbook({
          sheetDocumentId: doc._id,
          workbook:
            computeResult && computeResult.workbook
              ? computeResult.workbook
              : workbook,
          channelLabel: target,
          channelPayloads,
        });
        await applyRuntimeWorkbookMutation({
          sheetDocumentId: doc._id,
          activeSheetId: defaultActiveSheetId,
          previousWorkbook:
            computeResult && computeResult.workbook
              ? computeResult.workbook
              : workbook,
          nextWorkbook,
          channelLabel: target,
          mutationPath: 'channel-refresh:batch-persist',
        });
        recomputed += 1;
      }
    },
  );
  await Promise.all(workers);

  return { matched, recomputed };
}

registerVirtualFormulaRuntimeHooks({
  refreshRuntimeInvocation: refreshRuntimeVirtualFormulaInvocationContext,
  evaluateRuntimeCell: evaluateRuntimeVirtualFormulaCell,
  reconcileRuntimeAttachments: async (input = {}) => {
    const source = input && typeof input === 'object' ? input : {};
    return reconcilePendingAttachmentJobsForSheetDocument(
      String(source.sheetDocumentId || '').trim(),
      source.sheetDocument || null,
      source.workbook || {},
      source.targetCellMap || null,
    );
  },
});

function isConflictAppError(error) {
  return !!(
    error &&
    typeof error === 'object' &&
    String(error.error || '').trim().toLowerCase() === 'conflict'
  );
}

function logAIResultPatchReturn(reason, payload = {}) {
  try {
    console.log(
      JSON.stringify({
        scope: 'ai-result-patch',
        event: 'return_null',
        reason: String(reason || ''),
        ...payload,
      }),
    );
  } catch (_error) {
    // Ignore logging failures on hot result-apply paths.
  }
}

export function shouldAllowAIResultApplyWithMissingCurrentDependencyToken(runCheck) {
  const result = runCheck && typeof runCheck === 'object' ? runCheck : null;
  if (!result || result.current) return false;
  const reason = String(result.reason || '').trim();
  if (
    reason !== 'dependency-signature-mismatch' &&
    reason !== 'dependency-version-mismatch'
  ) {
    return false;
  }
  if (
    Number(result.expectedSourceVersion) &&
    Number(result.currentSourceVersion) &&
    Number(result.expectedSourceVersion) !== Number(result.currentSourceVersion)
  ) {
    return false;
  }
  if (
    String(result.expectedSourceHash || '') &&
    String(result.currentSourceHash || '') &&
    String(result.expectedSourceHash || '') !== String(result.currentSourceHash || '')
  ) {
    return false;
  }
  if (String(result.currentDependencySignature || '').trim()) return false;
  const expectedDependencyVersion = Number(result.expectedDependencyVersion) || 0;
  const currentDependencyVersion = Number(result.currentDependencyVersion) || 0;
  return (
    !currentDependencyVersion ||
    !expectedDependencyVersion ||
    currentDependencyVersion <= expectedDependencyVersion
  );
}

export function buildAppliedAIResultRuntimeToken(
  queueMeta,
  versionInfo,
  fallbackDependencySignature = '',
) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : {};
  const current =
    versionInfo && typeof versionInfo === 'object' ? versionInfo : {};
  const sourceVersion =
    Number(current.sourceVersion) || Number(current.version) || 0;
  const computedVersion = Math.max(
    sourceVersion,
    Number(current.computedVersion) || 0,
  );
  const acceptedDependencyVersion = Number(meta.dependencyVersion) || 0;
  const currentDependencyVersion = Number(current.dependencyVersion) || 0;
  const dependencyVersion = Math.max(
    sourceVersion,
    acceptedDependencyVersion,
    currentDependencyVersion,
  );
  const dependencySignature =
    String(current.dependencySignature || '') ||
    String(meta.dependencySignature || '') ||
    String(fallbackDependencySignature || '');
  return {
    computedVersion,
    dependencyVersion,
    dependencySignature,
  };
}

export function checkAsyncCellRunCurrentForWorkbook(
  workbook,
  queueMeta,
  options = {},
) {
  return checkCellRunTokenForWorkbook(workbook, queueMeta, options);
}

function recordAsyncContinuationProfileEvent(debugTraceId, step, meta, extra = {}) {
  const traceId = String(debugTraceId || '').trim();
  if (!traceId) return;
  const source = meta && typeof meta === 'object' ? meta : {};
  recordAIProfileEvent({
    traceId,
    source: 'aiServerAsyncContinuation',
    step: String(step || ''),
    sheetDocumentId: String(source.sheetDocumentId || ''),
    activeSheetId: String(source.sourceSheetId || source.activeSheetId || ''),
    sourceCellId: String(source.sourceCellId || ''),
    elapsedMs: Number.isFinite(Number(extra.elapsedMs)) ? Number(extra.elapsedMs) : null,
  }).catch(() => {});
}

function normalizeAsyncContinuationQueueMeta(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? { ...queueMeta } : null;
  if (!meta) return null;
  if (!meta.virtualFormula || typeof meta.virtualFormula !== 'object') {
    const queueIdentity = String(meta.queueIdentity || '').trim();
    const marker = ':vf:';
    const markerIndex = queueIdentity.indexOf(marker);
    if (markerIndex !== -1) {
      const rest = queueIdentity.slice(markerIndex + marker.length);
      const runId = String(rest.split(':')[0] || '').trim();
      if (runId) {
        meta.virtualFormula = {
          runId,
          statusText: String(meta.statusText || '').trim(),
        };
      }
    }
  }
  return meta;
}

async function continueAsyncCellRun(queueMeta, options = {}) {
  const normalizedMeta = normalizeAsyncContinuationQueueMeta(queueMeta);
  const opts = options && typeof options === 'object' ? options : {};
  if (
    !normalizedMeta ||
    !normalizedMeta.sheetDocumentId ||
    !normalizedMeta.activeSheetId ||
    !normalizedMeta.sourceCellId
  ) {
    return null;
  }

  const sheetDocumentId = String(normalizedMeta.sheetDocumentId || '').trim();
  const sourceSheetId = String(normalizedMeta.activeSheetId || '').trim();
  const sourceCellId = String(normalizedMeta.sourceCellId || '').trim().toUpperCase();
  const debugTraceId = String(opts.debugTraceId || '').trim();
  const startedAt = Date.now();
  if (!sheetDocumentId || !sourceSheetId || !sourceCellId) {
    return null;
  }

  if (debugTraceId) {
    debugLog('aiServerAsyncContinuation', '[ai-latency][server]', {
      traceId: debugTraceId,
      step: 'continueAsyncCellRun.start',
      elapsedMs: 0,
      sheetDocumentId,
      sourceSheetId,
      sourceCellId,
      reason: String(opts.computeReasonAI || 'async-result-apply'),
    });
    recordAsyncContinuationProfileEvent(
      debugTraceId,
      'continueAsyncCellRun.start',
      { sheetDocumentId, sourceSheetId, sourceCellId },
      { elapsedMs: 0 },
    );
  }

  const maxAttempts = Math.max(1, Number(opts.maxAttempts) || 3);
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const sheetDocument = await normalizeSheetDocument(sheetDocumentId);
      if (!sheetDocument) return null;
      let computeBaseRuntimeRevision =
        getRuntimeRevisionFromSheetDocument(sheetDocument);

      const persistedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
      const currentRunCheck = checkAsyncCellRunCurrentForWorkbook(
        persistedWorkbook,
        normalizedMeta,
        { sourceSheetId, sourceCellId },
      );
      if (!currentRunCheck.current) {
        debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
          traceId: debugTraceId,
          step: 'continueAsyncCellRun.skip_stale',
          elapsedMs: Date.now() - startedAt,
          attempt: attempt + 1,
          reason: currentRunCheck.reason,
          sheetDocumentId,
          sourceSheetId,
          sourceCellId,
          expectedSourceVersion: currentRunCheck.expectedSourceVersion,
          currentSourceVersion: currentRunCheck.currentSourceVersion,
        });
        return null;
      }
      const prepared = await (typeof opts.prepareWorkbook === 'function'
        ? opts.prepareWorkbook({
            sheetDocument,
            persistedWorkbook,
            sourceSheetId,
            sourceCellId,
          })
        : null);
      if (debugTraceId) {
        debugLog('aiServerAsyncContinuation', '[ai-latency][server]', {
          traceId: debugTraceId,
          step: 'continueAsyncCellRun.prepare.done',
          elapsedMs: Date.now() - startedAt,
          attempt: attempt + 1,
          prepared: !!prepared,
        });
        recordAsyncContinuationProfileEvent(
          debugTraceId,
          'continueAsyncCellRun.prepare.done',
          { sheetDocumentId, sourceSheetId, sourceCellId },
          { elapsedMs: Date.now() - startedAt },
        );
      }
      if (typeof opts.prepareWorkbook === 'function' && !prepared) {
        return null;
      }
      const workingWorkbook =
        prepared &&
        prepared.workbook &&
        typeof prepared.workbook === 'object'
          ? decodeWorkbookDocument(prepared.workbook)
          : decodeWorkbookDocument(persistedWorkbook);

      if (prepared && prepared.persistBeforeCompute === true) {
        const latestSheetDocument = await Sheets.findOneAsync(
          { _id: sheetDocumentId },
          { fields: { workbook: 1, runtimeWorkbook: 1, updatedAt: 1, runtimeUpdatedAt: 1 } },
        );
        const latestPersistedWorkbook = await hydrateWorkbookRuntimePayloads(
          getMergedWorkbookFromSheetDocument(latestSheetDocument),
        );
        const targetedWorkingWorkbook = buildTargetedSourceResultWorkbook(
          latestPersistedWorkbook,
          workingWorkbook,
          sourceSheetId,
          sourceCellId,
        );
        computeBaseRuntimeRevision =
          getRuntimeRevisionFromSheetDocument(latestSheetDocument) ||
          computeBaseRuntimeRevision;
        const mutationResult = await applyRuntimeWorkbookMutation({
          sheetDocumentId,
          activeSheetId: sourceSheetId,
          debugTraceId,
          previousWorkbook: latestPersistedWorkbook,
          nextWorkbook: targetedWorkingWorkbook,
          mutationPath: 'async-cell-run:persist-before-compute',
        });
        computeBaseRuntimeRevision = String(
          (mutationResult && mutationResult.runtimeRevision) ||
            computeBaseRuntimeRevision ||
            '',
        );
        if (debugTraceId) {
          debugLog('aiServerAsyncContinuation', '[ai-latency][server]', {
            traceId: debugTraceId,
            step: 'continueAsyncCellRun.persistBeforeCompute.done',
            elapsedMs: Date.now() - startedAt,
            attempt: attempt + 1,
          });
          recordAsyncContinuationProfileEvent(
            debugTraceId,
            'continueAsyncCellRun.persistBeforeCompute.done',
            { sheetDocumentId, sourceSheetId, sourceCellId },
            { elapsedMs: Date.now() - startedAt },
          );
        }
      }

      const hydratedWorkbook = await hydrateWorkbookRuntimePayloads(workingWorkbook);
      const preparedAppliedAIResults =
        prepared &&
        prepared.appliedAIResultsByCell &&
        typeof prepared.appliedAIResultsByCell === 'object'
          ? prepared.appliedAIResultsByCell
          : null;
      const continuationChangedSignals = buildCellCompletionDependencySignals(
        hydratedWorkbook,
        sourceSheetId,
        sourceCellId,
      );
      const channelPayloads =
        await getActiveChannelPayloadMapForWorkbookTargets(
          hydratedWorkbook,
          buildTargetCellMap(
            isDependencyGraphAuthoritative(hydratedWorkbook)
              ? hydratedWorkbook
              : rebuildWorkbookDependencyGraph(hydratedWorkbook),
            continuationChangedSignals,
          ),
        );
      await computeSheetSnapshot({
        sheetDocumentId,
        workbookData: hydratedWorkbook,
        activeSheetId: sourceSheetId,
        reloadWorkbookData: async () => {
          const latestSheetDocument = await Sheets.findOneAsync(
            { _id: sheetDocumentId },
            { fields: { workbook: 1, runtimeWorkbook: 1 } },
          );
          return hydrateWorkbookRuntimePayloads(
            getMergedWorkbookFromSheetDocument(latestSheetDocument),
          );
        },
        channelPayloads,
        forceRefreshAI: false,
        manualTriggerAI: false,
        computeReasonAI: String(opts.computeReasonAI || 'async-result-apply'),
        appliedAIResultsByCell:
          preparedAppliedAIResults ||
          (opts.appliedAIResultsByCell &&
          typeof opts.appliedAIResultsByCell === 'object'
            ? opts.appliedAIResultsByCell
            : null),
        waitForPendingAI: false,
        changedSignals: continuationChangedSignals,
        explicitTargetCellMap: null,
        persistWorkbook: async (nextWorkbook) => {
          const latestSheetDocument = await Sheets.findOneAsync(
            { _id: sheetDocumentId },
            { fields: { workbook: 1, runtimeWorkbook: 1, updatedAt: 1, runtimeUpdatedAt: 1 } },
          );
          const latestPersistedWorkbook = getMergedWorkbookFromSheetDocument(
            latestSheetDocument,
          );
          const protectedNextWorkbook = preserveAppliedAIResultCells(
            nextWorkbook,
            latestPersistedWorkbook,
            preparedAppliedAIResults ||
              (opts.appliedAIResultsByCell &&
              typeof opts.appliedAIResultsByCell === 'object'
                ? opts.appliedAIResultsByCell
                : null),
          );
          await applyRuntimeWorkbookMutation({
            sheetDocumentId,
            activeSheetId: sourceSheetId,
            debugTraceId,
            previousWorkbook: latestPersistedWorkbook,
            nextWorkbook: protectedNextWorkbook,
            mutationPath: 'async-cell-run:compute-persist',
          });
        },
      });
      if (debugTraceId) {
        debugLog('aiServerAsyncContinuation', '[ai-latency][server]', {
          traceId: debugTraceId,
          step: 'continueAsyncCellRun.compute.done',
          elapsedMs: Date.now() - startedAt,
          attempt: attempt + 1,
        });
        recordAsyncContinuationProfileEvent(
          debugTraceId,
          'continueAsyncCellRun.compute.done',
          { sheetDocumentId, sourceSheetId, sourceCellId },
          { elapsedMs: Date.now() - startedAt },
        );
      }

      if (typeof opts.onAfterSuccess === 'function') {
        await opts.onAfterSuccess({
          queueMeta: normalizedMeta,
          sourceSheetId,
          sourceCellId,
        });
        if (debugTraceId) {
          debugLog('aiServerAsyncContinuation', '[ai-latency][server]', {
            traceId: debugTraceId,
            step: 'continueAsyncCellRun.afterSuccess.done',
            elapsedMs: Date.now() - startedAt,
            attempt: attempt + 1,
          });
          recordAsyncContinuationProfileEvent(
            debugTraceId,
            'continueAsyncCellRun.afterSuccess.done',
            { sheetDocumentId, sourceSheetId, sourceCellId },
            { elapsedMs: Date.now() - startedAt },
          );
        }
      }
      if (debugTraceId) {
        debugLog('aiServerAsyncContinuation', '[ai-latency][server]', {
          traceId: debugTraceId,
          step: 'continueAsyncCellRun.done',
          elapsedMs: Date.now() - startedAt,
          attempt: attempt + 1,
        });
        recordAsyncContinuationProfileEvent(
          debugTraceId,
          'continueAsyncCellRun.done',
          { sheetDocumentId, sourceSheetId, sourceCellId },
          { elapsedMs: Date.now() - startedAt },
        );
      }
      return true;
    } catch (error) {
      lastError = error;
      if (debugTraceId) {
        debugLog('aiServerAsyncContinuation', '[ai-latency][server]', {
          traceId: debugTraceId,
          step: 'continueAsyncCellRun.error',
          elapsedMs: Date.now() - startedAt,
          attempt: attempt + 1,
          message: error && error.message ? error.message : String(error),
        });
      }
      if (!isConflictAppError(error) || attempt >= maxAttempts - 1) {
        throw error;
      }
    }
  }

  if (lastError) throw lastError;
  return null;
}

async function applyWorkbookAIResultRuntimePatchOnce(normalizedMeta, input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const sheetDocumentId = String(normalizedMeta.sheetDocumentId || '').trim();
  const sourceSheetId = String(normalizedMeta.activeSheetId || '').trim();
  const sourceCellId = String(normalizedMeta.sourceCellId || '').trim().toUpperCase();
  if (!sheetDocumentId || !sourceSheetId || !sourceCellId) {
    logAIResultPatchReturn('missing-target', {
      sheetDocumentId,
      activeSheetId: sourceSheetId,
      sourceCellId,
    });
    return null;
  }

  const result = source.result && typeof source.result === 'object' ? source.result : null;
  if (!result) {
    logAIResultPatchReturn('missing-result', {
      sheetDocumentId,
      activeSheetId: sourceSheetId,
      sourceCellId,
    });
    return null;
  }
  const debugTraceId = String(source.debugTraceId || '').trim();
  const sheetDocument = await normalizeSheetDocument(sheetDocumentId);
  if (!sheetDocument) {
    logAIResultPatchReturn('missing-sheet-document', {
      sheetDocumentId,
      activeSheetId: sourceSheetId,
      sourceCellId,
    });
    return null;
  }
  const runtimeRevision = getRuntimeRevisionFromSheetDocument(sheetDocument);
  const previousWorkbook = await hydrateWorkbookRuntimePayloads(
    getMergedWorkbookFromSheetDocument(sheetDocument),
  );
  const currentRunCheck = checkAsyncCellRunCurrentForWorkbook(
    previousWorkbook,
    normalizedMeta,
    { sourceSheetId, sourceCellId },
  );
  const allowMissingCurrentDependencyToken =
    shouldAllowAIResultApplyWithMissingCurrentDependencyToken(currentRunCheck);
  if (!currentRunCheck.current && !allowMissingCurrentDependencyToken) {
    debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
      event: 'method.sheets.ai_result_runtime_patch.stale_run',
      sheetDocumentId,
      activeSheetId: sourceSheetId,
      sourceCellId,
      reason: String(currentRunCheck.reason || ''),
      expectedSourceVersion: Number(currentRunCheck.expectedSourceVersion) || 0,
      currentSourceVersion: Number(currentRunCheck.currentSourceVersion) || 0,
      expectedDependencyVersion:
        Number(currentRunCheck.expectedDependencyVersion) || 0,
      currentDependencyVersion:
        Number(currentRunCheck.currentDependencyVersion) || 0,
      expectedDependencySignature: String(
        currentRunCheck.expectedDependencySignature || '',
      ).slice(0, 500),
      currentDependencySignature: String(
        currentRunCheck.currentDependencySignature || '',
      ).slice(0, 500),
    });
    logAIResultPatchReturn('stale-run', {
      sheetDocumentId,
      activeSheetId: sourceSheetId,
      sourceCellId,
      staleReason: String(currentRunCheck.reason || ''),
      expectedSourceVersion: Number(currentRunCheck.expectedSourceVersion) || 0,
      currentSourceVersion: Number(currentRunCheck.currentSourceVersion) || 0,
      expectedDependencyVersion:
        Number(currentRunCheck.expectedDependencyVersion) || 0,
      currentDependencyVersion:
        Number(currentRunCheck.currentDependencyVersion) || 0,
    });
    return null;
  }

  const rawStorage = new WorkbookStorageAdapter(previousWorkbook, {
    sheetDocumentId,
  });
  const storageService = new StorageService(rawStorage);
  const aiService = new AIService(storageService, () => {}, {
    sheetDocumentId,
    getActiveSheetId: () => sourceSheetId,
  });
  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildWorkbookCellIds(previousWorkbook),
  );
  formulaEngine.installedVirtualFormulaDefinitions =
    await loadInstalledVirtualFormulaDefinitions('local-runtime');

  const cacheKind = String(
    result.cacheKind ||
      normalizedMeta.preparedCacheKind ||
      normalizedMeta.formulaKind ||
      '',
  )
    .trim()
    .toLowerCase();
  const cacheKey = String(
    result.cacheKey || normalizedMeta.preparedCacheKey || '',
  ).trim();
  const resultContent = String(source.canonicalResultContent || '');
  const appliedAIResultsByCell = {};
  let expectedSourceValue = '';

  if (source.resultAttachment) {
    const canonicalContent = buildAttachmentSourceValue(
      parseAttachmentSourceValue(resultContent) || source.resultAttachment,
    );
    expectedSourceValue = canonicalContent;
    appliedAIResultsByCell[`${sourceSheetId}:${sourceCellId}`] = canonicalContent;
    if (cacheKey) storageService.setCacheValue(cacheKey, canonicalContent);
    storageService.setComputedCellValue(
      sourceSheetId,
      sourceCellId,
      canonicalContent,
      'resolved',
      '',
      { displayValue: String(source.resultAttachment.name || '').trim() },
    );
  } else if (cacheKind === FORMULA_RESULT_KINDS.TABLE) {
    const parsedTable = aiService.parseTableResponse(resultContent);
    if (cacheKey) storageService.setCacheValue(cacheKey, JSON.stringify(parsedTable));
    storageService.clearGeneratedCellsBySource(sourceSheetId, sourceCellId);
    formulaEngine.spillMatrixToSheet(
      sourceSheetId,
      sourceCellId,
      formulaEngine.buildAISpillPresentationMatrix(
        FORMULA_RESULT_KINDS.TABLE,
        parsedTable,
      ),
      { preserveSourceCell: true },
    );
  } else if (cacheKind === FORMULA_RESULT_KINDS.LIST) {
    const count = Math.max(1, Math.min(50, parseInt(normalizedMeta.count, 10) || 5));
    const parsedList = aiService.parseListOptions(resultContent, count);
    const listValue = parsedList
      .map((entry) => String(entry == null ? '' : entry))
      .filter((entry) => entry.trim())
      .join('\n');
    expectedSourceValue = listValue;
    appliedAIResultsByCell[`${sourceSheetId}:${sourceCellId}`] = listValue;
    if (cacheKey) storageService.setCacheValue(cacheKey, JSON.stringify(parsedList));
    storageService.setComputedCellValue(sourceSheetId, sourceCellId, listValue, 'resolved', '', {
      displayValue: listValue,
    });
    storageService.clearGeneratedCellsBySource(sourceSheetId, sourceCellId);
    formulaEngine.spillMatrixToSheet(
      sourceSheetId,
      sourceCellId,
      formulaEngine.buildAISpillPresentationMatrix(
        FORMULA_RESULT_KINDS.LIST,
        parsedList.map((entry) => [String(entry == null ? '' : entry)]),
      ),
      { preserveSourceCell: true },
    );
  } else if (cacheKind === FORMULA_RESULT_KINDS.ASK) {
    const canonicalContent = parseAttachmentSourceValue(resultContent)
      ? buildAttachmentSourceValue(parseAttachmentSourceValue(resultContent))
      : resultContent.trim();
    expectedSourceValue = canonicalContent;
    appliedAIResultsByCell[`${sourceSheetId}:${sourceCellId}`] = canonicalContent;
    if (cacheKey) storageService.setCacheValue(cacheKey, canonicalContent);
    storageService.setComputedCellValue(
      sourceSheetId,
      sourceCellId,
      isEmptyAITextResult(canonicalContent) ? '' : canonicalContent,
      isEmptyAITextResult(canonicalContent) ? 'error' : 'resolved',
      isEmptyAITextResult(canonicalContent) ? 'AI provider returned an empty response' : '',
      { displayValue: isEmptyAITextResult(canonicalContent) ? '' : canonicalContent },
    );
  } else {
    logAIResultPatchReturn('unsupported-cache-kind', {
      sheetDocumentId,
      activeSheetId: sourceSheetId,
      sourceCellId,
      cacheKind,
      resultCacheKind: String(result.cacheKind || ''),
      preparedCacheKind: String(normalizedMeta.preparedCacheKind || ''),
      formulaKind: String(normalizedMeta.formulaKind || ''),
      resultLength: resultContent.length,
    });
    return null;
  }

  const directPatchCell = getWorkbookCellRecord(
    rawStorage.snapshot(),
    sourceSheetId,
    sourceCellId,
  );
  debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
    event: 'applyWorkbookAIResultRuntimePatch.beforeMutation',
    sheetDocumentId,
    activeSheetId: sourceSheetId,
    sourceCellId,
    cacheKind,
    resultLength: resultContent.length,
    expectedPreview: expectedSourceValue.slice(0, 120),
    cellPreview: getCellRuntimeValueText(directPatchCell).slice(0, 120),
    hasValuePayloadRef: !!(directPatchCell && directPatchCell.valuePayloadRef),
  });

  const appliedVersionInfo = storageService.getCellVersionInfo(
    sourceSheetId,
    sourceCellId,
  );
  const appliedSourceVersion =
    Number(appliedVersionInfo.sourceVersion) ||
    Number(appliedVersionInfo.version) ||
    0;
  const appliedComputedVersion = Number(appliedVersionInfo.computedVersion) || 0;
  const appliedDependencyVersion = Number(appliedVersionInfo.dependencyVersion) || 0;
  let runtimeSignatureDependencies = normalizedMeta.dependencies;
  if (
    (!Array.isArray(runtimeSignatureDependencies) || !runtimeSignatureDependencies.length) &&
    formulaEngine &&
    typeof formulaEngine.collectAIPromptDependencies === 'function'
  ) {
    const sourceCellForDependencies = getWorkbookCellRecord(
      rawStorage.snapshot(),
      sourceSheetId,
      sourceCellId,
    );
    const sourceTextForDependencies = getCellSourceText(sourceCellForDependencies);
    runtimeSignatureDependencies = formulaEngine.collectAIPromptDependencies(
      sourceSheetId,
      sourceTextForDependencies,
      {
        aiPromptSourceCellId: sourceCellId,
        aiOutputFormatMode:
          cacheKind === FORMULA_RESULT_KINDS.ASK ? CONTENT_KINDS.VALUE : '',
      },
    );
  }
  const appliedDependencySignature = buildDependencySignatureForRuntimeCell(
    storageService,
    runtimeSignatureDependencies,
  );
  const appliedRuntimeToken = buildAppliedAIResultRuntimeToken(
    normalizedMeta,
    appliedVersionInfo,
    appliedDependencySignature,
  );
  if (
    appliedSourceVersion &&
    (
      appliedComputedVersion !== appliedRuntimeToken.computedVersion ||
      appliedDependencyVersion !== appliedRuntimeToken.dependencyVersion ||
      String(appliedVersionInfo.dependencySignature || '') !==
        appliedRuntimeToken.dependencySignature
    )
  ) {
    storageService.setCellRuntimeState(sourceSheetId, sourceCellId, {
      computedVersion: appliedRuntimeToken.computedVersion,
      dependencyVersion: appliedRuntimeToken.dependencyVersion,
      dependencySignature: appliedRuntimeToken.dependencySignature,
    });
  }

  const directPatchWorkbook = rawStorage.snapshot();
  const protectedCellKeys = collectChangedRuntimeCellIdsForSheet(
    previousWorkbook,
    directPatchWorkbook,
    sourceSheetId,
  ).map((cellId) => `${sourceSheetId}:${cellId}`);
  const mutation = await applyRuntimeWorkbookMutation({
    sheetDocumentId,
    activeSheetId: sourceSheetId,
    debugTraceId,
    previousWorkbook,
    nextWorkbook: directPatchWorkbook,
    skipAppliedAIJobOverlay: true,
    mutationPath: 'ai-result-direct-apply',
    protectedCellKeys,
    expectedRuntimeRevision: runtimeRevision,
  });

  if (expectedSourceValue && !isEmptyAITextResult(expectedSourceValue)) {
    const verifiedDocument = await normalizeSheetDocument(sheetDocumentId);
    const verifiedWorkbook = await hydrateWorkbookRuntimePayloads(
      getMergedWorkbookFromSheetDocument(verifiedDocument),
    );
    const verifiedCell = getWorkbookCellRecord(
      verifiedWorkbook,
      sourceSheetId,
      sourceCellId,
    );
    let verifiedValue = getCellRuntimeValueText(verifiedCell);
    const verifiedAttachment = source.resultAttachment && parseAttachmentSourceValue(verifiedValue);
    if (verifiedAttachment && verifiedAttachment.contentArtifactId) {
      // Persistence stores an artifact reference; hydration adds its content.
      verifiedValue = buildAttachmentSourceValue({ ...verifiedAttachment, content: '' });
    }
    if (verifiedValue.trim() !== expectedSourceValue.trim()) {
      throw new AppError('ai-result-apply-mismatch', 'AI result did not persist to source cell', {
        sheetDocumentId,
        activeSheetId: sourceSheetId,
        sourceCellId,
      });
    }
  }

  return {
    runtimeRevision: String(mutation && mutation.runtimeRevision ? mutation.runtimeRevision : ''),
    appliedAIResultsByCell,
  };
}

async function applyWorkbookAIResultRuntimePatch(normalizedMeta, input = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await applyWorkbookAIResultRuntimePatchOnce(normalizedMeta, input);
    } catch (error) {
      lastError = error;
      if (!isConflictAppError(error) || attempt >= 3) {
        throw error;
      }
    }
  }
  if (lastError) throw lastError;
  return null;
}

async function recomputeDownstreamAfterAIResultPatch(
  normalizedMeta,
  patchResult,
  debugTraceId = '',
) {
  const meta = normalizedMeta && typeof normalizedMeta === 'object'
    ? normalizedMeta
    : {};
  const sheetDocumentId = String(meta.sheetDocumentId || '').trim();
  const sourceSheetId = String(meta.activeSheetId || '').trim();
  const sourceCellId = String(meta.sourceCellId || '').trim().toUpperCase();
  if (!sheetDocumentId || !sourceSheetId || !sourceCellId || !patchResult) {
    return false;
  }
  const sheetDocument = await normalizeSheetDocument(sheetDocumentId);
  if (!sheetDocument) return false;
  const latestWorkbook = await hydrateWorkbookRuntimePayloads(
    getMergedWorkbookFromSheetDocument(sheetDocument),
  );
  const changedSignals = buildCellCompletionDependencySignals(
    latestWorkbook,
    sourceSheetId,
    sourceCellId,
  );
  const graphWorkbook = isDependencyGraphAuthoritative(latestWorkbook)
    ? latestWorkbook
    : rebuildWorkbookDependencyGraph(latestWorkbook);
  const repairTargetCellIds = Array.from(new Set([
    ...collectRepairTargetCellIds(latestWorkbook, sourceSheetId, []),
    ...collectRepairTargetCellIdsFromDocumentSources(
      latestWorkbook,
      sheetDocument && sheetDocument.workbook ? sheetDocument.workbook : {},
      sourceSheetId,
    ),
  ]));
  const targetCellMap = removeCellKeysFromTargetCellMap(
    addCellIdsToTargetCellMap(
      buildTargetCellMap(graphWorkbook, changedSignals) || {},
      sourceSheetId,
      repairTargetCellIds,
    ),
    [`${sourceSheetId}:${sourceCellId}`],
  );
  const computeWorkbook = restoreDocumentSourcesForTargetCells(
    latestWorkbook,
    sheetDocument && sheetDocument.workbook ? sheetDocument.workbook : {},
    sourceSheetId,
    repairTargetCellIds,
  );
  const targetCellCount = Object.keys(targetCellMap || {}).reduce((total, sheetId) => {
    const sheetTargets = targetCellMap[sheetId];
    if (sheetTargets === true) {
      return total + listWorkbookSheetCellEntries(graphWorkbook, sheetId).length;
    }
    if (!sheetTargets || typeof sheetTargets !== 'object') return total;
    return total + Object.keys(sheetTargets).filter((cellId) => sheetTargets[cellId]).length;
  }, 0);
  if (!targetCellCount) return false;
  const channelPayloads = await getActiveChannelPayloadMapForWorkbookTargets(
    computeWorkbook,
    targetCellMap,
  );
  await computeSheetSnapshot({
    sheetDocumentId,
    workbookData: computeWorkbook,
    activeSheetId: sourceSheetId,
    reloadWorkbookData: async () => {
      const reloadedSheetDocument = await Sheets.findOneAsync(
        { _id: sheetDocumentId },
        { fields: { workbook: 1, runtimeWorkbook: 1 } },
      );
      const reloadedWorkbook = await hydrateWorkbookRuntimePayloads(
        getMergedWorkbookFromSheetDocument(reloadedSheetDocument),
      );
      return restoreDocumentSourcesForTargetCells(
        reloadedWorkbook,
        reloadedSheetDocument && reloadedSheetDocument.workbook
          ? reloadedSheetDocument.workbook
          : {},
        sourceSheetId,
        repairTargetCellIds,
      );
    },
    channelPayloads,
    forceRefreshAI: false,
    manualTriggerAI: false,
    computeReasonAI: 'ai-result-downstream-apply',
    appliedAIResultsByCell:
      patchResult &&
      patchResult.appliedAIResultsByCell &&
      typeof patchResult.appliedAIResultsByCell === 'object'
        ? patchResult.appliedAIResultsByCell
        : null,
    waitForPendingAI: false,
    flushQueuedAIInvalidationsOnNoWait: false,
    changedSignals,
    explicitTargetCellMap: targetCellMap,
    persistWorkbook: async (nextWorkbook) => {
      const latestSheetDocument = await Sheets.findOneAsync(
        { _id: sheetDocumentId },
        { fields: { workbook: 1, runtimeWorkbook: 1, updatedAt: 1, runtimeUpdatedAt: 1 } },
      );
      const latestPersistedWorkbook =
        getMergedWorkbookFromSheetDocument(latestSheetDocument);
      const protectedCellKeys =
        patchResult &&
        patchResult.appliedAIResultsByCell &&
        typeof patchResult.appliedAIResultsByCell === 'object'
          ? Object.keys(patchResult.appliedAIResultsByCell)
              .map((key) => {
                const parts = String(key || '').split(':');
                const sheetId = String(parts[0] || '').trim();
                const cellId = String(parts[1] || '').trim().toUpperCase();
                return sheetId && cellId ? `${sheetId}:${cellId}` : '';
              })
              .filter(Boolean)
          : [];
      const appliedProtectedWorkbook = preserveAppliedAIResultCells(
        nextWorkbook,
        latestPersistedWorkbook,
        patchResult &&
          patchResult.appliedAIResultsByCell &&
          typeof patchResult.appliedAIResultsByCell === 'object'
          ? patchResult.appliedAIResultsByCell
          : null,
      );
      const normalizedNextWorkbook = preserveCellsOutsideTargetMap(
        appliedProtectedWorkbook,
        latestPersistedWorkbook,
        targetCellMap,
        protectedCellKeys,
      );
      const stableDependencyWorkbook = normalizeDependencySignaturesForStableDependencies(
        normalizedNextWorkbook,
        latestPersistedWorkbook,
        targetCellMap,
        protectedCellKeys,
      );
      const changedCellIds = collectChangedRuntimeCellIdsForSheet(
        latestPersistedWorkbook,
        stableDependencyWorkbook,
        sourceSheetId,
      );
      if (!changedCellIds.length) {
        return;
      }
      const changes = collectChangedDependencySignals(
        latestPersistedWorkbook,
        stableDependencyWorkbook,
      );
      await applyRuntimeWorkbookMutation({
        sheetDocumentId,
        activeSheetId: sourceSheetId,
        debugTraceId,
        previousWorkbook: latestPersistedWorkbook,
        nextWorkbook: stableDependencyWorkbook,
        mutationPath: 'ai-result-downstream-compute:persist',
        protectedCellKeys,
      });
      if (changes.length) {
        await notifyQueuedSheetDependenciesChanged(sheetDocumentId, changes);
      }
    },
  });
  return true;
}

async function overlayLatestAppliedAIJobResults(workbookValue, sheetDocumentId) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  if (!normalizedSheetDocumentId) return decodeWorkbookDocument(workbookValue || {});
  const workbook = decodeWorkbookDocument(workbookValue || {});
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await Jobs.find(
    {
      type: 'ai.request_chat',
      status: JOB_STATUS.COMPLETED,
      'payload.queueMeta.sheetDocumentId': normalizedSheetDocumentId,
      'resultMeta.appliedToSheet': true,
      completedAt: { $gte: since },
    },
    {
      sort: { completedAt: -1, updatedAt: -1 },
      limit: 200,
    },
  ).fetchAsync();
  if (!Array.isArray(rows) || !rows.length) return workbook;
  const activeRows = await Jobs.find(
    {
      type: 'ai.request_chat',
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
        ],
      },
      'payload.queueMeta.sheetDocumentId': normalizedSheetDocumentId,
      createdAt: { $gte: since },
    },
    {
      sort: { createdAt: -1, updatedAt: -1 },
      limit: 200,
    },
  ).fetchAsync();
  const newestActiveCreatedAtByCell = {};
  (Array.isArray(activeRows) ? activeRows : []).forEach((job) => {
    const meta =
      job && job.payload && job.payload.queueMeta && typeof job.payload.queueMeta === 'object'
        ? job.payload.queueMeta
        : {};
    const sheetId = String(meta.activeSheetId || '').trim();
    const cellId = String(meta.sourceCellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) return;
    const key = `${sheetId}:${cellId}`;
    const createdAtMs = getDateValueMs(job.createdAt || job.created_at);
    if (!createdAtMs) return;
    newestActiveCreatedAtByCell[key] = Math.max(
      Number(newestActiveCreatedAtByCell[key]) || 0,
      createdAtMs,
    );
  });
  const storage = new WorkbookStorageAdapter(workbook, {
    sheetDocumentId: normalizedSheetDocumentId,
  });
  const applied = new Set();
  for (let index = 0; index < rows.length; index += 1) {
    const job = rows[index] || {};
    const meta =
      job.payload && job.payload.queueMeta && typeof job.payload.queueMeta === 'object'
        ? job.payload.queueMeta
        : {};
    const sheetId = String(meta.activeSheetId || '').trim();
    const cellId = String(meta.sourceCellId || '').trim().toUpperCase();
    const key = `${sheetId}:${cellId}`;
    if (!sheetId || !cellId || applied.has(key)) continue;
    const formulaKind = String(meta.preparedCacheKind || meta.formulaKind || '')
      .trim()
      .toLowerCase();
    const completedAtMs = getDateValueMs(job.completedAt || job.updatedAt || job.createdAt);
    const dependencies = Array.isArray(meta.dependencies) ? meta.dependencies : [];
    if (formulaKind !== 'person' || dependencies.length) {
      continue;
    }
    if (
      completedAtMs &&
      Number(newestActiveCreatedAtByCell[key] || 0) > completedAtMs
    ) {
      continue;
    }
    const cell = getWorkbookCellRecord(workbook, sheetId, cellId);
    if (!cell) continue;
    const expectedSourceVersion = Number(meta.sourceVersion) || 0;
    const currentSourceVersion = Number(cell.sourceVersion) || Number(cell.version) || 0;
    if (
      expectedSourceVersion &&
      currentSourceVersion &&
      expectedSourceVersion !== currentSourceVersion
    ) {
      continue;
    }
    const content = String(await hydrateJobPayloadValue(job.result || '') || '').trim();
    if (!content || isEmptyAITextResult(content)) continue;
    const currentValue = getCellRuntimeValueText(cell).trim();
    if (currentValue === content) {
      applied.add(key);
      continue;
    }
    storage.setComputedCellValue(sheetId, cellId, content, 'resolved', '', {
      displayValue: content,
    });
    applied.add(key);
  }
  return storage.snapshot();
}

async function continueWorkbookCellAsyncSuccess(queueMeta, payload = {}) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const continuationKind = String(source.continuationKind || '')
    .trim()
    .toLowerCase();
  const normalizedMeta = normalizeAsyncContinuationQueueMeta(queueMeta);
  if (
    !normalizedMeta ||
    !normalizedMeta.sheetDocumentId ||
    !normalizedMeta.activeSheetId ||
    !normalizedMeta.sourceCellId
  ) {
    return null;
  }

  if (continuationKind === 'attachment') {
    const result =
      source.result && typeof source.result === 'object' ? source.result : null;
    const expectedAttachmentRequestId = String(
      normalizedMeta.attachmentRequestId || '',
    ).trim();
    if (!result) return null;
    return continueAsyncCellRun(normalizedMeta, {
      debugTraceId: String(source.debugTraceId || ''),
      computeReasonAI: 'attachment-result-apply',
      prepareWorkbook: async ({
        persistedWorkbook,
        sourceSheetId,
        sourceCellId,
      }) => {
        const currentCell = getWorkbookCellRecord(
          persistedWorkbook,
          sourceSheetId,
          sourceCellId,
        );
        const currentAttachment = parseAttachmentSourceValue(
          getCellSourceText(currentCell),
        );
        if (
          !currentAttachment ||
          !isPendingAttachmentLifecycle(currentAttachment)
        ) {
          return null;
        }
        const currentAttachmentRequestId = String(
          currentAttachment.attachmentRequestId || '',
        ).trim();
        if (
          expectedAttachmentRequestId &&
          currentAttachmentRequestId !== expectedAttachmentRequestId
        ) {
          return null;
        }
        const nextAttachment = await externalizeAttachmentPayloadContent({
          ...currentAttachment,
          name: String(result.name || currentAttachment.name || '').trim(),
          type: String(result.type || currentAttachment.type || '').trim(),
          content: String(result.content == null ? '' : result.content),
          contentArtifactId: String(result.contentArtifactId || '').trim(),
          binaryArtifactId: String(result.binaryArtifactId || '').trim(),
          downloadUrl: String(result.downloadUrl || '').trim(),
          previewUrl: String(result.previewUrl || '').trim(),
          info: String(result.info || '').trim(),
          statusText: '',
          error: '',
          pending: false,
          converting: false,
          attachmentRequestId: '',
          sheetDocumentId: normalizedMeta.sheetDocumentId,
          sheetId: sourceSheetId,
          cellId: sourceCellId,
        }, {
          owner: {
            ownerType: 'workbook-cell',
            ownerId: [
              String(normalizedMeta.sheetDocumentId || '').trim(),
              String(sourceSheetId || '').trim(),
              String(sourceCellId || '').trim().toUpperCase(),
              'source',
            ].join(':'),
          },
          fileName: `${String(result.name || currentAttachment.name || 'attachment')}.txt`,
        });
        const nextAttachmentSource = await backfillImageAttachmentThumbnails(
          buildAttachmentSourceValue(nextAttachment),
          {
            sheetDocumentId: normalizedMeta.sheetDocumentId,
            sheetId: sourceSheetId,
            cellId: sourceCellId,
          },
        );
        const nextWorkbook = decodeWorkbookDocument(persistedWorkbook);
        await setWorkbookCellSourceCompact(
          nextWorkbook,
          sourceSheetId,
          sourceCellId,
          nextAttachmentSource,
          {
            sheetDocumentId: normalizedMeta.sheetDocumentId,
            scope: 'runtime-workbook',
          },
        );
        return {
          workbook: nextWorkbook,
          persistBeforeCompute: true,
        };
      },
    });
  }

  const result =
    source.result && typeof source.result === 'object' ? source.result : null;
  const resultContent = String(
    result && Object.prototype.hasOwnProperty.call(result, 'content')
      ? result.content
      : '',
  );
  const resultAttachment = parseAttachmentSourceValue(resultContent);
  if (isSupersededAIResultAttachment(resultAttachment)) {
    debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
      traceId: String(source.debugTraceId || ''),
      step: 'applyQueuedSheetResult.skip_superseded_attachment',
      sheetDocumentId: normalizedMeta.sheetDocumentId,
      activeSheetId: normalizedMeta.activeSheetId,
      sourceCellId: normalizedMeta.sourceCellId,
    });
    return null;
  }
  const normalizedResultAttachment = resultAttachment
    ? await externalizeAttachmentPayloadContent(resultAttachment, {
        owner: {
          ownerType: 'workbook-cell',
          ownerId: [
            String(normalizedMeta.sheetDocumentId || '').trim(),
            String(normalizedMeta.activeSheetId || '').trim(),
            String(normalizedMeta.sourceCellId || '').trim().toUpperCase(),
            'value',
          ].join(':'),
        },
        fileName: `${String(resultAttachment.name || 'attachment')}.txt`,
      })
    : null;
  const canonicalResultContent = normalizedResultAttachment
    ? await backfillImageAttachmentThumbnails(
        buildAttachmentSourceValue(normalizedResultAttachment),
        {
          sheetDocumentId: normalizedMeta.sheetDocumentId,
          sheetId: normalizedMeta.activeSheetId,
          cellId: normalizedMeta.sourceCellId,
        },
      )
    : resultContent;
  if (resultAttachment && normalizedMeta.virtualFormula) {
    const sourceSheetId = String(normalizedMeta.activeSheetId || '').trim();
    const sourceCellId = String(normalizedMeta.sourceCellId || '').trim().toUpperCase();
    const runScopedWorkbook = String(normalizedMeta.sheetDocumentId || '')
      .trim()
      .startsWith('virtual-formula-run:');
    if (runScopedWorkbook) {
      const previousAppliedAIResultsByCell =
        normalizedMeta.virtualFormula &&
        normalizedMeta.virtualFormula.appliedAIResultsByCell &&
        typeof normalizedMeta.virtualFormula.appliedAIResultsByCell === 'object'
          ? normalizedMeta.virtualFormula.appliedAIResultsByCell
          : {};
      await continueAsyncContinuationSuccess(
        ASYNC_CONTINUATION_KIND.VIRTUAL_FORMULA_EXTERNAL,
        normalizedMeta,
        {
          waiting: false,
          ready: true,
          cacheKey: String(result && result.cacheKey ? result.cacheKey : ''),
          cacheKind: String(result && result.cacheKind ? result.cacheKind : ''),
          resultContent: canonicalResultContent,
          sourceSheetId,
          sourceCellId,
          appliedAIResultsByCell: {
            ...previousAppliedAIResultsByCell,
            [`${sourceSheetId}:${sourceCellId}`]: canonicalResultContent,
          },
        },
      );
      return true;
    }
    const sheetDocument = await normalizeSheetDocument(normalizedMeta.sheetDocumentId);
    if (!sheetDocument) return null;
    if (!sourceSheetId || !sourceCellId) return null;
    const previousWorkbook = await hydrateWorkbookRuntimePayloads(
      getMergedWorkbookFromSheetDocument(sheetDocument),
    );
    const currentRunCheck = checkAsyncCellRunCurrentForWorkbook(
      previousWorkbook,
      normalizedMeta,
      { sourceSheetId, sourceCellId },
    );
    if (!currentRunCheck.current) {
      debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
        traceId: String(source.debugTraceId || ''),
        step: 'virtualFormulaExternal.skip_stale',
        reason: currentRunCheck.reason,
        sheetDocumentId: normalizedMeta.sheetDocumentId,
        sourceSheetId,
        sourceCellId,
        expectedSourceVersion: currentRunCheck.expectedSourceVersion,
        currentSourceVersion: currentRunCheck.currentSourceVersion,
      });
      return null;
    }
    const rawStorage = new WorkbookStorageAdapter(previousWorkbook, {
      sheetDocumentId: normalizedMeta.sheetDocumentId,
    });
    const storageService = new StorageService(rawStorage);
    const canonicalAttachment =
      parseAttachmentSourceValue(canonicalResultContent) || resultAttachment;
    storageService.setComputedCellValue(
      sourceSheetId,
      sourceCellId,
      canonicalResultContent,
      'resolved',
      '',
      {
        displayValue: String(
          canonicalAttachment && canonicalAttachment.name
            ? canonicalAttachment.name
            : '',
        ).trim(),
      },
    );
    if (result && result.cacheKey) {
      storageService.setCacheValue(
        String(result.cacheKey),
        canonicalResultContent,
      );
    }
    await applyRuntimeWorkbookMutation({
      sheetDocumentId: normalizedMeta.sheetDocumentId,
      activeSheetId: sourceSheetId,
      debugTraceId: String(source.debugTraceId || ''),
      previousWorkbook,
      nextWorkbook: rawStorage.snapshot(),
      mutationPath: 'virtual-formula-external:attachment-result',
    });
    await continueAsyncContinuationSuccess(
      ASYNC_CONTINUATION_KIND.VIRTUAL_FORMULA_EXTERNAL,
      normalizedMeta,
      {
        waiting: false,
        ready: true,
        cacheKey: String(result && result.cacheKey ? result.cacheKey : ''),
        cacheKind: String(result && result.cacheKind ? result.cacheKind : ''),
        resultContent: canonicalResultContent,
        sourceSheetId,
        sourceCellId,
        appliedAIResultsByCell: {
          [`${sourceSheetId}:${sourceCellId}`]: canonicalResultContent,
        },
      },
    );
    return true;
  }
  const normalizedCacheKind = String(result && result.cacheKind || '')
    .trim()
    .toLowerCase();
  if (
    !resultAttachment &&
    normalizedCacheKind === FORMULA_RESULT_KINDS.ASK &&
    isEmptyAITextResult(canonicalResultContent)
  ) {
    const sheetDocument = await normalizeSheetDocument(normalizedMeta.sheetDocumentId);
    if (!sheetDocument) return null;
    const sourceSheetId = String(normalizedMeta.activeSheetId || '').trim();
    const sourceCellId = String(normalizedMeta.sourceCellId || '').trim().toUpperCase();
    if (!sourceSheetId || !sourceCellId) return null;
    const previousWorkbook = await hydrateWorkbookRuntimePayloads(
      getMergedWorkbookFromSheetDocument(sheetDocument),
    );
    const currentRunCheck = checkAsyncCellRunCurrentForWorkbook(
      previousWorkbook,
      normalizedMeta,
      { sourceSheetId, sourceCellId },
    );
    if (!currentRunCheck.current) {
      return null;
    }
    const rawStorage = new WorkbookStorageAdapter(previousWorkbook, {
      sheetDocumentId: normalizedMeta.sheetDocumentId,
    });
    const storageService = new StorageService(rawStorage);
    storageService.setComputedCellValue(
      sourceSheetId,
      sourceCellId,
      '',
      'error',
      'AI provider returned an empty response',
      {
        displayValue: '',
      },
    );
    await applyRuntimeWorkbookMutation({
      sheetDocumentId: normalizedMeta.sheetDocumentId,
      activeSheetId: sourceSheetId,
      debugTraceId: String(source.debugTraceId || ''),
      previousWorkbook,
      nextWorkbook: rawStorage.snapshot(),
      mutationPath: 'virtual-formula-external:empty-ask-error',
    });
    return true;
  }
  if (
    !resultAttachment &&
    normalizedCacheKind === FORMULA_RESULT_KINDS.ASK &&
    normalizedMeta.virtualFormula
  ) {
    const sourceSheetId = String(normalizedMeta.activeSheetId || '').trim();
    const sourceCellId = String(normalizedMeta.sourceCellId || '').trim().toUpperCase();
    if (!sourceSheetId || !sourceCellId) return null;
    const previousAppliedAIResultsByCell =
      normalizedMeta.virtualFormula &&
      normalizedMeta.virtualFormula.appliedAIResultsByCell &&
      typeof normalizedMeta.virtualFormula.appliedAIResultsByCell === 'object'
        ? normalizedMeta.virtualFormula.appliedAIResultsByCell
        : {};
    await continueAsyncContinuationSuccess(
      ASYNC_CONTINUATION_KIND.VIRTUAL_FORMULA_EXTERNAL,
      normalizedMeta,
      {
        waiting: false,
        ready: true,
        cacheKey: String(result && result.cacheKey ? result.cacheKey : ''),
        cacheKind: String(result && result.cacheKind ? result.cacheKind : ''),
        resultContent: canonicalResultContent,
        sourceSheetId,
        sourceCellId,
        appliedAIResultsByCell: {
          ...previousAppliedAIResultsByCell,
          [`${sourceSheetId}:${sourceCellId}`]: canonicalResultContent,
        },
      },
    );
    return true;
  }
  if (
    (
      normalizedCacheKind === FORMULA_RESULT_KINDS.TABLE ||
      normalizedCacheKind === FORMULA_RESULT_KINDS.LIST
    ) &&
    isAIControlCancellationMessage(canonicalResultContent)
  ) {
    return null;
  }
  const patchResult = await applyWorkbookAIResultRuntimePatch(normalizedMeta, {
    debugTraceId: String(source.debugTraceId || ''),
    result,
    resultAttachment,
    canonicalResultContent,
  });
  if (!patchResult) return null;
  await recomputeDownstreamAfterAIResultPatch(
    normalizedMeta,
    patchResult,
    String(source.debugTraceId || ''),
  );
  if (normalizedMeta.virtualFormula) {
    await continueAsyncContinuationSuccess(
      ASYNC_CONTINUATION_KIND.VIRTUAL_FORMULA_EXTERNAL,
      normalizedMeta,
      {
        waiting: false,
        ready: true,
        cacheKey: String(result && result.cacheKey ? result.cacheKey : ''),
        cacheKind: String(result && result.cacheKind ? result.cacheKind : ''),
      },
    );
  }
  return true;
}

async function continueWorkbookCellAsyncFailure(queueMeta, payload = {}) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const continuationKind = String(source.continuationKind || '')
    .trim()
    .toLowerCase();
  const normalizedMeta = normalizeAsyncContinuationQueueMeta(queueMeta);
  if (
    !normalizedMeta ||
    !normalizedMeta.sheetDocumentId ||
    !normalizedMeta.activeSheetId ||
    !normalizedMeta.sourceCellId
  ) {
    return null;
  }

  if (continuationKind === 'attachment') {
    const failure =
      source.failure && typeof source.failure === 'object' ? source.failure : null;
    const expectedAttachmentRequestId = String(
      normalizedMeta.attachmentRequestId || '',
    ).trim();
    return continueAsyncCellRun(normalizedMeta, {
      debugTraceId: String(source.debugTraceId || ''),
      computeReasonAI: 'attachment-result-failure',
      prepareWorkbook: async ({
        persistedWorkbook,
        sourceSheetId,
        sourceCellId,
      }) => {
        const currentCell = getWorkbookCellRecord(
          persistedWorkbook,
          sourceSheetId,
          sourceCellId,
        );
        const currentAttachment = parseAttachmentSourceValue(
          getCellSourceText(currentCell),
        );
        if (
          !currentAttachment ||
          !isPendingAttachmentLifecycle(currentAttachment)
        ) {
          return null;
        }
        const currentAttachmentRequestId = String(
          currentAttachment.attachmentRequestId || '',
        ).trim();
        if (
          expectedAttachmentRequestId &&
          currentAttachmentRequestId !== expectedAttachmentRequestId
        ) {
          return null;
        }
        const nextAttachment = cloneAttachmentFailurePayload(
          currentAttachment,
          String(
            (failure && failure.message) || 'File conversion failed',
          ).trim(),
          normalizedMeta.sheetDocumentId,
          sourceSheetId,
          sourceCellId,
          failure,
        );
        const nextWorkbook = decodeWorkbookDocument(persistedWorkbook);
        await setWorkbookCellSourceCompact(
          nextWorkbook,
          sourceSheetId,
          sourceCellId,
          buildAttachmentSourceValue(nextAttachment),
          {
            sheetDocumentId: normalizedMeta.sheetDocumentId,
            scope: 'runtime-workbook',
          },
        );
        return {
          workbook: nextWorkbook,
          persistBeforeCompute: true,
        };
      },
    });
  }

  const failure =
    source.failure && typeof source.failure === 'object' ? source.failure : null;
  if (isAIControlCancellationMessage(failure && failure.message)) {
    debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
      traceId: String(source.debugTraceId || ''),
      step: 'failure.skip_control_cancellation',
      sheetDocumentId: normalizedMeta.sheetDocumentId,
      activeSheetId: normalizedMeta.activeSheetId,
      sourceCellId: normalizedMeta.sourceCellId,
    });
    return null;
  }
  return continueAsyncCellRun(normalizedMeta, {
    debugTraceId: String(source.debugTraceId || ''),
    computeReasonAI: 'ai-result-failure',
    prepareWorkbook: async ({ persistedWorkbook, sourceSheetId }) => {
      const hydratedWorkbook =
        await hydrateWorkbookRuntimePayloads(persistedWorkbook);
      const rawStorage = new WorkbookStorageAdapter(hydratedWorkbook, {
        sheetDocumentId: normalizedMeta.sheetDocumentId,
      });
      const storageService = new StorageService(rawStorage);
      const cacheKey = String(
        failure && failure.cacheKey ? failure.cacheKey : '',
      ).trim();
      const cacheKind = String(
        failure && failure.cacheKind ? failure.cacheKind : '',
      )
        .trim()
        .toLowerCase();
      const message = String(
        failure && failure.message ? failure.message : 'AI request failed',
      ).trim();
      const errorType = String(
        failure && failure.errorType ? failure.errorType : '',
      ).trim();
      const failureDetails =
        failure && failure.details && typeof failure.details === 'object'
          ? failure.details
          : {};
      const topUpPath = String(
        failureDetails && failureDetails.topUpPath
          ? failureDetails.topUpPath
          : '',
      ).trim();
      const errorText =
        errorType === 'billing-insufficient-balance'
          ? `#AI_ERROR: Balance low. Top up: ${topUpPath || '/billing/top-up'}`
          : `#AI_ERROR: ${message}`;
      if (cacheKey) {
        if (cacheKind === FORMULA_RESULT_KINDS.TABLE) {
          storageService.setCacheValue(cacheKey, JSON.stringify([[errorText]]));
        } else if (cacheKind === FORMULA_RESULT_KINDS.LIST) {
          storageService.setCacheValue(cacheKey, JSON.stringify([errorText]));
        } else if (cacheKind === FORMULA_RESULT_KINDS.ASK) {
          storageService.setCacheValue(cacheKey, errorText);
        }
      }
      return {
        workbook: rawStorage.snapshot(),
      };
    },
    onAfterSuccess: async () => {
      if (normalizedMeta.virtualFormula) {
        await continueAsyncContinuationFailure(
          ASYNC_CONTINUATION_KIND.VIRTUAL_FORMULA_EXTERNAL,
          normalizedMeta,
          failure || {},
        );
      }
    },
  });
}

registerAsyncContinuationHandler(ASYNC_CONTINUATION_KIND.WORKBOOK_CELL, {
  onSuccess: continueWorkbookCellAsyncSuccess,
  onFailure: continueWorkbookCellAsyncFailure,
});

registerAIQueueSheetRuntimeHooks({
  loadSheetDocumentStorage: async (sheetId) => {
    const sheetDocument = await normalizeSheetDocument(sheetId);
    if (!sheetDocument) return null;
    return hydrateWorkbookRuntimePayloads(
      getMergedWorkbookFromSheetDocument(sheetDocument),
    );
  },
  loadSheetDocumentOwnerUserId: async (sheetId) => {
    const sheetDocument = await Sheets.findOneAsync(
      { _id: String(sheetId || '').trim() },
      { fields: { ownerUserId: 1 } },
    );
    return getSheetDocumentOwnerUserId(sheetDocument);
  },
  applyQueuedSheetResult: async (queueMeta, resultPayload) => {
    const normalizedMeta =
      queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
    const result =
      resultPayload && typeof resultPayload === 'object' ? resultPayload : null;
    const resultMeta =
      result && result.resultMeta && typeof result.resultMeta === 'object'
        ? result.resultMeta
        : {};
    const resultReason = String(resultMeta.reason || '').trim();
    if (
      resultMeta.skipped === true ||
      resultMeta.anomaly === true ||
      resultReason === 'waiting_dependencies' ||
      resultReason === 'skip_superseded'
    ) {
      return false;
    }
    if (
      !normalizedMeta ||
      !normalizedMeta.sheetDocumentId ||
      !normalizedMeta.activeSheetId ||
      !normalizedMeta.sourceCellId
    ) {
      return;
    }
    return continueAsyncContinuationSuccess(
      ASYNC_CONTINUATION_KIND.WORKBOOK_CELL,
      normalizedMeta,
      {
        continuationKind: 'ai',
        result,
      },
    );
  },
  applyQueuedSheetFailure: async (queueMeta, failurePayload) => {
    const normalizedMeta =
      queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
    const failure =
      failurePayload && typeof failurePayload === 'object' ? failurePayload : null;
    if (
      !normalizedMeta ||
      !normalizedMeta.sheetDocumentId ||
      !normalizedMeta.activeSheetId ||
      !normalizedMeta.sourceCellId
    ) {
      return;
    }
    if (isAIControlCancellationMessage(failure && failure.message)) {
      debugLog('aiServerAsyncContinuation', '[async-cell-run][server]', {
        step: 'failure_hook.skip_control_cancellation',
        sheetDocumentId: normalizedMeta.sheetDocumentId,
        activeSheetId: normalizedMeta.activeSheetId,
        sourceCellId: normalizedMeta.sourceCellId,
      });
      return null;
    }
    return continueAsyncContinuationFailure(
      ASYNC_CONTINUATION_KIND.WORKBOOK_CELL,
      normalizedMeta,
      {
        continuationKind: 'ai',
        failure,
      },
    );
  },
});

registerFileQueueSheetRuntimeHooks({
  applyQueuedAttachmentResult: async (queueMeta, resultPayload) => {
    const normalizedMeta =
      queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
    const result =
      resultPayload && typeof resultPayload === 'object' ? resultPayload : null;
    if (
      !normalizedMeta ||
      !normalizedMeta.sheetDocumentId ||
      !normalizedMeta.activeSheetId ||
      !normalizedMeta.sourceCellId ||
      !result
    ) {
      return;
    }
    return continueAsyncContinuationSuccess(
      ASYNC_CONTINUATION_KIND.WORKBOOK_CELL,
      normalizedMeta,
      {
        continuationKind: 'attachment',
        result,
      },
    );
  },
  applyQueuedAttachmentFailure: async (queueMeta, failurePayload) => {
    const normalizedMeta =
      queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
    const failure =
      failurePayload && typeof failurePayload === 'object' ? failurePayload : null;
    if (
      !normalizedMeta ||
      !normalizedMeta.sheetDocumentId ||
      !normalizedMeta.activeSheetId ||
      !normalizedMeta.sourceCellId
    ) {
      return;
    }
    return continueAsyncContinuationFailure(
      ASYNC_CONTINUATION_KIND.WORKBOOK_CELL,
      normalizedMeta,
      {
        continuationKind: 'attachment',
        failure,
      },
    );
  },
});

async function syncWorkbookSchedulesAfterPersist(payload, logMessage) {
  try {
    const module = await import('../schedules/index.js');
    if (
      module &&
      typeof module.syncWorkbookSchedulesOnSave === 'function'
    ) {
      await module.syncWorkbookSchedulesOnSave(payload);
    }
  } catch (error) {
    console.error(logMessage, error);
  }
}

function roundTimingMs(value) {
  return Math.max(0, Math.round(Number(value || 0) * 1000) / 1000);
}

function logStructuredSlowWorkbookMethod(method, startedAt, meta = {}) {
  const durationMs = Date.now() - startedAt;
  const payload = meta && typeof meta === 'object' ? meta : {};
  const thresholdMs = Math.max(
    0,
    Number(
      payload.thresholdMs == null
        ? 1000
        : payload.thresholdMs,
    ) || 0,
  );
  if (durationMs < thresholdMs) return;
  const phases = Array.isArray(payload.phases) ? payload.phases : [];
  const normalizedPhases = phases
    .filter((phase) => phase && phase.name)
    .map((phase) => ({
      name: String(phase.name || ''),
      durationMs: roundTimingMs(phase.durationMs),
      ...(phase.extra && typeof phase.extra === 'object' ? phase.extra : {}),
    }))
    .sort((left, right) => right.durationMs - left.durationMs);
  const computeMetrics =
    payload.computeMetrics && typeof payload.computeMetrics === 'object'
      ? payload.computeMetrics
      : null;
  const slowDetailPayload = {
    method: String(method || ''),
    durationMs,
    ...Object.keys(payload).reduce((result, key) => {
      if (
        key === 'phases' ||
        key === 'computeMetrics' ||
        key === 'phaseStartedAt' ||
        key === 'thresholdMs' ||
        key === 'request'
      ) {
        return result;
      }
      result[key] = payload[key];
      return result;
    }, {}),
    ...(normalizedPhases.length ? { phases: normalizedPhases } : {}),
    ...(computeMetrics &&
    ((computeMetrics.durations &&
      Object.keys(computeMetrics.durations).length) ||
      (computeMetrics.counts && Object.keys(computeMetrics.counts).length) ||
      (computeMetrics.details && Object.keys(computeMetrics.details).length))
      ? {
          computeMetrics: {
            ...(computeMetrics.durations &&
            Object.keys(computeMetrics.durations).length
              ? {
                  durations: Object.keys(computeMetrics.durations).reduce(
                    (result, key) => {
                      result[key] = roundTimingMs(computeMetrics.durations[key]);
                      return result;
                    },
                    {},
                  ),
                }
              : {}),
            ...(computeMetrics.counts &&
            Object.keys(computeMetrics.counts).length
              ? {
                  counts: computeMetrics.counts,
                }
              : {}),
            ...(computeMetrics.details &&
            Object.keys(computeMetrics.details).length
              ? {
                  details: computeMetrics.details,
                }
              : {}),
          },
        }
      : {}),
  };
  const compactSlowDetailPayload = {
    method: slowDetailPayload.method,
    durationMs: slowDetailPayload.durationMs,
    ...(Object.prototype.hasOwnProperty.call(slowDetailPayload, 'sheetId')
      ? { sheetId: slowDetailPayload.sheetId }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(slowDetailPayload, 'activeSheetId')
      ? { activeSheetId: slowDetailPayload.activeSheetId }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(slowDetailPayload, 'changeCount')
      ? { changeCount: slowDetailPayload.changeCount }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(slowDetailPayload, 'changedSignalCount')
      ? { changedSignalCount: slowDetailPayload.changedSignalCount }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(slowDetailPayload, 'targetCellCount')
      ? { targetCellCount: slowDetailPayload.targetCellCount }
      : {}),
    ...(normalizedPhases.length
      ? {
          topPhases: normalizedPhases.slice(0, 3),
        }
      : {}),
    ...(computeMetrics &&
    ((computeMetrics.durations &&
      Object.keys(computeMetrics.durations).length) ||
      (computeMetrics.counts && Object.keys(computeMetrics.counts).length))
      ? {
          compute: {
            ...(computeMetrics.durations &&
            Object.keys(computeMetrics.durations).length
              ? {
                  durations: Object.keys(computeMetrics.durations).reduce(
                    (result, key) => {
                      result[key] = roundTimingMs(computeMetrics.durations[key]);
                      return result;
                    },
                    {},
                  ),
                }
              : {}),
            ...(computeMetrics.counts &&
            Object.keys(computeMetrics.counts).length
              ? {
                  counts: computeMetrics.counts,
                }
              : {}),
          },
        }
      : {}),
  };
  const request =
    payload.request && typeof payload.request === 'object'
      ? payload.request
      : null;
  if (request) {
    if (!request._metacellsRpcLog || typeof request._metacellsRpcLog !== 'object') {
      request._metacellsRpcLog = {};
    }
    request._metacellsRpcLog.rpcSlowDetail = compactSlowDetailPayload;
  }
}

async function removeWorkbookSchedulesAfterDelete(sheetId) {
  try {
    const module = await import('../schedules/index.js');
    if (
      module &&
      typeof module.removeWorkbookSchedulesAndJobs === 'function'
    ) {
      await module.removeWorkbookSchedulesAndJobs(sheetId);
    }
  } catch (error) {
    console.error('Failed to remove workbook schedules during delete', error);
  }
}

function buildChangedCellIdsForSheet(workbook, activeSheetId, changedSignals) {
  const normalizedSheetId = String(activeSheetId || '');
  if (!normalizedSheetId) return [];
  const affected = collectAffectedCellKeysFromSignals(workbook, changedSignals);
  if (!affected) return [];
  return Object.keys(affected)
    .map((cellKey) => {
      const separatorIndex = cellKey.indexOf(':');
      if (separatorIndex === -1) return '';
      const sheetId = cellKey.slice(0, separatorIndex);
      const cellId = cellKey.slice(separatorIndex + 1);
      return sheetId === normalizedSheetId ? String(cellId || '').toUpperCase() : '';
    })
    .filter(Boolean);
}

function publishWorkbookRuntimeUpdatedEvent({
  sheetDocumentId,
  activeSheetId,
  debugTraceId = '',
  revision,
  documentRevision = '',
  runtimeRevision = '',
  changedCellIds = [],
  pendingCellIds = [],
  cellPatchBySheet = null,
  channelLabel = '',
  mutationPath = '',
}) {
  publishWorkbookEvent({
    type: 'workbook.runtime.updated',
    sheetDocumentId,
    activeSheetId,
    debugTraceId: String(debugTraceId || ''),
    revision: String(runtimeRevision || revision || documentRevision || ''),
    documentRevision: String(documentRevision || ''),
    runtimeRevision: String(runtimeRevision || ''),
    changedCellIds,
    pendingCellIds: Array.isArray(pendingCellIds) ? pendingCellIds : [],
    cellPatchBySheet,
    channelLabel: String(channelLabel || ''),
    mutationPath: String(mutationPath || ''),
  });
}

function publishWorkbookRecomputeLifecycleEvent({
  type,
  sheetDocumentId,
  activeSheetId = '',
  revision = '',
  documentRevision = '',
  runtimeRevision = '',
  changedCellIds = [],
  targetCellIds = [],
  totalTargetCount = 0,
  status = '',
  error = '',
}) {
  publishWorkbookEvent({
    type: String(type || ''),
    sheetDocumentId: String(sheetDocumentId || ''),
    activeSheetId: String(activeSheetId || ''),
    revision: String(revision || runtimeRevision || documentRevision || ''),
    documentRevision: String(documentRevision || ''),
    runtimeRevision: String(runtimeRevision || ''),
    changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
    targetCellIds: Array.isArray(targetCellIds) ? targetCellIds : [],
    totalTargetCount: Math.max(0, parseInt(totalTargetCount, 10) || 0),
    status: String(status || ''),
    error: String(error || ''),
  });
}

function shouldUseBulkRecomputeMode(options, changedSignals, explicitTargetCellMap) {
  if (options && typeof options === 'object' && options.bulkRecompute === true) {
    return true;
  }
  const targetCellIds =
    options && typeof options === 'object' && Array.isArray(options.targetCellIds)
      ? options.targetCellIds
      : [];
  if (targetCellIds.length >= 25) return true;
  if (!targetCellIds.length && Array.isArray(changedSignals) && changedSignals.length >= 25) {
    return true;
  }
  if (
    explicitTargetCellMap &&
    typeof explicitTargetCellMap === 'object' &&
    Object.keys(explicitTargetCellMap).length > 1
  ) {
    return true;
  }
  return false;
}

function normalizeRepairTargetCellIds(targetCellIds) {
  if (!Array.isArray(targetCellIds)) return [];
  const seen = new Set();
  const normalized = [];
  targetCellIds.forEach((cellId) => {
    const nextCellId = String(cellId || '').trim().toUpperCase();
    if (!nextCellId || seen.has(nextCellId)) return;
    seen.add(nextCellId);
    normalized.push(nextCellId);
  });
  return normalized;
}

function isRepairableRuntimeCell(cellRecord) {
  const source = getCellSourceText(cellRecord);
  if (!source || (!isExplicitAsyncAIFormula(source) && !source.trim().startsWith('@@'))) {
    return false;
  }
  const state = normalizeCellStatusCode(getCellStateText(cellRecord), CELL_STATUSES.EMPTY);
  if (
    state === CELL_STATUSES.PENDING ||
    state === CELL_STATUSES.STALE ||
    state === CELL_STATUSES.FAILED
  ) {
    return true;
  }
  const display = getCellDisplayValueText(cellRecord).toLowerCase();
  const error = getCellErrorText(cellRecord).toLowerCase();
  return (
    display.includes('superseded by newer ai job') ||
    error.includes('superseded by newer ai job') ||
    display.includes('timed out waiting for job') ||
    error.includes('timed out waiting for job')
  );
}

function collectRepairTargetCellIds(workbook, activeSheetId, explicitTargetCellIds) {
  const normalizedExplicit = normalizeRepairTargetCellIds(explicitTargetCellIds);
  if (normalizedExplicit.length) return normalizedExplicit;
  return listWorkbookSheetCellEntries(workbook, activeSheetId)
    .filter((entry) => isRepairableRuntimeCell(entry && entry.cell))
    .map((entry) => String(entry.cellId || '').toUpperCase())
    .filter(Boolean);
}

function collectRepairTargetCellIdsFromDocumentSources(
  runtimeWorkbookValue,
  documentWorkbookValue,
  activeSheetId,
) {
  const normalizedSheetId = String(activeSheetId || '').trim();
  if (!normalizedSheetId) return [];
  const runtimeWorkbook = decodeWorkbookDocument(runtimeWorkbookValue || {});
  const documentWorkbook = decodeWorkbookDocument(documentWorkbookValue || {});
  const seen = new Set();
  const targets = [];
  listWorkbookSheetCellEntries(documentWorkbook, normalizedSheetId).forEach(
    ({ cellId, cell }) => {
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedCellId || seen.has(normalizedCellId)) return;
      const source = getCellSourceText(cell);
      if (
        !source ||
        (!isExplicitAsyncAIFormula(source) && !source.trim().startsWith('@@'))
      ) {
        return;
      }
      const runtimeCell = getWorkbookCellRecord(
        runtimeWorkbook,
        normalizedSheetId,
        normalizedCellId,
      );
      const state = normalizeCellStatusCode(
        getCellStateText(runtimeCell),
        CELL_STATUSES.EMPTY,
      );
      if (
        state !== CELL_STATUSES.PENDING &&
        state !== CELL_STATUSES.STALE &&
        state !== CELL_STATUSES.FAILED
      ) {
        return;
      }
      seen.add(normalizedCellId);
      targets.push(normalizedCellId);
    },
  );
  return targets;
}

async function cancelActiveSheetAIJobsForTargets({
  sheetDocumentId,
  activeSheetId,
  targetCellIds,
  staleAfterMs,
  cancelActiveJobs,
}) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  const normalizedActiveSheetId = String(activeSheetId || '').trim();
  const normalizedTargets = normalizeRepairTargetCellIds(targetCellIds);
  if (!normalizedSheetDocumentId || !normalizedActiveSheetId || !normalizedTargets.length) {
    return 0;
  }
  const selector = {
    type: {
      $in: [
        'ai.request_chat',
        'ai.generate_image',
        'ai.generate_video',
        'ai.generate_audio',
      ],
    },
    status: {
      $in: [
        JOB_STATUS.QUEUED,
        JOB_STATUS.LEASED,
        JOB_STATUS.RUNNING,
        JOB_STATUS.RETRYING,
      ],
    },
    'payload.queueMeta.sheetDocumentId': normalizedSheetDocumentId,
    'payload.queueMeta.activeSheetId': normalizedActiveSheetId,
    'payload.queueMeta.sourceCellId': { $in: normalizedTargets },
  };
  if (cancelActiveJobs !== true) {
    const cutoffMs = Date.now() - Math.max(60_000, Number(staleAfterMs) || 10 * 60_000);
    selector.updatedAt = { $lte: new Date(cutoffMs) };
  }
  const cancelledAt = new Date();
  const result = await Jobs.updateAsync(
    selector,
    {
      $set: {
        status: JOB_STATUS.CANCELLED,
        updatedAt: cancelledAt,
        completedAt: cancelledAt,
        lastError: 'Cancelled by stuck-cell repair',
        lockUntil: null,
      },
      $unset: {
        leaseTimeoutMs: '',
        heartbeatIntervalMs: '',
        lockToken: '',
      },
    },
    { multi: true },
  );
  return Number(result || 0);
}

function markRepairTargetsStale(workbook, activeSheetId, targetCellIds) {
  const changed = [];
  normalizeRepairTargetCellIds(targetCellIds).forEach((cellId) => {
    const existing = getWorkbookCellRecord(workbook, activeSheetId, cellId);
    if (!existing || !isRepairableRuntimeCell(existing)) return;
    setWorkbookCellRecord(workbook, activeSheetId, cellId, {
      ...existing,
      state: getCellStatusName(CELL_STATUSES.STALE),
      value: '',
      displayValue: '',
      displayShort: '',
      displayTruncated: false,
      error: '',
      generatedBy: '',
      runtime: {
        ...(existing && existing.runtime && typeof existing.runtime === 'object'
          ? existing.runtime
          : {}),
        state: getCellStatusName(CELL_STATUSES.STALE),
        value: '',
        displayValue: '',
        displayShort: '',
        displayTruncated: false,
        error: '',
        generatedBy: '',
      },
    });
    changed.push(cellId);
  });
  return changed;
}

export async function applyRuntimeWorkbookMutation({
  sheetDocumentId,
  activeSheetId = '',
  debugTraceId = '',
  previousWorkbook = null,
  nextWorkbook,
  channelLabel = '',
  suppressEvents = false,
  expectedRuntimeRevision = '',
  skipAppliedAIJobOverlay = false,
  mutationPath = '',
  protectedCellKeys = [],
}) {
  const normalizedSheetDocumentId = String(sheetDocumentId || '').trim();
  return runSerializedRuntimeMutation(normalizedSheetDocumentId, async () => {
    const normalizedActiveSheetId = String(activeSheetId || '').trim();
    if (!normalizedSheetDocumentId) {
      throw new AppError(
        'sheet-not-found',
        'Runtime workbook mutation requires a sheetDocumentId',
      );
    }

    const latestSheetDocument = await Sheets.findOneAsync(
      { _id: normalizedSheetDocumentId },
      { fields: { workbook: 1, runtimeWorkbook: 1 } },
    );
    const latestPersistedWorkbook =
      getMergedWorkbookFromSheetDocument(latestSheetDocument);
    const normalizedPreviousWorkbook = previousWorkbook
      ? decodeWorkbookDocument(previousWorkbook)
      : latestPersistedWorkbook;
    const staleSafeNextWorkbook = previousWorkbook
      ? preserveUnchangedRuntimeCellsFromLatest(
          nextWorkbook || {},
          normalizedPreviousWorkbook,
          latestPersistedWorkbook,
          { protectedCellKeys },
        )
      : decodeWorkbookDocument(nextWorkbook || {});
    const jobResultOverlayWorkbook = skipAppliedAIJobOverlay
      ? staleSafeNextWorkbook
      : await overlayLatestAppliedAIJobResults(
          staleSafeNextWorkbook,
          normalizedSheetDocumentId,
        );
    const normalizedNextWorkbook = await externalizeWorkbookAttachmentArtifacts(
      jobResultOverlayWorkbook,
      {
        sheetDocumentId: normalizedSheetDocumentId,
        scope: 'runtime-workbook',
      },
    );
    logRuntimeWorkbookValueChanges({
      sheetDocumentId: normalizedSheetDocumentId,
      activeSheetId: normalizedActiveSheetId,
      previousWorkbook: latestPersistedWorkbook,
      nextWorkbook: normalizedNextWorkbook,
      path:
        String(mutationPath || '').trim() ||
        (skipAppliedAIJobOverlay
          ? 'runtime-mutation:skip-applied-ai-overlay'
          : 'runtime-mutation'),
      debugTraceId,
      channelLabel,
      skipAppliedAIJobOverlay,
    });
    const expectedRevision = String(expectedRuntimeRevision || '').trim();
    if (expectedRevision) {
      const latestRevisionDocument = await Sheets.findOneAsync(
        { _id: normalizedSheetDocumentId },
        { fields: { updatedAt: 1, runtimeUpdatedAt: 1 } },
      );
      assertRuntimeRevisionUnchangedForCompute(
        latestRevisionDocument,
        expectedRevision,
      );
    }
    const previousDocumentWorkbook = stripWorkbookRuntimeStateForDocumentPersist(
      normalizedPreviousWorkbook,
    );
    const nextDocumentWorkbook = stripWorkbookRuntimeStateForDocumentPersist(
      normalizedNextWorkbook,
    );
    const documentWorkbookChanged =
      JSON.stringify(encodeWorkbookForDocument(previousDocumentWorkbook)) !==
      JSON.stringify(encodeWorkbookForDocument(nextDocumentWorkbook));
    const persistedAt = new Date();
    const persistedDocumentRevision = toWorkbookRevision(persistedAt);
    const workbookForRuntimePersist = documentWorkbookChanged
      ? updateRuntimeCalcGraphDocumentRevision(
          normalizedNextWorkbook,
          persistedDocumentRevision,
        )
      : normalizedNextWorkbook;
    const compactedNextWorkbook = await externalizeWorkbookCacheEntriesAsync(
      workbookForRuntimePersist,
      {
        sheetDocumentId: normalizedSheetDocumentId,
      },
    );
    await compactWorkbookCellTextPayloads(compactedNextWorkbook, {
      sheetDocumentId: normalizedSheetDocumentId,
      scope: 'runtime-workbook',
    });
    assertWorkbookHasNoInlineAttachmentContent(compactedNextWorkbook, {
      label: `applyRuntimeWorkbookMutation:${normalizedSheetDocumentId}`,
    });
    assertWorkbookHasNoInlineCacheEntries(compactedNextWorkbook, {
      label: `applyRuntimeWorkbookMutation:${normalizedSheetDocumentId}`,
    });
    const previousWorkbookForRuntimeDiff =
      stripWorkbookAttachmentInlineData(normalizedPreviousWorkbook);
    const mergedNextWorkbook = mergeRuntimeWorkbookIntoDocumentWorkbook(
      compactedNextWorkbook,
      buildRuntimeWorkbookSnapshot(compactedNextWorkbook),
    );
    const nextWorkbookForRuntimeDiff =
      stripWorkbookAttachmentInlineData(mergedNextWorkbook);
    const changedCellIds = normalizedActiveSheetId
      ? collectChangedRuntimeCellIdsForSheet(
          previousWorkbookForRuntimeDiff,
          nextWorkbookForRuntimeDiff,
          normalizedActiveSheetId,
        )
      : [];
    const attachmentStrippedWorkbook =
      stripWorkbookAttachmentInlineData(compactedNextWorkbook);
    if (documentWorkbookChanged) {
      await updateSheetDocumentFields(normalizedSheetDocumentId, {
        set: {
          workbook: encodeWorkbookForDocument(
            stripWorkbookRuntimeStateForDocumentPersist(
              stripDependencyGraphFromDocumentWorkbook(
                stripWorkbookCachesForPersist(nextDocumentWorkbook),
                'runtime-source-mutation',
              ),
            ),
          ),
          runtimeWorkbook: encodeWorkbookForDocument(
            stripWorkbookCachesForPersist(
              buildRuntimeWorkbookSnapshot(attachmentStrippedWorkbook),
              { preserveRuntimeCalcGraph: true },
            ),
          ),
          ...buildSheetChannelIndexFields(compactedNextWorkbook),
          updatedAt: persistedAt,
          runtimeUpdatedAt: persistedAt,
        },
        unset: {
          storage: '',
        },
      });
    } else {
      await updateSheetRuntimeFields(normalizedSheetDocumentId, {
        set: {
          runtimeWorkbook: encodeWorkbookForDocument(
            stripWorkbookCachesForPersist(
              buildRuntimeWorkbookSnapshot(attachmentStrippedWorkbook),
              { preserveRuntimeCalcGraph: true },
            ),
          ),
          ...buildSheetChannelIndexFields(compactedNextWorkbook),
          runtimeUpdatedAt: persistedAt,
        },
        unset: {
          storage: '',
        },
      });
    }
    const runtimeRevision = toWorkbookRevision(persistedAt);
    if (!suppressEvents && normalizedActiveSheetId && changedCellIds.length) {
      publishWorkbookRuntimeUpdatedEvent({
        sheetDocumentId: normalizedSheetDocumentId,
        activeSheetId: normalizedActiveSheetId,
        debugTraceId: String(debugTraceId || ''),
        revision: runtimeRevision,
        runtimeRevision,
        changedCellIds,
        cellPatchBySheet: await buildCellPatchBySheet(
          nextWorkbookForRuntimeDiff,
          normalizedActiveSheetId,
          changedCellIds,
          {
            sheetDocumentId: normalizedSheetDocumentId,
            scope: 'runtime-workbook',
          },
        ),
        channelLabel: String(channelLabel || ''),
        mutationPath:
          String(mutationPath || '').trim() ||
          (skipAppliedAIJobOverlay
            ? 'runtime-mutation:skip-applied-ai-overlay'
            : 'runtime-mutation'),
      });
    }
    return {
      runtimeRevision,
      changedCellIds,
      workbook: mergedNextWorkbook,
    };
  });
}

async function buildWorkbookCellPatchRecord(workbook, sheetId, cellId, options = {}) {
  const normalizedSheetId = String(sheetId || '');
  const normalizedCellId = String(cellId || '').toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return null;
  const cell = getWorkbookCellRecord(workbook, normalizedSheetId, normalizedCellId);
  const compactCell = await compactWorkbookCellRecordPayload(cell, {
    sheetDocumentId: String(options.sheetDocumentId || '').trim(),
    sheetId: normalizedSheetId,
    cellId: normalizedCellId,
    scope: String(options.scope || 'runtime-workbook').trim() || 'runtime-workbook',
  });
  if (!compactCell || typeof compactCell !== 'object') {
    return buildWorkbookCellPatchRecordFromCell(compactCell);
  }
  const compactRuntimeCell =
    compactCell.runtime && typeof compactCell.runtime === 'object'
      ? {
          ...compactCell,
          runtime: {
            ...compactCell.runtime,
            value: String(compactCell.value == null ? '' : compactCell.value),
            displayValue: String(
              compactCell.displayValue == null ? '' : compactCell.displayValue,
            ),
          },
        }
      : compactCell;
  return buildWorkbookCellPatchRecordFromCell(compactRuntimeCell);
}

function normalizeRuntimeCellForDiff(cellValue) {
  return normalizeRuntimeCellForDiffRecord(cellValue);
}

function collectChangedRuntimeCellIdsForSheet(
  previousWorkbook,
  nextWorkbook,
  activeSheetId,
) {
  const normalizedSheetId = String(activeSheetId || '');
  if (!normalizedSheetId) return [];
  const cellIds = new Set(
    [
      ...listWorkbookSheetCellEntries(previousWorkbook, normalizedSheetId),
      ...listWorkbookSheetCellEntries(nextWorkbook, normalizedSheetId),
    ].map((entry) => String((entry && entry.cellId) || '').toUpperCase()),
  );

  return Array.from(cellIds)
    .filter(Boolean)
    .filter((cellId) => {
      const before = normalizeRuntimeCellForDiff(
        getWorkbookCellRecord(previousWorkbook, normalizedSheetId, cellId),
      );
      const after = normalizeRuntimeCellForDiff(
        getWorkbookCellRecord(nextWorkbook, normalizedSheetId, cellId),
      );
      return JSON.stringify(before) !== JSON.stringify(after);
    });
}

async function buildCellPatchBySheet(
  workbook,
  sheetId,
  changedCellIds = [],
  options = {},
) {
  const normalizedSheetId = String(sheetId || '');
  const normalizedCellIds = Array.isArray(changedCellIds)
    ? changedCellIds
        .map((cellId) => String(cellId || '').toUpperCase())
        .filter(Boolean)
    : [];
  if (!normalizedSheetId || !normalizedCellIds.length) return null;
  const sheetPatch = {};
  for (const cellId of normalizedCellIds) {
    const patch = await buildWorkbookCellPatchRecord(
      workbook,
      normalizedSheetId,
      cellId,
      options,
    );
    if (!patch) continue;
    sheetPatch[cellId] = patch;
  }
  if (!Object.keys(sheetPatch).length) return null;
  return {
    [normalizedSheetId]: sheetPatch,
  };
}

function buildSheetCellTargetMap(workbookValue, sheetId) {
  const normalizedSheetId = String(sheetId || '').trim();
  if (!normalizedSheetId) return null;
  const sheet = getWorkbookSheetRecord(workbookValue || {}, normalizedSheetId);
  const cells =
    sheet && sheet.cells && typeof sheet.cells === 'object' ? sheet.cells : {};
  const ids = Object.keys(cells)
    .map((cellId) => String(cellId || '').trim().toUpperCase())
    .filter(Boolean);
  if (!ids.length) return null;
  return {
    [normalizedSheetId]: ids.reduce((acc, cellId) => {
      acc[cellId] = true;
      return acc;
    }, {}),
  };
}

function selectComputeTargetCellMapForPolicy({
  computePolicy,
  explicitTargetCellMap,
  idleActiveSheetTargetCellMap,
  changedSignals,
}) {
  const targetPolicy = String(computePolicy && computePolicy.targetPolicy || '').trim();
  const hasChangedSignals = Array.isArray(changedSignals) && changedSignals.length > 0;
  if (targetPolicy === 'full') {
    return { targetCellMap: null, targetAuthority: 'full-workbook' };
  }
  if (targetPolicy === 'active-sheet') {
    return {
      targetCellMap: idleActiveSheetTargetCellMap || explicitTargetCellMap || null,
      targetAuthority: idleActiveSheetTargetCellMap
        ? 'idle-active-sheet'
        : explicitTargetCellMap
          ? 'client-explicit-targets'
          : 'full-workbook',
    };
  }
  if (targetPolicy === 'explicit-targets') {
    return {
      targetCellMap: explicitTargetCellMap || idleActiveSheetTargetCellMap || null,
      targetAuthority: explicitTargetCellMap
        ? 'client-explicit-targets'
        : idleActiveSheetTargetCellMap
          ? 'idle-active-sheet'
          : 'full-workbook',
    };
  }
  if (targetPolicy === 'changed-closure' || targetPolicy === 'repair') {
    return {
      targetCellMap: hasChangedSignals ? null : idleActiveSheetTargetCellMap,
      targetAuthority: hasChangedSignals
        ? 'server-changed-closure'
        : idleActiveSheetTargetCellMap
          ? 'idle-active-sheet'
          : 'server-changed-closure',
    };
  }
  return {
    targetCellMap: explicitTargetCellMap || idleActiveSheetTargetCellMap || null,
    targetAuthority: explicitTargetCellMap
      ? 'client-explicit-targets'
      : idleActiveSheetTargetCellMap
        ? 'idle-active-sheet'
        : 'server-changed-closure',
  };
}

function mergeCellIdLists(...lists) {
  const merged = [];
  lists.forEach((list) => {
    if (!Array.isArray(list)) return;
    list.forEach((cellId) => {
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedCellId) return;
      if (!merged.includes(normalizedCellId)) merged.push(normalizedCellId);
    });
  });
  return merged;
}

function collectComputedRuntimePatchCellIdsForSheet(result, activeSheetId) {
  const normalizedSheetId = String(activeSheetId || '').trim();
  const source = result && typeof result === 'object' ? result : {};
  const ids = [];
  if (source.values && typeof source.values === 'object' && !Array.isArray(source.values)) {
    ids.push(...Object.keys(source.values));
  }
  const valuesBySheet =
    source.valuesBySheet && typeof source.valuesBySheet === 'object'
      ? source.valuesBySheet
      : {};
  const activeSheetValues =
    normalizedSheetId &&
    valuesBySheet[normalizedSheetId] &&
    typeof valuesBySheet[normalizedSheetId] === 'object' &&
    !Array.isArray(valuesBySheet[normalizedSheetId])
      ? valuesBySheet[normalizedSheetId]
      : null;
  if (activeSheetValues) ids.push(...Object.keys(activeSheetValues));
  return mergeCellIdLists(ids);
}

export async function initSheets() {
  return undefined;
}

registerMethods({
  async 'artifacts.listMediaLibrary'(options = {}) {
    check(options, Match.Maybe(Object));
    return listMediaLibraryArtifacts(this, options || {});
  },

  async 'artifacts.createMediaPublicLink'(artifactId) {
    check(artifactId, String);
    return createMediaPublicLink(this, artifactId);
  },

  async 'sheets.list'() {
    assertSheetMethodContext(this);
    await maybeClaimLegacySheetsForContext(this);
    const ownerUserId = getMethodUserId(this);
    const query = isSheetOwnershipEnforced(this)
      ? { ownerUserId }
      : {};
    const rows = await Sheets.find(query, {
      fields: {
        name: 1,
        ownerUserId: 1,
        createdAt: 1,
        updatedAt: 1,
      },
      sort: { updatedAt: -1, createdAt: -1 },
    }).fetchAsync();
    return rows.map((row) => ({
      _id: String((row && row._id) || ''),
      name: String((row && row.name) || 'Untitled'),
      ownerUserId: normalizeSheetOwnerUserId(row && row.ownerUserId),
      createdAt: row && row.createdAt ? new Date(row.createdAt) : null,
      updatedAt: row && row.updatedAt ? new Date(row.updatedAt) : null,
    }));
  },

  async 'sheets.one'(sheetId, options = null) {
    check(sheetId, String);
    check(options, Match.Maybe(Object));

    let sheetDocument = await findAccessibleSheetDocument(sheetId, this);
    if (!sheetDocument) return null;
    const storedRuntimeAuthority = await getStoredWorkbookRuntimeAuthority(
      sheetId,
      this,
    );
    if (storedRuntimeAuthority === 'v2-only') {
      const shouldHydrateAttachments = !!(
        options &&
        typeof options === 'object' &&
        options.hydrateAttachments === true
      );
      const shouldHydrateCaches = !!(
        options &&
        typeof options === 'object' &&
        options.hydrateCaches === true
      );
      const shouldHydrateCellText = !!(
        options &&
        typeof options === 'object' &&
        options.hydrateCellText === true
      );
      let authoredWorkbook = decodeWorkbookDocument(
        sheetDocument.workbook || {},
      );
      if (shouldHydrateAttachments) {
        authoredWorkbook =
          await hydrateWorkbookAttachmentArtifacts(authoredWorkbook);
      }
      if (shouldHydrateCellText) {
        authoredWorkbook =
          await hydrateWorkbookCellTextPayloads(authoredWorkbook);
      }
      if (shouldHydrateCaches) {
        authoredWorkbook =
          await hydrateWorkbookCacheEntriesAsync(authoredWorkbook);
      }
      const responseWorkbook = compactWorkbookForClientResponse(
        omitWorkbookCachesForClient(authoredWorkbook),
      );
      const {
        runtimeWorkbook: _omittedRuntimeWorkbook,
        runtimeUpdatedAt: _omittedRuntimeUpdatedAt,
        ...sheetDocumentPayload
      } = sheetDocument || {};
      return {
        ...sheetDocumentPayload,
        workbook: responseWorkbook,
        documentRevision: getDocumentRevisionFromSheetDocument(sheetDocument),
        runtimeRevision: '',
        runtimeAuthority: 'v2',
        runtimeMode: 'v2-only',
      };
    }
    sheetDocument =
      (await normalizeSheetDocument(String(sheetDocument._id || sheetId || ''))) ||
      sheetDocument;
    const shouldHydrateAttachments = !!(
      options &&
      typeof options === 'object' &&
      options.hydrateAttachments === true
    );
    const shouldHydrateCaches = !!(
      options &&
      typeof options === 'object' &&
      options.hydrateCaches === true
    );
    const shouldHydrateCellText = !!(
      options &&
      typeof options === 'object' &&
      options.hydrateCellText === true
    );
    const baseMergedWorkbook = shouldHydrateCellText
      ? await hydrateWorkbookCellTextPayloads(
          shouldHydrateAttachments
            ? await hydrateWorkbookAttachmentArtifacts(
                getMergedWorkbookFromSheetDocument(sheetDocument),
              )
            : getMergedWorkbookFromSheetDocument(sheetDocument),
        )
      : shouldHydrateAttachments
      ? await hydrateWorkbookAttachmentArtifacts(
          getMergedWorkbookFromSheetDocument(sheetDocument),
        )
      : getMergedWorkbookFromSheetDocument(sheetDocument);
    const recoveredAttachments =
      await recoverWorkbookAttachmentsFromOwnedArtifacts(
        String(sheetDocument._id || sheetId || ''),
        sheetDocument,
        baseMergedWorkbook,
      );
    let mergedWorkbook = recoveredAttachments.workbook || baseMergedWorkbook;
    if (recoveredAttachments.changed === true) {
      const recoveredAt = new Date();
      const documentWorkbook = stripDependencyGraphFromDocumentWorkbook(
        stripWorkbookCachesForPersist(mergedWorkbook),
        'owned-artifact-attachment-recovery',
      );
      await updateSheetDocumentFields(String(sheetDocument._id || sheetId || ''), {
        set: {
          workbook: encodeWorkbookForDocument(documentWorkbook),
          ...buildSheetChannelIndexFields(documentWorkbook),
          updatedAt: recoveredAt,
        },
        unset: {
          storage: '',
        },
      });
      sheetDocument = {
        ...sheetDocument,
        workbook: encodeWorkbookForDocument(documentWorkbook),
        updatedAt: recoveredAt,
      };
      mergedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    }
    const recoveredPendingAttachments =
      await reconcilePendingAttachmentJobsForSheetDocument(
        String(sheetDocument._id || sheetId || ''),
        sheetDocument,
        mergedWorkbook,
      );
    if (recoveredPendingAttachments && recoveredPendingAttachments.recoveredCells > 0) {
      sheetDocument =
        (await normalizeSheetDocument(String(sheetDocument._id || sheetId || ''))) ||
        sheetDocument;
      mergedWorkbook =
        recoveredPendingAttachments.workbook &&
        typeof recoveredPendingAttachments.workbook === 'object'
          ? decodeWorkbookDocument(recoveredPendingAttachments.workbook)
          : getMergedWorkbookFromSheetDocument(sheetDocument);
    }
    const responseWorkbookSource = shouldHydrateCaches
      ? await hydrateWorkbookCacheEntriesAsync(mergedWorkbook)
      : mergedWorkbook;
    const responseWorkbook = compactWorkbookForClientResponse(
      omitWorkbookCachesForClient(
        responseWorkbookSource,
      ),
    );
    const {
      runtimeWorkbook: _omittedRuntimeWorkbook,
      ...sheetDocumentPayload
    } = sheetDocument || {};
    return {
      ...sheetDocumentPayload,
      workbook: responseWorkbook,
      documentRevision: getDocumentRevisionFromSheetDocument(sheetDocument),
      runtimeRevision: getRuntimeRevisionFromSheetDocument(sheetDocument),
    };
  },

  async 'sheets.createPublicWebsiteCellLink'(sheetId, activeSheetId, cellId) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellId, String);
    assertSheetMethodContext(this);

    const normalizedActiveSheetId = String(activeSheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedActiveSheetId || !normalizedCellId) {
      throw new AppError('invalid-website-cell', 'Website cell address is required');
    }

    const sheetDocument = await requireAccessibleSheetDocument(sheetId, this);
    const normalizedSheetId = String(sheetDocument._id || sheetId || '').trim();
    const workbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    const snapshot = await resolveWebsiteCellStaticSnapshotFromWorkbook(
      workbook,
      normalizedActiveSheetId,
      normalizedCellId,
    );
    if (!snapshot) {
      throw new AppError(
        'not-website-cell',
        'Public links can only be created for previewable attachment cells',
      );
    }
    const previewKind = String(snapshot.previewKind || 'html').trim().toLowerCase();
    let contentArtifactId = String(snapshot.contentArtifactId || '').trim();
    const fileName =
      previewKind === 'html'
        ? normalizeWebsiteFileName(snapshot.fileName, `${normalizedCellId.toLowerCase()}.html`)
        : String(snapshot.fileName || `${normalizedCellId.toLowerCase()}`).trim();
    if (previewKind === 'html') {
      const htmlArtifact = await createTextArtifact({
        text: snapshot.html,
        mimeType: 'text/html; charset=utf-8',
        fileName,
        owner: { sheetDocumentId: normalizedSheetId },
      });
      contentArtifactId = String((htmlArtifact && htmlArtifact._id) || '').trim();
    } else if (previewKind === 'text' && !contentArtifactId) {
      const textArtifact = await createTextArtifact({
        text: String(snapshot.text || ''),
        mimeType: String(snapshot.type || 'text/plain; charset=utf-8'),
        fileName,
        owner: { sheetDocumentId: normalizedSheetId },
      });
      contentArtifactId = String((textArtifact && textArtifact._id) || '').trim();
    }

    const access =
      sheetDocument.publicAccess && typeof sheetDocument.publicAccess === 'object'
        ? sheetDocument.publicAccess
        : {};
    const websiteCells =
      access.websiteCells && typeof access.websiteCells === 'object'
        ? { ...access.websiteCells }
        : {};
    const cellKey = buildPublicWebsiteCellKey(normalizedActiveSheetId, normalizedCellId);
    websiteCells[cellKey] = true;
    const websiteCellSnapshots =
      access.websiteCellSnapshots && typeof access.websiteCellSnapshots === 'object'
        ? { ...access.websiteCellSnapshots }
        : {};
    const websiteLinks =
      access.websiteLinks && typeof access.websiteLinks === 'object'
        ? { ...access.websiteLinks }
        : {};
    const existingSnapshot = websiteCellSnapshots[cellKey];
    const shortCode =
      normalizePublicWebsiteShortCode(existingSnapshot && existingSnapshot.shortCode) ||
      (await createUniquePublicWebsiteShortCode(websiteLinks));
    websiteCellSnapshots[cellKey] = {
      contentArtifactId,
      binaryArtifactId: String(snapshot.binaryArtifactId || '').trim(),
      fileName,
      type: String(snapshot.type || (previewKind === 'html' ? 'text/html; charset=utf-8' : '')).trim(),
      generatedAs: previewKind === 'html' ? 'WEBSITE' : 'ATTACHMENT',
      previewKind,
      previewUrl: String(snapshot.previewUrl || ''),
      downloadUrl: String(snapshot.downloadUrl || ''),
      websiteContextArtifacts: snapshot.websiteContextArtifacts,
      shortCode,
      updatedAt: new Date(),
      updatedByUserId: getMethodUserId(this),
    };
    websiteLinks[shortCode] = {
      contentArtifactId,
      binaryArtifactId: String(snapshot.binaryArtifactId || '').trim(),
      fileName,
      type: String(snapshot.type || (previewKind === 'html' ? 'text/html; charset=utf-8' : '')).trim(),
      generatedAs: previewKind === 'html' ? 'WEBSITE' : 'ATTACHMENT',
      previewKind,
      previewUrl: String(snapshot.previewUrl || ''),
      downloadUrl: String(snapshot.downloadUrl || ''),
      sheetId: normalizedSheetId,
      activeSheetId: normalizedActiveSheetId,
      cellId: normalizedCellId,
      websiteContextArtifacts: snapshot.websiteContextArtifacts,
      enabled: true,
      updatedAt: new Date(),
      updatedByUserId: getMethodUserId(this),
    };
    await updateSheetDocumentFields(normalizedSheetId, {
      set: {
        publicAccess: {
          ...access,
          websiteCells,
          websiteCellSnapshots,
          websiteLinks,
          updatedAt: new Date(),
          updatedByUserId: getMethodUserId(this),
        },
      },
    });
    return {
      sheetId: normalizedSheetId,
      activeSheetId: normalizedActiveSheetId,
      cellId: normalizedCellId,
      shortCode,
      publicPath:
        '/w/' +
        encodeURIComponent(shortCode),
    };
  },

  async 'sheets.cellContent'(sheetId, activeSheetId, cellId) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellId, String);

    const normalizedSheetDocumentId = String(sheetId || '').trim();
    const normalizedActiveSheetId = String(activeSheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedSheetDocumentId || !normalizedActiveSheetId || !normalizedCellId) {
      throw new AppError('invalid-cell', 'Cell address is required');
    }
    const sheetDocument = await requireAccessibleSheetDocument(
      normalizedSheetDocumentId,
      this,
    );
    const workbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    const cell = await getWorkbookCellRecordHydrated(
      workbook,
      normalizedActiveSheetId,
      normalizedCellId,
    );
    if (!cell) return null;
    return {
      sheetDocumentId: normalizedSheetDocumentId,
      activeSheetId: normalizedActiveSheetId,
      cellId: normalizedCellId,
      source: getCellSourceText(cell),
      value: getCellRuntimeValueText(cell),
      displayValue: getCellDisplayValueText(cell),
      state: getCellStateText(cell),
      error: getCellErrorText(cell),
      generatedBy: getCellGeneratedByText(cell),
      displayShort: String(cell.displayShort || ''),
      displayTruncated: cell.displayTruncated === true,
    };
  },

  async 'sheets.cellPayload'(sheetId, activeSheetId, cellId, fieldKey = 'displayValue') {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellId, String);
    check(fieldKey, String);

    const normalizedSheetDocumentId = String(sheetId || '').trim();
    const normalizedActiveSheetId = String(activeSheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    const normalizedFieldKey =
      String(fieldKey || '').trim() === 'value' ? 'value' : 'displayValue';
    if (!normalizedSheetDocumentId || !normalizedActiveSheetId || !normalizedCellId) {
      throw new AppError('invalid-cell', 'Cell address is required');
    }
    const sheetDocument = await requireAccessibleSheetDocument(
      normalizedSheetDocumentId,
      this,
    );
    const workbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    return {
      sheetDocumentId: normalizedSheetDocumentId,
      activeSheetId: normalizedActiveSheetId,
      cellId: normalizedCellId,
      fieldKey: normalizedFieldKey,
      value: await getWorkbookCellTextFieldHydrated(
        workbook,
        normalizedActiveSheetId,
        normalizedCellId,
        normalizedFieldKey,
      ),
    };
  },

  async 'sheets.debugCellState'(sheetId, activeSheetId, cellIds) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellIds, [String]);

    const normalizedSheetDocumentId = String(sheetId || '').trim();
    const normalizedActiveSheetId = String(activeSheetId || '').trim();
    const normalizedCellIds = normalizeDebugCellIdList(cellIds);
    const sheetDocument = await requireAccessibleSheetDocument(
      normalizedSheetDocumentId,
      this,
    );
    const workbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    return {
      sheetDocumentId: normalizedSheetDocumentId,
      activeSheetId: normalizedActiveSheetId,
      documentRevision: getDocumentRevisionFromSheetDocument(sheetDocument),
      runtimeRevision: getRuntimeRevisionFromSheetDocument(sheetDocument),
      cells: normalizedCellIds.map((cellId) =>
        buildServerCellDebugState(workbook, normalizedActiveSheetId, cellId),
      ),
    };
  },

  async 'sheets.debugDependencyState'(sheetId, activeSheetId, cellId) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellId, String);

    const normalizedSheetDocumentId = String(sheetId || '').trim();
    const normalizedActiveSheetId = String(activeSheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    const sheetDocument = await requireAccessibleSheetDocument(
      normalizedSheetDocumentId,
      this,
    );
    const workbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    return {
      sheetDocumentId: normalizedSheetDocumentId,
      activeSheetId: normalizedActiveSheetId,
      cellId: normalizedCellId,
      documentRevision: getDocumentRevisionFromSheetDocument(sheetDocument),
      runtimeRevision: getRuntimeRevisionFromSheetDocument(sheetDocument),
      cell: buildServerCellDebugState(workbook, normalizedActiveSheetId, normalizedCellId),
      dependency: buildDependencyGraphValidation(
        workbook,
        normalizedActiveSheetId,
        normalizedCellId,
      ),
    };
  },

  async 'sheets.exportRuntimeVirtualFormulaPackage'(sheetId, activeSheetId, cellId, options) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellId, String);
    check(options, Match.Maybe(Object));
    await requireAccessibleSheetDocument(sheetId, this);

    const result = await exportRuntimeVirtualFormulaPackage(
      sheetId,
      activeSheetId,
      cellId,
      options || {},
    );
    if (!result || !result.package) {
      throw new AppError(
        'virtual-formula-not-found',
        'Runtime virtual formula definition not found for the selected cell',
        result && result.debug ? result.debug : null,
      );
    }
    return result.package;
  },

  async 'sheets.debugExportRuntimeVirtualFormulaPackage'(sheetId, activeSheetId, cellId) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellId, String);
    await requireAccessibleSheetDocument(sheetId, this);
    return exportRuntimeVirtualFormulaPackage(sheetId, activeSheetId, cellId);
  },

  async 'sheets.previewRuntimeVirtualFormulaPackageExport'(sheetId, activeSheetId, cellId) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(cellId, String);
    await requireAccessibleSheetDocument(sheetId, this);
    const result = await exportRuntimeVirtualFormulaPackage(
      sheetId,
      activeSheetId,
      cellId,
      {},
    );
    if (!result || !result.package) {
      throw new AppError(
        'virtual-formula-not-found',
        'Runtime virtual formula definition not found for the selected cell',
        result && result.debug ? result.debug : null,
      );
    }
    return {
      package: result.package,
      fileDependencies: Array.isArray(result.fileDependencies) ? result.fileDependencies : [],
    };
  },

  async 'sheets.create'(name) {
    check(name, Match.Maybe(String));

    assertSheetMethodContext(this, 'Workbook creation requires an authenticated user');
    const now = new Date();
    const count = (await Sheets.find().countAsync()) + 1;
    const sheetName = String(name || '').trim() || `Metacell ${count}`;
    const workbook = buildWorkbookFromFlatStorage({});
    const ownerUserId = getMethodUserId(this);

    const sheetId = await Sheets.insertAsync({
      name: sheetName,
      ...(ownerUserId ? { ownerUserId } : {}),
      workbook: encodeWorkbookForDocument(workbook),
      runtimeWorkbook: encodeWorkbookForDocument({}),
      createdAt: now,
      updatedAt: now,
      runtimeUpdatedAt: null,
    });
    publishSheetsEvent('sheets.created', {
      sheetId,
      name: sheetName,
      ownerUserId,
      createdAt: now,
      updatedAt: now,
    });
    return sheetId;
  },

  async 'sheets.importWorkbook'(name, workbookValue) {
    check(name, Match.Maybe(String));
    check(workbookValue, isPlainObject);

    assertSheetMethodContext(this, 'Workbook import requires an authenticated user');
    let imported;
    try {
      imported = normalizeImportedWorkbook(name, workbookValue);
    } catch (error) {
      throw new AppError(
        'invalid-excel-workbook',
        String(error && error.message ? error.message : 'Imported workbook is invalid'),
      );
    }
    const now = new Date();
    const ownerUserId = getMethodUserId(this);
    const documentWorkbook = stripWorkbookRuntimeStateForDocumentPersist(
      imported.workbook,
    );
    const runtimeWorkbook = buildRuntimeWorkbookSnapshot(imported.workbook);
    const sheetId = await Sheets.insertAsync({
      name: imported.name,
      ...(ownerUserId ? { ownerUserId } : {}),
      workbook: encodeWorkbookForDocument(documentWorkbook),
      runtimeWorkbook: encodeWorkbookForDocument(runtimeWorkbook),
      createdAt: now,
      updatedAt: now,
      runtimeUpdatedAt: now,
    });
    publishSheetsEvent('sheets.created', {
      sheetId,
      name: imported.name,
      ownerUserId,
      createdAt: now,
      updatedAt: now,
      importFormat: 'excel',
      importedSheetCount: imported.sheetCount,
      importedCellCount: imported.cellCount,
    });
    return {
      sheetId,
      name: imported.name,
      sheetCount: imported.sheetCount,
      cellCount: imported.cellCount,
    };
  },

  async 'sheets.createFormulaTestWorkbook'(name) {
    check(name, Match.Maybe(String));

    assertSheetMethodContext(this, 'Workbook creation requires an authenticated user');
    const now = new Date();
    const workbook = await buildComputedFormulaTestWorkbook();
    const sheetName = String(name || '').trim() || 'Formula Test Bench';
    const ownerUserId = getMethodUserId(this);

    const sheetId = await Sheets.insertAsync({
      name: sheetName,
      ...(ownerUserId ? { ownerUserId } : {}),
      workbook: encodeWorkbookForDocument(workbook),
      runtimeWorkbook: encodeWorkbookForDocument({}),
      createdAt: now,
      updatedAt: now,
      runtimeUpdatedAt: null,
    });
    publishSheetsEvent('sheets.created', {
      sheetId,
      name: sheetName,
      ownerUserId,
      createdAt: now,
      updatedAt: now,
    });
    return sheetId;
  },

  async 'sheets.createFinancialModelWorkbook'(name) {
    check(name, Match.Maybe(String));

    assertSheetMethodContext(this, 'Workbook creation requires an authenticated user');
    const now = new Date();
    const workbook = await buildComputedFinancialModelWorkbook();
    const sheetName =
      String(name || '').trim() || 'AI Startup Financial Model';
    const ownerUserId = getMethodUserId(this);

    const sheetId = await Sheets.insertAsync({
      name: sheetName,
      ...(ownerUserId ? { ownerUserId } : {}),
      workbook: encodeWorkbookForDocument(workbook),
      runtimeWorkbook: encodeWorkbookForDocument({}),
      createdAt: now,
      updatedAt: now,
      runtimeUpdatedAt: null,
    });
    publishSheetsEvent('sheets.created', {
      sheetId,
      name: sheetName,
      ownerUserId,
      createdAt: now,
      updatedAt: now,
    });
    return sheetId;
  },

  async 'sheets.rename'(sheetId, name) {
    check(sheetId, String);
    check(name, String);

    const nextName = String(name || '').trim();
    if (!nextName) {
      throw new AppError('invalid-name', 'Workbook name is required');
    }
    const existing = await requireAccessibleSheetDocument(sheetId, this);

    await updateSheetDocumentFields(sheetId, {
      set: {
        name: nextName,
        updatedAt: new Date(),
      },
    });
    publishSheetsEvent('sheets.renamed', {
      sheetId,
      name: nextName,
      ownerUserId: getSheetDocumentOwnerUserId(existing),
      updatedAt: new Date(),
    });
  },

  async 'sheets.remove'(sheetId) {
    check(sheetId, String);
    const existing = await requireAccessibleSheetDocument(sheetId, this);
    await removeWorkbookSchedulesAfterDelete(sheetId);
    await Sheets.removeAsync({ _id: sheetId });
    publishSheetsEvent('sheets.removed', {
      sheetId,
      name: String((existing && existing.name) || ''),
      ownerUserId: getSheetDocumentOwnerUserId(existing),
      createdAt: existing && existing.createdAt ? existing.createdAt : null,
      updatedAt: new Date(),
    });
  },

  async 'sheets.migrateAllToWorkbook'() {
    return migrateAllSheetsToWorkbook();
  },

  async 'sheets.rebuildDependencyGraph'(sheetId) {
    check(sheetId, String);
    await requireAccessibleSheetDocument(sheetId, this);
    const workbook = await rebuildSheetDependencyGraph(sheetId);
    if (!workbook) {
      throw new AppError('not-found', 'Workbook not found');
    }
    return { rebuilt: true };
  },

  async 'sheets.rebuildAllDependencyGraphs'() {
    return rebuildAllSheetDependencyGraphs();
  },

  async 'sheets.saveWorkbook'(sheetId, workbook, options) {
    check(sheetId, String);
    check(workbook, isPlainObject);
    check(options, Match.Maybe(isPlainObject));
    const methodStartedAt = Date.now();
    console.log(
      JSON.stringify({
        scope: 'workbook-rpc-inbound',
        event: 'sheets.saveWorkbook',
        at: new Date().toISOString(),
        userId: String(this && this.userId ? this.userId : ''),
        sheetDocumentId: String(sheetId || ''),
        expectedRevision:
          options && typeof options === 'object'
            ? String(options.expectedRevision || '')
            : '',
        clientMutationId:
          options && typeof options === 'object'
            ? String(options.clientMutationId || '')
            : '',
        preserveResolvedRuntimeCells: !!(
          options && options.preserveResolvedRuntimeCells
        ),
        hasClientWorkbookPatch: !!(
          options &&
          typeof options === 'object' &&
          options.clientWorkbookPatch &&
          typeof options.clientWorkbookPatch === 'object'
        ),
        workbookSheetCount:
          workbook && workbook.sheets && typeof workbook.sheets === 'object'
            ? Object.keys(workbook.sheets).length
            : 0,
      }),
    );
    const phases = [];
    let phaseStartedAt = methodStartedAt;
    const computeMetrics = {};
    const recordPhase = (name, extra = null) => {
      const now = Date.now();
      phases.push({
        name,
        durationMs: now - phaseStartedAt,
        ...(extra && typeof extra === 'object' ? { extra } : {}),
      });
      phaseStartedAt = now;
    };

    const sheetDocument = await requireAccessibleSheetDocument(sheetId, this);
    recordPhase('requireAccessibleSheetDocument');
    const currentRevision = getDocumentRevisionFromSheetDocument(sheetDocument);
    const currentRuntimeRevision =
      getRuntimeRevisionFromSheetDocument(sheetDocument);
    const expectedRevision = String(
      options && typeof options === 'object' ? options.expectedRevision || '' : '',
    );
    const clientMutationId = Math.max(
      0,
      parseInt(
        options && typeof options === 'object' ? options.clientMutationId || 0 : 0,
        10,
      ) || 0,
    );
    const requestedRuntimeAuthority =
      String(
        options && typeof options === 'object'
          ? options.runtimeAuthority || ''
          : '',
      )
        .trim()
        .toLowerCase() === 'v2'
        ? 'v2'
        : 'legacy';
    const storedRuntimeAuthority = await getStoredWorkbookRuntimeAuthority(
      sheetId,
      this,
    );
    const purgeLegacyRuntimeSnapshot =
      storedRuntimeAuthority === 'v2-only';
    const runtimeAuthority =
      storedRuntimeAuthority === 'v2' ||
      storedRuntimeAuthority === 'v2-only' ||
      requestedRuntimeAuthority === 'v2'
        ? 'v2'
        : 'legacy';
    if (expectedRevision && currentRevision && expectedRevision !== currentRevision) {
      throw new AppError('conflict', 'Workbook changed on the server', {
        revision: currentRevision,
        documentRevision: currentRevision,
        runtimeRevision: currentRuntimeRevision,
        expectedRevision,
      });
    }
    const prepareDetails = {};
    const measurePrepare = async (name, callback) => {
      const startedAt = Date.now();
      try {
        return await callback();
      } finally {
        prepareDetails[name] = Date.now() - startedAt;
      }
    };
    const measurePrepareSync = (name, callback) => {
      const startedAt = Date.now();
      try {
        return callback();
      } finally {
        prepareDetails[name] = Date.now() - startedAt;
      }
    };
    const previousWorkbook = measurePrepareSync(
      'getMergedWorkbookFromSheetDocumentMs',
      () => getMergedWorkbookFromSheetDocument(sheetDocument),
    );
    const clientWorkbook =
      options &&
      typeof options === 'object' &&
      options.clientWorkbookPatch &&
      typeof options.clientWorkbookPatch === 'object'
        ? measurePrepareSync('applyClientWorkbookPatchMs', () =>
            applyClientWorkbookPatch(previousWorkbook, options.clientWorkbookPatch),
          )
        : measurePrepareSync('buildClientWorkbookSnapshotMs', () =>
            buildClientWorkbookSnapshot(workbook),
          );
    const nextWorkbook = measurePrepareSync('mergeWorkbookDocumentMs', () =>
      mergeWorkbookDocument(previousWorkbook, clientWorkbook),
    );
    const changes = measurePrepareSync('collectChangedDependencySignalsMs', () =>
      collectChangedDependencySignals(previousWorkbook, nextWorkbook),
    );
    const invalidatedWorkbook = measurePrepareSync('invalidateWorkbookDependenciesMs', () =>
      decodeWorkbookDocument(invalidateWorkbookDependencies(nextWorkbook, changes)),
    );
    const repairedWorkbook = invalidatedWorkbook;
    prepareDetails.rebuildWorkbookDependencyGraphMs = 0;
    const compactedWorkbook = await measurePrepare(
      'externalizeWorkbookAttachmentArtifactsMs',
      () =>
        externalizeWorkbookAttachmentArtifacts(repairedWorkbook, {
          sheetDocumentId: sheetId,
          scope: 'save-workbook',
        }),
    );
    const cacheCompactedWorkbook = await measurePrepare(
      'externalizeWorkbookCacheEntriesMs',
      () =>
        externalizeWorkbookCacheEntriesAsync(compactedWorkbook, {
          sheetDocumentId: sheetId,
        }),
    );
    assertWorkbookHasNoInlineAttachmentContent(cacheCompactedWorkbook, {
      label: `sheets.saveWorkbook:${sheetId}`,
    });
    assertWorkbookHasNoInlineCacheEntries(cacheCompactedWorkbook, {
      label: `sheets.saveWorkbook:${sheetId}`,
    });
    const attachmentStrippedWorkbook = measurePrepareSync(
      'stripWorkbookAttachmentInlineDataMs',
      () => stripWorkbookAttachmentInlineData(cacheCompactedWorkbook),
    );
    const persistedWorkbook = measurePrepareSync(
      'stripWorkbookRuntimeStateForDocumentPersistMs',
      () => stripWorkbookRuntimeStateForDocumentPersist(attachmentStrippedWorkbook),
    );
    const persistedRuntimeWorkbook = measurePrepareSync(
      'buildAndEncodeRuntimeWorkbookSnapshotMs',
      () =>
        encodeWorkbookForDocument(
          stripWorkbookCachesForPersist(
            buildRuntimeWorkbookSnapshot(attachmentStrippedWorkbook),
            { preserveRuntimeCalcGraph: true },
          ),
        ),
    );
    recordPhase('prepareWorkbookSnapshots', {
      changeCount: changes.length,
      prepareDetails,
    });

    const persistedAt = new Date();
    await updateSheetDocumentFields(sheetId, {
      set: {
        workbook: encodeWorkbookForDocument(persistedWorkbook),
        ...buildSheetChannelIndexFields(cacheCompactedWorkbook),
        updatedAt: persistedAt,
        ...(runtimeAuthority === 'v2'
          ? {}
          : {
              runtimeWorkbook: persistedRuntimeWorkbook,
              runtimeUpdatedAt: persistedAt,
            }),
      },
      unset: {
        storage: '',
        ...(purgeLegacyRuntimeSnapshot
          ? {
              runtimeWorkbook: '',
              runtimeUpdatedAt: '',
            }
          : {}),
      },
    });
    recordPhase('updateSheetDocumentFields');

    if (runtimeAuthority === 'v2') {
      const authoringSync = await syncWorkbookAuthoringToRuntimeV2(
        sheetId,
        persistedWorkbook,
        this,
      );
      recordPhase('syncRuntimeV2Authoring', {
        cellCount: authoringSync.count,
        sheets: authoringSync.writes,
      });
    }

    if (changes.length && runtimeAuthority !== 'v2') {
      await notifyQueuedSheetDependenciesChanged(sheetId, changes);
      await dispatchVirtualFormulaWatchersForSheetChanges(
        sheetId,
        changes,
        'sheet-save',
      );
    }
    recordPhase('notifyDependencyChanges', {
      changeCount: changes.length,
    });
    publishWorkbookRuntimeUpdatedEvent({
      sheetDocumentId: sheetId,
      activeSheetId: '',
      revision:
        runtimeAuthority === 'v2'
          ? currentRuntimeRevision || toWorkbookRevision(persistedAt)
          : toWorkbookRevision(persistedAt),
      documentRevision: toWorkbookRevision(persistedAt),
      runtimeRevision:
        runtimeAuthority === 'v2'
          ? currentRuntimeRevision
          : toWorkbookRevision(persistedAt),
      changedCellIds: [],
      pendingCellIds: [],
    });
    if (runtimeAuthority !== 'v2') {
      await syncWorkbookSchedulesAfterPersist(
        {
          sheetDocumentId: sheetId,
          previousWorkbook,
          nextWorkbook: persistedWorkbook,
        },
        'Failed to sync workbook schedules after save',
      );
    }
    recordPhase('syncWorkbookSchedulesAfterPersist');

    const changedFormulaSignals = changes.filter((change) => {
      if (!change || change.kind !== WORKBOOK_OBJECT_KINDS.CELL) return false;
      const cell = getWorkbookCellRecord(
        repairedWorkbook,
        String(change.sheetId || ''),
        String(change.cellId || '').toUpperCase(),
      );
      return isFormulaSourceValue(
        getCellSourceText(cell),
        cell && typeof cell === 'object' ? cell.meta || null : null,
      );
    });

    if (changes.length && runtimeAuthority !== 'v2') {
      const recomputeActiveSheetId = String(
        ((changes.find((change) => change && change.sheetId) || {}).sheetId) || '',
      );
      const hydratedWorkbook =
        await hydrateWorkbookRuntimePayloads(repairedWorkbook);
      const channelPayloads =
        await getActiveChannelPayloadMapForWorkbookTargets(
          hydratedWorkbook,
          buildTargetCellMap(
            isDependencyGraphAuthoritative(hydratedWorkbook)
              ? hydratedWorkbook
              : rebuildWorkbookDependencyGraph(hydratedWorkbook),
            changes,
          ),
        );
      recordPhase('hydrateAndLoadChannelPayloads', {
        changedSignalCount: changes.length,
        changedFormulaSignalCount: changedFormulaSignals.length,
      });
      await computeSheetSnapshot({
        sheetDocumentId: sheetId,
        workbookData: hydratedWorkbook,
        activeSheetId: recomputeActiveSheetId,
        channelPayloads,
        forceRefreshAI: false,
        manualTriggerAI: false,
        computeReasonAI: 'save-workbook-auto',
        waitForPendingAI: false,
        changedSignals: changes,
        explicitTargetCellMap: null,
        computeMetrics,
        persistWorkbook: async (nextWorkbook) => {
          const latestSheetDocument = await Sheets.findOneAsync(
            { _id: sheetId },
            { fields: { workbook: 1, runtimeWorkbook: 1 } },
          );
          const latestPersistedWorkbook =
            getMergedWorkbookFromSheetDocument(latestSheetDocument);
          await applyRuntimeWorkbookMutation({
            sheetDocumentId: sheetId,
            activeSheetId: recomputeActiveSheetId,
            previousWorkbook: latestPersistedWorkbook,
            nextWorkbook: decodeWorkbookDocument(nextWorkbook),
            mutationPath: 'save-workbook-auto:compute-persist',
          });
        },
      });
      recordPhase('autoComputeChangedFormulaSignals', {
        changedSignalCount: changes.length,
        changedFormulaSignalCount: changedFormulaSignals.length,
      });
    }
    logStructuredSlowWorkbookMethod('sheets.saveWorkbook', methodStartedAt, {
      sheetId,
      changeCount: changes.length,
      changedFormulaSignalCount: changedFormulaSignals.length,
      request: this && this.request ? this.request : null,
      phases,
      computeMetrics,
    });

    return {
      revision: toWorkbookRevision(persistedAt),
      documentRevision: toWorkbookRevision(persistedAt),
      runtimeRevision:
        runtimeAuthority === 'v2'
          ? currentRuntimeRevision
          : toWorkbookRevision(persistedAt),
      acknowledgedClientMutationId: clientMutationId,
      runtimeAuthority,
      runtimeMode: purgeLegacyRuntimeSnapshot ? 'v2-only' : runtimeAuthority,
    };
  },

  async 'sheets.repairStuckCells'(sheetId, activeSheetId, options) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(options, Match.Maybe(isPlainObject));
    const opts = options && typeof options === 'object' ? options : {};
    const sheetDocument = await requireAccessibleSheetDocument(sheetId, this);
    const runtimeAuthority = await getStoredWorkbookRuntimeAuthority(
      sheetId,
      this,
    );
    if (runtimeAuthority !== 'legacy') {
      throw new AppError(
        'runtime-v2-authority',
        'This workbook is owned by Runtime V2; use Runtime V2 retry or recovery commands.',
        { sheetId, activeSheetId, runtimeAuthority },
      );
    }
    const previousWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    const targetCellIds = collectRepairTargetCellIds(
      previousWorkbook,
      activeSheetId,
      opts.targetCellIds,
    );
    if (!targetCellIds.length) {
      return {
        targetCellIds: [],
        markedStaleCellIds: [],
        cancelledJobCount: 0,
        runtimeRevision: getRuntimeRevisionFromSheetDocument(sheetDocument),
      };
    }

    const cancelledJobCount = await cancelActiveSheetAIJobsForTargets({
      sheetDocumentId: sheetId,
      activeSheetId,
      targetCellIds,
      staleAfterMs: opts.staleAfterMs,
      cancelActiveJobs: opts.cancelActiveJobs === true,
    });
    const nextWorkbook = decodeWorkbookDocument(previousWorkbook);
    const markedStaleCellIds = markRepairTargetsStale(
      nextWorkbook,
      activeSheetId,
      targetCellIds,
    );
    let runtimeRevision = getRuntimeRevisionFromSheetDocument(sheetDocument);
    if (markedStaleCellIds.length) {
      const mutation = await applyRuntimeWorkbookMutation({
        sheetDocumentId: sheetId,
        activeSheetId,
        debugTraceId: String(opts.traceId || 'repair-stuck-cells'),
        previousWorkbook,
        nextWorkbook,
        mutationPath: 'repair-stuck-cells:mark-stale',
        protectedCellKeys: markedStaleCellIds.map((cellId) => `${activeSheetId}:${cellId}`),
      });
      runtimeRevision = String(mutation && mutation.runtimeRevision ? mutation.runtimeRevision : '');
    }
    return {
      targetCellIds,
      markedStaleCellIds,
      cancelledJobCount,
      runtimeRevision,
    };
  },

  async 'sheets.computeGrid'(sheetId, activeSheetId, options) {
    check(sheetId, String);
    check(activeSheetId, String);
    check(options, Match.Maybe(isPlainObject));
    const computeMethodStartedAt = Date.now();
    const phases = [];
    let phaseStartedAt = computeMethodStartedAt;
    const computeMetrics = {};
    const recordPhase = (name, extra = null) => {
      const now = Date.now();
      phases.push({
        name,
        durationMs: now - phaseStartedAt,
        ...(extra && typeof extra === 'object' ? { extra } : {}),
      });
      phaseStartedAt = now;
    };
    const computeMethodTraceId =
      options && typeof options === 'object' ? String(options.traceId || '') : '';
    console.log(
      JSON.stringify({
        scope: 'workbook-rpc-inbound',
        event: 'sheets.computeGrid',
        at: new Date().toISOString(),
        userId: String(this && this.userId ? this.userId : ''),
        sheetDocumentId: String(sheetId || ''),
        activeSheetId: String(activeSheetId || ''),
        traceId: computeMethodTraceId,
        forceRefreshAI: !!(options && options.forceRefreshAI),
        manualTriggerAI: !!(options && options.manualTriggerAI),
        cancelActiveJobs: !!(options && options.cancelActiveJobs),
        bulkRecompute: !!(options && options.bulkRecompute),
        computeReason:
          options && typeof options === 'object'
            ? String(options.computeReason || options.computeReasonAI || '')
            : '',
        computeAuthorityMode:
          options && typeof options === 'object'
            ? String(options.computeAuthorityMode || '')
            : '',
        computeDispatchStrategy:
          options && typeof options === 'object'
            ? String(options.computeDispatchStrategy || '')
            : '',
        targetCellIds:
          options &&
          typeof options === 'object' &&
          Array.isArray(options.targetCellIds)
            ? options.targetCellIds.map((cellId) => String(cellId || '').toUpperCase())
            : [],
        hasWorkbookSnapshot: !!(
          options &&
          typeof options === 'object' &&
          options.workbookSnapshot &&
          typeof options.workbookSnapshot === 'object'
        ),
      }),
    );
    debugLog('aiServerComputeEntry', '[compute-rpc][server]', {
      step: 'sheets.computeGrid.method.start',
      sheetId: String(sheetId || ''),
      activeSheetId: String(activeSheetId || ''),
      forceRefreshAI: !!(options && options.forceRefreshAI),
      manualTriggerAI: !!(options && options.manualTriggerAI),
      computeAuthorityMode:
        options && typeof options === 'object'
          ? String(options.computeAuthorityMode || '')
          : '',
      targetCellIds:
        options &&
        typeof options === 'object' &&
        Array.isArray(options.targetCellIds)
          ? options.targetCellIds
          : [],
      traceId:
        options && typeof options === 'object'
          ? String(options.traceId || '')
          : '',
      ts: Date.now(),
    });
    const logComputePhase = (step, extra = {}) => {
      debugLog('aiServerComputePhases', '[compute-rpc][server]', {
        step,
        traceId: computeMethodTraceId,
        sheetId: String(sheetId || ''),
        activeSheetId: String(activeSheetId || ''),
        elapsedMs: Date.now() - computeMethodStartedAt,
        ...extra,
      });
    };
    const profiler = createServerCellUpdateProfiler(
      options && options.traceId ? options.traceId : '',
      {
        sheetId,
        activeSheetId,
      },
    );
    if (profiler) profiler.step('computeGrid.start');
    const includeWorkbookSnapshot = !!(
      options &&
      typeof options === 'object' &&
      options.includeWorkbookSnapshot
    );
    const includeValues = !(
      options &&
      typeof options === 'object' &&
      options.includeValues === false
    );
    const includeComputeMetrics = !!(
      options &&
      typeof options === 'object' &&
      options.includeComputeMetrics
    );

    const sheetDocument = await requireAccessibleSheetDocument(sheetId, this);
    recordPhase('requireAccessibleSheetDocument');
    const storedRuntimeAuthority = await getStoredWorkbookRuntimeAuthority(
      sheetId,
      this,
    );
    if (storedRuntimeAuthority !== 'legacy') {
      throw new AppError(
        'runtime-v2-authority',
        'This workbook is owned by Runtime V2; use the /api/v2 compute contract.',
        {
          sheetId,
          activeSheetId,
          runtimeAuthority: storedRuntimeAuthority,
        },
      );
    }
    if (profiler) profiler.step('normalize.done');
    logComputePhase('sheets.computeGrid.normalize.done');

    const persistedWorkbook = getMergedWorkbookFromSheetDocument(sheetDocument);
    const documentRevision = getDocumentRevisionFromSheetDocument(sheetDocument);
    let runtimeRevision = getRuntimeRevisionFromSheetDocument(sheetDocument);
    const expectedRevision = String(
      options && typeof options === 'object' ? options.expectedRevision || '' : '',
    );
    if (expectedRevision && documentRevision && expectedRevision !== documentRevision) {
      throw new AppError('conflict', 'Workbook changed on the server', {
        revision: documentRevision,
        documentRevision,
        runtimeRevision,
      });
    }
    const requestWorkbookDocumentSnapshot =
      options &&
      options.workbookSnapshot &&
      typeof options.workbookSnapshot === 'object'
        ? buildClientWorkbookSnapshot(options.workbookSnapshot)
        : null;
    const sourceWorkbook = requestWorkbookDocumentSnapshot
      ? mergeWorkbookDocument(
          persistedWorkbook,
          requestWorkbookDocumentSnapshot,
          {
            preservePersistedAiMode: true,
            preserveResolvedRuntimeCells: true,
          },
        )
      : persistedWorkbook;
    const bulkTargetCellIds =
      options && typeof options === 'object' && Array.isArray(options.targetCellIds)
        ? options.targetCellIds.map((cellId) => String(cellId || '').toUpperCase()).filter(Boolean)
        : [];
    const explicitTargetCellMap =
      bulkTargetCellIds.length
        ? buildExplicitTargetCellMap(activeSheetId, bulkTargetCellIds)
        : null;
    const computeReason = String(
      options && typeof options === 'object'
        ? options.computeReason || options.computeReasonAI || ''
        : '',
    )
      .trim()
      .toLowerCase();
    const computeDispatchStrategy = String(
      options && typeof options === 'object'
        ? options.computeDispatchStrategy || ''
        : '',
    )
      .trim()
      .toLowerCase();
    const forceRefreshRequested = !!(options && options.forceRefreshAI);
    const isReadOnlyVisibleSheetRefresh =
      computeDispatchStrategy === 'refreshvisiblesheetfromserver' &&
      !forceRefreshRequested &&
      !(options && options.manualTriggerAI) &&
      !(options && options.cancelActiveJobs) &&
      !(options && options.bulkRecompute) &&
      !(options && options.computeLocalMutation) &&
      !requestWorkbookDocumentSnapshot &&
      (
        (!bulkTargetCellIds.length && !computeReason) ||
        computeReason === 'monitor'
      );
    if (isReadOnlyVisibleSheetRefresh) {
      const visibleCellIds = listWorkbookSheetCellEntries(
        persistedWorkbook,
        activeSheetId,
      )
        .map((entry) => String(entry && entry.cellId ? entry.cellId : '').toUpperCase())
        .filter(Boolean);
      const runtimePatchBySheet = visibleCellIds.length
        ? await buildCellPatchBySheet(
            persistedWorkbook,
            activeSheetId,
            visibleCellIds,
            {
              sheetDocumentId: sheetId,
              scope: 'runtime-workbook',
            },
          )
        : null;
      const readOnlyResult = {
        values: {},
        valuesBySheet: { [activeSheetId]: {} },
        revision: String(runtimeRevision || documentRevision || ''),
        documentRevision,
        runtimeRevision: String(runtimeRevision || ''),
        changedCellIds: visibleCellIds,
        runtimePatchBySheet,
      };
      if (includeComputeMetrics) {
        readOnlyResult.computeMetrics = {
          ...computeMetrics,
          details: {
            ...(computeMetrics.details && typeof computeMetrics.details === 'object'
              ? computeMetrics.details
              : {}),
            readOnlyVisibleSheetRefresh: true,
          },
        };
      }
      console.log(
        JSON.stringify({
          scope: 'workbook-rpc-inbound',
          event: 'sheets.computeGrid.readOnlyVisibleRefresh',
          at: new Date().toISOString(),
          sheetDocumentId: String(sheetId || ''),
          activeSheetId: String(activeSheetId || ''),
          runtimeRevision: String(runtimeRevision || ''),
          cellCount: visibleCellIds.length,
        }),
      );
      return readOnlyResult;
    }
    const requestedComputePolicy =
      options &&
      typeof options === 'object' &&
      options.computePolicy &&
      typeof options.computePolicy === 'object'
        ? options.computePolicy
        : {};
    const computePolicy = normalizeComputePolicy({
      ...requestedComputePolicy,
      reason: requestedComputePolicy.reason || computeReason,
      localMutation: !!(options && options.computeLocalMutation),
      forceRefreshAI: !!(options && options.forceRefreshAI),
      manualTriggerAI: !!(options && options.manualTriggerAI),
      hasExplicitTargets: bulkTargetCellIds.length > 0,
      computeAuthorityMode:
        options && typeof options === 'object'
          ? String(options.computeAuthorityMode || '')
          : '',
    });
    const computeAuthorityMode = computePolicy.authorityMode;
    if (profiler) profiler.step('merge.done');
    let repairedWorkbook = isDependencyGraphAuthoritative(sourceWorkbook)
      ? sourceWorkbook
      : rebuildWorkbookDependencyGraph(sourceWorkbook);
    if (profiler)
      profiler.step('graph_repair.done', {
        repaired: !isDependencyGraphAuthoritative(sourceWorkbook),
      });
    const recoveredPendingAttachments =
      await reconcilePendingAttachmentJobsForSheetDocument(
        sheetId,
        sheetDocument,
        repairedWorkbook,
        explicitTargetCellMap,
      );
    recordPhase('reconcilePendingAttachmentJobs', {
      recoveredCells:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.recoveredCells
          ? recoveredPendingAttachments.recoveredCells
          : 0,
      candidateCellCount:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.candidateCellCount
          ? recoveredPendingAttachments.candidateCellCount
          : 0,
      jobQueryCount:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.jobQueryCount
          ? recoveredPendingAttachments.jobQueryCount
          : 0,
      matchedJobCount:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.matchedJobCount
          ? recoveredPendingAttachments.matchedJobCount
          : 0,
      jobCacheHitCount:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.jobCacheHitCount
          ? recoveredPendingAttachments.jobCacheHitCount
          : 0,
      candidateWithStartedAtCount:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.candidateWithStartedAtCount
          ? recoveredPendingAttachments.candidateWithStartedAtCount
          : 0,
      candidateWithAttachmentRequestIdCount:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.candidateWithAttachmentRequestIdCount
          ? recoveredPendingAttachments.candidateWithAttachmentRequestIdCount
          : 0,
      missingStartedAtNoJobCount:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.missingStartedAtNoJobCount
          ? recoveredPendingAttachments.missingStartedAtNoJobCount
          : 0,
      jobLookupMs:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.timings &&
        recoveredPendingAttachments.timings.jobLookupMs
          ? recoveredPendingAttachments.timings.jobLookupMs
          : 0,
      payloadBuildMs:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.timings &&
        recoveredPendingAttachments.timings.payloadBuildMs
          ? recoveredPendingAttachments.timings.payloadBuildMs
          : 0,
      cellWriteMs:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.timings &&
        recoveredPendingAttachments.timings.cellWriteMs
          ? recoveredPendingAttachments.timings.cellWriteMs
          : 0,
      persistMutationMs:
        recoveredPendingAttachments &&
        recoveredPendingAttachments.timings &&
        recoveredPendingAttachments.timings.persistMutationMs
          ? recoveredPendingAttachments.timings.persistMutationMs
          : 0,
    });
    if (
      recoveredPendingAttachments &&
      recoveredPendingAttachments.recoveredCells > 0
    ) {
      repairedWorkbook =
          recoveredPendingAttachments.workbook &&
          typeof recoveredPendingAttachments.workbook === 'object'
            ? decodeWorkbookDocument(recoveredPendingAttachments.workbook)
            : repairedWorkbook;
    }
    const reconciledPendingAIFromCache = forceRefreshRequested
      ? { reconciledCells: 0, workbook: repairedWorkbook, skipped: true }
      : { reconciledCells: 0, workbook: repairedWorkbook, skipped: true };
    recordPhase('reconcilePendingAIFromCache', {
      reconciledCells:
        reconciledPendingAIFromCache &&
        reconciledPendingAIFromCache.reconciledCells
          ? reconciledPendingAIFromCache.reconciledCells
          : 0,
      narrowed: !!explicitTargetCellMap,
      skippedBroadScan: !!(
        reconciledPendingAIFromCache && reconciledPendingAIFromCache.skipped
      ),
      skippedHotPath: true,
    });
    if (
      reconciledPendingAIFromCache &&
      reconciledPendingAIFromCache.reconciledCells > 0
    ) {
      repairedWorkbook =
        reconciledPendingAIFromCache.workbook &&
        typeof reconciledPendingAIFromCache.workbook === 'object'
          ? decodeWorkbookDocument(reconciledPendingAIFromCache.workbook)
          : repairedWorkbook;
    }
    const hydratedWorkbook = await hydrateWorkbookRuntimePayloads(repairedWorkbook);
    if (profiler) profiler.step('hydrate.done');
    logComputePhase('sheets.computeGrid.hydrate.done');
    recordPhase('hydrateWorkbookAttachmentArtifacts');
    const changedSignals = collectChangedDependencySignals(
      persistedWorkbook,
      sourceWorkbook,
    );
    const idleActiveSheetTargetCellMap =
      !forceRefreshRequested &&
      !(options && options.manualTriggerAI) &&
      !explicitTargetCellMap &&
      !changedSignals.length
        ? buildSheetCellTargetMap(hydratedWorkbook, activeSheetId)
        : null;
    const policyActiveSheetTargetCellMap =
      computePolicy.targetPolicy === 'active-sheet'
        ? buildSheetCellTargetMap(hydratedWorkbook, activeSheetId)
        : idleActiveSheetTargetCellMap;
    const computeTargetSelection = selectComputeTargetCellMapForPolicy({
      computePolicy,
      explicitTargetCellMap,
      idleActiveSheetTargetCellMap: policyActiveSheetTargetCellMap,
      changedSignals,
    });
    const computeExplicitTargetCellMap = computeTargetSelection.targetCellMap;
    const channelTargetCellMap =
      forceRefreshRequested || computePolicy.targetPolicy === 'full'
        ? null
        : computeExplicitTargetCellMap ||
          buildTargetCellMap(
            isDependencyGraphAuthoritative(hydratedWorkbook)
              ? hydratedWorkbook
              : rebuildWorkbookDependencyGraph(hydratedWorkbook),
            changedSignals,
          );
    const channelPayloads =
      await getActiveChannelPayloadMapForWorkbookTargets(
        hydratedWorkbook,
        channelTargetCellMap,
      );
    const runtimeCalcGraphSnapshot = readCalcGraphRuntimeSnapshot(
      hydratedWorkbook,
      {
        documentId: sheetId,
        documentRevision,
      },
    );
    if (!computeMetrics.details || typeof computeMetrics.details !== 'object') {
      computeMetrics.details = {};
    }
    if (!Array.isArray(computeMetrics.details.computeGridRuntimeCalcGraphSnapshots)) {
      computeMetrics.details.computeGridRuntimeCalcGraphSnapshots = [];
    }
    computeMetrics.details.computeGridRuntimeCalcGraphSnapshots.push({
      available: !!runtimeCalcGraphSnapshot,
      graphRevision: String(
        runtimeCalcGraphSnapshot && runtimeCalcGraphSnapshot.graphRevision || '',
      ),
      cacheKeys: Object.keys(
        hydratedWorkbook.caches && typeof hydratedWorkbook.caches === 'object'
          ? hydratedWorkbook.caches
          : {},
      ),
    });
    if (profiler) profiler.step('channel_payloads.done');
    logComputePhase('sheets.computeGrid.channel_payloads.done', {
      narrowedChannelPayloads: !!channelTargetCellMap,
      channelPayloadCount: Object.keys(channelPayloads || {}).length,
    });
    recordPhase('getActiveChannelPayloadMap', {
      narrowed: !!channelTargetCellMap,
      channelPayloadCount: Object.keys(channelPayloads || {}).length,
    });
    const bulkRecomputeMode = shouldUseBulkRecomputeMode(
      options,
      changedSignals,
      explicitTargetCellMap,
    );
    if (bulkRecomputeMode) {
      publishWorkbookRecomputeLifecycleEvent({
        type: 'workbook.recompute.started',
        sheetDocumentId: sheetId,
        activeSheetId,
        revision: String(runtimeRevision || documentRevision || ''),
        documentRevision,
        runtimeRevision,
        targetCellIds: bulkTargetCellIds,
        totalTargetCount: bulkTargetCellIds.length || changedSignals.length,
        status: WORKBOOK_RECOMPUTE_STATUSES.RUNNING,
      });
    }
    Promise.resolve()
      .then(() =>
        recordRecomputeTrace({
          kind: 'compute',
          reason:
            options && typeof options === 'object'
              ? options.computeReason || options.computeReasonAI || ''
              : '',
          strategy:
            options && typeof options === 'object'
              ? options.computeDispatchStrategy || ''
              : '',
          sheetDocumentId: sheetId,
          activeSheetId,
          forceRefreshAI: !!(options && options.forceRefreshAI),
          manualTriggerAI: !!(options && options.manualTriggerAI),
          computeAuthorityMode,
          computePolicy,
          localMutation: !!(options && options.computeLocalMutation),
          preferServerRefresh: !!(options && options.computePreferServerRefresh),
          targetCellIds:
            options && typeof options === 'object' && Array.isArray(options.targetCellIds)
              ? options.targetCellIds
              : [],
          targetCellCount:
            options && typeof options === 'object' && Array.isArray(options.targetCellIds)
              ? options.targetCellIds.length
              : 0,
          targetAuthority: computeTargetSelection.targetAuthority,
          calcGraphRuntimeSnapshotAvailable: !!runtimeCalcGraphSnapshot,
          calcGraphRuntimeGraphRevision: String(
            runtimeCalcGraphSnapshot && runtimeCalcGraphSnapshot.graphRevision || '',
          ),
          changedSignalCount: changedSignals.length,
          idleActiveSheetTargetCount:
            idleActiveSheetTargetCellMap && idleActiveSheetTargetCellMap[activeSheetId]
              ? Object.keys(idleActiveSheetTargetCellMap[activeSheetId]).length
              : 0,
          changedSignalKinds: collectChangedSignalKinds(changedSignals),
          traceId: options && typeof options === 'object' ? options.traceId || '' : '',
        }),
      )
      .catch(() => {});

    try {
      const result = await computeSheetSnapshot({
        sheetDocumentId: sheetId,
        workbookData: hydratedWorkbook,
        activeSheetId,
        reloadWorkbookData: async () => {
          const latestSheetDocument = await Sheets.findOneAsync(
            { _id: sheetId },
            { fields: { workbook: 1, runtimeWorkbook: 1 } },
        );
        const latestMergedWorkbook = getMergedWorkbookFromSheetDocument(
          latestSheetDocument,
        );
        const latestSourceWorkbook = requestWorkbookDocumentSnapshot
          ? mergeWorkbookDocument(
              latestMergedWorkbook,
              requestWorkbookDocumentSnapshot,
              {
                preservePersistedAiMode: true,
                preserveResolvedRuntimeCells: true,
              },
            )
          : latestMergedWorkbook;
        return hydrateWorkbookRuntimePayloads(
          latestSourceWorkbook,
        );
      },
        channelPayloads,
        forceRefreshAI: !!(options && options.forceRefreshAI),
        manualTriggerAI: !!(options && options.manualTriggerAI),
        computeReasonAI: String(
          options && typeof options === 'object'
            ? options.computeReason || options.computeReasonAI || ''
            : '',
        ),
        computeAuthorityMode,
        computePolicy,
        documentRevision,
        waitForPendingAI: false,
        changedSignals,
        explicitTargetCellMap: computeExplicitTargetCellMap,
        computeMetrics,
        persistWorkbook: async (nextWorkbook) => {
          const normalizedNextWorkbook = decodeWorkbookDocument(nextWorkbook);
          const latestSheetDocument = await Sheets.findOneAsync(
            { _id: sheetId },
          { fields: { workbook: 1, runtimeWorkbook: 1, updatedAt: 1, runtimeUpdatedAt: 1 } },
        );
        assertRuntimeRevisionUnchangedForCompute(
          latestSheetDocument,
          runtimeRevision,
        );
        const latestPersistedRevision = toWorkbookRevision(
          latestSheetDocument && latestSheetDocument.updatedAt,
        );
        if (
          latestPersistedRevision &&
          documentRevision &&
          latestPersistedRevision !== documentRevision
        ) {
          throw new AppError('conflict', 'Workbook changed during compute', {
            revision: latestPersistedRevision,
            documentRevision: latestPersistedRevision,
            runtimeRevision: getRuntimeRevisionFromSheetDocument(latestSheetDocument),
          });
        }
        const latestPersistedWorkbook =
          getMergedWorkbookFromSheetDocument(latestSheetDocument);
        const changes = collectChangedDependencySignals(
          latestPersistedWorkbook,
          normalizedNextWorkbook,
        );
        if (profiler)
          profiler.step('persist.start', { changes: changes.length });
          const mutationResult = await applyRuntimeWorkbookMutation({
            sheetDocumentId: sheetId,
            activeSheetId,
            previousWorkbook: latestPersistedWorkbook,
            nextWorkbook: normalizedNextWorkbook,
            expectedRuntimeRevision: runtimeRevision,
            channelLabel: changes.some(
              (change) => change && change.kind === WORKBOOK_SIGNAL_KINDS.CHANNEL,
            )
              ? String(
                  (
                    changes.find(
                      (change) =>
                        change && change.kind === WORKBOOK_SIGNAL_KINDS.CHANNEL,
                    ) || {}
                  )
                    .label || '',
                )
              : '',
            suppressEvents: bulkRecomputeMode,
            mutationPath: 'compute-grid:persist-snapshot',
          });
          runtimeRevision = String(
            (mutationResult && mutationResult.runtimeRevision) || runtimeRevision || '',
          );
        if (changes.length) {
          await notifyQueuedSheetDependenciesChanged(sheetId, changes);
        }
        await syncWorkbookSchedulesAfterPersist(
          {
            sheetDocumentId: sheetId,
            previousWorkbook: sourceWorkbook,
            nextWorkbook: normalizedNextWorkbook,
          },
          'Failed to sync workbook schedules after compute persist',
        );
        if (profiler)
          profiler.step('persist.done', { changes: changes.length });
        },
      });
      recordPhase('computeSheetSnapshot', {
        changedSignalCount: changedSignals.length,
        targetCellCount: bulkTargetCellIds.length,
        effectiveTargetCellCount:
          computeExplicitTargetCellMap && computeExplicitTargetCellMap[activeSheetId]
            ? Object.keys(computeExplicitTargetCellMap[activeSheetId]).length
            : 0,
      });
      if (profiler)
        profiler.step('compute.done', {
          values:
            result && result.values ? Object.keys(result.values).length : 0,
        });
      logComputePhase('sheets.computeGrid.compute.done', {
        returnedValues:
          result && result.values ? Object.keys(result.values).length : 0,
      });

    const sourceWorkbookForRuntimeDiff =
      stripWorkbookAttachmentInlineData(sourceWorkbook);
    const mergedResultWorkbook =
      result && result.workbook
        ? (() => {
            const nextWorkbook = decodeWorkbookDocument(result.workbook);
            return mergeRuntimeWorkbookIntoDocumentWorkbook(
              nextWorkbook,
              buildRuntimeWorkbookSnapshot(nextWorkbook),
            );
          })()
        : null;
    const resultWorkbookForRuntimeDiff =
      mergedResultWorkbook
        ? stripWorkbookAttachmentInlineData(mergedResultWorkbook)
        : null;
    const changedCellIds =
      resultWorkbookForRuntimeDiff
        ? collectChangedRuntimeCellIdsForSheet(
            sourceWorkbookForRuntimeDiff,
            resultWorkbookForRuntimeDiff,
            activeSheetId,
          )
        : result && result.values
          ? Object.keys(result.values)
              .map((cellId) => String(cellId || '').toUpperCase())
              .filter(Boolean)
          : [];
    recordPhase('collectChangedRuntimeCellIds', {
      changedCellCount: changedCellIds.length,
    });
    const computedRuntimePatchCellIds = collectComputedRuntimePatchCellIdsForSheet(
      result,
      activeSheetId,
    );
    const runtimePatchCellIds = mergeCellIdLists(
      changedCellIds,
      computedRuntimePatchCellIds,
      bulkTargetCellIds,
    );
    const runtimePatchBySheet =
      resultWorkbookForRuntimeDiff && runtimePatchCellIds.length
        ? await buildCellPatchBySheet(
            resultWorkbookForRuntimeDiff,
            activeSheetId,
            runtimePatchCellIds,
            {
              sheetDocumentId: sheetId,
              scope: 'runtime-workbook',
            },
          )
        : null;
      recordPhase('buildRuntimePatchBySheet', {
        runtimePatchCellCount: runtimePatchCellIds.length,
        computedRuntimePatchCellCount: computedRuntimePatchCellIds.length,
      });

      if (result && result.values && changedCellIds.length && !bulkRecomputeMode) {
        const pendingCellIds = changedCellIds.filter((cellId) => {
          const value = String(result.values[cellId] == null ? '' : result.values[cellId]);
          return isRuntimePendingPlaceholder(value);
        });
        publishWorkbookRuntimeUpdatedEvent({
          sheetDocumentId: sheetId,
          activeSheetId,
          revision: String(runtimeRevision || documentRevision || ''),
          documentRevision,
          runtimeRevision,
          pendingCellIds,
          changedCellIds,
          cellPatchBySheet: runtimePatchBySheet,
        });
      }

      if (bulkRecomputeMode) {
        publishWorkbookRecomputeLifecycleEvent({
          type: 'workbook.recompute.completed',
          sheetDocumentId: sheetId,
          activeSheetId,
          revision: String(runtimeRevision || documentRevision || ''),
          documentRevision,
          runtimeRevision,
          changedCellIds,
          targetCellIds: bulkTargetCellIds,
          totalTargetCount: bulkTargetCellIds.length || changedCellIds.length,
          status: WORKBOOK_RECOMPUTE_STATUSES.COMPLETED,
        });
      }
      if (result && result.workbook) {
        result.workbook = stripWorkbookAttachmentInlineData(
          mergedResultWorkbook || result.workbook,
        );
      }
      if (result && typeof result === 'object') {
        if (!includeValues && Object.prototype.hasOwnProperty.call(result, 'values')) {
          delete result.values;
        }
        result.revision = String(runtimeRevision || documentRevision || '');
        result.documentRevision = documentRevision;
        result.runtimeRevision = String(runtimeRevision || '');
        result.changedCellIds = changedCellIds;
        result.runtimePatchBySheet = runtimePatchBySheet;
        if (includeComputeMetrics) {
          result.computeMetrics = computeMetrics;
        }
        if (!includeWorkbookSnapshot && Object.prototype.hasOwnProperty.call(result, 'workbook')) {
          delete result.workbook;
        }
      }
      recordPhase('finalizeResponsePayload', {
        returnedValueCount:
          result && result.values ? Object.keys(result.values).length : 0,
        responseIncludesWorkbookSnapshot: includeWorkbookSnapshot,
      });
      if (profiler) profiler.step('computeGrid.done');
      logComputePhase('sheets.computeGrid.method.done', {
        changedCellIds:
          result && Array.isArray(result.changedCellIds)
            ? result.changedCellIds.length
            : 0,
      });
      logStructuredSlowWorkbookMethod('sheets.computeGrid', computeMethodStartedAt, {
        sheetId,
        activeSheetId,
        changedSignalCount: changedSignals.length,
        targetCellCount: bulkTargetCellIds.length,
        thresholdMs: 50,
        phases,
        computeMetrics,
        request: this && this.request ? this.request : null,
      });

      return result;
    } catch (error) {
      logComputePhase('sheets.computeGrid.method.error', {
        message: error && error.message ? error.message : String(error),
      });
      if (bulkRecomputeMode) {
        publishWorkbookRecomputeLifecycleEvent({
          type: 'workbook.recompute.failed',
          sheetDocumentId: sheetId,
          activeSheetId,
          revision: String(runtimeRevision || documentRevision || ''),
          documentRevision,
          runtimeRevision,
          targetCellIds: bulkTargetCellIds,
          totalTargetCount: bulkTargetCellIds.length || changedSignals.length,
          status: WORKBOOK_RECOMPUTE_STATUSES.FAILED,
          error: error && error.message ? error.message : String(error),
        });
      }
      throw error;
    }
  },

  async 'sheets.getSyncState'(sheetId) {
    check(sheetId, String);
    const sheetDocument = await requireAccessibleSheetDocument(sheetId, this);
    return {
      documentRevision: getDocumentRevisionFromSheetDocument(sheetDocument),
      runtimeRevision: getRuntimeRevisionFromSheetDocument(sheetDocument),
    };
  },

  async 'sheets.getRecomputeTraceSummary'(options) {
    check(options, Match.Maybe(isPlainObject));
    return summarizeRecomputeTraces(options);
  },

  async 'sheets.clearRecomputeTraces'() {
    return clearRecomputeTraces();
  },
});
