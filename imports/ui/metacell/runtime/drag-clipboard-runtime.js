import {
  clearFillRangeHighlight,
  finishFillDrag,
  finishSelectionDrag,
  highlightFillRange,
  onFillDragMove,
  onSelectionDragMove,
  startFillDrag,
  startSelectionDrag,
  syncMentionPreviewToUi,
} from './drag-selection-runtime.js';
import {
  resolveSelectionSourceCellId,
  resolveSelectionSourceCellIds,
} from './selection-source-runtime.js';
import { getSelectionRangeState } from './selection-range-facade.js';
import {
  getLoadedDebugRuntime,
  loadDebugRuntime,
} from './debug-runtime-loader.js';
import {
  buildSelectiveTargetCellIds,
  requestRecompute,
} from './command-recompute-facade.js';
import { applyActiveSourceCellEdit } from './source-edit-facade.js';
import { readClipboardText, writeClipboardText } from './browser-runtime.js';
import { isAIFormula } from '../../../lib/ai-formula.js';

export {
  clearFillRangeHighlight,
  finishFillDrag,
  finishSelectionDrag,
  highlightFillRange,
  onFillDragMove,
  onSelectionDragMove,
  startFillDrag,
  startSelectionDrag,
  syncMentionPreviewToUi,
};

function getActiveCellId(app) {
  return typeof app.getSelectionActiveCellId === 'function'
    ? app.getSelectionActiveCellId()
    : String(app.activeCellId || '').toUpperCase();
}

function transformFilledFormula(app, rawValue, rowOffset, colOffset) {
  var raw = String(rawValue == null ? '' : rawValue);
  if (!shouldShiftFormulaReferences(raw)) return raw;
  if (!app || typeof app.shiftFormulaReferences !== 'function') return raw;
  return app.shiftFormulaReferences(raw, rowOffset, colOffset);
}

function shouldShiftFormulaReferences(rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  if (
    !raw ||
    (raw.charAt(0) !== '=' &&
      !isAIFormula(raw, null) &&
      !/(^|[^@A-Za-z0-9_])@@?[A-Z]+[0-9]+\b/.test(raw))
  ) {
    return false;
  }
  return true;
}

function applyFillValueToCell(app, state, cellId, rawValue) {
  var normalizedCellId = String(cellId || '').toUpperCase();
  if (!normalizedCellId) return;
  if (
    typeof app.isCellLocked === 'function' &&
    app.isCellLocked(normalizedCellId)
  ) {
    state.blocked[normalizedCellId] = true;
    return;
  }
  if (!state.hasCapturedHistory) {
    app.captureHistorySnapshot(state.historyLabel + ':' + app.activeSheetId);
    state.hasCapturedHistory = true;
  }
  applyActiveSourceCellEdit(app, {
    cellId: normalizedCellId,
    rawValue: rawValue,
    alert: false,
  });
  state.changed[normalizedCellId] = true;
}

function finishFillOperation(app, state) {
  var blockedIds = Object.keys(state.blocked);
  if (blockedIds.length && typeof app.showLockedCellsNotice === 'function') {
    app.showLockedCellsNotice(blockedIds);
  }
  var changedIds = Object.keys(state.changed);
  if (!changedIds.length) return false;
  var activeCellId = String(getActiveCellId(app) || '');
  if (activeCellId && state.changed[activeCellId]) {
    app.syncActiveEditorValue(app.getRawCellValue(activeCellId));
  }
  app.aiService.notifyActiveCellChanged();
  if (typeof app.renderCurrentSheetFromStorage === 'function') {
    app.renderCurrentSheetFromStorage();
  }
  requestRecompute(app, {
    reason: state.reason,
    localMutation: true,
    computeOptions: {
      targetCellIds: buildSelectiveTargetCellIds(app, changedIds),
    },
  });
  return true;
}

