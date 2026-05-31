import { requestRecompute } from './command-recompute-facade.js';
import { resolveAttachmentFromStoredValues } from './attachment-cell-facade.js';
import {
  CELL_ARTIFACT_LIFECYCLES,
  CELL_EXECUTION_STATES,
  getAttachmentLifecycle,
  resolveCellRuntimeState,
} from './cell-ui-projection-runtime.js';
import {
  CELL_STATUSES,
  isRuntimePendingPlaceholder,
  normalizeCellStatusCode,
} from '../../../lib/cell-state.js';

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String((app && app.activeSheetId) || '');
}

function pushUniqueCellId(target, cellId) {
  var normalized = String(cellId || '').trim().toUpperCase();
  if (!normalized) return;
  if (target.indexOf(normalized) === -1) target.push(normalized);
}

function getCandidateInputs(app, options) {
  if (!app) return [];
  var opts = options && typeof options === 'object' ? options : {};
  if (opts.includeDetached === false && typeof app.getMountedInputs === 'function') {
    return app.getMountedInputs() || [];
  }
  return Array.isArray(app.inputs) ? app.inputs : [];
}

function isFormulaLikeCell(app, cellId, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  if (!raw.trim()) return false;
  if (app && typeof app.isFormulaLikeRawValue === 'function') {
    try {
      if (app.isFormulaLikeRawValue(raw)) return true;
    } catch (_error) {}
  }
  if (app && typeof app.isExplicitAsyncFormulaRaw === 'function') {
    try {
      if (app.isExplicitAsyncFormulaRaw(raw)) return true;
    } catch (_error) {}
  }
  return raw.charAt(0) === '=';
}

function isPendingAttachment(app, rawValue, computedValue, displayValue) {
  var attachment = resolveAttachmentFromStoredValues(
    app,
    rawValue,
    computedValue,
    displayValue,
  );
  return getAttachmentLifecycle(attachment) === CELL_ARTIFACT_LIFECYCLES.PENDING;
}

function readOutputText(input) {
  if (!input) return '';
  var parent = input.parentElement || null;
  var output =
    parent && typeof parent.querySelector === 'function'
      ? parent.querySelector('.cell-output')
      : typeof input.querySelector === 'function'
        ? input.querySelector('.cell-output')
        : null;
  return output ? String(output.textContent || '').trim() : '';
}

export function isCellNonFinalForTargetedRetry(app, sheetId, cellId, input) {
  if (!app || !app.storage || !sheetId || !cellId) return false;
  var raw =
    typeof app.storage.getCellValue === 'function'
      ? app.storage.getCellValue(sheetId, cellId)
      : typeof app.getRawCellValue === 'function'
        ? app.getRawCellValue(cellId)
        : '';
  var computed =
    typeof app.storage.getCellComputedValue === 'function'
      ? app.storage.getCellComputedValue(sheetId, cellId)
      : '';
  var display =
    typeof app.storage.getCellDisplayValue === 'function'
      ? app.storage.getCellDisplayValue(sheetId, cellId)
      : '';
  var state = normalizeCellStatusCode(
    typeof app.storage.getCellState === 'function'
      ? app.storage.getCellState(sheetId, cellId)
      : '',
    CELL_STATUSES.EMPTY,
  );
  var error =
    typeof app.storage.getCellError === 'function'
      ? String(app.storage.getCellError(sheetId, cellId) || '').trim()
      : '';
  var meta =
    typeof app.storage.getCellMeta === 'function'
      ? app.storage.getCellMeta(sheetId, cellId)
      : typeof app.getCellMeta === 'function'
        ? app.getCellMeta(cellId)
        : null;
  var runtimeState = resolveCellRuntimeState(app, sheetId, cellId, {
    rawValue: raw,
    displayValue: display,
    computedValue: computed,
    cellState: state,
    errorHint: error,
  });
  var runStatus = runtimeState.runStatus;
  if (state === CELL_STATUSES.FAILED || error) {
    return !!(runStatus && runStatus.recoverable === true);
  }
  if (runtimeState.artifactState === CELL_ARTIFACT_LIFECYCLES.PENDING) return true;
  if (
    runtimeState.executionState === CELL_EXECUTION_STATES.RUNNING ||
    runtimeState.executionState === CELL_EXECUTION_STATES.STALE ||
    runtimeState.executionState === CELL_EXECUTION_STATES.WAITING_DEPENDENCIES
  ) {
    return true;
  }
  if (isPendingAttachment(app, raw, computed, display)) return true;

  var rawText = String(raw == null ? '' : raw);
  if (!isFormulaLikeCell(app, cellId, rawText)) return false;
  if (state === CELL_STATUSES.RESOLVED) return false;

  var displayText = String(display == null ? '' : display).trim();
  var computedText = String(computed == null ? '' : computed).trim();
  var outputText = readOutputText(input);
  if (
    isRuntimePendingPlaceholder(displayText) ||
    isRuntimePendingPlaceholder(computedText) ||
    isRuntimePendingPlaceholder(outputText)
  ) {
    return true;
  }
  return !displayText && !computedText;
}

export function collectTargetedRetryCellIds(app, options) {
  var sheetId = getVisibleSheetId(app);
  if (!app || !sheetId) return [];
  var candidates = getCandidateInputs(app, options);
  var cellIds = [];
  for (var i = 0; i < candidates.length; i++) {
    var input = candidates[i];
    var cellId = String((input && input.id) || '').trim().toUpperCase();
    if (!cellId) continue;
    if (isCellNonFinalForTargetedRetry(app, sheetId, cellId, input)) {
      pushUniqueCellId(cellIds, cellId);
    }
  }
  var activeCellId = String(
    (app.activeInput && app.activeInput.id) || app.activeCellId || '',
  ).toUpperCase();
  if (
    activeCellId &&
    isCellNonFinalForTargetedRetry(app, sheetId, activeCellId, null)
  ) {
    pushUniqueCellId(cellIds, activeCellId);
  }
  return cellIds;
}

export function runTargetedStuckCellRetry(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return { targetCellIds: [], dispatched: false };
  if (app.hasUnsavedFormulaBarEdit && app.hasUnsavedFormulaBarEdit()) {
    app.commitFormulaBarValue();
  }
  var targetCellIds = collectTargetedRetryCellIds(app, opts);
  if (!targetCellIds.length) {
    return { targetCellIds: [], dispatched: false };
  }
  var recompute = function () {
    return requestRecompute(app, {
      reason: 'manual-retry',
      preferServerRefresh: true,
      computeOptions: {
        bypassPendingEdit: true,
        skipExpectedRevision: true,
        forceRefreshAI: opts.forceRefreshAI === true,
        targetCellIds: targetCellIds,
      },
    });
  };
  var repairRequest = null;
  if (opts.serverRepair !== false && typeof app.repairStuckCellsOnServer === 'function') {
    repairRequest = Promise.resolve(
      app.repairStuckCellsOnServer(getVisibleSheetId(app), targetCellIds, {
        cancelActiveJobs: opts.cancelActiveJobs === true,
        staleAfterMs: opts.staleAfterMs,
      }),
    ).catch(function () {
      return null;
    });
  }
  var request = repairRequest
    ? repairRequest.then(function () {
        return recompute();
      })
    : recompute();
  return {
    targetCellIds: targetCellIds,
    dispatched: request !== false,
    request: request,
  };
}
