import { FormulaEngine } from '../../../engine/formula-engine.js';
import { AIService } from '../../../ui/metacell/runtime/ai-service.js';
import { StorageService } from '../../../engine/storage-service.js';
import { GRID_COLS, GRID_ROWS } from '../../../engine/constants.js';
import {
  applyChannelFormulaRuntimeMeta,
  resolveChannelFormulaInvocation,
} from '../../channels/formula-runtime.js';
import {
  applyShortlinkFormulaRuntimeMeta,
  resolveShortlinkFormulaInvocation,
} from '../../shortlinks/formula-runtime.js';
import {
  applyActionFormulaRuntimeMeta,
  resolveActionFormulaInvocation,
} from '../../actions/formula-runtime.js';
import { ensureActionRequest } from '../../actions/index.js';
import {
  ensureRuntimeVirtualFormulaRun,
  getVirtualFormulaRunProjectedResultPatch,
  loadInstalledVirtualFormulaDefinitions,
} from '../../virtual-formulas/index.js';
import {
  ensureCachedSearchEmbeddings,
  isVectorEmbeddingMissingError,
} from '../../search/index.js';
import {
  WorkbookStorageAdapter,
  createEmptyWorkbook,
} from '../../../engine/server-workbook-storage-adapter.js';
import {
  projectWorkbookCellEffectfulOperations,
} from '../workbook-cell-operations.js';
import {
  attachCalcGraphRuntimeSnapshot,
  buildCalcGraphRuntimeSnapshot,
  calcGraphClosureToTargetCellMap,
  diffTargetCellMaps,
  getCalcGraphDownstreamClosure,
  InMemoryCalcGraphAdapter,
  readCalcGraphRuntimeSnapshot,
  resolveCalcGraphRuntimeIndex,
} from '../calc-graph/in-memory-calc-graph.js';
import {
  getAIResultMode,
  isExplicitAsyncAIFormula,
  isGeneratedAIResultSource,
} from '../../../lib/ai-formula.js';
import { deriveCellComputeRuntimeStatus } from '../../../lib/compute-runtime-status.js';
import {
  ARTIFACT_LIFECYCLES,
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  VIRTUAL_FORMULA_RUN_STATUSES,
  getAttachmentLifecycle,
  getCellStatusName,
  isRuntimeInvocationPending,
  isRuntimePendingPlaceholder,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../../lib/cell-state.js';
import {
  RUNTIME_VALUE_MARKERS,
  buildCellRuntimePatch,
} from '../../../lib/runtime-results.js';
import { normalizeComputePolicy } from '../../../lib/compute-policy.js';
import { debugLog } from '../../../lib/debug-log.js';
import { parseAttachmentSourceValue } from '../../../engine/attachment-source.js';
import { mentionMethods } from '../../../engine/formula-engine/mention-methods.js';

function columnIndexToLabel(index) {
  let n = index;
  let label = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function columnLabelToIndex(label) {
  let result = 0;
  for (let i = 0; i < label.length; i += 1) {
    result = result * 26 + (label.charCodeAt(i) - 64);
  }
  return result;
}

const cellIdGridCache = new Map();

function getCachedGridCellIds(maxRow, maxCol) {
  const normalizedMaxRow = Math.max(1, parseInt(maxRow, 10) || GRID_ROWS);
  const normalizedMaxCol = Math.max(1, parseInt(maxCol, 10) || GRID_COLS);
  const cacheKey = `${normalizedMaxRow}:${normalizedMaxCol}`;
  const existing = cellIdGridCache.get(cacheKey);
  if (existing) return existing;
  const ids = [];
  for (let row = 1; row <= normalizedMaxRow; row += 1) {
    for (let col = 1; col <= normalizedMaxCol; col += 1) {
      ids.push(`${columnIndexToLabel(col)}${row}`);
    }
  }
  cellIdGridCache.set(cacheKey, ids);
  return ids;
}

function buildCellIds(workbookData) {
  let maxRow = GRID_ROWS;
  let maxCol = GRID_COLS;
  const workbook =
    workbookData && typeof workbookData === 'object'
      ? workbookData
      : createEmptyWorkbook();
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};

  Object.keys(sheets).forEach((sheetId) => {
    const cells =
      sheets[sheetId] && typeof sheets[sheetId].cells === 'object'
        ? sheets[sheetId].cells
        : {};
    Object.keys(cells).forEach((cellId) => {
      const match = /^([A-Za-z]+)([0-9]+)$/.exec(
        String(cellId || '').toUpperCase(),
      );
      if (!match) return;
      const col = columnLabelToIndex(match[1]);
      const row = parseInt(match[2], 10);
      if (!Number.isNaN(col) && col > maxCol) maxCol = col;
      if (!Number.isNaN(row) && row > maxRow) maxRow = row;
    });
  });

  return getCachedGridCellIds(maxRow, maxCol);
}

function makeCellGraphKey(sheetId, cellId) {
  return `${String(sheetId || '')}:${String(cellId || '').toUpperCase()}`;
}

function isConflictError(error) {
  return !!(
    error &&
    String(error.error || '').trim().toLowerCase() === 'conflict'
  );
}

function stableSerialize(value) {
  if (value == null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableSerialize(entry)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function buildActionFormulaInvocationCacheKey({
  sheetDocumentId = '',
  sheetId = '',
  cellId = '',
  invocation = null,
} = {}) {
  const payload =
    invocation && typeof invocation === 'object' ? invocation : {};
  const normalizedMedia =
    payload.media && typeof payload.media === 'object'
      ? payload.media
      : String(payload.media || '');
  const normalizedDeferredAction =
    payload.deferredAction && typeof payload.deferredAction === 'object'
      ? payload.deferredAction
      : null;
  const normalizedInteractionSpec =
    payload.interactionSpec && typeof payload.interactionSpec === 'object'
      ? payload.interactionSpec
      : null;
  return stableSerialize({
    sheetDocumentId: String(sheetDocumentId || '').trim(),
    sheetId: String(sheetId || '').trim(),
    cellId: String(cellId || '').trim().toUpperCase(),
    kind: String(payload.kind || '').trim(),
    formulaName: String(payload.formulaName || '').trim(),
    actorId: String(payload.actorId || '').trim(),
    statusText: String(payload.statusText || '').trim(),
    title: String(payload.title || payload.actionTitle || '').trim(),
    originLabel: String(payload.originLabel || '').trim(),
    actionRequestId: String(payload.actionRequestId || '').trim(),
    requestKey: String(payload.requestKey || '').trim(),
    inputFingerprint: String(payload.inputFingerprint || '').trim(),
    message: String(payload.message || '').trim(),
    media: normalizedMedia,
    deferredAction: normalizedDeferredAction,
    interactionSpec: normalizedInteractionSpec,
  });
}

function buildChangedCellKeySet(changedSignals) {
  const result = {};
  const signals = Array.isArray(changedSignals) ? changedSignals : [];
  for (let i = 0; i < signals.length; i += 1) {
    const signal = signals[i] || {};
    if (signal.kind !== 'cell') continue;
    result[makeCellGraphKey(signal.sheetId, signal.cellId)] = true;
  }
  return result;
}

function getPendingMentionDependencyMessage(formulaEngine, sheetId, rawValue, options) {
  const raw = String(rawValue || '').trim();
  if (!raw) return '';
  if (!(getAIResultMode(raw, null) || raw.charAt(0) === '=')) {
    return '';
  }
  if (
    !formulaEngine ||
    typeof formulaEngine.collectExplicitMentionTokens !== 'function' ||
    typeof formulaEngine.isExplicitMentionDependencyResolved !== 'function' ||
    typeof formulaEngine.formatPendingMentionDependencyMessage !== 'function'
  ) {
    return '';
  }
  const mentions = formulaEngine.collectExplicitMentionTokens(raw);
  if (!Array.isArray(mentions) || !mentions.length) return '';
  const pendingMentions = mentions.filter(
    (mention) =>
      !formulaEngine.isExplicitMentionDependencyResolved(sheetId, mention, options),
  );
  if (!pendingMentions.length) return '';
  return String(
    formulaEngine.formatPendingMentionDependencyMessage(pendingMentions) || '',
  ).trim();
}

export function applyPendingDependencyResult({
  storageService,
  formulaEngine,
  sheetId,
  cellId,
  rawValue,
  appliedAIResultsByCell,
  valuesBySheet,
  errorsBySheet,
  dependenciesBySheet,
  processedEventIdsBySheet,
  channelPayloads,
  dependencySignatureCache,
  channelPayloadSignature,
}) {
  const waitingMessage = getPendingMentionDependencyMessage(
    formulaEngine,
    sheetId,
    rawValue,
    { appliedAIResultsByCell },
  );
  if (!waitingMessage) return false;
  const dependencyCollector = createDependencyCollector();
  if (
    formulaEngine &&
    typeof formulaEngine.recordExplicitMentionDependenciesFromText === 'function'
  ) {
    formulaEngine.recordExplicitMentionDependenciesFromText(
      sheetId,
      rawValue,
      { dependencyCollector },
    );
  }
  const collectedDependencies = dependencyCollector.snapshot();
  const hasCollectedDependencies =
    (Array.isArray(collectedDependencies.cells) &&
      collectedDependencies.cells.length > 0) ||
    (Array.isArray(collectedDependencies.namedRefs) &&
      collectedDependencies.namedRefs.length > 0) ||
    (Array.isArray(collectedDependencies.channelLabels) &&
      collectedDependencies.channelLabels.length > 0) ||
    (Array.isArray(collectedDependencies.attachments) &&
      collectedDependencies.attachments.length > 0);
  const storedDependencies = hasCollectedDependencies
    ? collectedDependencies
    : storageService.getCellDependencies(sheetId, cellId);
  const dependencySignature = buildDependencySignatureCached(
    storageService,
    storedDependencies,
    channelPayloads,
    dependencySignatureCache,
    channelPayloadSignature,
  );
  const processedEventIds = buildProcessedChannelEventIdsCached(
    storedDependencies,
    channelPayloads,
    dependencySignatureCache,
    channelPayloadSignature,
  );
  valuesBySheet[sheetId] = valuesBySheet[sheetId] || {};
  errorsBySheet[sheetId] = errorsBySheet[sheetId] || {};
  dependenciesBySheet[sheetId] = dependenciesBySheet[sheetId] || {};
  processedEventIdsBySheet[sheetId] = processedEventIdsBySheet[sheetId] || {};
  valuesBySheet[sheetId][cellId] = '...';
  dependenciesBySheet[sheetId][cellId] = storedDependencies;
  processedEventIdsBySheet[sheetId][cellId] = processedEventIds;
  clearGeneratedCellsForPendingAISpillSource(
    storageService,
    sheetId,
    cellId,
    rawValue,
  );
  storageService.setComputedCellValue(
    sheetId,
    cellId,
    '...',
    getCellStatusName(CELL_STATUSES.PENDING),
    '',
    {
      dependencySignature,
      displayValue: waitingMessage,
    },
  );
  storageService.setCellRuntimeState(sheetId, cellId, {
    lastProcessedChannelEventIds: processedEventIds,
  });
  return true;
}

function readDependencySignatureForScan(storageService, sheetId, cellId) {
  if (!storageService || typeof storageService.getCellVersionInfo !== 'function') {
    return null;
  }
  try {
    const versionInfo = storageService.getCellVersionInfo(sheetId, cellId) || null;
    const raw = String(
      versionInfo && versionInfo.dependencySignature
        ? versionInfo.dependencySignature
        : '',
    ).trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function dependencySignatureMentionsCell(signature, targetSheetId, targetCellId) {
  const source = signature && typeof signature === 'object' ? signature : null;
  const cells = Array.isArray(source && source.cells) ? source.cells : [];
  for (let index = 0; index < cells.length; index += 1) {
    const item = cells[index] && typeof cells[index] === 'object' ? cells[index] : null;
    if (!item) continue;
    if (String(item.sheetId || '') !== String(targetSheetId || '')) continue;
    if (String(item.cellId || '').toUpperCase() !== String(targetCellId || '').toUpperCase()) {
      continue;
    }
    return true;
  }
  return false;
}

function dependencySignatureMentionsNamedRef(signature, name) {
  const source = signature && typeof signature === 'object' ? signature : null;
  const normalizedName = String(name || '').trim();
  if (!normalizedName) return false;
  const namedRefs = Array.isArray(source && source.namedRefs)
    ? source.namedRefs
    : [];
  for (let index = 0; index < namedRefs.length; index += 1) {
    const item = namedRefs[index];
    const itemName =
      item && typeof item === 'object' ? item.name : item;
    if (String(itemName || '').trim() === normalizedName) return true;
  }
  return false;
}

function scanDependentCellKeysFromSignatures(workbookData, targetSheetId, targetCellId) {
  const normalizedSheetId = String(targetSheetId || '');
  const normalizedCellId = String(targetCellId || '').toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return [];
  const rawStorage = new MemoryWorkbookStorage(workbookData);
  const storageService = new StorageService(rawStorage);
  const cells =
    typeof storageService.listAllCellIds === 'function'
      ? storageService.listAllCellIds()
      : [];
  const results = [];
  const seen = Object.create(null);

  for (let index = 0; index < cells.length; index += 1) {
    const entry = cells[index] && typeof cells[index] === 'object' ? cells[index] : null;
    if (!entry || !entry.sheetId || !entry.cellId) continue;
    const sourceSheetId = String(entry.sheetId || '');
    const sourceCellId = String(entry.cellId || '').toUpperCase();
    const signature = readDependencySignatureForScan(
      storageService,
      sourceSheetId,
      sourceCellId,
    );
    if (
      !dependencySignatureMentionsCell(
        signature,
        normalizedSheetId,
        normalizedCellId,
      )
    ) {
      continue;
    }
    const key = makeCellGraphKey(sourceSheetId, sourceCellId);
    if (seen[key]) continue;
    seen[key] = true;
    results.push(key);
  }

  return results;
}

function scanDependentCellKeysFromNamedRefSignatures(workbookData, name) {
  const normalizedName = String(name || '').trim();
  if (!normalizedName) return [];
  const rawStorage = new MemoryWorkbookStorage(workbookData);
  const storageService = new StorageService(rawStorage);
  const cells =
    typeof storageService.listAllCellIds === 'function'
      ? storageService.listAllCellIds()
      : [];
  const results = [];
  const seen = Object.create(null);

  for (let index = 0; index < cells.length; index += 1) {
    const entry = cells[index] && typeof cells[index] === 'object' ? cells[index] : null;
    if (!entry || !entry.sheetId || !entry.cellId) continue;
    const sourceSheetId = String(entry.sheetId || '');
    const sourceCellId = String(entry.cellId || '').toUpperCase();
    const signature = readDependencySignatureForScan(
      storageService,
      sourceSheetId,
      sourceCellId,
    );
    if (!dependencySignatureMentionsNamedRef(signature, normalizedName)) {
      continue;
    }
    const key = makeCellGraphKey(sourceSheetId, sourceCellId);
    if (seen[key]) continue;
    seen[key] = true;
    results.push(key);
  }

  return results;
}

function sourceMentionsNamedRef(source, name) {
  const normalizedName = String(name || '').trim();
  if (!normalizedName) return false;
  const raw = String(source || '');
  if (!raw || raw.indexOf('@') === -1) return false;
  const tokens = mentionMethods.collectExplicitMentionTokens(raw);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] && typeof tokens[index] === 'object' ? tokens[index] : null;
    if (!token || token.kind !== 'plain') continue;
    if (String(token.token || '').trim() === normalizedName) return true;
  }
  return false;
}

function scanDependentCellKeysFromNamedRefSources(workbookData, name) {
  const normalizedName = String(name || '').trim();
  if (!normalizedName) return [];
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const namedCells =
    workbook.namedCells && typeof workbook.namedCells === 'object'
      ? workbook.namedCells
      : {};
  if (!Object.prototype.hasOwnProperty.call(namedCells, normalizedName)) {
    return [];
  }
  const rawStorage = new MemoryWorkbookStorage(workbookData);
  const storageService = new StorageService(rawStorage);
  const cells =
    typeof storageService.listAllCellIds === 'function'
      ? storageService.listAllCellIds()
      : [];
  const results = [];
  const seen = Object.create(null);

  for (let index = 0; index < cells.length; index += 1) {
    const entry = cells[index] && typeof cells[index] === 'object' ? cells[index] : null;
    if (!entry || !entry.sheetId || !entry.cellId) continue;
    const sourceSheetId = String(entry.sheetId || '');
    const sourceCellId = String(entry.cellId || '').toUpperCase();
    const rawValue = storageService.getCellValue(sourceSheetId, sourceCellId);
    if (!sourceMentionsNamedRef(rawValue, normalizedName)) continue;
    const key = makeCellGraphKey(sourceSheetId, sourceCellId);
    if (seen[key]) continue;
    seen[key] = true;
    results.push(key);
  }

  return results;
}

function listNamedRefsForCell(workbookData, targetSheetId, targetCellId) {
  const normalizedSheetId = String(targetSheetId || '').trim();
  const normalizedCellId = String(targetCellId || '').trim().toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return [];
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const namedCells =
    workbook.namedCells && typeof workbook.namedCells === 'object'
      ? workbook.namedCells
      : {};
  const result = [];
  const seen = Object.create(null);
  Object.keys(namedCells).forEach((name) => {
    const target =
      namedCells[name] && typeof namedCells[name] === 'object'
        ? namedCells[name]
        : null;
    if (!target) return;
    if (String(target.sheetId || '').trim() !== normalizedSheetId) return;
    if (String(target.cellId || '').trim().toUpperCase() !== normalizedCellId) {
      return;
    }
    const normalizedName = String(name || '').trim();
    if (!normalizedName || seen[normalizedName]) return;
    seen[normalizedName] = true;
    result.push(normalizedName);
  });
  return result;
}

function enqueueNamedRefDependents(workbookData, graph, reverseGraph, name, enqueue) {
  const normalizedName = String(name || '').trim();
  if (!normalizedName || typeof enqueue !== 'function') return;
  if (reverseGraph) {
    const dependents =
      (reverseGraph.dependentsByNamedRef &&
        reverseGraph.dependentsByNamedRef[normalizedName]) ||
      [];
    dependents.forEach(enqueue);
    Object.keys((graph && graph.byCell) || {}).forEach((cellKey) => {
      const entry = graph.byCell[cellKey] || {};
      const namedRefs = Array.isArray(entry.namedRefs) ? entry.namedRefs : [];
      if (namedRefs.indexOf(normalizedName) !== -1) enqueue(cellKey);
    });
  }
  scanDependentCellKeysFromNamedRefSignatures(
    workbookData,
    normalizedName,
  ).forEach(enqueue);
  scanDependentCellKeysFromNamedRefSources(
    workbookData,
    normalizedName,
  ).forEach(enqueue);
}

function applyFormulaSpillRuntimeMeta(
  formulaEngine,
  storageService,
  sheetId,
  cellId,
  runtimeMeta,
) {
  const meta =
    runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (!meta || !Object.prototype.hasOwnProperty.call(meta, 'spillMatrix')) {
    return;
  }
  storageService.clearGeneratedCellsBySource(sheetId, cellId);
  const matrix = Array.isArray(meta.spillMatrix) ? meta.spillMatrix : [];
  if (!matrix.length) {
    meta.spillBlocked = null;
    return;
  }
  const spillResult = formulaEngine.spillMatrixToSheet(sheetId, cellId, matrix, {
    preserveSourceCell: true,
  });
  if (spillResult && spillResult.blockedAtCellId) {
    meta.spillBlocked = {
      cellId: String(spillResult.blockedAtCellId || '').toUpperCase(),
      rowIndex: Number(spillResult.blockedRowIndex),
      colIndex: Number(spillResult.blockedColIndex),
    };
  } else {
    meta.spillBlocked = null;
  }
}

export function clearGeneratedCellsForPendingAISpillSource(
  storageService,
  sheetId,
  cellId,
  rawValue,
) {
  if (!storageService || typeof storageService.clearGeneratedCellsBySource !== 'function') {
    return 0;
  }
  const meta =
    storageService && typeof storageService.getCellMeta === 'function'
      ? storageService.getCellMeta(sheetId, cellId)
      : null;
  if (!isGeneratedAIResultSource(rawValue, meta)) return 0;
  return storageService.clearGeneratedCellsBySource(sheetId, cellId);
}

function buildComputedCellRuntimeMeta(dependencySignature, runtimeMeta) {
  const meta = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : {};
  const details = {
    dependencySignature,
  };
  if (Object.prototype.hasOwnProperty.call(meta, 'displayValue')) {
    details.displayValue = String(
      meta.displayValue == null ? '' : meta.displayValue,
    );
  }
  if (Object.prototype.hasOwnProperty.call(meta, 'spillBlocked')) {
    details.spillBlocked = meta.spillBlocked || null;
  }
  if (Array.isArray(meta.effectfulFormulaOperations)) {
    details.effectfulFormulaOperations = meta.effectfulFormulaOperations
      .filter((operation) => operation && typeof operation === 'object')
      .map((operation) => ({ ...operation }));
  }
  return details;
}

function consumeEffectfulFormulaOperationsIntoRuntimeMeta(formulaEngine, runtimeMeta) {
  const meta =
    runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (
    !formulaEngine ||
    typeof formulaEngine.consumeEffectfulFormulaOperations !== 'function'
  ) {
    return [];
  }
  const operations = formulaEngine.consumeEffectfulFormulaOperations();
  if (!meta || !Array.isArray(operations) || !operations.length) {
    return Array.isArray(operations) ? operations : [];
  }
  const nextOperations = operations
    .filter((operation) => operation && typeof operation === 'object')
    .map((operation) => ({ ...operation }));
  if (!nextOperations.length) return [];
  meta.effectfulFormulaOperations = Array.isArray(meta.effectfulFormulaOperations)
    ? meta.effectfulFormulaOperations.concat(nextOperations)
    : nextOperations;
  return nextOperations;
}

function extractVirtualFormulaPatchedCellValue(resultPatch, sheetId, cellId) {
  const patch =
    resultPatch && typeof resultPatch === 'object' && !Array.isArray(resultPatch)
      ? resultPatch
      : null;
  const cells =
    patch && patch.cells && typeof patch.cells === 'object' && !Array.isArray(patch.cells)
      ? patch.cells
      : null;
  if (!cells) return { found: false, value: '' };
  const normalizedSheetId = String(sheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  const sheetKey = normalizedSheetId && normalizedCellId
    ? `${normalizedSheetId}:${normalizedCellId}`
    : '';
  if (sheetKey && Object.prototype.hasOwnProperty.call(cells, sheetKey)) {
    return { found: true, value: cells[sheetKey] };
  }
  if (normalizedCellId && Object.prototype.hasOwnProperty.call(cells, normalizedCellId)) {
    return { found: true, value: cells[normalizedCellId] };
  }
  return { found: false, value: '' };
}

async function applyVirtualFormulaRunRuntimeMeta(run, sheetId, cellId, runtimeMeta) {
  const meta = runtimeMeta && typeof runtimeMeta === 'object' ? runtimeMeta : null;
  if (!run || typeof run !== 'object') {
    return { hasComputedValue: false, computedValue: '' };
  }
  const status = String(run.status || '').trim().toLowerCase();
  const statusText = String(run.statusText || '').trim();
  const patchedValue = extractVirtualFormulaPatchedCellValue(
    await getVirtualFormulaRunProjectedResultPatch(run),
    sheetId,
    cellId,
  );

  if (status === VIRTUAL_FORMULA_RUN_STATUSES.COMPLETED) {
    if (patchedValue.found) {
      if (meta) {
        meta.displayValue = String(
          patchedValue.value == null ? '' : patchedValue.value,
        );
      }
      return {
        hasComputedValue: true,
        computedValue: patchedValue.value,
      };
    }
    return { hasComputedValue: false, computedValue: '' };
  }

  if (
    meta &&
    statusText &&
    (status === VIRTUAL_FORMULA_RUN_STATUSES.QUEUED ||
      status === VIRTUAL_FORMULA_RUN_STATUSES.RUNNING ||
      status === VIRTUAL_FORMULA_RUN_STATUSES.WAITING)
  ) {
    meta.displayValue = statusText;
  }

  return { hasComputedValue: false, computedValue: '' };
}

function resolvePendingChannelFormulaResult(result, runtimeMeta, connectorId) {
  const output = result && typeof result === 'object' ? result : {};
  applyChannelFormulaRuntimeMeta(output, runtimeMeta, connectorId);
  return {
    hasComputedValue: Object.prototype.hasOwnProperty.call(output, 'computedValue'),
    computedValue: output.computedValue,
    state: String(output.state || '').trim().toLowerCase(),
    error: String(output.error || '').trim(),
  };
}

function resolvePendingShortlinkFormulaResult(result, runtimeMeta) {
  const output = result && typeof result === 'object' ? result : {};
  applyShortlinkFormulaRuntimeMeta(output, runtimeMeta);
  return {
    hasComputedValue: Object.prototype.hasOwnProperty.call(output, 'computedValue'),
    computedValue: output.computedValue,
    state: String(output.state || '').trim().toLowerCase(),
    error: String(output.error || '').trim(),
  };
}

function isVectorFormulaRaw(rawValue) {
  const raw = String(rawValue || '');
  return raw.charAt(0) === '=' &&
    /(^|[^A-Za-z0-9_])(VECSEARCH|VECLOOKUPS)\s*\(/i.test(raw.substring(1));
}

function stripChannelMentionsForReuse(text) {
  return String(text == null ? '' : text)
    .replace(/(^|[^A-Za-z0-9_:/])\/([A-Za-z][A-Za-z0-9_-]*)\b/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingShortcutMarkersForReuse(text) {
  return String(text == null ? '' : text).trim();
}

function getVisibleAIPromptForReuse(rawValue, metaValue) {
  const raw = String(rawValue == null ? '' : rawValue);
  const aiResultMode = getAIResultMode(raw, metaValue);
  if (!aiResultMode) return '';
  return stripChannelMentionsForReuse(
    stripLeadingShortcutMarkersForReuse(raw),
  );
}

function getExpandedVisibleAIPromptForReuse(storageService, sheetId, rawValue, metaValue) {
  const visiblePrompt = getVisibleAIPromptForReuse(rawValue, metaValue);
  if (!visiblePrompt || !storageService) return visiblePrompt;
  return visiblePrompt.replace(/@([A-Za-z]+[0-9]+)/g, (match, cellId) => {
    const normalizedCellId = String(cellId || '').toUpperCase();
    if (!normalizedCellId) return match;
    const state =
      typeof storageService.getCellState === 'function'
        ? normalizeCellStatusCode(
            storageService.getCellState(sheetId, normalizedCellId),
            CELL_STATUSES.EMPTY,
          )
        : CELL_STATUSES.EMPTY;
    if (state !== CELL_STATUSES.EMPTY && state !== CELL_STATUSES.RESOLVED) return match;
    const displayValue =
      typeof storageService.getCellDisplayValue === 'function'
        ? String(storageService.getCellDisplayValue(sheetId, normalizedCellId) || '')
        : '';
    if (displayValue) return displayValue;
    const computedValue =
      typeof storageService.getCellComputedValue === 'function'
        ? String(storageService.getCellComputedValue(sheetId, normalizedCellId) || '')
        : '';
    return computedValue || match;
  });
}

function firstScalar(value) {
  if (Array.isArray(value)) {
    if (!value.length) return '';
    return Array.isArray(value[0]) ? value[0][0] || '' : value[0] || '';
  }
  return value;
}

function splitTopLevelFormulaArgs(text) {
  const source = String(text || '');
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = '';

  for (let i = 0; i < source.length; i += 1) {
    const ch = source.charAt(i);
    const prev = i > 0 ? source.charAt(i - 1) : '';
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
    if (ch === '(') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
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

function buildVectorFormulaExecutionContext(
  formulaEngine,
  storageService,
  sheetId,
  cellId,
  stack,
  options,
) {
  const contextOptions = Object.assign({}, options || {});
  delete contextOptions.dependencyCollector;
  delete contextOptions.runtimeMeta;
  return formulaEngine.createContext(
    sheetId,
    cellId,
    stack || {},
    contextOptions,
    {
      emptyMentionAsZero: false,
    },
  );
}

function evaluateVectorFormulaArgument(
  formulaEngine,
  context,
  sourceCellId,
  expression,
) {
  const processed = formulaEngine.preprocessFormula(String(expression || ''), sourceCellId);
  const fn = Function(
    'context',
    'with (context) { return (' + processed + '); }',
  );
  return fn(context);
}

async function ensureVectorFormulaEmbeddings(
  formulaEngine,
  storageService,
  sheetId,
  cellId,
  options,
) {
  const raw = String(storageService.getCellValue(sheetId, cellId) || '');
  if (!isVectorFormulaRaw(raw)) return;

  const match = /^=\s*(VECSEARCH|VECLOOKUPS)\s*\(([\s\S]*)\)\s*$/i.exec(raw);
  if (!match) return;

  const functionName = String(match[1] || '').toUpperCase();
  const args = splitTopLevelFormulaArgs(match[2] || '');
  if (args.length < 2) return;

  const context = buildVectorFormulaExecutionContext(
    formulaEngine,
    storageService,
    sheetId,
    cellId,
    {},
    options,
  );
  const regionValue = evaluateVectorFormulaArgument(
    formulaEngine,
    context,
    cellId,
    args[0],
  );
  const queryValue = evaluateVectorFormulaArgument(
    formulaEngine,
    context,
    cellId,
    args[1],
  );

  const regionMatrix = Array.isArray(regionValue)
    ? Array.isArray(regionValue[0])
      ? regionValue
      : [regionValue]
    : [];
  const passageValues = [];
  for (let rowIndex = 0; rowIndex < regionMatrix.length; rowIndex += 1) {
    const row = Array.isArray(regionMatrix[rowIndex])
      ? regionMatrix[rowIndex]
      : [regionMatrix[rowIndex]];
    for (let colIndex = 0; colIndex < row.length; colIndex += 1) {
      const value = String(row[colIndex] == null ? '' : row[colIndex]).trim();
      if (value) passageValues.push(value);
    }
  }
  const query = String(firstScalar(queryValue) == null ? '' : firstScalar(queryValue)).trim();

  if (query) {
    await ensureCachedSearchEmbeddings(storageService, [query], 'query', {
      settingsContext: options && options.searchSettingsContext,
    });
  }
  if (passageValues.length) {
    await ensureCachedSearchEmbeddings(storageService, passageValues, 'passage', {
      settingsContext: options && options.searchSettingsContext,
    });
  }

  if (functionName === 'VECLOOKUPS') {
    const returnColumnExpression = args[2];
    if (returnColumnExpression) {
      evaluateVectorFormulaArgument(
        formulaEngine,
        context,
        cellId,
        returnColumnExpression,
      );
    }
  }
}

export async function evaluateCellWithSearchEmbeddings(
  formulaEngine,
  storageService,
  sheetId,
  cellId,
  stack,
  options,
) {
  consumeEffectfulFormulaOperationsIntoRuntimeMeta(formulaEngine, null);
  try {
    return formulaEngine.evaluateCell(sheetId, cellId, stack || {}, options);
  } catch (error) {
    if (!isVectorEmbeddingMissingError(error)) throw error;
    await ensureVectorFormulaEmbeddings(
      formulaEngine,
      storageService,
      sheetId,
      cellId,
      options,
    );
    return formulaEngine.evaluateCell(sheetId, cellId, stack || {}, options);
  } finally {
    consumeEffectfulFormulaOperationsIntoRuntimeMeta(
      formulaEngine,
      options && options.runtimeMeta,
    );
  }
}

function buildReverseDependencyIndexes(byCell) {
  const dependentsByCell = {};
  const dependentsByNamedRef = {};
  const dependentsByChannel = {};
  const dependentsByAttachment = {};
  const register = (bucket, key, sourceKey) => {
    const normalizedKey = String(key || '');
    const normalizedSourceKey = String(sourceKey || '');
    if (!normalizedKey || !normalizedSourceKey) return;
    if (!Array.isArray(bucket[normalizedKey])) bucket[normalizedKey] = [];
    if (bucket[normalizedKey].indexOf(normalizedSourceKey) === -1) {
      bucket[normalizedKey].push(normalizedSourceKey);
    }
  };

  Object.keys(byCell || {}).forEach((sourceKey) => {
    const entry =
      byCell[sourceKey] && typeof byCell[sourceKey] === 'object'
        ? byCell[sourceKey]
        : {};
    (Array.isArray(entry.cells) ? entry.cells : []).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      register(
        dependentsByCell,
        makeCellGraphKey(item.sheetId, item.cellId),
        sourceKey,
      );
    });
    (Array.isArray(entry.namedRefs) ? entry.namedRefs : []).forEach((name) => {
      register(dependentsByNamedRef, String(name || '').trim(), sourceKey);
    });
    (Array.isArray(entry.channelLabels) ? entry.channelLabels : []).forEach(
      (label) => {
        register(dependentsByChannel, String(label || '').trim(), sourceKey);
      },
    );
    (Array.isArray(entry.attachments) ? entry.attachments : []).forEach(
      (item) => {
        if (!item || typeof item !== 'object') return;
        register(
          dependentsByAttachment,
          makeCellGraphKey(item.sheetId, item.cellId),
          sourceKey,
        );
      },
    );
  });

  return {
    dependentsByCell,
    dependentsByNamedRef,
    dependentsByChannel,
    dependentsByAttachment,
  };
}

function appendGeneratedCellDependents(workbookData, reverseIndexes) {
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};
  const target =
    reverseIndexes && typeof reverseIndexes === 'object' ? reverseIndexes : {};
  const dependentsByCell =
    target.dependentsByCell && typeof target.dependentsByCell === 'object'
      ? target.dependentsByCell
      : {};

  const register = (key, sourceKey) => {
    const normalizedKey = String(key || '');
    const normalizedSourceKey = String(sourceKey || '');
    if (!normalizedKey || !normalizedSourceKey) return;
    if (!Array.isArray(dependentsByCell[normalizedKey])) {
      dependentsByCell[normalizedKey] = [];
    }
    if (dependentsByCell[normalizedKey].indexOf(normalizedSourceKey) === -1) {
      dependentsByCell[normalizedKey].push(normalizedSourceKey);
    }
  };

  Object.keys(sheets).forEach((sheetId) => {
    const cells =
      sheets[sheetId] && typeof sheets[sheetId].cells === 'object'
        ? sheets[sheetId].cells
        : {};
    Object.keys(cells).forEach((cellId) => {
      const cell =
        cells[cellId] && typeof cells[cellId] === 'object' ? cells[cellId] : null;
      if (!cell) return;
      const generatedBy = String(cell.generatedBy || '').toUpperCase();
      if (!generatedBy) return;
      register(
        makeCellGraphKey(sheetId, generatedBy),
        makeCellGraphKey(sheetId, cellId),
      );
    });
  });

  target.dependentsByCell = dependentsByCell;
  return target;
}

export function createDependencyCollector() {
  const cells = [];
  const namedRefs = [];
  const channelLabels = [];
  const attachments = [];
  const seenCells = {};
  const seenNamedRefs = {};
  const seenChannels = {};
  const seenAttachments = {};

  return {
    addCell(sheetId, cellId) {
      const normalizedSheetId = String(sheetId || '');
      const normalizedCellId = String(cellId || '').toUpperCase();
      if (!normalizedSheetId || !normalizedCellId) return;
      const key = `${normalizedSheetId}:${normalizedCellId}`;
      if (seenCells[key]) return;
      seenCells[key] = true;
      cells.push({ sheetId: normalizedSheetId, cellId: normalizedCellId });
    },
    addNamedRef(name) {
      const normalizedName = String(name || '').trim();
      if (!normalizedName || seenNamedRefs[normalizedName]) return;
      seenNamedRefs[normalizedName] = true;
      namedRefs.push(normalizedName);
    },
    addChannel(label) {
      const normalizedLabel = String(label || '').trim();
      if (!normalizedLabel || seenChannels[normalizedLabel]) return;
      seenChannels[normalizedLabel] = true;
      channelLabels.push(normalizedLabel);
    },
    addAttachment(sheetId, cellId) {
      const normalizedSheetId = String(sheetId || '');
      const normalizedCellId = String(cellId || '').toUpperCase();
      if (!normalizedSheetId || !normalizedCellId) return;
      const key = `${normalizedSheetId}:${normalizedCellId}`;
      if (seenAttachments[key]) return;
      seenAttachments[key] = true;
      attachments.push({
        sheetId: normalizedSheetId,
        cellId: normalizedCellId,
      });
    },
    snapshot() {
      return {
        cells,
        namedRefs,
        channelLabels,
        attachments,
      };
    },
  };
}

function getWorkbookDependencyGraph(workbookData) {
  const workbook =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  const graph =
    workbook.dependencyGraph && typeof workbook.dependencyGraph === 'object'
      ? workbook.dependencyGraph
      : {};
  const byCell =
    graph.byCell && typeof graph.byCell === 'object' ? graph.byCell : {};
  const reverse = buildReverseDependencyIndexes(byCell);
  appendGeneratedCellDependents(workbookData, reverse);
  const dependentsByCell =
    graph.dependentsByCell && typeof graph.dependentsByCell === 'object'
      ? appendGeneratedCellDependents(workbookData, {
          dependentsByCell: graph.dependentsByCell,
        }).dependentsByCell
      : reverse.dependentsByCell;
  const dependentsByNamedRef =
    graph.dependentsByNamedRef && typeof graph.dependentsByNamedRef === 'object'
      ? graph.dependentsByNamedRef
      : reverse.dependentsByNamedRef;
  const dependentsByChannel =
    graph.dependentsByChannel && typeof graph.dependentsByChannel === 'object'
      ? graph.dependentsByChannel
      : reverse.dependentsByChannel;
  const dependentsByAttachment =
    graph.dependentsByAttachment &&
    typeof graph.dependentsByAttachment === 'object'
      ? graph.dependentsByAttachment
      : reverse.dependentsByAttachment;
  return {
    byCell,
    dependentsByCell,
    dependentsByNamedRef,
    dependentsByChannel,
    dependentsByAttachment,
    meta:
      graph.meta && typeof graph.meta === 'object'
        ? graph.meta
        : { authoritative: false },
  };
}

export function isDependencyGraphAuthoritative(workbookData) {
  const graph = getWorkbookDependencyGraph(workbookData);
  return graph.meta && graph.meta.authoritative === true;
}

export function collectAffectedCellKeysFromSignals(
  workbookData,
  changedSignals,
) {
  const signals = Array.isArray(changedSignals) ? changedSignals : [];
  if (!signals.length) return null;

  const graph = getWorkbookDependencyGraph(workbookData);
  const queue = [];
  const affected = {};
  const reverseGraph =
    graph && typeof graph === 'object' && graph.byCell && Object.keys(graph.byCell).length
      ? graph
      : null;
  const canUseAuthoritativeGraph =
    !!reverseGraph && isDependencyGraphAuthoritative(workbookData);

  const enqueue = (cellKey) => {
    const normalizedKey = String(cellKey || '');
    if (!normalizedKey || affected[normalizedKey]) return;
    affected[normalizedKey] = true;
    queue.push(normalizedKey);
  };

  for (let i = 0; i < signals.length; i += 1) {
    const signal = signals[i] || {};
    if (signal.kind === 'named-cells') return null;

    if (signal.kind === 'cell') {
      const signalKey = makeCellGraphKey(signal.sheetId, signal.cellId);
      enqueue(signalKey);
      if (canUseAuthoritativeGraph) {
        const cellDependents = reverseGraph.dependentsByCell[signalKey] || [];
        const attachmentDependents =
          reverseGraph.dependentsByAttachment[signalKey] || [];
        cellDependents.forEach(enqueue);
        attachmentDependents.forEach(enqueue);
        Object.keys(reverseGraph.byCell || {}).forEach((cellKey) => {
          const entry = reverseGraph.byCell[cellKey] || {};
          const refs = Array.isArray(entry.cells) ? entry.cells : [];
          for (let refIndex = 0; refIndex < refs.length; refIndex += 1) {
            const ref = refs[refIndex] || {};
            if (
              makeCellGraphKey(ref.sheetId, ref.cellId) === signalKey
            ) {
              enqueue(cellKey);
              break;
            }
          }
        });
      }
      scanDependentCellKeysFromSignatures(
        workbookData,
        signal.sheetId,
        signal.cellId,
      ).forEach(enqueue);
      listNamedRefsForCell(workbookData, signal.sheetId, signal.cellId)
        .forEach((name) =>
          enqueueNamedRefDependents(
            workbookData,
            graph,
            canUseAuthoritativeGraph ? reverseGraph : null,
            name,
            enqueue,
          ),
        );
      continue;
    }

    if (signal.kind === 'named-ref') {
      const normalizedName = String(signal.name || '').trim();
      enqueueNamedRefDependents(
        workbookData,
        graph,
        canUseAuthoritativeGraph ? reverseGraph : null,
        normalizedName,
        enqueue,
      );
      continue;
    }

    if (signal.kind === 'channel') {
      if (!canUseAuthoritativeGraph) return null;
      const dependents =
        reverseGraph.dependentsByChannel[String(signal.label || '').trim()] ||
        [];
      dependents.forEach(enqueue);
      continue;
    }

    return null;
  }

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const currentKey = queue[cursor];
    if (canUseAuthoritativeGraph) {
      const downstream = reverseGraph.dependentsByCell[currentKey] || [];
      downstream.forEach(enqueue);
    }
    const separatorIndex = currentKey.indexOf(':');
    if (separatorIndex !== -1) {
      scanDependentCellKeysFromSignatures(
        workbookData,
        currentKey.slice(0, separatorIndex),
        currentKey.slice(separatorIndex + 1),
      ).forEach(enqueue);
    }
  }

  return Object.keys(affected).length ? affected : null;
}

export function buildTargetCellMap(workbookData, changedSignals) {
  const affectedKeys = collectAffectedCellKeysFromSignals(
    workbookData,
    changedSignals,
  );
  if (!affectedKeys) return null;
  const bySheet = {};

  Object.keys(affectedKeys).forEach((cellKey) => {
    const separatorIndex = cellKey.indexOf(':');
    if (separatorIndex === -1) return;
    const sheetId = cellKey.slice(0, separatorIndex);
    const cellId = cellKey.slice(separatorIndex + 1);
    if (!bySheet[sheetId]) bySheet[sheetId] = {};
    bySheet[sheetId][cellId] = true;
  });

  return bySheet;
}

export function buildExplicitTargetCellMap(activeSheetId, targetCellIds) {
  const sheetId = String(activeSheetId || '');
  const ids = Array.isArray(targetCellIds) ? targetCellIds : [];
  if (!sheetId || !ids.length) return null;
  const bySheet = {};
  for (let i = 0; i < ids.length; i += 1) {
    const cellId = String(ids[i] || '').toUpperCase();
    if (!cellId) continue;
    if (!bySheet[sheetId]) bySheet[sheetId] = {};
    bySheet[sheetId][cellId] = true;
  }
  return Object.keys(bySheet).length ? bySheet : null;
}

function addTargetCellToMap(targetMap, sheetId, cellId) {
  const normalizedSheetId = String(sheetId || '');
  const normalizedCellId = String(cellId || '').toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return;
  if (!targetMap[normalizedSheetId]) targetMap[normalizedSheetId] = {};
  targetMap[normalizedSheetId][normalizedCellId] = true;
}

function countTargetCellMapCells(targetMap) {
  const source = targetMap && typeof targetMap === 'object' ? targetMap : null;
  if (!source) return 0;
  return Object.keys(source).reduce(
    (count, sheetId) =>
      count +
      Object.keys(
        source[sheetId] && typeof source[sheetId] === 'object'
          ? source[sheetId]
          : {},
      ).length,
    0,
  );
}

function cloneTargetCellMap(targetMap) {
  const source = targetMap && typeof targetMap === 'object' ? targetMap : null;
  if (!source) return null;
  const next = {};
  Object.keys(source).forEach((sheetId) => {
    const cells =
      source[sheetId] && typeof source[sheetId] === 'object'
        ? source[sheetId]
        : {};
    Object.keys(cells).forEach((cellId) => {
      addTargetCellToMap(next, sheetId, cellId);
    });
  });
  return Object.keys(next).length ? next : null;
}

function shouldAddPendingDependencyTarget(storageService, sheetId, cellId) {
  if (!storageService) return false;
  const rawValue = String(storageService.getCellValue(sheetId, cellId) || '');
  const meta =
    typeof storageService.getCellMeta === 'function'
      ? storageService.getCellMeta(sheetId, cellId)
      : null;
  if (!rawValue || !(getAIResultMode(rawValue, meta) || rawValue.charAt(0) === '=')) {
    return false;
  }
  const dependencySignature = buildDependencySignature(
    storageService,
    typeof storageService.getCellDependencies === 'function'
      ? storageService.getCellDependencies(sheetId, cellId)
      : {},
  );
  return !canReuseComputedCell(
    storageService,
    sheetId,
    cellId,
    rawValue,
    dependencySignature,
    false,
    false,
  );
}

function expandTargetCellMapWithPendingDependencies(
  workbookData,
  targetMap,
  storageService,
) {
  const sourceMap = cloneTargetCellMap(targetMap);
  if (!sourceMap || !storageService) return targetMap;
  const graph = getWorkbookDependencyGraph(workbookData);
  const byCell = graph && graph.byCell && typeof graph.byCell === 'object'
    ? graph.byCell
    : {};
  const namedCells =
    workbookData && workbookData.namedCells && typeof workbookData.namedCells === 'object'
      ? workbookData.namedCells
      : {};
  const queue = [];
  const seen = {};

  Object.keys(sourceMap).forEach((sheetId) => {
    Object.keys(sourceMap[sheetId] || {}).forEach((cellId) => {
      const key = makeCellGraphKey(sheetId, cellId);
      if (!key || seen[key]) return;
      seen[key] = true;
      queue.push({ sheetId, cellId });
    });
  });

  const enqueueDependency = (sheetId, cellId) => {
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedSheetId || !normalizedCellId) return;
    const key = makeCellGraphKey(normalizedSheetId, normalizedCellId);
    if (seen[key]) return;
    if (
      !shouldAddPendingDependencyTarget(
        storageService,
        normalizedSheetId,
        normalizedCellId,
      )
    ) {
      return;
    }
    addTargetCellToMap(sourceMap, normalizedSheetId, normalizedCellId);
    seen[key] = true;
    queue.push({ sheetId: normalizedSheetId, cellId: normalizedCellId });
  };

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const entry = queue[cursor];
    const dependencyEntry =
      byCell[makeCellGraphKey(entry.sheetId, entry.cellId)] || {};
    (Array.isArray(dependencyEntry.cells) ? dependencyEntry.cells : []).forEach(
      (ref) => {
        if (!ref || typeof ref !== 'object') return;
        enqueueDependency(ref.sheetId, ref.cellId);
      },
    );
    (Array.isArray(dependencyEntry.namedRefs)
      ? dependencyEntry.namedRefs
      : []
    ).forEach((name) => {
      const ref = namedCells[String(name || '').trim()];
      if (!ref || typeof ref !== 'object') return;
      enqueueDependency(ref.sheetId, ref.cellId || ref.startCellId);
    });
  }

  return sourceMap;
}

function buildCalcGraphShadowTargetCellMap(workbookData, changedSignals, options = {}) {
  const signals = Array.isArray(changedSignals) ? changedSignals : [];
  if (!signals.length) return null;
  const resolution = resolveCalcGraphRuntimeIndex(workbookData, options);
  if (typeof options.onResolution === 'function') {
    options.onResolution(resolution);
  }
  const calcGraph = resolution.graph;
  return calcGraphClosureToTargetCellMap(
    getCalcGraphDownstreamClosure(calcGraph, signals),
  );
}

function buildIncrementalCalcGraphShadowTargetCellMap({
  workbookData,
  changedSignals,
  formulaEngine,
  storageService,
  channelPayloads,
  documentId = '',
  documentRevision = '',
  onResolution = null,
} = {}) {
  const signals = Array.isArray(changedSignals) ? changedSignals : [];
  if (!signals.length || !formulaEngine || !storageService) return null;
  const formulaSignals = signals.filter((signal) => {
    if (!signal || signal.kind !== 'cell') return false;
    const sheetId = String(signal.sheetId || '');
    const cellId = String(signal.cellId || '').toUpperCase();
    if (!sheetId || !cellId) return false;
    const rawValue = String(storageService.getCellValue(sheetId, cellId) || '');
    const meta =
      typeof storageService.getCellMeta === 'function'
        ? storageService.getCellMeta(sheetId, cellId)
        : null;
    return !!rawValue && (getAIResultMode(rawValue, meta) || /^=/.test(rawValue));
  });
  if (!formulaSignals.length) return null;
  const resolution = resolveCalcGraphRuntimeIndex(workbookData, {
    documentId,
    documentRevision,
  });
  if (typeof onResolution === 'function') {
    onResolution(resolution);
  }
  const adapter = new InMemoryCalcGraphAdapter(resolution.graph);
  adapter.workbookData =
    workbookData && typeof workbookData === 'object' ? workbookData : {};
  let updated = false;

  for (let index = 0; index < formulaSignals.length; index += 1) {
    const signal = formulaSignals[index] || {};
    const sheetId = String(signal.sheetId || '');
    const cellId = String(signal.cellId || '').toUpperCase();
    if (!sheetId || !cellId) continue;
    const rawValue = String(storageService.getCellValue(sheetId, cellId) || '');
    const dependencyCollector = createDependencyCollector();
    try {
      formulaEngine.evaluateCell(
        sheetId,
        cellId,
        {},
        {
          collectDependenciesOnly: true,
          forceRefreshAI: false,
          channelPayloads,
          dependencyCollector,
        },
      );
    } catch (_error) {}
    const versionInfo =
      typeof storageService.getCellVersionInfo === 'function'
        ? storageService.getCellVersionInfo(sheetId, cellId) || {}
        : {};
    adapter.updateNodeDependencies({
      sheetId,
      cellId,
      sourceVersion: Number(versionInfo.sourceVersion || 0),
      dependencies: dependencyCollector.snapshot(),
    });
    updated = true;
  }

  if (!updated) return null;
  return calcGraphClosureToTargetCellMap(
    adapter.getDownstreamClosure({ changedSignals: signals }),
  );
}

function normalizeComputeAuthorityMode(value) {
  const normalized = String(value || '').trim();
  if (
    normalized === 'workbookGraph' ||
    normalized === 'calcGraphShadow' ||
    normalized === 'calcGraphAuthoritative'
  ) {
    return normalized;
  }
  return 'workbookGraph';
}

export function applyAcceptedAIQueueRunToken(storageService, queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  const sheetId = meta ? String(meta.activeSheetId || '').trim() : '';
  const cellId = meta
    ? String(meta.sourceCellId || '').trim().toUpperCase()
    : '';
  if (
    !storageService ||
    !sheetId ||
    !cellId ||
    typeof storageService.getCellVersionInfo !== 'function' ||
    typeof storageService.setCellRuntimeState !== 'function'
  ) {
    return false;
  }
  const current = storageService.getCellVersionInfo(sheetId, cellId) || {};
  const expectedSourceVersion = Number(meta.sourceVersion) || 0;
  const currentSourceVersion =
    Number(current.sourceVersion) || Number(current.version) || 0;
  if (
    expectedSourceVersion &&
    currentSourceVersion &&
    expectedSourceVersion !== currentSourceVersion
  ) {
    return false;
  }
  const expectedDependencyVersion = Number(meta.dependencyVersion) || 0;
  const currentDependencyVersion = Number(current.dependencyVersion) || 0;
  const expectedDependencySignature = String(meta.dependencySignature || '');
  const currentDependencySignature = String(
    current.dependencySignature || '',
  );
  if (
    expectedDependencyVersion < currentDependencyVersion ||
    (expectedDependencyVersion > 0 &&
      expectedDependencyVersion === currentDependencyVersion &&
      !!currentDependencySignature &&
      expectedDependencySignature !== currentDependencySignature)
  ) {
    return false;
  }
  if (
    expectedDependencyVersion === currentDependencyVersion &&
    expectedDependencySignature === currentDependencySignature
  ) {
    return false;
  }
  storageService.setCellRuntimeState(sheetId, cellId, {
    dependencyVersion: expectedDependencyVersion,
    dependencySignature: expectedDependencySignature,
  });
  return true;
}

function buildExecutionTargetCellMap(workbookData, changedSignals) {
  const signals = Array.isArray(changedSignals) ? changedSignals : [];
  if (!signals.length) return null;
  const rawStorage = new MemoryWorkbookStorage(workbookData);
  const storageService = new StorageService(rawStorage);
  const bySheet = {};
  let hasTargets = false;

  for (let i = 0; i < signals.length; i += 1) {
    const signal = signals[i] || {};
    if (signal.kind === 'cell') {
      const sheetId = String(signal.sheetId || '');
      const cellId = String(signal.cellId || '').toUpperCase();
      if (!sheetId || !cellId) continue;
      const rawValue = String(storageService.getCellValue(sheetId, cellId) || '');
      const cellRecord =
        storageService &&
        storageService.storage &&
        typeof storageService.storage.getCellRecord === 'function'
          ? storageService.storage.getCellRecord(sheetId, cellId)
          : null;
      const meta = cellRecord && typeof cellRecord === 'object' ? cellRecord.meta : null;
      if (isExplicitAsyncAIFormula(rawValue, meta)) {
        addTargetCellToMap(bySheet, sheetId, cellId);
        hasTargets = true;
        continue;
      }
    }

    const affectedKeys = collectAffectedCellKeysFromSignals(workbookData, [signal]);
    if (!affectedKeys) return null;
    Object.keys(affectedKeys).forEach((cellKey) => {
      const separatorIndex = cellKey.indexOf(':');
      if (separatorIndex === -1) return;
      addTargetCellToMap(
        bySheet,
        cellKey.slice(0, separatorIndex),
        cellKey.slice(separatorIndex + 1),
      );
      hasTargets = true;
    });
  }

  return hasTargets ? bySheet : null;
}

export function invalidateWorkbookDependencies(
  workbookData,
  changedSignals,
  options = {},
) {
  const targetCellMap = buildTargetCellMap(workbookData, changedSignals);
  if (!targetCellMap) {
    return workbookData;
  }
  const opts = options && typeof options === 'object' ? options : {};
  const preserveChangedExplicitAsyncCells =
    opts.preserveChangedExplicitAsyncCells === true;

  const rawStorage = new MemoryWorkbookStorage(workbookData);
  const storageService = new StorageService(rawStorage);
  const changedCellKeys = buildChangedCellKeySet(changedSignals);

  Object.keys(targetCellMap).forEach((sheetId) => {
    const targetCells = targetCellMap[sheetId] || {};
    Object.keys(targetCells).forEach((cellId) => {
      const rawValue = String(
        storageService.getCellValue(sheetId, cellId) || '',
      );
      if (!rawValue) return;
      const sourceKey = makeCellGraphKey(sheetId, cellId);
      const cellRecord =
        storageService &&
        storageService.storage &&
        typeof storageService.storage.getCellRecord === 'function'
          ? storageService.storage.getCellRecord(sheetId, cellId)
          : null;
      const meta = cellRecord && typeof cellRecord === 'object' ? cellRecord.meta : null;
      const isFormula = !!(getAIResultMode(rawValue, meta) || /^=/.test(rawValue));
      const isDirectlyChanged = !!changedCellKeys[sourceKey];
      const isExplicitAsyncFormula = isExplicitAsyncAIFormula(rawValue, meta);
      const clearsGeneratedResults = isGeneratedAIResultSource(rawValue, meta);

      if (isFormula) {
        if (
          preserveChangedExplicitAsyncCells &&
          isDirectlyChanged &&
          isExplicitAsyncFormula
        ) {
          return;
        }
        if (clearsGeneratedResults) {
          storageService.clearGeneratedCellsBySource(sheetId, cellId);
        }
        const nextState = {
          state: getCellStatusName(CELL_STATUSES.STALE),
          error: '',
        };
        if (isExplicitAsyncFormula) nextState.value = '';
        storageService.setCellRuntimeState(sheetId, cellId, nextState);
        return;
      }

      if (isDirectlyChanged) {
        const versionInfo = storageService.getCellVersionInfo(sheetId, cellId);
        storageService.setCellRuntimeState(sheetId, cellId, {
          value: rawValue,
          displayValue: rawValue,
          state: getCellStatusName(CELL_STATUSES.RESOLVED),
          error: '',
          computedVersion:
            Number(
              versionInfo &&
                (versionInfo.sourceVersion || versionInfo.computedVersion),
            ) || 1,
          dependencyVersion:
            Number(
              versionInfo &&
                (versionInfo.sourceVersion || versionInfo.dependencyVersion),
            ) || 1,
          dependencySignature: '',
        });
      }
    });
  });

  return rawStorage.snapshot();
}

class MemoryWorkbookStorage extends WorkbookStorageAdapter {}

export function rebuildWorkbookDependencyGraph(
  workbookData,
  channelPayloads = {},
) {
  const rawStorage = new MemoryWorkbookStorage(workbookData);
  const storageService = new StorageService(rawStorage);
  const aiStub = {
    getMode() {
      return 'auto';
    },
    ask() {
      return runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
    },
    list() {
      return [runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC)];
    },
    askTable() {
      return [[runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC)]];
    },
  };
  const tabs = storageService.readTabs();
  const formulaEngine = new FormulaEngine(
    storageService,
    aiStub,
    () => tabs,
    buildCellIds(rawStorage.snapshot()),
  );
  const nextDependenciesByCell = {};

  tabs
    .filter((tab) => tab && tab.type === 'sheet')
    .forEach((tab) => {
      const sheetId = String(tab.id || '');
      const cellRefs =
        typeof storageService.listAllCellIds === 'function'
          ? storageService.listAllCellIds(sheetId)
          : [];
      cellRefs.forEach((entry) => {
        const cellId = String((entry && entry.cellId) || '').toUpperCase();
        const rawValue = String(
          storageService.getCellValue(sheetId, cellId) || '',
        );
        const cellRecord =
          storageService &&
          storageService.storage &&
          typeof storageService.storage.getCellRecord === 'function'
            ? storageService.storage.getCellRecord(sheetId, cellId)
            : null;
        const meta = cellRecord && typeof cellRecord === 'object' ? cellRecord.meta : null;
        if (!rawValue || !(getAIResultMode(rawValue, meta) || /^=/.test(rawValue))) {
          return;
        }
        const dependencyCollector = createDependencyCollector();
        try {
          formulaEngine.evaluateCell(
            sheetId,
            cellId,
            {},
            {
              collectDependenciesOnly: true,
              forceRefreshAI: false,
              channelPayloads,
              dependencyCollector,
            },
          );
        } catch (error) {}
        const dependencies = dependencyCollector.snapshot();
        if (
          (Array.isArray(dependencies.cells) && dependencies.cells.length) ||
          (Array.isArray(dependencies.namedRefs) && dependencies.namedRefs.length) ||
          (Array.isArray(dependencies.channelLabels) &&
            dependencies.channelLabels.length) ||
          (Array.isArray(dependencies.attachments) && dependencies.attachments.length)
        ) {
          nextDependenciesByCell[makeCellGraphKey(sheetId, cellId)] = dependencies;
        }
      });
    });

  const graph = rawStorage.ensureDependencyGraph();
  graph.byCell = nextDependenciesByCell;
  rawStorage.rebuildReverseDependencyGraph();
  rawStorage.markDependencyGraphAuthoritative(true, 'repair');
  return rawStorage.snapshot();
}

export function inferComputedCellState(rawValue, computedValue, metaValue) {
  const raw = String(rawValue || '');
  const value = String(computedValue == null ? '' : computedValue);
  const rawAttachment = parseAttachmentSourceValue(raw);
  const computedAttachment = parseAttachmentSourceValue(value);

  if (!raw) return getCellStatusName(CELL_STATUSES.RESOLVED);
  if (
    computedAttachment &&
    getAttachmentLifecycle(computedAttachment) === ARTIFACT_LIFECYCLES.PENDING
  ) {
    return getCellStatusName(CELL_STATUSES.PENDING);
  }
  if (computedAttachment && String(computedAttachment.error || '').trim()) {
    return getCellStatusName(CELL_STATUSES.FAILED);
  }
  if (
    rawAttachment &&
    getAttachmentLifecycle(rawAttachment) === ARTIFACT_LIFECYCLES.PENDING
  ) {
    // Only treat as genuinely pending if the attachment has actual file data to process.
    // Empty stubs with pending:true but no name/content/artifact are dead placeholders.
    if (
      rawAttachment.name ||
      rawAttachment.content ||
      rawAttachment.contentArtifactId ||
      rawAttachment.binaryArtifactId
    ) {
      return getCellStatusName(CELL_STATUSES.PENDING);
    }
  }
  if (rawAttachment && String(rawAttachment.error || '').trim()) {
    return getCellStatusName(CELL_STATUSES.FAILED);
  }
  if (
    value === RUNTIME_VALUE_MARKERS.REF ||
    value === RUNTIME_VALUE_MARKERS.ERROR ||
    value === RUNTIME_VALUE_MARKERS.SELECT_FILE
  )
    return getCellStatusName(CELL_STATUSES.FAILED);
  if (value.indexOf('#AI_ERROR:') === 0) {
    return getCellStatusName(CELL_STATUSES.FAILED);
  }
  if (getAIResultMode(raw, metaValue)) {
    if (isRuntimePendingPlaceholder(value)) return getCellStatusName(CELL_STATUSES.PENDING);
    return getCellStatusName(CELL_STATUSES.RESOLVED);
  }
  if (raw.charAt(0) === '=') {
    if (isRuntimePendingPlaceholder(value)) return getCellStatusName(CELL_STATUSES.PENDING);
    return getCellStatusName(CELL_STATUSES.RESOLVED);
  }
  return getCellStatusName(CELL_STATUSES.RESOLVED);
}

function normalizeComputeError(error) {
  const message =
    error && error.message
      ? String(error.message)
      : String(error || 'Formula error');
  return message || 'Formula error';
}

function classifyComputeFailure(error, rawValue) {
  const message = normalizeComputeError(error);
  const attachment = parseAttachmentSourceValue(rawValue);
  if (
    /^Unknown sheet:/i.test(message) ||
    /^Unknown cell name:/i.test(message)
  ) {
    return {
      value: RUNTIME_VALUE_MARKERS.REF,
      error: message,
      state: getCellStatusName(CELL_STATUSES.FAILED),
    };
  }
  if (
    message === RUNTIME_VALUE_MARKERS.SELECT_FILE ||
    new RegExp(`^${RUNTIME_VALUE_MARKERS.SELECT_FILE}\\b`, 'i').test(message)
  ) {
    if (
      attachment &&
      getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.PENDING
    ) {
      return {
        value: String(rawValue || ''),
        error: '',
        state: getCellStatusName(CELL_STATUSES.PENDING),
      };
    }
    return {
      value: '',
      error: '',
      state: getCellStatusName(CELL_STATUSES.RESOLVED),
    };
  }
  return buildCellRuntimePatch({
    error: message,
  });
}

function buildActionEnsureRequest(input) {
  return ensureActionRequest(input);
}

function inferFormulaRuntimeState(rawValue, computedValue, metaValue, runtimeMeta) {
  if (
    runtimeMeta &&
    isRuntimeInvocationPending(runtimeMeta && runtimeMeta.actionFormulaInvocation)
  ) {
    return getCellStatusName(CELL_STATUSES.PENDING);
  }
  return inferComputedCellState(rawValue, computedValue, metaValue);
}

function buildProcessedChannelEventIds(dependencies, channelPayloads) {
  const result = {};
  const entry =
    dependencies && typeof dependencies === 'object' ? dependencies : {};
  const labels = Array.isArray(entry.channelLabels) ? entry.channelLabels : [];
  const payloads =
    channelPayloads && typeof channelPayloads === 'object'
      ? channelPayloads
      : {};

  labels.forEach((label) => {
    const key = String(label || '').trim();
    const payload = payloads[key];
    const eventId =
      payload && (payload.eventId || payload._id)
        ? String(payload.eventId || payload._id)
        : '';
    if (!key || !eventId) return;
    result[key] = eventId;
  });

  return result;
}

function buildProcessedChannelEventIdsCached(
  dependencies,
  channelPayloads,
  cache,
  payloadSignature,
) {
  const targetCache = cache instanceof Map ? cache : null;
  if (!targetCache) {
    return buildProcessedChannelEventIds(dependencies, channelPayloads);
  }
  const dependencyKey = JSON.stringify(
    dependencies && typeof dependencies === 'object' ? dependencies : {},
  );
  const cacheKey = `${String(payloadSignature || '')}::processed::${dependencyKey}`;
  if (targetCache.has(cacheKey)) {
    return targetCache.get(cacheKey);
  }
  const result = buildProcessedChannelEventIds(dependencies, channelPayloads);
  targetCache.set(cacheKey, result);
  return result;
}

function buildDependencySignature(
  storageService,
  dependencies,
  channelPayloads,
) {
  const entry =
    dependencies && typeof dependencies === 'object' ? dependencies : {};
  const payloads =
    channelPayloads && typeof channelPayloads === 'object'
      ? channelPayloads
      : {};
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

  (Array.isArray(entry.attachments) ? entry.attachments : []).forEach(
    (item) => {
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
    },
  );

  (Array.isArray(entry.namedRefs) ? entry.namedRefs : []).forEach((name) => {
    const normalizedName = String(name || '').trim();
    if (!normalizedName) return;
    const resolved = storageService.resolveNamedCell(normalizedName) || null;
    normalized.namedRefs.push({
      name: normalizedName,
      target: resolved ? JSON.stringify(resolved) : '',
    });
  });

  (Array.isArray(entry.channelLabels) ? entry.channelLabels : []).forEach(
    (label) => {
      const normalizedLabel = String(label || '').trim();
      if (!normalizedLabel) return;
      const payload = payloads[normalizedLabel] || null;
      normalized.channelLabels.push({
        label: normalizedLabel,
        eventId:
          payload && (payload.eventId || payload._id)
            ? String(payload.eventId || payload._id)
            : '',
      });
    },
  );

  return JSON.stringify(normalized);
}

function buildChannelPayloadSignature(channelPayloads) {
  const payloads =
    channelPayloads && typeof channelPayloads === 'object'
      ? channelPayloads
      : {};
  return JSON.stringify(
    Object.keys(payloads)
      .sort()
      .map((label) => {
        const payload = payloads[label] || null;
        return {
          label: String(label || '').trim(),
          eventId:
            payload && (payload.eventId || payload._id)
              ? String(payload.eventId || payload._id)
              : '',
        };
      }),
  );
}

function buildDependencySignatureCached(
  storageService,
  dependencies,
  channelPayloads,
  cache,
  payloadSignature,
) {
  const targetCache = cache instanceof Map ? cache : null;
  if (!targetCache) {
    return buildDependencySignature(storageService, dependencies, channelPayloads);
  }
  const dependencyKey = JSON.stringify(
    dependencies && typeof dependencies === 'object' ? dependencies : {},
  );
  const cacheKey = `${String(payloadSignature || '')}::${dependencyKey}`;
  if (targetCache.has(cacheKey)) {
    return targetCache.get(cacheKey);
  }
  const signature = buildDependencySignature(
    storageService,
    dependencies,
    channelPayloads,
  );
  targetCache.set(cacheKey, signature);
  return signature;
}

function normalizeAIPromptDependenciesForSignature(dependencies) {
  if (Array.isArray(dependencies)) {
    const normalized = {
      cells: [],
      namedRefs: [],
      channelLabels: [],
      attachments: [],
    };
    dependencies.forEach((entry) => {
      const item = entry && typeof entry === 'object' ? entry : null;
      if (!item) return;
      const kind = String(item.kind || '').trim().toLowerCase();
      if (kind === 'cell') {
        normalized.cells.push({
          sheetId: String(item.sheetId || '').trim(),
          cellId: String(item.cellId || '').trim().toUpperCase(),
        });
      } else if (kind === 'named-ref' || kind === 'namedref') {
        normalized.namedRefs.push({
          name: String(item.name || '').trim(),
          target: String(item.target || '').trim(),
        });
      } else if (kind === 'channel-label' || kind === 'channel') {
        normalized.channelLabels.push(String(item.label || item.name || '').trim());
      } else if (kind === 'attachment') {
        normalized.attachments.push({
          id: String(item.id || item.attachmentId || '').trim(),
          version: String(item.version || '').trim(),
        });
      }
    });
    return normalized;
  }
  return dependencies && typeof dependencies === 'object' ? dependencies : {};
}

export function canReuseComputedCell(
  storageService,
  sheetId,
  cellId,
  rawValue,
  dependencySignature,
  forceRefreshAI,
  manualTriggerAI = false,
) {
  const raw = String(rawValue || '');
  const generatedBy = String(
    storageService.getGeneratedCellSource(sheetId, cellId) || '',
  ).toUpperCase();
  if (generatedBy) {
    const generatedState = normalizeCellStatusCode(
      storageService.getCellState(sheetId, cellId),
      CELL_STATUSES.EMPTY,
    );
    if (generatedState !== CELL_STATUSES.RESOLVED) return false;
    const sourceRaw = String(storageService.getCellValue(sheetId, generatedBy) || '');
    const sourceMeta =
      storageService && typeof storageService.getCellMeta === 'function'
        ? storageService.getCellMeta(sheetId, generatedBy)
        : null;
    if (forceRefreshAI || manualTriggerAI) {
      if (isGeneratedAIResultSource(sourceRaw, sourceMeta)) return false;
    }
    const sourceState = normalizeCellStatusCode(
      storageService.getCellState(sheetId, generatedBy),
      CELL_STATUSES.EMPTY,
    );
    if (sourceState !== CELL_STATUSES.RESOLVED) return false;
    const sourceVersionInfo = storageService.getCellVersionInfo(sheetId, generatedBy);
    const sourceStatus = deriveCellComputeRuntimeStatus({
      rawValue: sourceRaw,
      metaValue: sourceMeta,
      persistedState: sourceState,
      error:
        storageService && typeof storageService.getCellError === 'function'
          ? storageService.getCellError(sheetId, generatedBy)
          : '',
      sourceVersion: sourceVersionInfo.sourceVersion,
      computedVersion: sourceVersionInfo.computedVersion,
      dependencyVersion: sourceVersionInfo.dependencyVersion,
      dependencySignature: sourceVersionInfo.dependencySignature,
    });
    return !!(
      sourceStatus &&
      sourceStatus.status === getCellStatusName(CELL_STATUSES.RESOLVED)
    );
  }
  const meta =
    storageService && typeof storageService.getCellMeta === 'function'
      ? storageService.getCellMeta(sheetId, cellId)
      : null;
  if (!raw || !(getAIResultMode(raw, meta) || /^=/.test(raw))) return false;
  if (forceRefreshAI || manualTriggerAI) return false;
  if (raw.charAt(0) === '=') {
    const displayValue = String(
      storageService.getCellDisplayValue(sheetId, cellId) || '',
    );
    if (/^Params:\s+.+\s+are empty$/.test(displayValue)) return false;
  }
  const state = normalizeCellStatusCode(
    storageService.getCellState(sheetId, cellId),
    CELL_STATUSES.EMPTY,
  );
  if (state !== CELL_STATUSES.RESOLVED) return false;
  const value = String(
    storageService.getCellComputedValue(sheetId, cellId) || '',
  );
  if (!value) return false;
  const normalizedValue = String(value || '').trim();
  if (
    normalizedValue === '[object Object]' ||
    normalizedValue === '[object Promise]' ||
    normalizedValue === '[object AsyncFunction]' ||
    normalizedValue === '[object Function]'
  ) {
    return false;
  }
  if (value.indexOf('#AI_ERROR:') === 0) return false;
  const valueAttachment = parseAttachmentSourceValue(value);
  if (
    valueAttachment &&
    getAttachmentLifecycle(valueAttachment) === ARTIFACT_LIFECYCLES.PENDING
  ) {
    return false;
  }
  if (
    raw.charAt(0) === '=' &&
    shouldRecomputeDriveSearchForMissingSpill(
      storageService,
      sheetId,
      cellId,
      raw,
    )
  ) {
    return false;
  }
  const aiResultMode = getAIResultMode(raw, meta);
  if (aiResultMode) {
    const normalizedRaw = String(raw || '').trim();
    const normalizedPrompt = getVisibleAIPromptForReuse(raw, meta);
    const normalizedExpandedPrompt = getExpandedVisibleAIPromptForReuse(
      storageService,
      sheetId,
      raw,
      meta,
    ).trim();
    if (
      !normalizedValue ||
      normalizedValue === normalizedRaw ||
      (normalizedPrompt && normalizedValue === normalizedPrompt) ||
      (normalizedExpandedPrompt && normalizedValue === normalizedExpandedPrompt)
    ) {
      return false;
    }
  }
  const versionInfo = storageService.getCellVersionInfo(sheetId, cellId);
  const derivedStatus = deriveCellComputeRuntimeStatus({
    rawValue: raw,
    metaValue: meta,
    persistedState: state,
    error:
      storageService && typeof storageService.getCellError === 'function'
        ? storageService.getCellError(sheetId, cellId)
        : '',
    sourceVersion: versionInfo.sourceVersion,
    computedVersion: versionInfo.computedVersion,
    dependencyVersion: versionInfo.dependencyVersion,
    dependencySignature: versionInfo.dependencySignature,
    expectedDependencySignature: dependencySignature,
  });
  if (
    !derivedStatus ||
    derivedStatus.status !== getCellStatusName(CELL_STATUSES.RESOLVED)
  ) return false;
  return true;
}

function hasPendingFormulaOrGeneratedCellWork(
  storageService,
  formulaEngine,
  orderedSheetIds,
) {
  if (!storageService || !Array.isArray(orderedSheetIds)) return false;
  for (let sheetIndex = 0; sheetIndex < orderedSheetIds.length; sheetIndex += 1) {
    const sheetId = orderedSheetIds[sheetIndex];
    const evaluationPlan =
      formulaEngine && typeof formulaEngine.buildEvaluationPlan === 'function'
        ? formulaEngine.buildEvaluationPlan(sheetId)
        : formulaEngine && Array.isArray(formulaEngine.cellIds)
          ? formulaEngine.cellIds
          : [];
    for (let cellIndex = 0; cellIndex < evaluationPlan.length; cellIndex += 1) {
      const cellId = evaluationPlan[cellIndex];
      const rawValue = String(storageService.getCellValue(sheetId, cellId) || '');
      const meta =
        storageService && typeof storageService.getCellMeta === 'function'
          ? storageService.getCellMeta(sheetId, cellId)
          : null;
      const generatedBy = String(
        storageService.getGeneratedCellSource(sheetId, cellId) || '',
      ).trim();
      const isFormulaOrGenerated = !!(
        generatedBy ||
        (rawValue && (getAIResultMode(rawValue, meta) || rawValue.charAt(0) === '='))
      );
      if (!isFormulaOrGenerated) continue;
      const state = normalizeCellStatusCode(
        storageService.getCellState(sheetId, cellId),
        CELL_STATUSES.EMPTY,
      );
      if (state !== CELL_STATUSES.EMPTY && state !== CELL_STATUSES.RESOLVED) {
        return true;
      }
      const computedValue = String(
        storageService.getCellComputedValue(sheetId, cellId) || '',
      );
      const displayValue = String(
        storageService.getCellDisplayValue(sheetId, cellId) || '',
      );
      if (
        isRuntimePendingPlaceholder(computedValue) ||
        isRuntimePendingPlaceholder(displayValue)
      ) {
        return true;
      }
    }
  }
  return false;
}

function buildEvaluationCellIds(formulaEngine, sheetId, targetCells = null) {
  const plan =
    formulaEngine && typeof formulaEngine.buildEvaluationPlan === 'function'
      ? formulaEngine.buildEvaluationPlan(sheetId)
      : formulaEngine && Array.isArray(formulaEngine.cellIds)
        ? formulaEngine.cellIds
        : [];
  const result = [];
  const seen = Object.create(null);
  (Array.isArray(plan) ? plan : []).forEach((cellId) => {
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    if (!normalizedCellId || seen[normalizedCellId]) return;
    seen[normalizedCellId] = true;
    result.push(normalizedCellId);
  });
  if (targetCells && typeof targetCells === 'object' && targetCells !== true) {
    Object.keys(targetCells).forEach((cellId) => {
      if (!targetCells[cellId]) return;
      const normalizedCellId = String(cellId || '').trim().toUpperCase();
      if (!normalizedCellId || seen[normalizedCellId]) return;
      seen[normalizedCellId] = true;
      result.push(normalizedCellId);
    });
  }
  return result;
}

function parseExpectedDriveSearchGeneratedCellCount(displayValue) {
  const normalizedDisplayValue = String(displayValue || '').trim();
  if (!normalizedDisplayValue) return null;
  if (normalizedDisplayValue === 'No Google Drive files found') {
    return 4;
  }
  const match = /^Found\s+(\d+)\s+Google Drive file(?:s)?$/u.exec(
    normalizedDisplayValue,
  );
  if (!match) return null;
  const fileCount = Math.max(0, parseInt(match[1], 10) || 0);
  const matrixRows = 1 + fileCount;
  const matrixCols = 4;
  return Math.max(0, matrixRows * matrixCols);
}

function shouldRecomputeDriveSearchForMissingSpill(
  storageService,
  sheetId,
  cellId,
  rawValue,
) {
  if (!/^\s*=\s*(?:GOOGLE_)?DRIVE_SEARCH\s*\(/iu.test(String(rawValue || ''))) {
    return false;
  }
  if (
    !storageService ||
    typeof storageService.listGeneratedCellsBySource !== 'function'
  ) {
    return false;
  }
  const expectedGeneratedCells = parseExpectedDriveSearchGeneratedCellCount(
    storageService.getCellDisplayValue(sheetId, cellId),
  );
  if (expectedGeneratedCells == null) {
    return true;
  }
  const generatedCells = storageService.listGeneratedCellsBySource(sheetId, cellId);
  return generatedCells.length !== expectedGeneratedCells;
}

function shouldPrehydrateDriveSearchSpillSource(
  storageService,
  sheetId,
  cellId,
) {
  if (
    String(storageService.getGeneratedCellSource(sheetId, cellId) || '').trim()
  ) {
    return false;
  }
  const rawValue = storageService.getCellValue(sheetId, cellId);
  if (
    !shouldRecomputeDriveSearchForMissingSpill(
      storageService,
      sheetId,
      cellId,
      rawValue,
    )
  ) {
    return false;
  }
  if (
    normalizeCellStatusCode(
      storageService.getCellState(sheetId, cellId),
      CELL_STATUSES.EMPTY,
    ) !== CELL_STATUSES.RESOLVED
  ) {
    return false;
  }
  return !!String(storageService.getCellComputedValue(sheetId, cellId) || '').trim();
}

function parseExpectedAIListGeneratedCellCount(displayValue) {
  const lines = String(displayValue || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length || null;
}

function shouldPrehydrateAISpillSource(
  storageService,
  sheetId,
  cellId,
) {
  if (
    String(storageService.getGeneratedCellSource(sheetId, cellId) || '').trim()
  ) {
    return false;
  }
  const rawValue = storageService.getCellValue(sheetId, cellId);
  const meta =
    storageService && typeof storageService.getCellMeta === 'function'
      ? storageService.getCellMeta(sheetId, cellId)
      : null;
  const mode = getAIResultMode(rawValue, meta);
  if (mode !== 'list' && mode !== 'table') return false;
  if (
    normalizeCellStatusCode(
      storageService.getCellState(sheetId, cellId),
      CELL_STATUSES.EMPTY,
    ) !== CELL_STATUSES.RESOLVED
  ) {
    return false;
  }
  const computedValue = String(
    storageService.getCellComputedValue(sheetId, cellId) || '',
  ).trim();
  if (!computedValue || isRuntimePendingPlaceholder(computedValue)) {
    return false;
  }
  const generatedCells = storageService.listGeneratedCellsBySource(sheetId, cellId);
  if (mode === 'list') {
    const expectedCount = parseExpectedAIListGeneratedCellCount(computedValue);
    return expectedCount == null || generatedCells.length !== expectedCount;
  }
  return generatedCells.length === 0;
}

export async function computeSheetSnapshot({
  sheetDocumentId,
  workbookData,
  activeSheetId,
  persistWorkbook,
  reloadWorkbookData = null,
  channelPayloads = {},
  forceRefreshAI = false,
  manualTriggerAI = false,
  computeReasonAI = '',
  changedSignals = [],
  explicitTargetCellMap = null,
  waitForPendingAI = true,
  computeMetrics = null,
  computeAuthorityMode = 'workbookGraph',
  computePolicy = null,
  documentRevision = '',
  appliedAIResultsByCell = null,
  flushQueuedAIInvalidationsOnNoWait = true,
}) {
  const appliedAIResults =
    appliedAIResultsByCell && typeof appliedAIResultsByCell === 'object'
      ? appliedAIResultsByCell
      : null;
  const metrics =
    computeMetrics && typeof computeMetrics === 'object'
      ? computeMetrics
      : null;
  const addMetricDuration = (name, durationMs) => {
    if (!metrics || !name) return;
    const normalizedDuration = Math.max(
      0,
      Math.round(Number(durationMs || 0) * 1000) / 1000,
    );
    if (!normalizedDuration) return;
    if (!metrics.durations || typeof metrics.durations !== 'object') {
      metrics.durations = {};
    }
    metrics.durations[name] =
      Number(metrics.durations[name] || 0) + normalizedDuration;
  };
  const incrementMetric = (name, delta = 1) => {
    if (!metrics || !name) return;
    const normalizedDelta = Math.max(0, Number(delta || 0));
    if (!normalizedDelta) return;
    if (!metrics.counts || typeof metrics.counts !== 'object') {
      metrics.counts = {};
    }
    metrics.counts[name] = Number(metrics.counts[name] || 0) + normalizedDelta;
  };
  const appendMetricDetail = (name, value, limit = 25) => {
    if (!metrics || !name || !value || typeof value !== 'object') return;
    if (!metrics.details || typeof metrics.details !== 'object') {
      metrics.details = {};
    }
    if (!Array.isArray(metrics.details[name])) {
      metrics.details[name] = [];
    }
    if (metrics.details[name].length >= limit) return;
    metrics.details[name].push(value);
  };
  const buildRuntimeCalcGraphSnapshot = (workbookForGraph, reason = '') => {
    const workbook =
      workbookForGraph && typeof workbookForGraph === 'object'
        ? workbookForGraph
        : {};
    const existingGraph = readCalcGraphRuntimeSnapshot(workbook, {
      documentId: sheetDocumentId,
      documentRevision,
    });
    const previousRevision = Number(existingGraph && existingGraph.graphRevision);
    const graph = buildCalcGraphRuntimeSnapshot(workbook, {
      documentId: sheetDocumentId,
      documentRevision,
      graphRevision:
        Number.isFinite(previousRevision) && previousRevision > 0
          ? String(previousRevision + 1)
          : '1',
      authoritative: false,
    });
    appendMetricDetail('calcGraphRuntimeSnapshots', {
      reason: String(reason || ''),
      graphRevision: graph ? graph.graphRevision : '',
      nodeCount:
        graph && graph.nodes && typeof graph.nodes === 'object'
          ? Object.keys(graph.nodes).length
          : 0,
      edgeCount: graph && Array.isArray(graph.edges) ? graph.edges.length : 0,
      rebuiltFromWorkbookGraph: !existingGraph,
    });
    return graph;
  };
  const attachRuntimeCalcGraphSnapshot = (workbookForGraph, reason = '') =>
    attachCalcGraphRuntimeSnapshot(
      workbookForGraph,
      buildRuntimeCalcGraphSnapshot(workbookForGraph, reason),
    );
  const recordCalcGraphIndexResolution = (phase, resolution) => {
    const source =
      resolution && typeof resolution === 'object' ? resolution : {};
    appendMetricDetail('calcGraphIndexResolutions', {
      phase: String(phase || ''),
      source: String(source.source || ''),
      fallbackReason: String(source.fallbackReason || ''),
      graphRevision: String(source.graph && source.graph.graphRevision || ''),
      documentRevision: String(source.graph && source.graph.documentRevision || ''),
      nodeCount:
        source.graph && source.graph.nodes && typeof source.graph.nodes === 'object'
          ? Object.keys(source.graph.nodes).length
          : 0,
      edgeCount:
        source.graph && Array.isArray(source.graph.edges)
          ? source.graph.edges.length
          : 0,
    });
    if (source.source === 'runtimeSnapshot') return;
    incrementMetric('calcGraphRuntimeSnapshotFallbackCount');
    debugLog('computeAuthority', '[compute-authority][server]', {
      traceId: settleTraceId,
      phase: 'calc-graph-index-fallback',
      comparePhase: String(phase || ''),
      fallbackReason: String(source.fallbackReason || ''),
      graphRevision: String(source.graph && source.graph.graphRevision || ''),
      documentRevision: String(source.graph && source.graph.documentRevision || ''),
    });
  };
  const recordChannelFormulaInvocationMetric = (sheetId, cellId, invocation) => {
    const source = String(storageService.getCellValue(sheetId, cellId) || '');
    const payload =
      invocation && typeof invocation === 'object' ? invocation : {};
    appendMetricDetail('channelFormulaInvocations', {
      sheetId: String(sheetId || ''),
      cellId: String(cellId || '').toUpperCase(),
      source: source.length > 240 ? `${source.slice(0, 237)}...` : source,
      connectorId: String(payload.connectorId || ''),
      kind: String(payload.kind || ''),
      channelLabel: String(payload.channelLabel || ''),
    });
  };
  const recordDerivedStatusShadow = (
    sheetId,
    cellId,
    rawValue,
    expectedDependencySignature,
  ) => {
    const persistedState = String(storageService.getCellState(sheetId, cellId) || '');
    const versionInfo = storageService.getCellVersionInfo(sheetId, cellId) || {};
    const derived = deriveCellComputeRuntimeStatus({
      rawValue,
      metaValue:
        typeof storageService.getCellMeta === 'function'
          ? storageService.getCellMeta(sheetId, cellId)
          : null,
      persistedState,
      error: storageService.getCellError(sheetId, cellId),
      sourceVersion: versionInfo.sourceVersion,
      computedVersion: versionInfo.computedVersion,
      dependencyVersion: versionInfo.dependencyVersion,
      dependencySignature: versionInfo.dependencySignature,
      expectedDependencySignature,
    });
    if (!derived || !derived.status || derived.status === persistedState) return;
    incrementMetric('derivedStatusMismatchCount');
    appendMetricDetail('derivedStatusMismatches', {
      sheetId: String(sheetId || ''),
      cellId: String(cellId || '').toUpperCase(),
      persistedState,
      derivedStatus: derived.status,
      reason: String(derived.reason || ''),
    });
    debugLog('computeAuthority', '[compute-authority][server]', {
      traceId: settleTraceId,
      phase: 'derived-status-shadow',
      sheetId: String(sheetId || ''),
      cellId: String(cellId || '').toUpperCase(),
      persistedState,
      derivedStatus: derived.status,
      reason: String(derived.reason || ''),
    });
  };
  const recordCalcGraphShadow = (
    phase,
    workbookForGraph,
    signalsForClosure,
    authoritativeTargetCellMap,
  ) => {
    const signals = Array.isArray(signalsForClosure) ? signalsForClosure : [];
    if (!signals.length || !authoritativeTargetCellMap) return;
    const shadowTargetCellMap = buildCalcGraphShadowTargetCellMap(
      workbookForGraph,
      signals,
      {
        documentId: sheetDocumentId,
        documentRevision,
        onResolution: (resolution) =>
          recordCalcGraphIndexResolution(`${phase}:shadow`, resolution),
      },
    );
    if (!shadowTargetCellMap) return;
    const diff = diffTargetCellMaps(authoritativeTargetCellMap, shadowTargetCellMap);
    appendMetricDetail('calcGraphShadowClosures', {
      phase: String(phase || ''),
      changedSignalCount: signals.length,
      authoritativeCount: countTargetCellMapCells(authoritativeTargetCellMap),
      shadowCount: countTargetCellMapCells(shadowTargetCellMap),
      mismatch: !diff.equal,
    });
    if (diff.equal) return;
    incrementMetric('calcGraphShadowMismatchCount');
    appendMetricDetail('calcGraphShadowMismatches', {
      phase: String(phase || ''),
      changedSignalCount: signals.length,
      onlyAuthoritative: diff.onlyLeft.slice(0, 25),
      onlyShadow: diff.onlyRight.slice(0, 25),
    });
    debugLog('computeAuthority', '[compute-authority][server]', {
      traceId: settleTraceId,
      phase: 'calc-graph-shadow-mismatch',
      comparePhase: String(phase || ''),
      changedSignalCount: signals.length,
      authoritativeCount: countTargetCellMapCells(authoritativeTargetCellMap),
      shadowCount: countTargetCellMapCells(shadowTargetCellMap),
      onlyAuthoritative: diff.onlyLeft.slice(0, 25),
      onlyShadow: diff.onlyRight.slice(0, 25),
    });
  };
  const recordIncrementalCalcGraphShadow = (
    phase,
    workbookForGraph,
    signalsForClosure,
    authoritativeTargetCellMap,
  ) => {
    const signals = Array.isArray(signalsForClosure) ? signalsForClosure : [];
    if (!signals.length || !authoritativeTargetCellMap) return;
    const incrementalTargetCellMap = buildIncrementalCalcGraphShadowTargetCellMap({
      workbookData: workbookForGraph,
      changedSignals: signals,
      formulaEngine,
      storageService,
      channelPayloads,
      documentId: sheetDocumentId,
      documentRevision,
      onResolution: (resolution) =>
        recordCalcGraphIndexResolution(`${phase}:incremental`, resolution),
    });
    if (!incrementalTargetCellMap) return;
    const diff = diffTargetCellMaps(
      authoritativeTargetCellMap,
      incrementalTargetCellMap,
    );
    appendMetricDetail('calcGraphIncrementalShadowClosures', {
      phase: String(phase || ''),
      changedSignalCount: signals.length,
      authoritativeCount: countTargetCellMapCells(authoritativeTargetCellMap),
      shadowCount: countTargetCellMapCells(incrementalTargetCellMap),
      mismatch: !diff.equal,
    });
    if (diff.equal) return;
    incrementMetric('calcGraphIncrementalShadowMismatchCount');
    appendMetricDetail('calcGraphIncrementalShadowMismatches', {
      phase: String(phase || ''),
      changedSignalCount: signals.length,
      onlyAuthoritative: diff.onlyLeft.slice(0, 25),
      onlyShadow: diff.onlyRight.slice(0, 25),
    });
    debugLog('computeAuthority', '[compute-authority][server]', {
      traceId: settleTraceId,
      phase: 'calc-graph-incremental-shadow-mismatch',
      comparePhase: String(phase || ''),
      changedSignalCount: signals.length,
      authoritativeCount: countTargetCellMapCells(authoritativeTargetCellMap),
      shadowCount: countTargetCellMapCells(incrementalTargetCellMap),
      onlyAuthoritative: diff.onlyLeft.slice(0, 25),
      onlyShadow: diff.onlyRight.slice(0, 25),
    });
  };
  const measureAsync = async (name, callback) => {
    const startedAt = Date.now();
    try {
      return await callback();
    } finally {
      addMetricDuration(name, Date.now() - startedAt);
    }
  };
  const dependencySignatureCache = new Map();
  const settleTraceId = [
    'compute',
    String(sheetDocumentId || '').trim(),
    String(activeSheetId || '').trim(),
  ]
    .filter(Boolean)
    .join(':');
  const channelPayloadSignature = buildChannelPayloadSignature(channelPayloads);
  const rebuiltWorkbookCache = new WeakMap();
  const actionFormulaInvocationCache = new Map();
  const getRebuiltWorkbook = (sourceWorkbook) => {
    const normalizedSource =
      sourceWorkbook && typeof sourceWorkbook === 'object' ? sourceWorkbook : {};
    if (rebuiltWorkbookCache.has(normalizedSource)) {
      return rebuiltWorkbookCache.get(normalizedSource);
    }
    const rebuilt = rebuildWorkbookDependencyGraph(
      normalizedSource,
      channelPayloads,
    );
    rebuiltWorkbookCache.set(normalizedSource, rebuilt);
    return rebuilt;
  };
  const resolveActionFormulaInvocationCached = async ({
    invocation,
    sheetId,
    cellId,
  }) => {
    const cacheKey = buildActionFormulaInvocationCacheKey({
      sheetDocumentId,
      sheetId,
      cellId,
      invocation,
    });
    incrementMetric('actionFormulaCount');
    if (actionFormulaInvocationCache.has(cacheKey)) {
      incrementMetric('actionFormulaCacheHitCount');
      return actionFormulaInvocationCache.get(cacheKey);
    }
    const promise = measureAsync('actionFormulaMs', async () =>
      resolveActionFormulaInvocation({
        ...(invocation && typeof invocation === 'object' ? invocation : {}),
        sheetDocumentId,
        sheetId,
        cellId,
        ensureRequest: buildActionEnsureRequest,
      }),
    );
    actionFormulaInvocationCache.set(cacheKey, promise);
    try {
      return await promise;
    } catch (error) {
      actionFormulaInvocationCache.delete(cacheKey);
      throw error;
    }
  };
  const normalizedComputeReasonAI = String(computeReasonAI || '')
    .trim()
    .toLowerCase();
  const isApplyingAsyncResult =
    normalizedComputeReasonAI === 'ai-result-apply' ||
    normalizedComputeReasonAI === 'attachment-result-apply';
  const invalidatedWorkbook = invalidateWorkbookDependencies(
    workbookData,
    changedSignals,
    {
      preserveChangedExplicitAsyncCells:
        String(computeReasonAI || '').trim() === 'ai-result-apply' ||
        String(computeReasonAI || '').trim() === 'attachment-result-apply',
    },
  );
  const rawStorage = new MemoryWorkbookStorage(invalidatedWorkbook);
  const storageService = new StorageService(rawStorage);
  const tabs = storageService.readTabs();
  const sheetTabIds = tabs
    .filter((tab) => tab && tab.type === 'sheet')
    .map((tab) => String(tab.id || ''))
    .filter(Boolean);
  const orderedSheetIds = [];

  if (activeSheetId && sheetTabIds.indexOf(activeSheetId) !== -1) {
    orderedSheetIds.push(activeSheetId);
  }
  for (let i = 0; i < sheetTabIds.length; i += 1) {
    if (orderedSheetIds.indexOf(sheetTabIds[i]) === -1) {
      orderedSheetIds.push(sheetTabIds[i]);
    }
  }

  const saveSnapshot = async (
    computedValues,
    computedErrors,
    computedProcessedEventIds,
    persistOptions,
  ) => {
    if (typeof persistWorkbook !== 'function') return;
    void computedValues;
    void computedErrors;
    void computedProcessedEventIds;
    try {
      incrementMetric('persistSnapshotCount');
      await measureAsync('persistSnapshotMs', async () =>
        persistWorkbook(
          attachRuntimeCalcGraphSnapshot(rawStorage.snapshot(), 'persist-snapshot'),
          persistOptions,
        ),
      );
    } catch (error) {
      if (isConflictError(error)) {
        return;
      }
      throw error;
    }
  };

  const queuedAIInvalidationSignals = new Map();
  let queuedAIInvalidationPromise = null;
  let isFlushingQueuedAIInvalidations = false;
  const shouldFlushQueuedAIInvalidations =
    !(waitForPendingAI === false && flushQueuedAIInvalidationsOnNoWait === false);
  let lastAsyncCompletionTargetCellMap = null;

  const enqueueAIInvalidationSignal = (queueMeta) => {
    const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
    const sheetId = meta ? String(meta.activeSheetId || activeSheetId || '') : '';
    const cellId = meta ? String(meta.sourceCellId || '').toUpperCase() : '';
    if (!sheetId || !cellId) return;
    queuedAIInvalidationSignals.set(`${sheetId}:${cellId}`, {
      sheetId,
      cellId,
    });
  };

  const flushQueuedAIInvalidations = async () => {
    if (isFlushingQueuedAIInvalidations) return;
    isFlushingQueuedAIInvalidations = true;
    try {
      while (queuedAIInvalidationSignals.size) {
      const sourceEntries = Array.from(queuedAIInvalidationSignals.values());
      queuedAIInvalidationSignals.clear();
      const asyncChangedSignals = sourceEntries.map(({ sheetId, cellId }) => ({
        kind: 'cell',
        sheetId,
        cellId,
      }));

      const asyncComputedValues = {};
      const asyncComputedErrors = {};
      const asyncProcessedEventIds = {};
      const asyncDependenciesBySheet = {};
      const sourceCellKeySet = new Set(
        sourceEntries.map(({ sheetId, cellId }) => `${sheetId}:${cellId}`),
      );

      for (let sourceIndex = 0; sourceIndex < sourceEntries.length; sourceIndex += 1) {
        const sourceEntry = sourceEntries[sourceIndex];
        const sourceSheetId = sourceEntry.sheetId;
        const sourceCellId = sourceEntry.cellId;
        asyncComputedValues[sourceSheetId] = asyncComputedValues[sourceSheetId] || {};
        asyncComputedErrors[sourceSheetId] = asyncComputedErrors[sourceSheetId] || {};
        asyncProcessedEventIds[sourceSheetId] =
          asyncProcessedEventIds[sourceSheetId] || {};
        asyncDependenciesBySheet[sourceSheetId] =
          asyncDependenciesBySheet[sourceSheetId] || {};
        const sourceDependencyCollector = createDependencyCollector();
        const sourceRuntimeMeta = {};
        let sourceCardsResult = null;
        let sourceShortlinkResult = null;
        try {
          const sourceRawValue = storageService.getCellValue(
            sourceSheetId,
            sourceCellId,
          );
          if (
            applyPendingDependencyResult({
              storageService,
              formulaEngine,
              sheetId: sourceSheetId,
              cellId: sourceCellId,
              rawValue: sourceRawValue,
              appliedAIResultsByCell: appliedAIResults,
              valuesBySheet: asyncComputedValues,
              errorsBySheet: asyncComputedErrors,
              dependenciesBySheet: asyncDependenciesBySheet,
              processedEventIdsBySheet: asyncProcessedEventIds,
              channelPayloads,
              dependencySignatureCache,
              channelPayloadSignature,
            })
          ) {
            continue;
          }
          let computedValue = await evaluateCellWithSearchEmbeddings(
            formulaEngine,
            storageService,
            sourceSheetId,
            sourceCellId,
            {},
            {
              forceRefreshAI: false,
              computeReasonAI: 'ai-invalidate',
              channelPayloads,
              dependencyCollector: sourceDependencyCollector,
              runtimeMeta: sourceRuntimeMeta,
              appliedAIResultsByCell: appliedAIResults,
            },
          );
          if (
            isRuntimeInvocationPending(sourceRuntimeMeta.virtualFormulaInvocation)
          ) {
            const run = await ensureRuntimeVirtualFormulaRun({
              ...sourceRuntimeMeta.virtualFormulaInvocation,
              sheetDocumentId,
              activeSheetId: sourceSheetId,
              rootCellId: sourceCellId,
              triggerKind: 'runtime-formula',
              dependencySnapshot: sourceDependencyCollector.snapshot(),
            });
            const resolvedRun = await applyVirtualFormulaRunRuntimeMeta(
              run,
              sourceSheetId,
              sourceCellId,
              sourceRuntimeMeta,
            );
            if (resolvedRun.hasComputedValue) {
              computedValue = resolvedRun.computedValue;
            }
          }
          let sourceActionResult = null;
          if (
            !(
              isRuntimeInvocationPending(sourceRuntimeMeta.virtualFormulaInvocation)
            ) &&
            isRuntimeInvocationPending(sourceRuntimeMeta.actionFormulaInvocation)
          ) {
            sourceActionResult = await resolveActionFormulaInvocationCached({
              invocation: sourceRuntimeMeta.actionFormulaInvocation,
              sheetId: sourceSheetId,
              cellId: sourceCellId,
            });
            applyActionFormulaRuntimeMeta(sourceActionResult, sourceRuntimeMeta);
            if (Object.prototype.hasOwnProperty.call(sourceActionResult, 'computedValue')) {
              computedValue = sourceActionResult.computedValue;
            }
          }
          if (
            isRuntimeInvocationPending(sourceRuntimeMeta.channelFormulaInvocation)
          ) {
            sourceCardsResult = resolvePendingChannelFormulaResult(
              await resolveChannelFormulaInvocation({
                ...sourceRuntimeMeta.channelFormulaInvocation,
                sheetDocumentId,
                activeSheetId: sourceSheetId,
                rootCellId: sourceCellId,
              }),
              sourceRuntimeMeta,
              sourceRuntimeMeta.channelFormulaInvocation.connectorId,
            );
            if (sourceCardsResult.hasComputedValue) {
              computedValue = sourceCardsResult.computedValue;
            }
          }
          if (
            isRuntimeInvocationPending(sourceRuntimeMeta.shortlinkFormulaInvocation)
          ) {
            sourceShortlinkResult = resolvePendingShortlinkFormulaResult(
              await resolveShortlinkFormulaInvocation({
                ...sourceRuntimeMeta.shortlinkFormulaInvocation,
                sheetDocumentId,
                activeSheetId: sourceSheetId,
                rootCellId: sourceCellId,
              }),
              sourceRuntimeMeta,
            );
            if (sourceShortlinkResult.hasComputedValue) {
              computedValue = sourceShortlinkResult.computedValue;
            }
          }
          const sourceDependencies = sourceDependencyCollector.snapshot();
          const dependencySignature = buildDependencySignatureCached(
            storageService,
            sourceDependencies,
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          applyFormulaSpillRuntimeMeta(
            formulaEngine,
            storageService,
            sourceSheetId,
            sourceCellId,
            sourceRuntimeMeta,
          );
          asyncComputedValues[sourceSheetId][sourceCellId] = computedValue;
          asyncDependenciesBySheet[sourceSheetId][sourceCellId] =
            sourceDependencies;
          const sourceComputedState =
            (sourceShortlinkResult && sourceShortlinkResult.state) ||
            (sourceCardsResult && sourceCardsResult.state) ||
            inferFormulaRuntimeState(
              storageService.getCellValue(sourceSheetId, sourceCellId),
              computedValue,
              storageService.getCellMeta(sourceSheetId, sourceCellId),
              sourceRuntimeMeta,
            );
          if (
            normalizeCellStatusCode(sourceComputedState, CELL_STATUSES.EMPTY) ===
            CELL_STATUSES.PENDING
          ) {
            clearGeneratedCellsForPendingAISpillSource(
              storageService,
              sourceSheetId,
              sourceCellId,
              storageService.getCellValue(sourceSheetId, sourceCellId),
            );
          }
          storageService.setComputedCellValue(
            sourceSheetId,
            sourceCellId,
            computedValue,
            sourceComputedState,
            (sourceShortlinkResult && String(sourceShortlinkResult.error || '')) ||
              (sourceCardsResult ? String(sourceCardsResult.error || '') : ''),
            buildComputedCellRuntimeMeta(dependencySignature, sourceRuntimeMeta),
          );
          await projectWorkbookCellEffectfulOperations({
            sheetDocumentId,
            sheetId: sourceSheetId,
            cellId: sourceCellId,
            runtimeMeta: sourceRuntimeMeta,
          });
          asyncProcessedEventIds[sourceSheetId][sourceCellId] =
            buildProcessedChannelEventIdsCached(
              sourceDependencies,
              channelPayloads,
              dependencySignatureCache,
              channelPayloadSignature,
            );
          storageService.setCellRuntimeState(sourceSheetId, sourceCellId, {
            lastProcessedChannelEventIds:
              asyncProcessedEventIds[sourceSheetId][sourceCellId],
          });
        } catch (error) {
          const failure = classifyComputeFailure(
            error,
            storageService.getCellValue(sourceSheetId, sourceCellId),
          );
          const sourceDependencies = sourceDependencyCollector.snapshot();
          const dependencySignature = buildDependencySignatureCached(
            storageService,
            sourceDependencies,
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          asyncComputedValues[sourceSheetId][sourceCellId] = failure.value;
          asyncComputedErrors[sourceSheetId][sourceCellId] = failure.error;
          asyncDependenciesBySheet[sourceSheetId][sourceCellId] =
            sourceDependencies;
          storageService.setComputedCellValue(
            sourceSheetId,
            sourceCellId,
            failure.value,
            failure.state || getCellStatusName(CELL_STATUSES.FAILED),
            failure.error,
            buildComputedCellRuntimeMeta(dependencySignature, sourceRuntimeMeta),
          );
          await projectWorkbookCellEffectfulOperations({
            sheetDocumentId,
            sheetId: sourceSheetId,
            cellId: sourceCellId,
            runtimeMeta: sourceRuntimeMeta,
          });
          asyncProcessedEventIds[sourceSheetId][sourceCellId] =
            buildProcessedChannelEventIdsCached(
              sourceDependencies,
              channelPayloads,
              dependencySignatureCache,
              channelPayloadSignature,
            );
          storageService.setCellRuntimeState(sourceSheetId, sourceCellId, {
            lastProcessedChannelEventIds:
              asyncProcessedEventIds[sourceSheetId][sourceCellId],
          });
        }
      }

      const asyncTargetWorkbook =
        !explicitTargetCellMap &&
        !isDependencyGraphAuthoritative(rawStorage.snapshot())
          ? getRebuiltWorkbook(rawStorage.snapshot())
          : rawStorage.snapshot();
      const asyncGraphAuthoritative =
        isDependencyGraphAuthoritative(asyncTargetWorkbook);
      const asyncCalcGraphTargetCellMap =
        activeComputeAuthorityMode === 'calcGraphAuthoritative' &&
        activeComputePolicy.targetPolicy !== 'full'
          ? buildIncrementalCalcGraphShadowTargetCellMap({
              workbookData: asyncTargetWorkbook,
              changedSignals: asyncChangedSignals,
              formulaEngine,
              storageService,
              channelPayloads,
              documentId: sheetDocumentId,
              documentRevision,
              onResolution: (resolution) =>
                recordCalcGraphIndexResolution(
                  'async-completion:authoritative',
                  resolution,
                ),
            }) ||
            buildCalcGraphShadowTargetCellMap(
              asyncTargetWorkbook,
              asyncChangedSignals,
              {
                documentId: sheetDocumentId,
                documentRevision,
                onResolution: (resolution) =>
                  recordCalcGraphIndexResolution(
                    'async-completion:authoritative',
                    resolution,
                  ),
              },
            )
          : null;
      const asyncBaseTargetCellMap =
        activeComputePolicy.targetPolicy === 'full'
          ? null
          : asyncCalcGraphTargetCellMap ||
            buildTargetCellMap(
              asyncTargetWorkbook,
              asyncChangedSignals,
            );
      const asyncTargetCellMap =
        asyncBaseTargetCellMap
          ? expandTargetCellMapWithPendingDependencies(
              asyncTargetWorkbook,
              asyncBaseTargetCellMap,
              storageService,
            )
          : asyncBaseTargetCellMap;
      lastAsyncCompletionTargetCellMap = asyncTargetCellMap;
      appendMetricDetail('computeAuthorityDecisions', {
        phase: 'async-completion',
        mode: activeComputePolicy.targetPolicy === 'full'
          ? 'fullPolicy'
          : asyncCalcGraphTargetCellMap
          ? 'calcGraphAuthoritative'
          : asyncGraphAuthoritative
            ? 'workbookGraph'
            : 'signatureScanFallback',
        authorityMode: activeComputeAuthorityMode,
        targetPolicy: activeComputePolicy.targetPolicy,
        changedSignalCount: asyncChangedSignals.length,
        closureSize: countTargetCellMapCells(asyncTargetCellMap),
        explicitTargetCount: countTargetCellMapCells(explicitTargetCellMap),
        fullWorkbookFallback: !asyncTargetCellMap,
      });
      debugLog('computeAuthority', '[compute-authority][server]', {
        traceId: settleTraceId,
        phase: 'async-completion',
        mode: activeComputePolicy.targetPolicy === 'full'
          ? 'fullPolicy'
          : asyncCalcGraphTargetCellMap
          ? 'calcGraphAuthoritative'
          : asyncGraphAuthoritative
            ? 'workbookGraph'
            : 'signatureScanFallback',
        authorityMode: activeComputeAuthorityMode,
        targetPolicy: activeComputePolicy.targetPolicy,
        changedSignalCount: asyncChangedSignals.length,
        closureSize: countTargetCellMapCells(asyncTargetCellMap),
        explicitTargetCount: countTargetCellMapCells(explicitTargetCellMap),
        fullWorkbookFallback: !asyncTargetCellMap,
      });
      recordCalcGraphShadow(
        'async-completion',
        asyncTargetWorkbook,
        asyncChangedSignals,
        asyncTargetCellMap,
      );
      recordIncrementalCalcGraphShadow(
        'async-completion',
        asyncTargetWorkbook,
        asyncChangedSignals,
        asyncTargetCellMap,
      );
      for (let i = 0; i < orderedSheetIds.length; i += 1) {
        const sheetId = orderedSheetIds[i];
        const targetCells =
          asyncTargetCellMap && asyncTargetCellMap[sheetId]
            ? asyncTargetCellMap[sheetId]
            : null;
        const evaluationPlan = buildEvaluationCellIds(
          formulaEngine,
          sheetId,
          targetCells,
        );
        asyncComputedValues[sheetId] = asyncComputedValues[sheetId] || {};
        asyncComputedErrors[sheetId] = asyncComputedErrors[sheetId] || {};
        asyncProcessedEventIds[sheetId] = asyncProcessedEventIds[sheetId] || {};
        asyncDependenciesBySheet[sheetId] =
          asyncDependenciesBySheet[sheetId] || {};
        for (let cellIndex = 0; cellIndex < evaluationPlan.length; cellIndex += 1) {
          const cellId = evaluationPlan[cellIndex];
          if (asyncTargetCellMap && !targetCells?.[cellId]) {
            continue;
          }
          if (sourceCellKeySet.has(`${sheetId}:${cellId}`)) {
            continue;
          }
          const storedDependencies = storageService.getCellDependencies(
            sheetId,
            cellId,
          );
          const storedDependencySignature = buildDependencySignatureCached(
            storageService,
            storedDependencies,
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          const mustReevaluateAsyncTarget = !!(
            asyncTargetCellMap && targetCells?.[cellId]
          );
          if (
            !mustReevaluateAsyncTarget &&
            canReuseComputedCell(
              storageService,
              sheetId,
              cellId,
              storageService.getCellValue(sheetId, cellId),
              storedDependencySignature,
              false,
            )
          ) {
            asyncComputedValues[sheetId][cellId] =
              storageService.getCellComputedValue(sheetId, cellId);
            asyncDependenciesBySheet[sheetId][cellId] = storedDependencies;
            asyncProcessedEventIds[sheetId][cellId] =
              buildProcessedChannelEventIdsCached(
                storedDependencies,
                channelPayloads,
                dependencySignatureCache,
                channelPayloadSignature,
              );
            continue;
          }
          const dependencyCollector = createDependencyCollector();
          const runtimeMeta = {};
          let cardsResult = null;
          let shortlinkResult = null;
          try {
            const rawValue = storageService.getCellValue(sheetId, cellId);
            if (
              applyPendingDependencyResult({
                storageService,
                formulaEngine,
                sheetId,
                cellId,
                rawValue,
                appliedAIResultsByCell: appliedAIResults,
                valuesBySheet: asyncComputedValues,
                errorsBySheet: asyncComputedErrors,
                dependenciesBySheet: asyncDependenciesBySheet,
                processedEventIdsBySheet: asyncProcessedEventIds,
                channelPayloads,
                dependencySignatureCache,
                channelPayloadSignature,
              })
            ) {
              continue;
            }
            let computedValue = await evaluateCellWithSearchEmbeddings(
              formulaEngine,
              storageService,
              sheetId,
              cellId,
              {},
              {
                forceRefreshAI: false,
                computeReasonAI: 'ai-invalidate',
                channelPayloads,
                dependencyCollector,
                runtimeMeta,
                appliedAIResultsByCell: appliedAIResults,
              },
            );
            if (
              isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)
            ) {
              const run = await ensureRuntimeVirtualFormulaRun({
                ...runtimeMeta.virtualFormulaInvocation,
                sheetDocumentId,
                activeSheetId: sheetId,
                rootCellId: cellId,
                triggerKind: 'runtime-formula',
                dependencySnapshot: dependencyCollector.snapshot(),
              });
              const resolvedRun = await applyVirtualFormulaRunRuntimeMeta(
                run,
                sheetId,
                cellId,
                runtimeMeta,
              );
              if (resolvedRun.hasComputedValue) {
                computedValue = resolvedRun.computedValue;
              }
            }
            let actionResult = null;
            if (
              !(
                isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)
              ) &&
              isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation)
            ) {
              actionResult = await resolveActionFormulaInvocationCached({
                invocation: runtimeMeta.actionFormulaInvocation,
                sheetId,
                cellId,
              });
              applyActionFormulaRuntimeMeta(actionResult, runtimeMeta);
              if (Object.prototype.hasOwnProperty.call(actionResult, 'computedValue')) {
                computedValue = actionResult.computedValue;
              }
            }
            if (
              isRuntimeInvocationPending(runtimeMeta.channelFormulaInvocation)
            ) {
              cardsResult = resolvePendingChannelFormulaResult(
                await resolveChannelFormulaInvocation({
                  ...runtimeMeta.channelFormulaInvocation,
                  sheetDocumentId,
                  activeSheetId: sheetId,
                  rootCellId: cellId,
                }),
                runtimeMeta,
                runtimeMeta.channelFormulaInvocation.connectorId,
              );
              if (cardsResult.hasComputedValue) {
                computedValue = cardsResult.computedValue;
              }
            }
            if (
              isRuntimeInvocationPending(runtimeMeta.shortlinkFormulaInvocation)
            ) {
              shortlinkResult = resolvePendingShortlinkFormulaResult(
                await resolveShortlinkFormulaInvocation({
                  ...runtimeMeta.shortlinkFormulaInvocation,
                  sheetDocumentId,
                  activeSheetId: sheetId,
                  rootCellId: cellId,
                }),
                runtimeMeta,
              );
              if (shortlinkResult.hasComputedValue) {
                computedValue = shortlinkResult.computedValue;
              }
            }
            asyncDependenciesBySheet[sheetId][cellId] =
              dependencyCollector.snapshot();
            asyncComputedValues[sheetId][cellId] = computedValue;
            const dependencySignature = buildDependencySignatureCached(
              storageService,
              asyncDependenciesBySheet[sheetId][cellId],
              channelPayloads,
              dependencySignatureCache,
              channelPayloadSignature,
            );
            applyFormulaSpillRuntimeMeta(
              formulaEngine,
              storageService,
              sheetId,
              cellId,
              runtimeMeta,
            );
            const computedState =
              (shortlinkResult && shortlinkResult.state) ||
              (cardsResult && cardsResult.state) ||
              inferFormulaRuntimeState(
                storageService.getCellValue(sheetId, cellId),
                computedValue,
                storageService.getCellMeta(sheetId, cellId),
                runtimeMeta,
              );
            if (
              normalizeCellStatusCode(computedState, CELL_STATUSES.EMPTY) ===
              CELL_STATUSES.PENDING
            ) {
              clearGeneratedCellsForPendingAISpillSource(
                storageService,
                sheetId,
                cellId,
                storageService.getCellValue(sheetId, cellId),
              );
            }
            storageService.setComputedCellValue(
              sheetId,
              cellId,
              computedValue,
              computedState,
              (shortlinkResult && String(shortlinkResult.error || '')) ||
                (cardsResult ? String(cardsResult.error || '') : ''),
              buildComputedCellRuntimeMeta(dependencySignature, runtimeMeta),
            );
            await projectWorkbookCellEffectfulOperations({
              sheetDocumentId,
              sheetId,
              cellId,
              runtimeMeta,
            });
            asyncProcessedEventIds[sheetId][cellId] =
              buildProcessedChannelEventIdsCached(
                asyncDependenciesBySheet[sheetId][cellId],
                channelPayloads,
                dependencySignatureCache,
                channelPayloadSignature,
              );
            storageService.setCellRuntimeState(sheetId, cellId, {
              lastProcessedChannelEventIds:
                asyncProcessedEventIds[sheetId][cellId],
            });
          } catch (error) {
            const failure = classifyComputeFailure(
              error,
              storageService.getCellValue(sheetId, cellId),
            );
            asyncComputedValues[sheetId][cellId] = failure.value;
            asyncComputedErrors[sheetId][cellId] = failure.error;
            asyncDependenciesBySheet[sheetId][cellId] =
              dependencyCollector.snapshot();
            const dependencySignature = buildDependencySignatureCached(
              storageService,
              asyncDependenciesBySheet[sheetId][cellId],
              channelPayloads,
              dependencySignatureCache,
              channelPayloadSignature,
            );
            storageService.setComputedCellValue(
              sheetId,
              cellId,
              failure.value,
              failure.state || getCellStatusName(CELL_STATUSES.FAILED),
              failure.error,
              buildComputedCellRuntimeMeta(dependencySignature, runtimeMeta),
            );
            await projectWorkbookCellEffectfulOperations({
              sheetDocumentId,
              sheetId,
              cellId,
              runtimeMeta,
            });
            asyncProcessedEventIds[sheetId][cellId] =
              buildProcessedChannelEventIdsCached(
                asyncDependenciesBySheet[sheetId][cellId],
                channelPayloads,
                dependencySignatureCache,
                channelPayloadSignature,
              );
            storageService.setCellRuntimeState(sheetId, cellId, {
              lastProcessedChannelEventIds:
                asyncProcessedEventIds[sheetId][cellId],
            });
          }
        }
      }
      Object.keys(asyncDependenciesBySheet).forEach((sheetId) => {
        const sheetDeps = asyncDependenciesBySheet[sheetId] || {};
        Object.keys(sheetDeps).forEach((cellId) => {
          storageService.setCellDependencies(
            sheetId,
            cellId,
            sheetDeps[cellId],
          );
        });
      });
      rawStorage.markDependencyGraphAuthoritative(true, 'async-compute');
      await saveSnapshot(
        asyncComputedValues,
        asyncComputedErrors,
        asyncProcessedEventIds,
      );
      // The completing request awaits this callback. Waiting for all requests
      // here would await that same request; the outer settle loop owns the wait.
      }
    } finally {
      isFlushingQueuedAIInvalidations = false;
    }
  };

  const aiService = new AIService(
    storageService,
    async (queueMeta) => {
      enqueueAIInvalidationSignal(queueMeta);
      if (!shouldFlushQueuedAIInvalidations) {
        return;
      }
      if (isFlushingQueuedAIInvalidations) {
        return;
      }
      if (!queuedAIInvalidationPromise) {
        queuedAIInvalidationPromise = flushQueuedAIInvalidations()
          .catch((error) => {
            if (isConflictError(error)) {
              return;
            }
            console.error(
              '[sheet.compute] failed to persist async AI update',
              error,
            );
          })
          .finally(() => {
            queuedAIInvalidationPromise = null;
          });
      }
      return queuedAIInvalidationPromise;
    },
    {
      sheetDocumentId,
      getActiveSheetId: () => activeSheetId,
      acceptedOnlyTransport: waitForPendingAI === false,
      onAccepted: (queueMeta) =>
        applyAcceptedAIQueueRunToken(storageService, queueMeta),
    },
  );

  const formulaEngine = new FormulaEngine(
    storageService,
    aiService,
    () => storageService.readTabs(),
    buildCellIds(invalidatedWorkbook),
  );
  formulaEngine.buildAsyncCellRunToken = (sheetId, cellId, context = {}) => {
    const normalizedSheetId = String(sheetId || '').trim();
    const normalizedCellId = String(cellId || '').trim().toUpperCase();
    const versionInfo =
      normalizedSheetId && normalizedCellId
        ? storageService.getCellVersionInfo(normalizedSheetId, normalizedCellId)
        : {};
    const dependencySignature = buildDependencySignatureCached(
      storageService,
      normalizeAIPromptDependenciesForSignature(
        context && context.dependencies ? context.dependencies : {},
      ),
      channelPayloads,
      dependencySignatureCache,
      channelPayloadSignature,
    );
    const currentDependencySignature = String(
      (versionInfo && versionInfo.dependencySignature) || '',
    );
    const currentDependencyVersion =
      Number(versionInfo && versionInfo.dependencyVersion) || 0;
    const nextDependencyVersion =
      dependencySignature && dependencySignature !== currentDependencySignature
        ? Math.max(1, currentDependencyVersion + 1)
        : currentDependencyVersion;
    return {
      sourceVersion:
        Number(versionInfo && versionInfo.sourceVersion) ||
        Number(versionInfo && versionInfo.version) ||
        0,
      computedVersion: Math.max(
        1,
        (Number(versionInfo && versionInfo.computedVersion) || 0) + 1,
      ),
      dependencyVersion: nextDependencyVersion,
      dependencySignature,
    };
  };
  formulaEngine.installedVirtualFormulaDefinitions = await measureAsync(
    'loadVirtualFormulaDefinitionsMs',
    async () => loadInstalledVirtualFormulaDefinitions('local-runtime'),
  );

  const valuesBySheet = {};
  const errorsBySheet = {};
  const dependenciesBySheet = {};
  const processedEventIdsBySheet = {};
  const activeComputePolicy = normalizeComputePolicy({
    ...(computePolicy && typeof computePolicy === 'object' ? computePolicy : {}),
    reason:
      computeReasonAI ||
      (computePolicy && typeof computePolicy === 'object' ? computePolicy.reason : '') ||
      'unknown',
    forceRefreshAI,
    manualTriggerAI,
    hasExplicitTargets: !!explicitTargetCellMap,
    computeAuthorityMode,
  });
  const activeComputeAuthorityMode = normalizeComputeAuthorityMode(
    activeComputePolicy.authorityMode || computeAuthorityMode,
  );
  const targetWorkbookData =
    !forceRefreshAI &&
    !isDependencyGraphAuthoritative(workbookData)
      ? getRebuiltWorkbook(workbookData)
      : workbookData;
  const shouldNarrowAsyncExecutionToSourceOnly =
    normalizedComputeReasonAI === 'edit-commit' ||
    normalizedComputeReasonAI === 'raw-edit';
  const hasChangedSignals = Array.isArray(changedSignals) && changedSignals.length > 0;
  const targetPolicyUsesFullWorkbook = activeComputePolicy.targetPolicy === 'full';
  const targetPolicyUsesServerChangedClosure =
    (activeComputePolicy.targetPolicy === 'changed-closure' ||
      activeComputePolicy.targetPolicy === 'repair') && hasChangedSignals;
  const policyExplicitTargetCellMap =
    targetPolicyUsesFullWorkbook || targetPolicyUsesServerChangedClosure
      ? null
      : explicitTargetCellMap;
  const executionTargetCellMap =
    !forceRefreshAI &&
    !manualTriggerAI &&
    !targetPolicyUsesFullWorkbook &&
    shouldNarrowAsyncExecutionToSourceOnly
      ? buildExecutionTargetCellMap(targetWorkbookData, changedSignals)
      : null;
  const calcGraphAuthoritativeTargetCellMap =
    activeComputeAuthorityMode === 'calcGraphAuthoritative' &&
    !forceRefreshAI &&
    !targetPolicyUsesFullWorkbook
      ? buildIncrementalCalcGraphShadowTargetCellMap({
          workbookData: targetWorkbookData,
          changedSignals,
          formulaEngine,
          storageService,
          channelPayloads,
          documentId: sheetDocumentId,
          documentRevision,
          onResolution: (resolution) =>
            recordCalcGraphIndexResolution('initial:authoritative', resolution),
        }) ||
        buildCalcGraphShadowTargetCellMap(targetWorkbookData, changedSignals, {
          documentId: sheetDocumentId,
          documentRevision,
          onResolution: (resolution) =>
            recordCalcGraphIndexResolution('initial:authoritative', resolution),
        })
      : null;
  const forceRefreshExplicitTargetCellMap =
    forceRefreshAI && explicitTargetCellMap && !targetPolicyUsesFullWorkbook
      ? explicitTargetCellMap
      : null;
  const baseTargetCellMap = forceRefreshExplicitTargetCellMap ||
    (forceRefreshAI || targetPolicyUsesFullWorkbook
      ? null
      : calcGraphAuthoritativeTargetCellMap ||
        policyExplicitTargetCellMap ||
        executionTargetCellMap ||
        buildTargetCellMap(targetWorkbookData, changedSignals));
  const targetCellMap =
    baseTargetCellMap && !forceRefreshAI && !targetPolicyUsesFullWorkbook
      ? expandTargetCellMapWithPendingDependencies(
          targetWorkbookData,
          baseTargetCellMap,
          storageService,
        )
      : baseTargetCellMap;
  const targetMapMode = forceRefreshExplicitTargetCellMap
    ? 'explicitRefreshTargets'
    : forceRefreshAI
      ? 'fullRefresh'
      : targetPolicyUsesFullWorkbook
      ? 'fullPolicy'
      : calcGraphAuthoritativeTargetCellMap
      ? 'calcGraphAuthoritative'
      : executionTargetCellMap
      ? 'executionSourceOnly'
      : policyExplicitTargetCellMap
        ? 'explicitTargets'
        : isDependencyGraphAuthoritative(targetWorkbookData)
          ? 'workbookGraph'
          : 'signatureScanFallback';
  appendMetricDetail('computeAuthorityDecisions', {
    phase: 'initial',
    mode: targetMapMode,
    authorityMode: activeComputeAuthorityMode,
    targetPolicy: activeComputePolicy.targetPolicy,
    changedSignalCount: Array.isArray(changedSignals) ? changedSignals.length : 0,
    closureSize: countTargetCellMapCells(targetCellMap),
    explicitTargetCount: countTargetCellMapCells(explicitTargetCellMap),
    fullWorkbookFallback: !targetCellMap,
  });
  debugLog('computeAuthority', '[compute-authority][server]', {
    traceId: settleTraceId,
    phase: 'initial',
    mode: targetMapMode,
    authorityMode: activeComputeAuthorityMode,
    targetPolicy: activeComputePolicy.targetPolicy,
    changedSignalCount: Array.isArray(changedSignals) ? changedSignals.length : 0,
    closureSize: countTargetCellMapCells(targetCellMap),
    explicitTargetCount: countTargetCellMapCells(explicitTargetCellMap),
    fullWorkbookFallback: !targetCellMap,
  });
  recordCalcGraphShadow(
    'initial',
    targetWorkbookData,
    changedSignals,
    targetCellMap,
  );
  recordIncrementalCalcGraphShadow(
    'initial',
    targetWorkbookData,
    changedSignals,
    targetCellMap,
  );
  const hasPendingUntargetedManualWork =
    manualTriggerAI &&
    !forceRefreshAI &&
    !explicitTargetCellMap &&
    (!Array.isArray(changedSignals) || changedSignals.length === 0)
      ? hasPendingFormulaOrGeneratedCellWork(
          storageService,
          formulaEngine,
          orderedSheetIds,
        )
      : false;
  if (hasPendingUntargetedManualWork) {
    appendMetricDetail('manualSkipBypassed', {
      reason: 'pending-formula-or-generated-cell',
    });
  }
  const shouldSkipUntargetedManualAI =
    manualTriggerAI &&
    !forceRefreshAI &&
    !explicitTargetCellMap &&
    (!Array.isArray(changedSignals) || changedSignals.length === 0) &&
    !hasPendingUntargetedManualWork;

  if (shouldSkipUntargetedManualAI) {
    rawStorage.markDependencyGraphAuthoritative(true, 'compute-manual-skip');
    return {
      values: {},
      valuesBySheet,
      workbook: attachRuntimeCalcGraphSnapshot(
        rawStorage.snapshot(),
        'manual-skip',
      ),
    };
  }

  const prehydrateDriveSearchSpills = async () => {
    for (let sheetIndex = 0; sheetIndex < orderedSheetIds.length; sheetIndex += 1) {
      const sheetId = orderedSheetIds[sheetIndex];
      const targetedSheetCells =
        targetCellMap && targetCellMap[sheetId] ? targetCellMap[sheetId] : null;
      const candidateCellIds = targetedSheetCells
        ? Object.keys(targetedSheetCells)
        : null;
      if (candidateCellIds && !candidateCellIds.length) {
        continue;
      }
      const evaluationPlan =
        typeof formulaEngine.buildEvaluationPlan === 'function'
          ? formulaEngine.buildEvaluationPlan(sheetId)
          : formulaEngine.cellIds;
      const cellsToScan = candidateCellIds || evaluationPlan;
      for (let cellIndex = 0; cellIndex < cellsToScan.length; cellIndex += 1) {
        const cellId = cellsToScan[cellIndex];
        if (!shouldPrehydrateDriveSearchSpillSource(storageService, sheetId, cellId)) {
          continue;
        }
        appendMetricDetail('prehydratedDriveSearchSpills', {
          sheetId: String(sheetId || ''),
          cellId: String(cellId || '').toUpperCase(),
          source: String(storageService.getCellValue(sheetId, cellId) || ''),
          displayValue: String(
            storageService.getCellDisplayValue(sheetId, cellId) || '',
          ),
          generatedCellCount: storageService.listGeneratedCellsBySource(
            sheetId,
            cellId,
          ).length,
        });
        const dependencyCollector = createDependencyCollector();
        const runtimeMeta = {};
        try {
          let computedValue = await evaluateCellWithSearchEmbeddings(
            formulaEngine,
            storageService,
            sheetId,
            cellId,
            {},
            {
              forceRefreshAI: false,
              computeReasonAI: 'spill-rehydrate',
              channelPayloads,
              dependencyCollector,
              runtimeMeta,
              appliedAIResultsByCell: appliedAIResults,
            },
          );
          let cardsResult = null;
          if (
            isRuntimeInvocationPending(runtimeMeta.channelFormulaInvocation)
          ) {
            cardsResult = resolvePendingChannelFormulaResult(
              await resolveChannelFormulaInvocation({
                ...runtimeMeta.channelFormulaInvocation,
                sheetDocumentId,
                activeSheetId: sheetId,
                rootCellId: cellId,
              }),
              runtimeMeta,
              runtimeMeta.channelFormulaInvocation.connectorId,
            );
            if (cardsResult.hasComputedValue) {
              computedValue = cardsResult.computedValue;
            }
          }
          if (!Object.prototype.hasOwnProperty.call(runtimeMeta, 'spillMatrix')) {
            continue;
          }
          const dependencies = dependencyCollector.snapshot();
          const dependencySignature = buildDependencySignatureCached(
            storageService,
            dependencies,
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          applyFormulaSpillRuntimeMeta(
            formulaEngine,
            storageService,
            sheetId,
            cellId,
            runtimeMeta,
          );
          storageService.setComputedCellValue(
            sheetId,
            cellId,
            computedValue,
            (cardsResult && cardsResult.state) ||
              inferFormulaRuntimeState(
                storageService.getCellValue(sheetId, cellId),
                computedValue,
                storageService.getCellMeta(sheetId, cellId),
                runtimeMeta,
              ),
            cardsResult ? String(cardsResult.error || '') : '',
            buildComputedCellRuntimeMeta(dependencySignature, runtimeMeta),
          );
          await projectWorkbookCellEffectfulOperations({
            sheetDocumentId,
            sheetId,
            cellId,
            runtimeMeta,
          });
          storageService.setCellDependencies(sheetId, cellId, dependencies);
          storageService.setCellRuntimeState(sheetId, cellId, {
            lastProcessedChannelEventIds: buildProcessedChannelEventIdsCached(
              dependencies,
              channelPayloads,
              dependencySignatureCache,
              channelPayloadSignature,
            ),
          });
        } catch (_error) {
          // Leave the existing computed value untouched; the regular compute loop
          // will surface any fresh error when it reaches this source cell.
        }
      }
    }
  };

  const prehydrateAISpills = async () => {
    for (let sheetIndex = 0; sheetIndex < orderedSheetIds.length; sheetIndex += 1) {
      const sheetId = orderedSheetIds[sheetIndex];
      const targetedSheetCells =
        targetCellMap && targetCellMap[sheetId] ? targetCellMap[sheetId] : null;
      const candidateCellIds = targetedSheetCells
        ? Object.keys(targetedSheetCells)
        : null;
      if (candidateCellIds && !candidateCellIds.length) {
        continue;
      }
      const evaluationPlan =
        typeof formulaEngine.buildEvaluationPlan === 'function'
          ? formulaEngine.buildEvaluationPlan(sheetId)
          : formulaEngine.cellIds;
      const cellsToScan = candidateCellIds || evaluationPlan;
      for (let cellIndex = 0; cellIndex < cellsToScan.length; cellIndex += 1) {
        const cellId = cellsToScan[cellIndex];
        if (!shouldPrehydrateAISpillSource(storageService, sheetId, cellId)) {
          continue;
        }
        const dependencyCollector = createDependencyCollector();
        const runtimeMeta = {};
        const appliedKey = `${sheetId}:${String(cellId || '').toUpperCase()}`;
        const computedValue = String(
          storageService.getCellComputedValue(sheetId, cellId) || '',
        );
        const sourceAppliedAIResults = {
          ...(appliedAIResults || {}),
          [appliedKey]: computedValue,
        };
        try {
          const nextComputedValue = await evaluateCellWithSearchEmbeddings(
            formulaEngine,
            storageService,
            sheetId,
            cellId,
            {},
            {
              forceRefreshAI: false,
              computeReasonAI: 'spill-rehydrate',
              channelPayloads,
              dependencyCollector,
              runtimeMeta,
              appliedAIResultsByCell: sourceAppliedAIResults,
            },
          );
          if (!Object.prototype.hasOwnProperty.call(runtimeMeta, 'spillMatrix')) {
            continue;
          }
          const dependencies = dependencyCollector.snapshot();
          const dependencySignature = buildDependencySignatureCached(
            storageService,
            dependencies,
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          applyFormulaSpillRuntimeMeta(
            formulaEngine,
            storageService,
            sheetId,
            cellId,
            runtimeMeta,
          );
          storageService.setComputedCellValue(
            sheetId,
            cellId,
            nextComputedValue,
            inferFormulaRuntimeState(
              storageService.getCellValue(sheetId, cellId),
              nextComputedValue,
              storageService.getCellMeta(sheetId, cellId),
              runtimeMeta,
            ),
            '',
            buildComputedCellRuntimeMeta(dependencySignature, runtimeMeta),
          );
          storageService.setCellDependencies(sheetId, cellId, dependencies);
          storageService.setCellRuntimeState(sheetId, cellId, {
            lastProcessedChannelEventIds: buildProcessedChannelEventIdsCached(
              dependencies,
              channelPayloads,
              dependencySignatureCache,
              channelPayloadSignature,
            ),
          });
          appendMetricDetail('prehydratedAISpills', {
            sheetId: String(sheetId || ''),
            cellId: String(cellId || '').toUpperCase(),
            generatedCellCount: storageService.listGeneratedCellsBySource(
              sheetId,
              cellId,
            ).length,
          });
        } catch (_error) {
          // Regular compute will surface a fresh error if the source cannot be evaluated.
        }
      }
    }
  };

  if (!forceRefreshAI && !manualTriggerAI) {
    await measureAsync('prehydrateDriveSearchSpillsMs', async () =>
      prehydrateDriveSearchSpills(),
    );
    await measureAsync('prehydrateAISpillsMs', async () =>
      prehydrateAISpills(),
    );
  }

  const evaluateWorkbook = async (targetMapOverride = targetCellMap) => {
    for (
      let sheetIndex = 0;
      sheetIndex < orderedSheetIds.length;
      sheetIndex += 1
    ) {
      const sheetId = orderedSheetIds[sheetIndex];
      const sheetValues = {};
      const sheetErrors = {};
      const sheetDependencies = {};
      const sheetProcessedEventIds = {};
      const currentTargetCellMap =
        targetMapOverride && typeof targetMapOverride === 'object'
          ? targetMapOverride
          : null;
      const targetCells =
        currentTargetCellMap && currentTargetCellMap[sheetId]
          ? currentTargetCellMap[sheetId]
          : null;
      const evaluationCellIds = buildEvaluationCellIds(
        formulaEngine,
        sheetId,
        targetCells,
      );

      for (let i = 0; i < evaluationCellIds.length; i += 1) {
        const cellId = evaluationCellIds[i];
        if (currentTargetCellMap && !targetCells?.[cellId]) {
          continue;
        }
        const rawValue = storageService.getCellValue(sheetId, cellId);
        if (
          applyPendingDependencyResult({
            storageService,
            formulaEngine,
            sheetId,
            cellId,
            rawValue,
            appliedAIResultsByCell: appliedAIResults,
            valuesBySheet,
            errorsBySheet,
            dependenciesBySheet,
            processedEventIdsBySheet,
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          })
        ) {
          continue;
        }
        const storedDependencies = storageService.getCellDependencies(
          sheetId,
          cellId,
        );
        const storedDependencySignature = buildDependencySignatureCached(
          storageService,
          storedDependencies,
          channelPayloads,
          dependencySignatureCache,
          channelPayloadSignature,
        );
        recordDerivedStatusShadow(
          sheetId,
          cellId,
          rawValue,
          storedDependencySignature,
        );
        if (
          canReuseComputedCell(
            storageService,
            sheetId,
            cellId,
            storageService.getCellValue(sheetId, cellId),
            storedDependencySignature,
            forceRefreshAI,
            manualTriggerAI,
          )
        ) {
          sheetValues[cellId] = storageService.getCellComputedValue(
            sheetId,
            cellId,
          );
          sheetDependencies[cellId] = storedDependencies;
          sheetProcessedEventIds[cellId] = buildProcessedChannelEventIdsCached(
            storedDependencies,
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          continue;
        }
        const dependencyCollector = createDependencyCollector();
        const runtimeMeta = {};
        let cardsResult = null;
        let shortlinkResult = null;
        try {
          incrementMetric('evaluatedCellCount');
          let computedValue = await measureAsync('evaluateCellMs', async () =>
            evaluateCellWithSearchEmbeddings(
              formulaEngine,
              storageService,
              sheetId,
              cellId,
              {},
              {
                forceRefreshAI,
                manualTriggerAI,
                aiTriggerTargetCellMap: explicitTargetCellMap,
                computeReasonAI,
                channelPayloads,
                dependencyCollector,
                runtimeMeta,
                appliedAIResultsByCell: appliedAIResults,
              },
            ),
          );
          if (
            isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)
          ) {
            incrementMetric('virtualFormulaRunCount');
            const run = await measureAsync('virtualFormulaRunMs', async () =>
              ensureRuntimeVirtualFormulaRun({
                ...runtimeMeta.virtualFormulaInvocation,
                sheetDocumentId,
                activeSheetId: sheetId,
                rootCellId: cellId,
                triggerKind: forceRefreshAI ? 'manual-refresh' : 'runtime-formula',
                dependencySnapshot: dependencyCollector.snapshot(),
              }),
            );
            const resolvedRun = await applyVirtualFormulaRunRuntimeMeta(
              run,
              sheetId,
              cellId,
              runtimeMeta,
            );
            if (resolvedRun.hasComputedValue) {
              computedValue = resolvedRun.computedValue;
            }
          }
          let actionResult = null;
          if (
            !(
              isRuntimeInvocationPending(runtimeMeta.virtualFormulaInvocation)
            ) &&
            isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation)
          ) {
            actionResult = await resolveActionFormulaInvocationCached({
              invocation: runtimeMeta.actionFormulaInvocation,
              sheetId,
              cellId,
            });
            applyActionFormulaRuntimeMeta(actionResult, runtimeMeta);
            if (Object.prototype.hasOwnProperty.call(actionResult, 'computedValue')) {
              computedValue = actionResult.computedValue;
            }
          }
          if (
            isRuntimeInvocationPending(runtimeMeta.channelFormulaInvocation)
          ) {
            incrementMetric('channelFormulaCount');
            recordChannelFormulaInvocationMetric(
              sheetId,
              cellId,
              runtimeMeta.channelFormulaInvocation,
            );
            cardsResult = resolvePendingChannelFormulaResult(
              await measureAsync('channelFormulaMs', async () =>
                resolveChannelFormulaInvocation({
                  ...runtimeMeta.channelFormulaInvocation,
                  sheetDocumentId,
                  activeSheetId: sheetId,
                  rootCellId: cellId,
                }),
              ),
              runtimeMeta,
              runtimeMeta.channelFormulaInvocation.connectorId,
            );
            if (cardsResult.hasComputedValue) {
              computedValue = cardsResult.computedValue;
            }
          }
          if (
            isRuntimeInvocationPending(runtimeMeta.shortlinkFormulaInvocation)
          ) {
            incrementMetric('shortlinkFormulaCount');
            shortlinkResult = resolvePendingShortlinkFormulaResult(
              await measureAsync('shortlinkFormulaMs', async () =>
                resolveShortlinkFormulaInvocation({
                  ...runtimeMeta.shortlinkFormulaInvocation,
                  sheetDocumentId,
                  activeSheetId: sheetId,
                  rootCellId: cellId,
                }),
              ),
              runtimeMeta,
            );
            if (shortlinkResult.hasComputedValue) {
              computedValue = shortlinkResult.computedValue;
            }
          }
          sheetValues[cellId] = computedValue;
          sheetDependencies[cellId] = dependencyCollector.snapshot();
          sheetProcessedEventIds[cellId] = buildProcessedChannelEventIdsCached(
            sheetDependencies[cellId],
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          const dependencySignature = buildDependencySignatureCached(
            storageService,
            sheetDependencies[cellId],
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          applyFormulaSpillRuntimeMeta(
            formulaEngine,
            storageService,
            sheetId,
            cellId,
            runtimeMeta,
          );
          const computedState =
            (shortlinkResult && shortlinkResult.state) ||
            (cardsResult && cardsResult.state) ||
            inferFormulaRuntimeState(
              storageService.getCellValue(sheetId, cellId),
              computedValue,
              storageService.getCellMeta(sheetId, cellId),
              runtimeMeta,
            );
          if (
            normalizeCellStatusCode(computedState, CELL_STATUSES.EMPTY) ===
            CELL_STATUSES.PENDING
          ) {
            clearGeneratedCellsForPendingAISpillSource(
              storageService,
              sheetId,
              cellId,
              storageService.getCellValue(sheetId, cellId),
            );
          }
          storageService.setComputedCellValue(
            sheetId,
            cellId,
            computedValue,
            computedState,
            (shortlinkResult && String(shortlinkResult.error || '')) ||
              (cardsResult ? String(cardsResult.error || '') : ''),
            buildComputedCellRuntimeMeta(dependencySignature, runtimeMeta),
          );
          await projectWorkbookCellEffectfulOperations({
            sheetDocumentId,
            sheetId,
            cellId,
            runtimeMeta,
          });
          storageService.setCellRuntimeState(sheetId, cellId, {
            lastProcessedChannelEventIds: sheetProcessedEventIds[cellId],
          });
        } catch (error) {
          const failure = classifyComputeFailure(
            error,
            storageService.getCellValue(sheetId, cellId),
          );
          sheetValues[cellId] = failure.value;
          sheetErrors[cellId] = failure.error;
          sheetDependencies[cellId] = dependencyCollector.snapshot();
          sheetProcessedEventIds[cellId] = buildProcessedChannelEventIdsCached(
            sheetDependencies[cellId],
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          const dependencySignature = buildDependencySignatureCached(
            storageService,
            sheetDependencies[cellId],
            channelPayloads,
            dependencySignatureCache,
            channelPayloadSignature,
          );
          storageService.setComputedCellValue(
            sheetId,
            cellId,
            failure.value,
            failure.state || getCellStatusName(CELL_STATUSES.FAILED),
            failure.error,
            buildComputedCellRuntimeMeta(dependencySignature, runtimeMeta),
          );
          await projectWorkbookCellEffectfulOperations({
            sheetDocumentId,
            sheetId,
            cellId,
            runtimeMeta,
          });
          storageService.setCellRuntimeState(sheetId, cellId, {
            lastProcessedChannelEventIds: sheetProcessedEventIds[cellId],
          });
        }
      }

      valuesBySheet[sheetId] = sheetValues;
      errorsBySheet[sheetId] = sheetErrors;
      dependenciesBySheet[sheetId] = sheetDependencies;
      processedEventIdsBySheet[sheetId] = sheetProcessedEventIds;
    }
  };

  if (manualTriggerAI) {
    await measureAsync('evaluateWorkbookMs', async () =>
      aiService.withManualTrigger(evaluateWorkbook),
    );
  } else {
    await measureAsync('evaluateWorkbookMs', async () => evaluateWorkbook());
  }

  if (Object.keys(valuesBySheet).length) {
    Object.keys(dependenciesBySheet).forEach((sheetId) => {
      const sheetDeps = dependenciesBySheet[sheetId] || {};
      Object.keys(sheetDeps).forEach((cellId) => {
        storageService.setCellDependencies(sheetId, cellId, sheetDeps[cellId]);
      });
    });
  }

  rawStorage.markDependencyGraphAuthoritative(true, 'compute');

  if (waitForPendingAI === false) {
    if (
      typeof aiService.hasPendingRequests === 'function' &&
      aiService.hasPendingRequests() &&
      typeof aiService.waitForPendingRequests === 'function'
    ) {
      await measureAsync('flushPendingAIEnqueueMs', async () =>
        aiService.waitForPendingRequests(),
      );
    }
    if (flushQueuedAIInvalidationsOnNoWait !== false && queuedAIInvalidationPromise) {
      await queuedAIInvalidationPromise;
    }
    await saveSnapshot(valuesBySheet, errorsBySheet, processedEventIdsBySheet);
    return {
      values: valuesBySheet[activeSheetId] || {},
      valuesBySheet,
      workbook: attachRuntimeCalcGraphSnapshot(
        rawStorage.snapshot(),
        'final-no-wait',
      ),
    };
  }

  // Wait for pending AI requests to complete before returning.
  // Loop because dependent cells (e.g. D5 depends on D4) may generate NEW
  // AI requests once their dependencies resolve — a single wait is not enough.
  // Clear targetCellMap so settle-loop re-evaluations cover ALL cells, not just
  // the initially changed ones.  Without this, cells whose transitive dependencies
  // weren't in the original changedSignals stay stale/pending and never resolve.
  const MAX_AI_SETTLE_ROUNDS = 10;
  let aiSettleRound = 0;
  while (
    aiSettleRound < MAX_AI_SETTLE_ROUNDS &&
    typeof aiService.hasPendingRequests === 'function' &&
    aiService.hasPendingRequests()
  ) {
    aiSettleRound += 1;
    const settleStartedAt = Date.now();
    debugLog('aiSettleLoop', '[ai-settle][server]', {
      traceId: settleTraceId,
      step: 'settle.wait.start',
      round: aiSettleRound,
      elapsedMs: 0,
    });
    lastAsyncCompletionTargetCellMap = null;
    await aiService.waitForPendingRequests();
    if (queuedAIInvalidationPromise) {
      await queuedAIInvalidationPromise;
    }
    debugLog('aiSettleLoop', '[ai-settle][server]', {
      traceId: settleTraceId,
      step: 'settle.wait.done',
      round: aiSettleRound,
      elapsedMs: Date.now() - settleStartedAt,
    });

    // After waiting:
    // - OWN requests: onInvalidate already updated rawStorage with correct AI results.
    //   this.cache[cacheKey] has the answer, re-evaluation picks it up.
    // - SHARED requests (concurrent): SHARED_AI_RESULT_CACHE has the answer,
    //   loadCache() finds it, re-evaluation picks it up.
    //
    // Re-run evaluateWorkbook() so valuesBySheet gets the correct (non-'...') values.
    // This also ensures rawStorage is updated for shared-request cases.
    const reevaluateStartedAt = Date.now();
    const settleTargetCellMap =
      lastAsyncCompletionTargetCellMap ||
      (!forceRefreshAI
        ? buildTargetCellMap(rawStorage.snapshot(), changedSignals)
        : null) ||
      targetCellMap;
    debugLog('aiSettleLoop', '[ai-settle][server]', {
      traceId: settleTraceId,
      step: 'settle.reevaluate.start',
      round: aiSettleRound,
      elapsedMs: 0,
      targetMode: lastAsyncCompletionTargetCellMap
        ? 'async-completion-closure'
        : targetCellMap
          ? 'initial-target-map'
          : 'full-workbook',
      targetCount: countTargetCellMapCells(settleTargetCellMap),
    });
    await evaluateWorkbook(settleTargetCellMap);
    debugLog('aiSettleLoop', '[ai-settle][server]', {
      traceId: settleTraceId,
      step: 'settle.reevaluate.done',
      round: aiSettleRound,
      elapsedMs: Date.now() - reevaluateStartedAt,
    });
    rawStorage.markDependencyGraphAuthoritative(true, 'compute');
  }
  await saveSnapshot(valuesBySheet, errorsBySheet, processedEventIdsBySheet);
  return {
    values: valuesBySheet[activeSheetId] || {},
    valuesBySheet,
    workbook: attachRuntimeCalcGraphSnapshot(rawStorage.snapshot(), 'final'),
  };
}
