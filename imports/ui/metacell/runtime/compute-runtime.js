import { rpc } from '../../../../lib/rpc-client.js';
import { buildClientWorkbookSnapshot } from '../../../api/sheets/workbook-codec.js';
import { traceCellUpdateClient } from '../../../lib/cell-update-profile.js';
import {
  collectLocalAttachmentRuntimeState,
  collectLocalChannelCommandRuntimeState,
  getRenderTargetsForComputeResult,
  restoreLocalAttachmentRuntimeState,
  restoreLocalChannelCommandRuntimeState,
  syncFormulaBarWithActiveCell,
} from './compute-support-runtime.js';
import {
  applyRightOverflowText,
  measureOutputRequiredWidth,
  updateWrappedRowHeights,
} from './compute-layout-runtime.js';
import {
  applyComputedCellRender,
  clearComputedCellRenderState,
} from './compute-render-runtime.js';
import { syncAISpillControls } from './ai-spill-controls-runtime.js';
import { requestRecompute } from './command-recompute-facade.js';
import { getRequestRuntimeCache } from './runtime-cache-facade.js';
import {
  readRuntimeV2WorkbookPatch,
  runRuntimeV2WorkbookCompute,
} from './runtime-v2-client.js';
import { debugLog } from '../../../lib/debug-log.js';
import { getAIResultMode, isAIFormula } from '../../../lib/ai-formula.js';
import {
  CELL_STATUSES,
  isRuntimePendingPlaceholder,
  normalizeCellStatusCode,
} from '../../../lib/cell-state.js';

function getInputRowIndex(app, input) {
  if (!input) return 0;
  var row =
    input.parentElement && input.parentElement.parentElement
      ? input.parentElement.parentElement
      : null;
  if (row && Number(row.rowIndex) > 0) return Number(row.rowIndex);
  var parsed =
    typeof app.parseCellId === 'function' ? app.parseCellId(input.id) : null;
  return parsed && parsed.row ? parsed.row : 0;
}

function buildDirtyLayoutOptions(inputs) {
  var dirtyRows = {};
  var dirtyCount = 0;
  var items = Array.isArray(inputs) ? inputs : [];
  for (var i = 0; i < items.length; i++) {
    var input = items[i];
    var rowIndex = getInputRowIndex(null, input);
    if (!Number.isFinite(rowIndex) || rowIndex < 1 || dirtyRows[rowIndex]) {
      continue;
    }
    dirtyRows[rowIndex] = true;
    dirtyCount++;
  }
  if (!dirtyCount) return null;
  return {
    rowIndexes: Object.keys(dirtyRows).map(function (rowIndex) {
      return Number(rowIndex);
    }),
  };
}

function normalizeChangedCellIds(cellIds) {
  return Array.isArray(cellIds)
    ? cellIds
        .map(function (cellId) {
          return String(cellId || '').toUpperCase();
        })
        .filter(Boolean)
    : [];
}

function getResultSheetPatch(result, sheetId, changedCellIds) {
  var runtimePatchBySheet =
    result && result.runtimePatchBySheet && typeof result.runtimePatchBySheet === 'object'
      ? result.runtimePatchBySheet
      : null;
  if (
    runtimePatchBySheet &&
    runtimePatchBySheet[sheetId] &&
    typeof runtimePatchBySheet[sheetId] === 'object'
  ) {
    return runtimePatchBySheet[sheetId];
  }
  return null;
}

function pushUniqueCellId(target, cellId) {
  var normalized = String(cellId || '').trim().toUpperCase();
  if (!normalized) return;
  if (target.indexOf(normalized) === -1) target.push(normalized);
}

function collectSheetPatchCellIds(sheetPatch) {
  return sheetPatch && typeof sheetPatch === 'object'
    ? Object.keys(sheetPatch)
        .map(function (cellId) {
          return String(cellId || '').trim().toUpperCase();
        })
        .filter(Boolean)
    : [];
}

function mergeComputeResultRenderCellIds(changedCellIds, sheetPatch, hintedCellIds) {
  var merged = [];
  normalizeChangedCellIds(changedCellIds).forEach(function (cellId) {
    pushUniqueCellId(merged, cellId);
  });
  collectSheetPatchCellIds(sheetPatch).forEach(function (cellId) {
    pushUniqueCellId(merged, cellId);
  });
  normalizeChangedCellIds(hintedCellIds).forEach(function (cellId) {
    pushUniqueCellId(merged, cellId);
  });
  return merged;
}