function createFillState(reason, historyLabel) {
  return {
    blocked: {},
    changed: {},
    hasCapturedHistory: false,
    historyLabel: historyLabel,
    reason: reason,
  };
}

export function getSelectionStartCellId(app) {
  var selectionRange = getSelectionRangeState(app);
  if (selectionRange) {
    return app.formatCellId(
      selectionRange.startCol,
      selectionRange.startRow,
    );
  }
  return getActiveCellId(app) || (app.activeInput ? app.activeInput.id : null);
}

export function getSelectedCellIds(app) {
  var selectionRange = getSelectionRangeState(app);
  var activeCellId = getActiveCellId(app);
  if (!selectionRange) {
    return activeCellId
      ? [activeCellId]
      : app.activeInput
        ? [app.activeInput.id]
        : [];
  }
  var ids = [];
  for (var row = selectionRange.startRow; row <= selectionRange.endRow; row++) {
    for (var col = selectionRange.startCol; col <= selectionRange.endCol; col++) {
      ids.push(app.formatCellId(col, row));
    }
  }
  return ids;
}

export function clearCopiedRangeHighlight(app) {
  if (!app || !Array.isArray(app.copiedRangeCellIds)) {
    if (app) app.copiedRangeCellIds = [];
    return false;
  }
  var cleared = false;
  for (var i = 0; i < app.copiedRangeCellIds.length; i++) {
    var cellId = String(app.copiedRangeCellIds[i] || '').toUpperCase();
    var input =
      typeof app.getCellInput === 'function'
        ? app.getCellInput(cellId)
        : app.inputById && app.inputById[cellId];
    if (input && input.parentElement && input.parentElement.classList) {
      input.parentElement.classList.remove('copied-range');
      cleared = true;
    }
  }
  app.copiedRangeCellIds = [];
  return cleared;
}

export function highlightCopiedRange(app, cellIds) {
  if (!app) return;
  clearCopiedRangeHighlight(app);
  var ids = Array.isArray(cellIds) ? cellIds : [];
  var copiedIds = [];
  for (var i = 0; i < ids.length; i++) {
    var cellId = String(ids[i] || '').toUpperCase();
    if (!cellId) continue;
    var input =
      typeof app.getCellInput === 'function'
        ? app.getCellInput(cellId)
        : app.inputById && app.inputById[cellId];
    if (!input || !input.parentElement || !input.parentElement.classList) {
      continue;
    }
    input.parentElement.classList.add('copied-range');
    copiedIds.push(cellId);
  }
  app.copiedRangeCellIds = copiedIds;
}

export function copySelectedRangeToClipboard(app) {
  var text = getSelectedRangeText(app);
  if (!text) return;
  var copiedCellIds = getSelectedCellIds(app);
  app.internalClipboardState = {
    text: text,
    sourceStartCellId: String(getSelectionStartCellId(app) || '').toUpperCase(),
    sourceCellIds: copiedCellIds.map(function (cellId) {
      return String(cellId || '').toUpperCase();
    }),
  };
  highlightCopiedRange(app, copiedCellIds);
  var focusedElement = document.activeElement;
  writeClipboardText(text).then(function (copied) {
    if (!copied) {
      copyTextFallback(app, text, focusedElement);
    }
  });
}

export function getSelectedRangeDebugText(app) {
  var runtime = getLoadedDebugRuntime();
  if (!runtime) {
    void loadDebugRuntime();
    return '';
  }
  return runtime.getSelectedRangeDebugText(app);
}

export function copySelectedRangeDebugToClipboard(app) {
  loadDebugRuntime().then(function (runtime) {
    runtime.copySelectedRangeDebugToClipboard(app, copyTextFallback);
  });
}

