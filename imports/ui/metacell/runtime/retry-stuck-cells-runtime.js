import { requestRecompute } from './command-recompute-facade.js';
import { resolveAttachmentFromStoredValues } from './attachment-cell-facade.js';
import { deriveCellRunStatus } from './cell-run-status.js';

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
  return !!(
    attachment &&
    (attachment.pending === true || attachment.converting === true)
  );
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
  var state =
    typeof app.storage.getCellState === 'function'
      ? String(app.storage.getCellState(sheetId, cellId) || '').trim()
      : '';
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
  var runStatus = deriveCellRunStatus(app, sheetId, cellId, {
    raw: raw,
    cellMeta: meta,
    cellState: state,
    errorHint: error,
    displayValue: display,
    computedValue: computed,
    isFormula: isFormulaLikeCell(app, cellId, raw),
  });
  if (state === 'error' || error) {
    return !!(runStatus && runStatus.recoverable === true);
  }
  if (isPendingAttachment(app, raw, computed, display)) return true;
  if (state === 'pending' || state === 'stale') return true;

  var rawText = String(raw == null ? '' : raw);
  if (!isFormulaLikeCell(app, cellId, rawText)) return false;
  if (state === 'resolved') return false;

  var displayText = String(display == null ? '' : display).trim();
  var computedText = String(computed == null ? '' : computed).trim();
  var outputText = readOutputText(input);
  if (displayText === '...' || computedText === '...' || outputText === '...') {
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