function parseRevisionTime(value) {
  var text = String(value || '').trim();
  if (!text) return 0;
  var parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isRevisionOlderThan(nextRevision, currentRevision) {
  var next = String(nextRevision || '').trim();
  var current = String(currentRevision || '').trim();
  if (!next || !current || next === current) return false;
  var nextTime = parseRevisionTime(next);
  var currentTime = parseRevisionTime(current);
  if (nextTime && currentTime) return nextTime < currentTime;
  return next < current;
}

function isUnauthorizedRpcError(error) {
  if (!error || typeof error !== 'object') return false;
  if (Number(error.statusCode || 0) === 401) return true;
  return String(error.error || '').trim().toLowerCase() === 'unauthorized';
}

export function isComputeConflictRpcError(error) {
  if (!error || typeof error !== 'object') return false;
  if (String(error.error || '').trim().toLowerCase() === 'conflict') return true;
  if (Number(error.statusCode || 0) !== 400) return false;
  const reason = String(error.reason || error.message || '').toLowerCase();
  return (
    reason.includes('workbook changed on the server') ||
    reason.includes('workbook changed during compute')
  );
}

function clearUncomputedMonitorFailure(app) {
  if (!app || typeof app !== 'object') return;
  app.uncomputedMonitorFailureCount = 0;
  app.uncomputedMonitorBlockedUntil = 0;
  app.uncomputedMonitorLastError = '';
}

function clearUncomputedMonitorRepeatBackoff(app) {
  if (!app || typeof app !== 'object') return;
  app.uncomputedMonitorLastSignature = '';
  app.uncomputedMonitorRepeatCount = 0;
}

function recordUncomputedMonitorRepeat(app, signature) {
  if (!app || typeof app !== 'object') return;
  var normalizedSignature = String(signature || '');
  if (!normalizedSignature) {
    clearUncomputedMonitorRepeatBackoff(app);
    return;
  }
  var repeatCount =
    normalizedSignature === String(app.uncomputedMonitorLastSignature || '')
      ? Number(app.uncomputedMonitorRepeatCount || 0) + 1
      : 1;
  var baseDelayMs = Math.max(
    1000,
    Number(app.uncomputedMonitorRepeatBackoffMs) || 10000,
  );
  var maxDelayMs = Math.max(
    baseDelayMs,
    Number(app.uncomputedMonitorRepeatMaxBackoffMs) || 60000,
  );
  app.uncomputedMonitorLastSignature = normalizedSignature;
  app.uncomputedMonitorRepeatCount = repeatCount;
  app.uncomputedMonitorBlockedUntil =
    Date.now() + Math.min(maxDelayMs, baseDelayMs * Math.pow(2, repeatCount - 1));
}

function recordUncomputedMonitorFailure(app, error) {
  if (!app || typeof app !== 'object') return;
  var failureCount = Number(app.uncomputedMonitorFailureCount || 0) + 1;
  var now = Date.now();
  var blockedUntil = 0;
  if (isUnauthorizedRpcError(error)) {
    blockedUntil =
      now + Math.max(1000, Number(app.uncomputedMonitorUnauthorizedBackoffMs) || 60000);
  } else {
    var baseDelayMs = Math.max(
      250,
      Number(app.uncomputedMonitorFailureBackoffMs) || 5000,
    );
    var maxDelayMs = Math.max(
      baseDelayMs,
      Number(app.uncomputedMonitorFailureMaxBackoffMs) || 60000,
    );
    blockedUntil =
      now + Math.min(maxDelayMs, baseDelayMs * Math.pow(2, failureCount - 1));
  }
  app.uncomputedMonitorFailureCount = failureCount;
  app.uncomputedMonitorBlockedUntil = blockedUntil;
  app.uncomputedMonitorLastError = String(
    error && error.message ? error.message : error || '',
  );
}

function getStoredCellSourceVersion(app, sheetId, cellId) {
  try {
    if (
      app &&
      app.storage &&
      typeof app.storage.getCellVersionInfo === 'function'
    ) {
      var info = app.storage.getCellVersionInfo(sheetId, cellId);
      return (
        Number(info && info.sourceVersion) ||
        Number(info && info.version) ||
        0
      );
    }
  } catch (_error) {}
  return 0;
}

function applyServerRuntimePatch(app, sheetId, sheetPatch) {
  if (
    !app ||
    !sheetId ||
    !sheetPatch ||
    typeof sheetPatch !== 'object' ||
    !app.storage ||
    typeof app.storage.applyServerCellPatch !== 'function'
  ) {
    return false;
  }
  var cellIds = Object.keys(sheetPatch);
  if (!cellIds.length) return false;
  for (var i = 0; i < cellIds.length; i++) {
    var cellId = String(cellIds[i] || '').toUpperCase();
    var patch =
      sheetPatch[cellId] && typeof sheetPatch[cellId] === 'object'
        ? sheetPatch[cellId]
        : null;
    if (!patch) return false;
    if (patch.clear === true) {
      if (!app.storage.applyServerCellPatch(sheetId, cellId, patch)) return false;
      if (typeof app.clearTransientComputeOverlayForCell === 'function') {
        app.clearTransientComputeOverlayForCell(sheetId, cellId);
      }
      continue;
    }
    var localSource = String(app.getRawCellValue(cellId) || '');
    var patchSourceProvided = Object.prototype.hasOwnProperty.call(patch, 'source');
    var nextSource = patchSourceProvided ? String(patch.source || '') : '';
    if (patchSourceProvided && localSource && localSource !== nextSource) return false;
    var patchSourceVersion = Number(patch.sourceVersion || 0);
    var currentSourceVersion = getStoredCellSourceVersion(app, sheetId, cellId);
    if (
      patchSourceVersion > 0 &&
      currentSourceVersion > 0 &&
      patchSourceVersion < currentSourceVersion
    ) {
      return false;
    }
    if (!app.storage.applyServerCellPatch(sheetId, cellId, patch)) return false;
    if (typeof app.clearTransientComputeOverlayForCell === 'function') {
      app.clearTransientComputeOverlayForCell(sheetId, cellId);
    }
  }
  return true;
}

function collectAttachmentRenderTargets(app, inputs) {
  var items = Array.isArray(inputs) ? inputs : [];
  var results = [];
  for (var i = 0; i < items.length; i++) {
    var input = items[i];
    if (!input) continue;
    var cellId = String(input.id || '').toUpperCase();
    if (!cellId) continue;
    var raw = app.getRawCellValue(cellId);
    var rawAttachment = app.parseAttachmentSource(raw);
    if (rawAttachment) {
      results.push(input);
      continue;
    }
    if (String(raw == null ? '' : raw).trim() === '') continue;
    var computed = app.storage.getCellComputedValue(app.activeSheetId, cellId);
    var display = app.storage.getCellDisplayValue(app.activeSheetId, cellId);
    if (
      app.parseAttachmentSource(computed) ||
      app.parseAttachmentSource(display)
    ) {
      results.push(input);
    }
  }
  return results;
}

function rerenderAttachmentTargets(app, inputs) {
  var targets = collectAttachmentRenderTargets(app, inputs);
  for (var i = 0; i < targets.length; i++) {
    var input = targets[i];
    try {
      applyComputedCellRender(app, input, {
        showFormulas: app.displayMode === 'formulas',
        raw: app.getRawCellValue(input.id),
        storedDisplay: app.storage.getCellDisplayValue(app.activeSheetId, input.id),
        storedComputed: app.storage.getCellComputedValue(
          app.activeSheetId,
          input.id,
        ),
        cellState: app.storage.getCellState(app.activeSheetId, input.id),
        errorHint: app.storage.getCellError(app.activeSheetId, input.id),
        generatedBy: app.storage.getGeneratedCellSource(app.activeSheetId, input.id),
      });
    } catch (e) {}
  }
}

function renderChangedCellIds(app, cellIds) {
  var changedCellIds = normalizeChangedCellIds(cellIds);
  if (!changedCellIds.length) {
    renderCurrentSheetFromStorage(app);
    return;
  }
  var renderTargets = [];
  for (var i = 0; i < changedCellIds.length; i++) {
    var input =
      typeof app.getCellInput === 'function'
        ? app.getCellInput(changedCellIds[i])
        : app.inputById[changedCellIds[i]];
    if (input) renderTargets.push(input);
  }
  if (!renderTargets.length) {
    renderCurrentSheetFromStorage(app);
    return;
  }
  renderTargets.forEach(function (input) {
    try {
      applyComputedCellRender(app, input, {
        showFormulas: app.displayMode === 'formulas',
        raw: app.getRawCellValue(input.id),
        storedDisplay: app.storage.getCellDisplayValue(app.activeSheetId, input.id),
        storedComputed: app.storage.getCellComputedValue(
          app.activeSheetId,
          input.id,
        ),
        cellState: app.storage.getCellState(app.activeSheetId, input.id),
        errorHint: app.storage.getCellError(app.activeSheetId, input.id),
        generatedBy: app.storage.getGeneratedCellSource(app.activeSheetId, input.id),
      });
    } catch (e) {
      clearComputedCellRenderState(input, app);
    }
  });
  var layoutOptions = buildDirtyLayoutOptions(renderTargets);
  updateWrappedRowHeights(app, layoutOptions);
  applyRightOverflowText(app, layoutOptions);
  rerenderAttachmentTargets(app, renderTargets);
  syncFormulaBarWithActiveCell(app);
  if (typeof app.syncEditorOverlay === 'function') app.syncEditorOverlay();
  app.syncAIModeUI();
  app.applyDependencyHighlight();
  app.renderReportLiveValues();
  syncAISpillControls(app);
}

export { renderChangedCellIds };

function applyFullWorkbookSnapshot(app, workbook) {
  if (
    !app ||
    !workbook ||
    typeof workbook !== 'object' ||
    !app.storage ||
    !app.storage.storage ||
    typeof app.storage.storage.replaceAll !== 'function'
  ) {
    return false;
  }
  var preservedChannelCommandState = collectLocalChannelCommandRuntimeState(app);
  var preservedAttachmentState = collectLocalAttachmentRuntimeState(app);
  app.storage.storage.replaceAll(workbook);
  restoreLocalChannelCommandRuntimeState(app, preservedChannelCommandState);
  restoreLocalAttachmentRuntimeState(app, preservedAttachmentState);
  if (typeof app.ensureGridCapacityForStorage === 'function') {
    app.ensureGridCapacityForStorage(workbook);
  }
  renderCurrentSheetFromStorage(app);
  return true;
}

export function fetchAndApplyFullWorkbookSnapshot(app) {
  if (!app || !app.sheetDocumentId) return Promise.resolve(false);
  return rpc('sheets.one', app.sheetDocumentId)
    .then(function (sheetData) {
      var workbook =
        sheetData && sheetData.workbook && typeof sheetData.workbook === 'object'
          ? sheetData.workbook
          : null;
      if (!workbook) return false;
      if (
        sheetData &&
        sheetData.documentRevision &&
        app.storage &&
        app.storage.storage &&
        typeof app.storage.storage.setDocumentRevision === 'function'
      ) {
        app.storage.storage.setDocumentRevision(String(sheetData.documentRevision || ''));
      }
      if (sheetData && sheetData.runtimeRevision) {
        app.serverWorkbookRevision = String(sheetData.runtimeRevision || '');
      }
      clearUncomputedMonitorFailure(app);
      return applyFullWorkbookSnapshot(app, workbook);
    })
    .catch(function (error) {
      recordUncomputedMonitorFailure(app, error);
      return false;
    });
}

function handleComputeConflict(app, options) {
  if (!app) return Promise.resolve(null);
  return rpc('sheets.getSyncState', app.sheetDocumentId)
    .then(function (result) {
      var nextDocumentRevision = String(
        result && result.documentRevision ? result.documentRevision : '',
      );
      var nextRuntimeRevision = String(
        result && result.runtimeRevision ? result.runtimeRevision : '',
      );
      if (nextRuntimeRevision) {
        app.serverWorkbookRevision = nextRuntimeRevision;
      }
      if (nextDocumentRevision) {
        if (
          app.storage &&
          app.storage.storage &&
          typeof app.storage.storage.setDocumentRevision === 'function'
        ) {
          app.storage.storage.setDocumentRevision(nextDocumentRevision);
        }
      }
      return app.refreshVisibleSheetFromServer({
        bypassPendingEdit: true,
        forceRefreshAI: !!(options && options.forceRefreshAI),
        targetCellIds:
          options && Array.isArray(options.targetCellIds) ? options.targetCellIds : [],
        skipExpectedRevision: true,
      });
    })
    .catch(function () {
      return null;
    });
}

function getExpectedDocumentRevision(app) {
  if (
    app &&
    app.storage &&
    app.storage.storage &&
    typeof app.storage.storage.getDocumentRevision === 'function'
  ) {
    return String(app.storage.storage.getDocumentRevision() || '');
  }
  return '';
}

function shouldSendExpectedRevisionForCompute(app, options) {
  if (options && options.skipExpectedRevision) return false;
  if (app && typeof app.hasPendingPersistence === 'function' && app.hasPendingPersistence()) {
    return false;
  }
  return true;
}

function collectFormulaProbeInputs(app, options) {
  if (!app) return [];
  if (options && options.includeDetached && Array.isArray(app.inputs)) {
    return app.inputs;
  }
  return typeof app.getMountedInputs === 'function'
    ? app.getMountedInputs()
    : app.inputs || [];
}

function isFormulaLikeCellRaw(app, cellId, raw) {
  if (app && typeof app.isFormulaLikeRawValue === 'function') {
    return app.isFormulaLikeRawValue(raw);
  }
  var meta =
    app && typeof app.getCellMeta === 'function' ? app.getCellMeta(cellId) : null;
  return (
    String(raw || '').charAt(0) === '=' ||
    isAIFormula(raw, meta) ||
    !!getAIResultMode(raw, meta)
  );
}

function collectFormulaCellIds(app, sheetId) {
  if (
    app &&
    app.storage &&
    typeof app.storage.listAllCellIds === 'function' &&
    typeof app.storage.getCellValue === 'function'
  ) {
    var entries = app.storage.listAllCellIds();
    var cellIds = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (!entry || String(entry.sheetId || '') !== String(sheetId || '')) continue;
      var cellId = String(entry.cellId || '').toUpperCase();
      var raw = String(app.storage.getCellValue(sheetId, cellId) || '');
      if (raw && isFormulaLikeCellRaw(app, cellId, raw)) cellIds.push(cellId);
    }
    return cellIds;
  }

  var inputs = collectFormulaProbeInputs(app, { includeDetached: true });
  var fallbackCellIds = [];
  for (var inputIndex = 0; inputIndex < inputs.length; inputIndex++) {
    var input = inputs[inputIndex];
    var fallbackRaw = app.getRawCellValue(input.id);
    if (fallbackRaw && isFormulaLikeCellRaw(app, input.id, fallbackRaw)) {
      fallbackCellIds.push(String(input.id || '').toUpperCase());
    }
  }
  return fallbackCellIds;
}