export function pasteFromClipboard(app) {
  var activeInput =
    typeof app.getActiveCellInput === 'function'
      ? app.getActiveCellInput()
      : app.activeInput || null;
  var tryTextPaste = function () {
    readClipboardText().then(function (text) {
      applyPastedText(app, String(text || ''));
    });
  };
  if (
    activeInput &&
    typeof app.pasteAttachmentFromSystemClipboard === 'function'
  ) {
    app
      .pasteAttachmentFromSystemClipboard(activeInput)
      .then(function (handled) {
        if (handled) return;
        tryTextPaste();
      })
      .catch(function () {
        tryTextPaste();
      });
    return;
  }
  tryTextPaste();
}

export function cutSelectedRangeToClipboard(app) {
  var text = getSelectedRangeText(app);
  if (!text) return;
  copySelectedRangeToClipboard(app);
  app.clearSelectedCells();
}

export function getSelectedRangeText(app) {
  var ids = getSelectedCellIds(app);
  if (!ids.length) return '';
  var rows = [];
  var selectionRange = getSelectionRangeState(app);
  if (selectionRange) {
    for (var row = selectionRange.startRow; row <= selectionRange.endRow; row++) {
      var cols = [];
      for (var col = selectionRange.startCol; col <= selectionRange.endCol; col++) {
        var cellId = app.formatCellId(col, row);
        cols.push(app.getRawCellValue(cellId));
      }
      rows.push(cols.join('\t'));
    }
  } else {
    rows.push(app.getRawCellValue(ids[0]));
  }
  return rows.join('\n');
}

export function copyTextFallback(app, text, previouslyFocused) {
  var fallback = document.createElement('textarea');
  fallback.value = text;
  document.body.appendChild(fallback);
  fallback.select();
  document.execCommand('copy');
  fallback.remove();
  if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
    previouslyFocused.focus();
  } else if (typeof app.focusActiveEditor === 'function') {
    app.focusActiveEditor();
  }
}