export function renderCurrentSheetFromStorage(app) {
  var options =
    arguments.length > 1 && arguments[1] && typeof arguments[1] === 'object'
      ? arguments[1]
      : {};
  if (app.isReportActive()) {
    app.renderReportLiveValues(true);
    return;
  }

  if (
    app.storage &&
    app.storage.storage &&
    typeof app.storage.storage.snapshot === 'function'
  ) {
    app.ensureGridCapacityForStorage(app.storage.storage.snapshot());
  }

  var visibleSheetId =
    typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId;
  var formulaCount = collectFormulaCellIds(app, visibleSheetId).length;
  var mountedInputs = collectFormulaProbeInputs(app);
  var formulaDone = 0;
  app.updateCalcProgress(0, formulaCount);

  mountedInputs.forEach(function (input) {
    try {
      var model = applyComputedCellRender(app, input, {
        showFormulas: app.displayMode === 'formulas',
      });
      if (model.isFormula) {
        formulaDone++;
        app.updateCalcProgress(formulaDone, formulaCount);
      }
    } catch (e) {
      clearComputedCellRenderState(input, app);
    }
  });
  if (typeof app.maybeDispatchBoundChannelSends === 'function') {
    app.maybeDispatchBoundChannelSends();
  }

  var layoutOptions = buildDirtyLayoutOptions(mountedInputs);
  updateWrappedRowHeights(app, layoutOptions);
  applyRightOverflowText(app, layoutOptions);
  rerenderAttachmentTargets(app, mountedInputs);
  if (typeof app.applyDependencyHighlight === 'function') {
    app.applyDependencyHighlight();
  }
  syncFormulaBarWithActiveCell(app);
  if (typeof app.syncEditorOverlay === 'function') app.syncEditorOverlay();
  if (typeof app.syncAIModeUI === 'function') {
    app.syncAIModeUI();
  }
  if (typeof app.renderReportLiveValues === 'function') {
    app.renderReportLiveValues(true);
  }
  app.finishCalcProgress(formulaCount);
  syncAISpillControls(app);
}

function getRuntimeV2WorkbookSnapshot(app) {
  return app &&
    app.storage &&
    app.storage.storage &&
    typeof app.storage.storage.snapshot === 'function'
    ? app.storage.storage.snapshot()
    : {};
}

function applyRuntimeV2PatchResult(app, sheetId, result) {
  const sheetPatch =
    result &&
    result.cellPatchBySheet &&
    result.cellPatchBySheet[sheetId] &&
    typeof result.cellPatchBySheet[sheetId] === 'object'
      ? result.cellPatchBySheet[sheetId]
      : null;
  if (!sheetPatch) return false;
  const applied = applyServerRuntimePatch(app, sheetId, sheetPatch);
  if (!applied) return false;
  const cellIds = collectSheetPatchCellIds(sheetPatch);
  if (
    cellIds.length &&
    typeof app.ensureGridCapacityForCellIds === 'function'
  ) {
    app.ensureGridCapacityForCellIds(cellIds);
  }
  renderChangedCellIds(app, cellIds);
  return true;
}

function computeAllWithRuntimeV2(app, options = {}) {
  const targetSheetId = String(options.targetSheetId || '').trim();
  const activeSheetId =
    targetSheetId ||
    (typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId);
  const isManualTrigger = options.manualTriggerAI === true;
  if (app._computeAllInFlight && !isManualTrigger) return;
  if (
    !options.forceRefreshAI &&
    !options.bypassPendingEdit &&
    app.hasActiveEditSession &&
    app.hasActiveEditSession()
  ) {
    return;
  }
  app.backgroundComputeEnabled = true;
  app._computeAllInFlight = true;
  if (isManualTrigger) {
    app.isManualAIUpdating = true;
    app.syncAIModeUI();
  }
  app.updateCalcProgress(0, 1);
  const workbook = getRuntimeV2WorkbookSnapshot(app);
  const promise = runRuntimeV2WorkbookCompute({
    workbookId: app.sheetDocumentId,
    sheetId: activeSheetId,
    workbook,
    // Runtime V2 owns the full sheet projection. Reuse checks keep already
    // current cells idempotent while downstream async chains settle in order.
    cellIds: [],
    onPatch: (patch) => {
      applyRuntimeV2PatchResult(app, activeSheetId, patch);
    },
  })
    .then((result) => {
      clearUncomputedMonitorFailure(app);
      applyRuntimeV2PatchResult(app, activeSheetId, result);
      return result;
    })
    .catch((error) => {
      console.error('[sheet] Runtime V2 compute failed', error);
      recordUncomputedMonitorFailure(app, error);
      return null;
    })
    .finally(() => {
      app._computeAllInFlight = false;
      if (isManualTrigger) {
        app.isManualAIUpdating = false;
        app.syncAIModeUI();
      }
      app.finishCalcProgress(1);
    });
  return promise;
}