export function applyPastedText(app, text) {
  var startCellId = getSelectionStartCellId(app);
  if (!startCellId) {
    clearCopiedRangeHighlight(app);
    return;
  }
  var start = app.parseCellId(startCellId);
  if (!start) {
    clearCopiedRangeHighlight(app);
    return;
  }
  var clipboardState =
    app && app.internalClipboardState && typeof app.internalClipboardState === 'object'
      ? app.internalClipboardState
      : null;
  var sourceStartCellId =
    clipboardState && String(clipboardState.text || '') === String(text || '')
      ? String(clipboardState.sourceStartCellId || '').toUpperCase()
      : '';
  var sourceStart = sourceStartCellId ? app.parseCellId(sourceStartCellId) : null;
  var pasteOffsetRow =
    sourceStart && Number.isFinite(sourceStart.row) ? start.row - sourceStart.row : 0;
  var pasteOffsetCol =
    sourceStart && Number.isFinite(sourceStart.col) ? start.col - sourceStart.col : 0;
  var transformPastedValue = function (rawValue, targetCellId, sourceCellId) {
    var raw = String(rawValue == null ? '' : rawValue);
    if (!raw || !sourceStart) return raw;
    if (!shouldShiftFormulaReferences(raw)) return raw;
    if (!app || typeof app.shiftFormulaReferences !== 'function') return raw;
    var target = targetCellId ? app.parseCellId(targetCellId) : null;
    var source = sourceCellId ? app.parseCellId(sourceCellId) : sourceStart;
    var rowOffset =
      target &&
      source &&
      Number.isFinite(target.row) &&
      Number.isFinite(source.row)
        ? target.row - source.row
        : pasteOffsetRow;
    var colOffset =
      target &&
      source &&
      Number.isFinite(target.col) &&
      Number.isFinite(source.col)
        ? target.col - source.col
        : pasteOffsetCol;
    return app.shiftFormulaReferences(raw, rowOffset, colOffset);
  };

  var rows = String(text || '')
    .replace(/\r/g, '')
    .split('\n');
  if (!rows.length) {
    clearCopiedRangeHighlight(app);
    return;
  }
  var matrix = rows.map((row) => row.split('\t'));
  var changed = {};
  var blocked = {};
  var hasCapturedHistory = false;

  var applyIfEditable = function (cellId, rawValue) {
    var normalizedCellId = String(cellId || '').toUpperCase();
    if (
      typeof app.isCellLocked === 'function' &&
      app.isCellLocked(normalizedCellId)
    ) {
      blocked[normalizedCellId] = true;
      return;
    }
    if (!hasCapturedHistory) {
      app.captureHistorySnapshot('paste:' + app.activeSheetId);
      hasCapturedHistory = true;
    }
    applyActiveSourceCellEdit(app, {
      cellId: normalizedCellId,
      rawValue: rawValue,
      alert: false,
    });
    changed[normalizedCellId] = true;
  };

  var selectionRange = getSelectionRangeState(app);
  if (selectionRange && matrix.length === 1 && matrix[0].length === 1) {
    for (
      var r = selectionRange.startRow;
      r <= selectionRange.endRow;
      r++
    ) {
      for (
        var c = selectionRange.startCol;
        c <= selectionRange.endCol;
        c++
      ) {
        var cellId = app.formatCellId(c, r);
        if (
          typeof app.getCellInput === 'function'
            ? app.getCellInput(cellId)
            : app.inputById[cellId]
        ) {
          applyIfEditable(
            cellId,
            transformPastedValue(matrix[0][0], cellId),
          );
        }
      }
    }
  } else {
    for (var rowIndex = 0; rowIndex < matrix.length; rowIndex++) {
      for (var colIndex = 0; colIndex < matrix[rowIndex].length; colIndex++) {
        var targetCellId = app.formatCellId(
          start.col + colIndex,
          start.row + rowIndex,
        );
        if (
          !(
            typeof app.getCellInput === 'function'
              ? app.getCellInput(targetCellId)
              : app.inputById[targetCellId]
          )
        )
          continue;
        applyIfEditable(
          targetCellId,
          transformPastedValue(
            matrix[rowIndex][colIndex],
            targetCellId,
            sourceStart
              ? app.formatCellId(
                  sourceStart.col + colIndex,
                  sourceStart.row + rowIndex,
                )
              : '',
          ),
        );
      }
    }
  }

  var blockedIds = Object.keys(blocked);
  if (blockedIds.length && typeof app.showLockedCellsNotice === 'function') {
    app.showLockedCellsNotice(blockedIds);
  }
  if (!Object.keys(changed).length) {
    clearCopiedRangeHighlight(app);
    return;
  }

  var activeCellId = String(getActiveCellId(app) || '');
  if (activeCellId && changed[activeCellId]) {
    app.syncActiveEditorValue(app.getRawCellValue(activeCellId));
  }

  app.aiService.notifyActiveCellChanged();
  if (typeof app.renderCurrentSheetFromStorage === 'function') {
    app.renderCurrentSheetFromStorage();
  }
  requestRecompute(app, {
    reason: 'paste',
    localMutation: true,
    computeOptions: {
      targetCellIds: buildSelectiveTargetCellIds(
        app,
        Object.keys(changed || {}),
      ),
    },
  });
  clearCopiedRangeHighlight(app);
}