function refreshVisibleSheetFromRuntimeV2(app, options = {}) {
  if (
    !options.bypassPendingEdit &&
    app.hasActiveEditSession &&
    app.hasActiveEditSession()
  ) {
    return Promise.resolve(null);
  }
  const activeSheetId =
    typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId;
  return readRuntimeV2WorkbookPatch(app.sheetDocumentId, activeSheetId)
    .then((result) => {
      clearUncomputedMonitorFailure(app);
      applyRuntimeV2PatchResult(app, activeSheetId, result);
      return result;
    })
    .catch((error) => {
      console.error('[sheet] Runtime V2 projection refresh failed', error);
      recordUncomputedMonitorFailure(app, error);
      return null;
    });
}

export function computeAll(app) {
  var options =
    arguments.length > 1 && arguments[1] && typeof arguments[1] === 'object'
      ? arguments[1]
      : {};
  if (app && app.runtimeAuthority === 'v2') {
    return computeAllWithRuntimeV2(app, options);
  }
  var trace =
    options && options.trace && typeof options.trace === 'object'
      ? options.trace
      : null;
  var isManualTrigger = !!(options && options.manualTriggerAI);
  var targetSheetId = String((options && options.targetSheetId) || '').trim();
  var hintedTargetCellIds = normalizeChangedCellIds(options.targetCellIds);
  var canComputeFromReport =
    isManualTrigger && targetSheetId && hintedTargetCellIds.length > 0;
  app.backgroundComputeEnabled = true;
  if (app._computeAllInFlight && !isManualTrigger) {
    return;
  }
  if (app.isReportActive() && !canComputeFromReport) {
    app.renderReportLiveValues();
    return;
  }
  if (
    !options.forceRefreshAI &&
    !options.bypassPendingEdit &&
    app.hasActiveEditSession &&
    app.hasActiveEditSession()
  ) {
    return;
  }
  app.ensureActiveCell();

  var formulaSheetId =
    targetSheetId ||
    (typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId);
  var formulaCount = collectFormulaCellIds(app, formulaSheetId).length;
  var formulaDone = 0;
  app.updateCalcProgress(0, formulaCount);

  var didResort = app.applyAutoResort();
  var requestCache = getRequestRuntimeCache(app);
  var requestToken = ++requestCache.computeToken;
  var activeSheetId =
    targetSheetId ||
    (typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId);
  if (isManualTrigger) {
    app.isManualAIUpdating = true;
    requestCache.manualUpdateToken = requestToken;
    app.syncAIModeUI();
  }
  var finishManualUpdate = function () {
    if (!isManualTrigger) return;
    if (requestCache.manualUpdateToken !== requestToken) return;
    app.isManualAIUpdating = false;
    requestCache.manualUpdateToken = 0;
    app.syncAIModeUI();
  };
  traceCellUpdateClient(trace, 'compute_call.start', {
    activeSheetId: activeSheetId,
    forceRefreshAI: !!options.forceRefreshAI,
    manualTriggerAI: isManualTrigger,
    computeAuthorityMode: String(options.computeAuthorityMode || ''),
    targetCellIds: Array.isArray(options.targetCellIds)
      ? options.targetCellIds.length
      : 0,
  });
  debugLog('aiComputeRpc', '[compute-rpc][client]', {
    step: 'sheets.computeGrid.rpc.start',
    strategy: 'computeAll',
    activeSheetId: String(activeSheetId || ''),
    forceRefreshAI: !!options.forceRefreshAI,
    manualTriggerAI: isManualTrigger,
    computeAuthorityMode: String(options.computeAuthorityMode || ''),
    targetCellIds: hintedTargetCellIds,
    ts: Date.now(),
  });
  rpc('sheets.computeGrid', app.sheetDocumentId, activeSheetId, {
    forceRefreshAI: !!options.forceRefreshAI,
    manualTriggerAI: isManualTrigger,
    includeValues: false,
    traceId: trace && trace.id ? trace.id : '',
    computeReason: String(options.computeReason || options.computeReasonAI || ''),
    computeAuthorityMode: String(options.computeAuthorityMode || ''),
    computePolicy:
      options.computePolicy && typeof options.computePolicy === 'object'
        ? options.computePolicy
        : null,
    computeDispatchStrategy: String(options.computeDispatchStrategy || 'computeAll'),
    computeLocalMutation: options.computeLocalMutation === true,
    computePreferServerRefresh: options.computePreferServerRefresh === true,
    bulkRecompute: options.bulkRecompute === true,
    expectedRevision: shouldSendExpectedRevisionForCompute(app, options)
      ? getExpectedDocumentRevision(app)
      : '',
    targetCellIds: hintedTargetCellIds,
    workbookSnapshot:
      app.storage &&
      app.storage.storage &&
      typeof app.storage.storage.snapshot === 'function'
        ? buildClientWorkbookSnapshot(app.storage.storage.snapshot())
        : {},
  })
    .then(function (result) {
      var selectivePatch = getResultSheetPatch(
        result,
        activeSheetId,
        result && result.changedCellIds,
      );
      traceCellUpdateClient(trace, 'compute_call.done', {
        returnedValues:
          result && result.values ? Object.keys(result.values).length : 0,
        hasRuntimePatch: !!selectivePatch,
      });
      if (requestToken !== requestCache.computeToken) {
        finishManualUpdate();
        return;
      }
      if (
        result &&
        result.runtimeRevision &&
        isRevisionOlderThan(result.runtimeRevision, app.serverWorkbookRevision)
      ) {
        finishManualUpdate();
        return;
      }
      if (result && result.runtimeRevision) {
        app.serverWorkbookRevision = String(result.runtimeRevision || '');
      }
      clearUncomputedMonitorFailure(app);
      if (result && result.documentRevision) {
        if (
          app.storage &&
          app.storage.storage &&
          typeof app.storage.storage.setDocumentRevision === 'function'
        ) {
          app.storage.storage.setDocumentRevision(
            String(result.documentRevision || ''),
          );
        }
      }
      if (activeSheetId !== app.activeSheetId) {
        finishManualUpdate();
        return;
      }
      var selectiveChangedCellIds = normalizeChangedCellIds(
        result && result.changedCellIds,
      );
      var appliedSelectivePatch = false;
      if (selectivePatch) {
        appliedSelectivePatch = applyServerRuntimePatch(
          app,
          activeSheetId,
          selectivePatch,
        );
      }

      if (
        selectiveChangedCellIds.length &&
        typeof app.ensureGridCapacityForCellIds === 'function'
      ) {
        app.ensureGridCapacityForCellIds(selectiveChangedCellIds);
      }

      if (appliedSelectivePatch) {
        renderCurrentSheetFromStorage(app);
        finishManualUpdate();
        return;
      }
      if (selectiveChangedCellIds.length || selectivePatch) {
        return fetchAndApplyFullWorkbookSnapshot(app).then(function () {
          finishManualUpdate();
        });
      }
      var renderTargets = getRenderTargetsForComputeResult(
        app,
        selectiveChangedCellIds,
        didResort,
      );
      var renderFn = function () {
        renderTargets.forEach(function (input) {
          try {
            var model = applyComputedCellRender(app, input, {
              showFormulas: app.displayMode === 'formulas',
              raw: app.getRawCellValue(input.id),
              storedDisplay: app.storage.getCellDisplayValue(
                app.activeSheetId,
                input.id,
              ),
              storedComputed: app.storage.getCellComputedValue(
                app.activeSheetId,
                input.id,
              ),
              cellState: app.storage.getCellState(app.activeSheetId, input.id),
              errorHint: app.storage.getCellError(app.activeSheetId, input.id),
              generatedBy: app.storage.getGeneratedCellSource(
                app.activeSheetId,
                input.id,
              ),
            });
            if (model.isFormula) {
              formulaDone++;
              app.updateCalcProgress(formulaDone, formulaCount);
            }
          } catch (e) {
            clearComputedCellRenderState(input, app);
          }
        });
      };
      if (renderTargets.length) {
        if (didResort) app.runWithAISuppressed(renderFn);
        else renderFn();
        var layoutOptions = buildDirtyLayoutOptions(renderTargets);
        updateWrappedRowHeights(app, layoutOptions);
        applyRightOverflowText(app, layoutOptions);
        rerenderAttachmentTargets(app, renderTargets);
      }

      syncFormulaBarWithActiveCell(app);
      if (typeof app.syncEditorOverlay === 'function') app.syncEditorOverlay();
      app.syncAIModeUI();
      app.applyDependencyHighlight();
      app.renderReportLiveValues();
      app.finishCalcProgress(formulaCount);
      finishManualUpdate();
      traceCellUpdateClient(trace, 'render.done', {
        renderTargets: renderTargets.length,
        didResort: !!didResort,
      });
    })
    .catch(function (error) {
      if (isComputeConflictRpcError(error)) {
        handleComputeConflict(app, options);
      } else {
        console.error('[sheet] computeAll failed', error);
        recordUncomputedMonitorFailure(app, error);
      }
      finishManualUpdate();
      app.syncAIModeUI();
      app.finishCalcProgress(formulaCount);
      traceCellUpdateClient(trace, 'compute_call.failed', {
        message: String(error && error.message ? error.message : error || ''),
      });
    })
    .finally(function () {
      app._computeAllInFlight = false;
    });
}

export function refreshVisibleSheetFromServer(app) {
  var options =
    arguments.length > 1 && arguments[1] && typeof arguments[1] === 'object'
      ? arguments[1]
      : {};
  if (!app || app.isReportActive()) return Promise.resolve(null);
  if (app.runtimeAuthority === 'v2') {
    return refreshVisibleSheetFromRuntimeV2(app, options);
  }
  if (
    !options.bypassPendingEdit &&
    app.hasActiveEditSession &&
    app.hasActiveEditSession()
  ) {
    return Promise.resolve(null);
  }
  if (options.fullSnapshot === true) {
    return fetchAndApplyFullWorkbookSnapshot(app);
  }

  var requestCache = getRequestRuntimeCache(app);
  var requestToken = ++requestCache.refreshToken;
  var activeSheetId =
    typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId;
  var forceRefreshAI =
    options.forceRefreshAI === undefined ? false : !!options.forceRefreshAI;
  var hintedChangedCellIds = normalizeChangedCellIds(options.targetCellIds);
  var requestSignature = JSON.stringify({
    sheetId: String(activeSheetId || ''),
    forceRefreshAI: !!forceRefreshAI,
    targetCellIds: hintedChangedCellIds,
  });
  if (
    requestCache.refreshVisibleSheetRequest &&
    requestCache.refreshVisibleSheetRequest.promise &&
    requestCache.refreshVisibleSheetRequest.signature === requestSignature
  ) {
    return requestCache.refreshVisibleSheetRequest.promise;
  }

  debugLog('aiComputeRpc', '[compute-rpc][client]', {
    step: 'sheets.computeGrid.rpc.start',
    strategy: 'refreshVisibleSheetFromServer',
    activeSheetId: String(activeSheetId || ''),
    forceRefreshAI: !!forceRefreshAI,
    manualTriggerAI: false,
    computeAuthorityMode: String(options.computeAuthorityMode || ''),
    targetCellIds: hintedChangedCellIds,
    ts: Date.now(),
  });
  var requestPromise = rpc('sheets.computeGrid', app.sheetDocumentId, activeSheetId, {
    forceRefreshAI: forceRefreshAI,
    manualTriggerAI: false,
    includeValues: false,
    computeReason: String(options.computeReason || options.computeReasonAI || ''),
    computeAuthorityMode: String(options.computeAuthorityMode || ''),
    computePolicy:
      options.computePolicy && typeof options.computePolicy === 'object'
        ? options.computePolicy
        : null,
    computeDispatchStrategy: String(
      options.computeDispatchStrategy || 'refreshVisibleSheetFromServer'
    ),
    computeLocalMutation: options.computeLocalMutation === true,
    computePreferServerRefresh: options.computePreferServerRefresh === true,
    bulkRecompute: options.bulkRecompute === true,
    expectedRevision: shouldSendExpectedRevisionForCompute(app, options)
      ? getExpectedDocumentRevision(app)
      : '',
    targetCellIds: hintedChangedCellIds,
  })
    .then(function (result) {
      if (requestToken !== requestCache.refreshToken) return null;
      if (activeSheetId !== app.activeSheetId) return null;
      if (
        result &&
        result.runtimeRevision &&
        isRevisionOlderThan(result.runtimeRevision, app.serverWorkbookRevision)
      ) {
        return null;
      }
      var refreshPatch = getResultSheetPatch(
        result,
        activeSheetId,
        result && result.changedCellIds,
      );

      if (result && result.runtimeRevision) {
        app.serverWorkbookRevision = String(result.runtimeRevision || '');
      }
      clearUncomputedMonitorFailure(app);
      if (result && result.documentRevision) {
        if (
          app.storage &&
          app.storage.storage &&
          typeof app.storage.storage.setDocumentRevision === 'function'
        ) {
          app.storage.storage.setDocumentRevision(
            String(result.documentRevision || ''),
          );
        }
      }
      var refreshChangedCellIds = normalizeChangedCellIds(
        result && result.changedCellIds,
      );
      var appliedRefreshPatch = false;
      if (refreshPatch) {
        appliedRefreshPatch = applyServerRuntimePatch(
          app,
          activeSheetId,
          refreshPatch,
        );
      }
      if (
        refreshChangedCellIds.length &&
        typeof app.ensureGridCapacityForCellIds === 'function'
      ) {
        app.ensureGridCapacityForCellIds(refreshChangedCellIds);
      }
      var changedCellIds =
        result && Array.isArray(result.changedCellIds) && result.changedCellIds.length
          ? result.changedCellIds
          : hintedChangedCellIds;
      var renderCellIds = mergeComputeResultRenderCellIds(
        changedCellIds,
        refreshPatch,
        hintedChangedCellIds,
      );

      if (appliedRefreshPatch) {
        renderChangedCellIds(app, renderCellIds);
        return result;
      }
      if (refreshChangedCellIds.length || refreshPatch) {
        return fetchAndApplyFullWorkbookSnapshot(app).then(function () {
          return result;
        });
      }

      var renderTargets = getRenderTargetsForComputeResult(
        app,
        renderCellIds,
        false,
      );
      renderTargets.forEach(function (input) {
        try {
          applyComputedCellRender(app, input, {
            showFormulas: app.displayMode === 'formulas',
            raw: app.getRawCellValue(input.id),
            storedDisplay: app.storage.getCellDisplayValue(
              app.activeSheetId,
              input.id,
            ),
            storedComputed: app.storage.getCellComputedValue(
              app.activeSheetId,
              input.id,
            ),
            cellState: app.storage.getCellState(app.activeSheetId, input.id),
            errorHint: app.storage.getCellError(app.activeSheetId, input.id),
            generatedBy: app.storage.getGeneratedCellSource(
              app.activeSheetId,
              input.id,
            ),
          });
        } catch (e) {
          clearComputedCellRenderState(input, app);
        }
      });
      if (renderTargets.length) {
        var layoutOptions = buildDirtyLayoutOptions(renderTargets);
        updateWrappedRowHeights(app, layoutOptions);
        applyRightOverflowText(app, layoutOptions);
        rerenderAttachmentTargets(app, renderTargets);
      }
      syncFormulaBarWithActiveCell(app);
      if (typeof app.syncEditorOverlay === 'function') app.syncEditorOverlay();
      app.syncAIModeUI();
      app.applyDependencyHighlight();
      app.renderReportLiveValues();
      return result;
    })
    .catch(function (error) {
      if (isComputeConflictRpcError(error)) {
        return handleComputeConflict(app, {
          forceRefreshAI: forceRefreshAI,
          targetCellIds: hintedChangedCellIds,
        });
      }
      console.error('[sheet] refreshVisibleSheetFromServer failed', error);
      recordUncomputedMonitorFailure(app, error);
      return null;
    })
    .finally(function () {
      if (
        requestCache.refreshVisibleSheetRequest &&
        requestCache.refreshVisibleSheetRequest.signature === requestSignature
      ) {
        requestCache.refreshVisibleSheetRequest = null;
      }
    });
  requestCache.refreshVisibleSheetRequest = {
    signature: requestSignature,
    promise: requestPromise,
  };
  return requestPromise;
}