export function clearSelectedCells(app) {
  var ids = getSelectedCellIds(app);
  var activeCellId = String(getActiveCellId(app) || '');
  if (!ids.length && activeCellId) {
    ids = [activeCellId];
  } else if (!ids.length && app.activeInput) {
    ids = [app.activeInput.id];
  }
  if (!ids.length) return;
  var sourceIds = resolveSelectionSourceCellIds(app, ids);
  if (!sourceIds.length) return;
  var unlockedSourceIds = [];
  var lockedSourceIds = [];
  for (var i = 0; i < sourceIds.length; i++) {
    var candidateId = String(sourceIds[i] || '').toUpperCase();
    if (
      typeof app.isCellLocked === 'function' &&
      app.isCellLocked(candidateId)
    ) {
      lockedSourceIds.push(candidateId);
    } else {
      unlockedSourceIds.push(candidateId);
    }
  }
  if (lockedSourceIds.length && typeof app.showLockedCellsNotice === 'function') {
    app.showLockedCellsNotice(lockedSourceIds);
  }
  if (!unlockedSourceIds.length) return;
  app.captureHistorySnapshot('clear:' + app.activeSheetId);

  for (var i = 0; i < unlockedSourceIds.length; i++) {
    var sourceCellId = String(unlockedSourceIds[i] || '').toUpperCase();
    var previousRaw = String(app.getRawCellValue(sourceCellId) || '');
    if (
      previousRaw &&
      typeof app.clearGeneratedResultCellsForSource === 'function' &&
      app.isGeneratedAIResultSourceRaw(previousRaw)
    ) {
      app.clearGeneratedResultCellsForSource(
        app.activeSheetId,
        sourceCellId,
        previousRaw,
      );
    }
    if (typeof app.setCellSchedule === 'function') {
      app.setCellSchedule(sourceCellId, null);
    }
    applyActiveSourceCellEdit(app, {
      cellId: sourceCellId,
      rawValue: '',
      alert: false,
    });
  }

  var activeSourceCellId = resolveSelectionSourceCellId(app, activeCellId);
  if (activeSourceCellId && unlockedSourceIds.indexOf(activeSourceCellId) !== -1) {
    app.syncActiveEditorValue('');
  }

  app.aiService.notifyActiveCellChanged();
  app.renderCurrentSheetFromStorage();
  requestRecompute(app, {
    reason: 'clear',
    localMutation: true,
    computeOptions: {
      targetCellIds: buildSelectiveTargetCellIds(app, unlockedSourceIds),
    },
  });
}

export function fillSelectedRangeDown(app) {
  var selectionRange = getSelectionRangeState(app);
  if (!selectionRange || selectionRange.startRow >= selectionRange.endRow) {
    return false;
  }
  var state = createFillState('fill-down', 'fill-down');
  for (var row = selectionRange.startRow + 1; row <= selectionRange.endRow; row++) {
    for (var col = selectionRange.startCol; col <= selectionRange.endCol; col++) {
      var sourceCellId = app.formatCellId(col, selectionRange.startRow);
      var targetCellId = app.formatCellId(col, row);
      var targetInput =
        typeof app.getCellInput === 'function'
          ? app.getCellInput(targetCellId)
          : app.inputById[targetCellId];
      if (!targetInput) continue;
      var rowOffset = row - selectionRange.startRow;
      var rawValue = transformFilledFormula(
        app,
        app.getRawCellValue(sourceCellId),
        rowOffset,
        0,
      );
      applyFillValueToCell(app, state, targetCellId, rawValue);
    }
  }
  return finishFillOperation(app, state);
}

export function fillSelectedRangeRight(app) {
  var selectionRange = getSelectionRangeState(app);
  if (!selectionRange || selectionRange.startCol >= selectionRange.endCol) {
    return false;
  }
  var state = createFillState('fill-right', 'fill-right');
  for (var row = selectionRange.startRow; row <= selectionRange.endRow; row++) {
    for (var col = selectionRange.startCol + 1; col <= selectionRange.endCol; col++) {
      var sourceCellId = app.formatCellId(selectionRange.startCol, row);
      var targetCellId = app.formatCellId(col, row);
      var targetInput =
        typeof app.getCellInput === 'function'
          ? app.getCellInput(targetCellId)
          : app.inputById[targetCellId];
      if (!targetInput) continue;
      var colOffset = col - selectionRange.startCol;
      var rawValue = transformFilledFormula(
        app,
        app.getRawCellValue(sourceCellId),
        0,
        colOffset,
      );
      applyFillValueToCell(app, state, targetCellId, rawValue);
    }
  }
  return finishFillOperation(app, state);
}