export { applyRightOverflowText, measureOutputRequiredWidth };
export { getRenderTargetsForComputeResult, mergeComputeResultRenderCellIds };

function needsFormulaRecompute(app, sheetId, input, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var cellId = String(
    (input && typeof input === 'object' ? input.id : input) || '',
  ).toUpperCase();
  if (!app || !sheetId || !cellId) return false;
  var raw =
    app.storage && typeof app.storage.getCellValue === 'function'
      ? String(app.storage.getCellValue(sheetId, cellId) || '')
      : app.getRawCellValue(cellId);
  var meta =
    app && typeof app.getCellMeta === 'function' ? app.getCellMeta(cellId) : null;
  var aiResultMode = getAIResultMode(raw, meta);
  if (
    !raw ||
    (!aiResultMode &&
      !isAIFormula(raw, meta) &&
      raw.charAt(0) !== '=')
  ) {
    return false;
  }
  var isExplicitAsync =
    app &&
    typeof app.isExplicitAsyncFormulaRaw === 'function' &&
    app.isExplicitAsyncFormulaRaw(raw);
  var state = normalizeCellStatusCode(
    app.storage.getCellState(sheetId, cellId),
    CELL_STATUSES.EMPTY,
  );
  if (
    opts.ignoreAsyncPending &&
    (isExplicitAsync || aiResultMode) &&
    (state === CELL_STATUSES.PENDING || state === CELL_STATUSES.STALE)
  ) {
    return false;
  }
  if (state === CELL_STATUSES.PENDING || state === CELL_STATUSES.STALE) return true;
  if (state === CELL_STATUSES.RESOLVED) return false;
  var display = String(app.storage.getCellDisplayValue(sheetId, cellId) || '');
  if (
    opts.ignoreAsyncPending &&
    isExplicitAsync &&
    isRuntimePendingPlaceholder(display)
  ) {
    return false;
  }
  if (!display.trim()) return true;
  var output =
    input && input.parentElement
      ? input.parentElement.querySelector('.cell-output')
      : null;
  var shown = output ? String(output.textContent || '').trim() : '';
  if (opts.ignoreAsyncPending && isExplicitAsync && shown === '...') {
    return false;
  }
  if (shown === '...') return true;
  return false;
}

export function hasUncomputedCells(app) {
  return collectUncomputedCellIds(app).length > 0;
}

function collectUncomputedCellIds(app) {
  if (app.isReportActive()) return [];
  var sheetId =
    typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId;
  var ignoreAsyncPending = !!(app && app.serverPushEventsEnabled);
  var formulaCellIds = collectFormulaCellIds(app, sheetId);
  var mountedInputById = {};
  var mountedInputs = Array.isArray(app.inputs) ? app.inputs : [];
  for (var mountedIndex = 0; mountedIndex < mountedInputs.length; mountedIndex++) {
    var mountedInput = mountedInputs[mountedIndex];
    if (!mountedInput || !mountedInput.id) continue;
    mountedInputById[String(mountedInput.id).toUpperCase()] = mountedInput;
  }
  var cellIds = [];
  for (var i = 0; i < formulaCellIds.length; i++) {
    var cellId = formulaCellIds[i];
    if (
      needsFormulaRecompute(app, sheetId, mountedInputById[cellId] || cellId, {
        ignoreAsyncPending: ignoreAsyncPending,
      })
    ) {
      cellIds.push(cellId);
    }
  }
  return cellIds;
}

function buildUncomputedMonitorSignature(app, cellIds) {
  var sheetId =
    typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId;
  return JSON.stringify({
    sheetId: String(sheetId || ''),
    cellIds: Array.isArray(cellIds) ? cellIds.slice().sort() : [],
  });
}

function scheduleUncomputedCheck(app) {
  if (!app || typeof window === 'undefined') return;
  if (app.uncomputedMonitorId && typeof window.clearTimeout === 'function') {
    window.clearTimeout(app.uncomputedMonitorId);
    app.uncomputedMonitorId = null;
  }
  var baseDelayMs = Math.max(250, Number(app.uncomputedMonitorMs) || 2000);
  var blockedUntil = Number(app.uncomputedMonitorBlockedUntil || 0);
  var delayMs = baseDelayMs;
  if (blockedUntil > Date.now()) {
    delayMs = Math.max(baseDelayMs, blockedUntil - Date.now());
  }
  app.uncomputedMonitorId = window.setTimeout(function () {
    app.uncomputedMonitorId = null;
    if (!app.backgroundComputeEnabled) {
      scheduleUncomputedCheck(app);
      return;
    }
    if (app.bulkRecomputeActive) {
      scheduleUncomputedCheck(app);
      return;
    }
    if (app.hasActiveEditSession && app.hasActiveEditSession()) {
      scheduleUncomputedCheck(app);
      return;
    }
    if (!app.serverPushEventsEnabled && app.aiService.hasInFlightWork()) {
      scheduleUncomputedCheck(app);
      return;
    }
    var uncomputedCellIds = collectUncomputedCellIds(app);
    if (!uncomputedCellIds.length) {
      clearUncomputedMonitorFailure(app);
      clearUncomputedMonitorRepeatBackoff(app);
      scheduleUncomputedCheck(app);
      return;
    }
    var hasPendingPersistence = !!(
      app &&
      typeof app.hasPendingPersistence === 'function' &&
      app.hasPendingPersistence()
    );
    if (hasPendingPersistence) {
      scheduleUncomputedCheck(app);
      return;
    }
    var uncomputedSignature = buildUncomputedMonitorSignature(app, uncomputedCellIds);
    if (
      app.serverPushEventsEnabled &&
      uncomputedSignature === String(app.uncomputedMonitorLastSignature || '') &&
      Number(app.uncomputedMonitorBlockedUntil || 0) > Date.now()
    ) {
      scheduleUncomputedCheck(app);
      return;
    }
    var refreshPromise = null;
    refreshPromise = requestRecompute(app, {
      reason: 'monitor',
      preferServerRefresh: true,
      computeOptions: {
        bypassPendingEdit: true,
        forceRefreshAI: false,
        skipExpectedRevision: true,
        targetCellIds: uncomputedCellIds,
      },
    });
    var refreshFailed = false;
    Promise.resolve(refreshPromise)
      .catch(function (error) {
        refreshFailed = true;
        recordUncomputedMonitorFailure(app, error);
        return null;
      })
      .finally(function () {
        if (app.serverPushEventsEnabled && !refreshFailed) {
          var remainingCellIds = collectUncomputedCellIds(app);
          var remainingSignature = buildUncomputedMonitorSignature(app, remainingCellIds);
          if (remainingCellIds.length && remainingSignature === uncomputedSignature) {
            recordUncomputedMonitorRepeat(app, uncomputedSignature);
          } else {
            clearUncomputedMonitorRepeatBackoff(app);
          }
        }
        scheduleUncomputedCheck(app);
      });
  }, delayMs);
}

export function startUncomputedMonitor(app) {
  scheduleUncomputedCheck(app);
}
