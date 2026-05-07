import {
  getSelectionRangeState,
  setSelectionFillRangeState,
} from './selection-range-facade.js';
import {
  buildSelectiveTargetCellIds,
  requestRecompute,
} from './command-recompute-facade.js';
import { applyActiveSourceCellEdit } from './source-edit-facade.js';
import { buildFormulaBarRawValue } from './formula-bar-display-runtime.js';
import { resolveGridCellInputFromPoint } from './grid-pointer-hit-test-runtime.js';
import { isAIFormula } from '../../../lib/ai-formula.js';

function getActiveCellId(app) {
  return typeof app.getSelectionActiveCellId === 'function'
    ? app.getSelectionActiveCellId()
    : String(app.activeCellId || '').toUpperCase();
}

function resolveSpillSourceInput(app, input) {
  if (!app || !input) return input;
  if (typeof app.getSpillSourceForCell !== 'function') return input;
  var sourceCellId = app.getSpillSourceForCell(app.activeSheetId, input.id);
  if (!sourceCellId || sourceCellId === String(input.id || '').toUpperCase()) {
    return input;
  }
  return (typeof app.getCellInput === 'function'
    ? app.getCellInput(sourceCellId)
    : app.inputById && app.inputById[sourceCellId]) || input;
}

function cloneSelectionRange(range) {
  if (!range) return null;
  return {
    startCol: Number(range.startCol || 0),
    endCol: Number(range.endCol || 0),
    startRow: Number(range.startRow || 0),
    endRow: Number(range.endRow || 0),
  };
}

function publishFillRangeUi(app) {
  if (!app || typeof app.publishUiState !== 'function') return;
  if (app.__fillRangePublishFrame) return;
  var schedule =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : function (callback) {
          return setTimeout(callback, 16);
        };
  app.__fillRangePublishFrame = schedule(function () {
    app.__fillRangePublishFrame = null;
    if (typeof app.publishUiState === 'function') {
      app.publishUiState({ immediate: true });
    }
  });
}

function isParsedCellInRange(parsed, range) {
  if (!parsed || !range) return false;
  return (
    parsed.col >= range.startCol &&
    parsed.col <= range.endCol &&
    parsed.row >= range.startRow &&
    parsed.row <= range.endRow
  );
}

function positiveModulo(value, size) {
  if (!size) return 0;
  return ((value % size) + size) % size;
}

function getFillDragSourceRange(app, fillDrag) {
  if (!app || !fillDrag) return null;
  var range = cloneSelectionRange(fillDrag.sourceRange);
  if (range && range.startCol && range.endCol && range.startRow && range.endRow) {
    return range;
  }
  var source = app.parseCellId(fillDrag.sourceId);
  if (!source) return null;
  return {
    startCol: source.col,
    endCol: source.col,
    startRow: source.row,
    endRow: source.row,
  };
}

function getFillSourceCellId(app, sourceRange, row, col) {
  var width = Math.max(1, sourceRange.endCol - sourceRange.startCol + 1);
  var height = Math.max(1, sourceRange.endRow - sourceRange.startRow + 1);
  var sourceCol =
    sourceRange.startCol + positiveModulo(col - sourceRange.startCol, width);
  var sourceRow =
    sourceRange.startRow + positiveModulo(row - sourceRange.startRow, height);
  return app.formatCellId(sourceCol, sourceRow);
}

function shouldShiftFillReferences(rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  return (
    raw.charAt(0) === '=' ||
    isAIFormula(raw, null) ||
    /(^|[^@A-Za-z0-9_])@@?[A-Z]+[0-9]+\b/.test(raw)
  );
}

function cloneFillCellMeta(app, cellId) {
  if (!app || typeof app.getCellMeta !== 'function') return null;
  var meta = app.getCellMeta(String(cellId || '').toUpperCase());
  if (!meta || typeof meta !== 'object') return { ai: null };
  var aiMeta = meta.ai && typeof meta.ai === 'object' ? meta.ai : null;
  if (!aiMeta) return { ai: null };
  var filters =
    aiMeta.filters && typeof aiMeta.filters === 'object'
      ? { ...aiMeta.filters }
      : null;
  var sort =
    aiMeta.sort && typeof aiMeta.sort === 'object'
      ? {
          column: String(aiMeta.sort.column || ''),
          direction: String(aiMeta.sort.direction || ''),
        }
      : null;
  return {
    ai: {
      resultMode: String(aiMeta.resultMode || ''),
      search: String(aiMeta.search || ''),
      sort: sort,
      filters: filters,
      providerId: String(aiMeta.providerId || ''),
      modelId: String(aiMeta.modelId || ''),
    },
  };
}

function getPointTargetElements(clientX, clientY) {
  if (
    typeof document !== 'undefined' &&
    document &&
    typeof document.elementsFromPoint === 'function'
  ) {
    return document.elementsFromPoint(clientX, clientY) || [];
  }
  if (
    typeof document !== 'undefined' &&
    document &&
    typeof document.elementFromPoint === 'function'
  ) {
    var single = document.elementFromPoint(clientX, clientY);
    return single ? [single] : [];
  }
  return [];
}

function getCellInputFromPoint(app, clientX, clientY, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var resolveSpillSource = opts.resolveSpillSource !== false;
  var pointInput = resolveGridCellInputFromPoint(app, clientX, clientY);
  if (pointInput) {
    return resolveSpillSource ? resolveSpillSourceInput(app, pointInput) : pointInput;
  }
  var elements = getPointTargetElements(clientX, clientY);
  for (var index = 0; index < elements.length; index++) {
    var el = elements[index];
    if (!el || !el.closest) continue;
    var td = el.closest('td');
    if (!td) continue;
    if (app && app.table && td.closest('table') !== app.table) continue;
    var input = td.querySelector('.cell-anchor-input');
    if (!input) continue;
    return resolveSpillSource ? resolveSpillSourceInput(app, input) : input;
  }
  return null;
}

export function clearFillRangeHighlight(app) {
  setSelectionFillRangeState(app, null);
  var iterate =
    typeof app.forEachInput === 'function'
      ? app.forEachInput.bind(app)
      : function (callback) {
          (app.inputs || []).forEach(callback);
        };
  iterate((input) => {
    if (!input || !input.parentElement) return;
    input.parentElement.classList.remove('fill-range');
    input.parentElement.classList.remove('fill-range-overwrite');
  }, { includeDetached: false });
  publishFillRangeUi(app);
}

export function highlightFillRange(app, sourceId, targetId) {
  clearFillRangeHighlight(app);
  var source = app.parseCellId(sourceId);
  var target = app.parseCellId(targetId);
  if (!source || !target) return;
  var sourceRange =
    app.fillDrag &&
    String(app.fillDrag.sourceId || '').toUpperCase() ===
      String(sourceId || '').toUpperCase()
      ? getFillDragSourceRange(app, app.fillDrag)
      : null;
  if (!sourceRange) {
    sourceRange = {
      startCol: source.col,
      endCol: source.col,
      startRow: source.row,
      endRow: source.row,
    };
  }

  var minCol = Math.min(sourceRange.startCol, target.col);
  var maxCol = Math.max(sourceRange.endCol, target.col);
  var minRow = Math.min(sourceRange.startRow, target.row);
  var maxRow = Math.max(sourceRange.endRow, target.row);
  var nextRange = {
    startCol: minCol,
    endCol: maxCol,
    startRow: minRow,
    endRow: maxRow,
    sourceId: String(sourceId || '').toUpperCase(),
    targetId: String(targetId || '').toUpperCase(),
  };
  setSelectionFillRangeState(app, nextRange);
  publishFillRangeUi(app);

  var iterate =
    typeof app.forEachInput === 'function'
      ? app.forEachInput.bind(app)
      : function (callback) {
          (app.inputs || []).forEach(callback);
        };
  iterate((input) => {
    var parsed = app.parseCellId(input.id);
    if (!parsed) return;
    if (parsed.col < minCol || parsed.col > maxCol) return;
    if (parsed.row < minRow || parsed.row > maxRow) return;
    if (isParsedCellInRange(parsed, sourceRange)) return;
    if (!input.parentElement) return;
    input.parentElement.classList.add('fill-range');
    var existingRaw = String(app.getRawCellValue(input.id) || '');
    var existingDisplay = String(
      app.storage.getCellDisplayValue(app.activeSheetId, input.id) || '',
    );
    var generatedBy = String(
      app.storage.getGeneratedCellSource(app.activeSheetId, input.id) || '',
    );
    if (existingRaw || existingDisplay || generatedBy) {
      input.parentElement.classList.add('fill-range-overwrite');
    }
  }, { includeDetached: false });
}

export function startFillDrag(app, sourceInput, event) {
  var sourceParsed = app.parseCellId(sourceInput.id);
  var selectionRange = getSelectionRangeState(app);
  var sourceRange =
    sourceParsed && isParsedCellInRange(sourceParsed, selectionRange)
      ? cloneSelectionRange(selectionRange)
      : null;
  app.setActiveInput(sourceInput);
  app.fillDrag = {
    sourceId: sourceInput.id,
    sourceRaw: app.getRawCellValue(sourceInput.id),
    sourceRange: sourceRange,
    targetId: sourceInput.id,
  };

  var onMove = (moveEvent) => onFillDragMove(app, moveEvent);
  var onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    finishFillDrag(app);
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  onFillDragMove(app, event);
}

export function startSelectionDrag(app, sourceInput, event) {
  if (!sourceInput) return;
  event.preventDefault();
  var startX =
    event && typeof event.clientX === 'number' ? Number(event.clientX) : 0;
  var startY =
    event && typeof event.clientY === 'number' ? Number(event.clientY) : 0;
  var mentionInput = null;
  var activeEditor =
    typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : app.activeInput;
  var activeInput = app.getActiveCellInput
    ? app.getActiveCellInput()
    : app.activeInput;
  if (
    activeInput &&
    app.isEditingCell(activeInput) &&
    app.canInsertFormulaMention(
      String(activeEditor && activeEditor.value != null ? activeEditor.value : ''),
    )
  ) {
    mentionInput =
      app.editorOverlayInput &&
      (typeof app.isEditorElementFocused === 'function'
        ? app.isEditorElementFocused(app.editorOverlayInput)
        : false)
        ? app.editorOverlayInput
        : activeInput;
  } else if (
    (typeof app.isEditorElementFocused === 'function'
      ? app.isEditorElementFocused(app.formulaInput)
      : false) &&
    app.canInsertFormulaMention(app.formulaInput.value)
  ) {
    mentionInput = app.formulaInput;
  }

  app.selectionDrag = {
    anchorId: sourceInput.id,
    targetId: sourceInput.id,
    sourceId: sourceInput.id,
    startX: startX,
    startY: startY,
    activated: false,
    moved: false,
    mentionMode: !!mentionInput,
    mentionInput: mentionInput,
  };

  var onMove = (moveEvent) => onSelectionDragMove(app, moveEvent);
  var onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    finishSelectionDrag(app);
  };

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

export function onSelectionDragMove(app, event) {
  if (!app.selectionDrag) return;
  if (!app.selectionDrag.activated) {
    var moveX =
      event && typeof event.clientX === 'number' ? Number(event.clientX) : 0;
    var moveY =
      event && typeof event.clientY === 'number' ? Number(event.clientY) : 0;
    var deltaX = Math.abs(moveX - Number(app.selectionDrag.startX || 0));
    var deltaY = Math.abs(moveY - Number(app.selectionDrag.startY || 0));
    if (deltaX < 4 && deltaY < 4) return;
    app.selectionDrag.activated = true;
    if (!app.selectionDrag.mentionMode) {
      var sourceInput =
        typeof app.getCellInput === 'function'
          ? app.getCellInput(app.selectionDrag.sourceId)
          : app.inputById
            ? app.inputById[app.selectionDrag.sourceId]
            : null;
      if (sourceInput) app.setActiveInput(sourceInput);
    }
    app.setSelectionAnchor(app.selectionDrag.anchorId);
    app.setSelectionRange(app.selectionDrag.anchorId, app.selectionDrag.anchorId);
    if (app.selectionDrag.mentionMode && app.selectionDrag.mentionInput) {
      app.formulaRefCursorId = app.selectionDrag.anchorId;
      var firstToken = app.buildMentionTokenForSelection(
        app.selectionDrag.anchorId,
        true,
      );
      app.applyFormulaMentionPreview(app.selectionDrag.mentionInput, firstToken);
      syncMentionPreviewToUi(app, app.selectionDrag.mentionInput);
    }
  }
  var input = getCellInputFromPoint(app, event.clientX, event.clientY);
  if (!input) return;

  if (app.selectionDrag.targetId !== input.id) {
    app.selectionDrag.moved = true;
    app.selectionDrag.targetId = input.id;
    app.setSelectionRange(app.selectionDrag.anchorId, input.id);
    if (app.selectionDrag.mentionMode && app.selectionDrag.mentionInput) {
      app.formulaRefCursorId = input.id;
      var mentionToken = app.buildMentionTokenForSelection(input.id, true);
      app.applyFormulaMentionPreview(
        app.selectionDrag.mentionInput,
        mentionToken,
      );
      syncMentionPreviewToUi(app, app.selectionDrag.mentionInput);
    }
  }
}

export function finishSelectionDrag(app) {
  if (!app.selectionDrag) return;
  var targetId = app.selectionDrag.targetId;
  var activated = !!app.selectionDrag.activated;
  var moved = !!app.selectionDrag.moved;
  var mentionMode = !!app.selectionDrag.mentionMode;
  var mentionInput = app.selectionDrag.mentionInput;
  app.selectionDrag = null;
  app.selectionDragJustFinished = activated && (moved || mentionMode);

  if (!activated) return;

  if (mentionMode && mentionInput) {
    syncMentionPreviewToUi(app, mentionInput);
    if (typeof mentionInput.focus === 'function') mentionInput.focus();
    return;
  }

  var targetInput =
    typeof app.getCellInput === 'function'
      ? app.getCellInput(targetId)
      : app.inputById[targetId];
  if (!targetInput) return;
  app.extendSelectionNav = true;
  if (typeof app.focusCellProxy === 'function') {
    app.focusCellProxy(targetInput);
  } else {
    targetInput.focus();
  }
  app.extendSelectionNav = false;
}

export function syncMentionPreviewToUi(app, mentionInput) {
  if (!mentionInput) return;
  var activeCellId = String(getActiveCellId(app) || '');
  var mentionRaw = String(mentionInput.value || '');
  if (mentionInput === app.editorOverlayInput && activeCellId) {
    var baseRaw =
      typeof app.getEditingSessionDraft === 'function'
        ? app.getEditingSessionDraft(activeCellId)
        : null;
    mentionRaw = buildFormulaBarRawValue(app, mentionRaw, {
      cellId: activeCellId,
      baseRawValue:
        baseRaw != null ? String(baseRaw) : String(app.getRawCellValue(activeCellId) || ''),
    });
  }
  if (app.syncCrossTabMentionSourceValue(mentionRaw)) {
    if (mentionInput !== app.formulaInput)
      app.syncActiveEditorValue(mentionRaw, { syncOverlay: false });
    return;
  }
  if (mentionInput === app.formulaInput) {
    if (!activeCellId) return;
    var activeInput =
      typeof app.getActiveCellInput === 'function'
        ? app.getActiveCellInput()
        : app.activeInput;
    if (activeInput && typeof app.syncFormulaBarDraft === 'function') {
      app.syncFormulaBarDraft(activeInput, mentionRaw, {
        origin: 'formula-bar',
      });
    } else if (typeof app.updateEditingSessionDraft === 'function') {
      app.updateEditingSessionDraft(mentionRaw, {
        origin: 'formula-bar',
        publish: false,
      });
    }
    if (typeof app.syncAIDraftLock === 'function') app.syncAIDraftLock();
    if (typeof app.syncAIModeUI === 'function') {
      app.syncAIModeUI({ publish: false });
    }
    if (typeof app.publishUiState === 'function') app.publishUiState();
    return;
  }
  if (
    mentionInput &&
    activeCellId &&
    mentionInput.id &&
    String(mentionInput.id || '').toUpperCase() === activeCellId
  ) {
    app.syncActiveEditorValue(mentionRaw, { syncOverlay: false });
  }
  if (mentionInput === app.editorOverlayInput && activeCellId) {
    app.syncActiveEditorValue(mentionRaw);
  }
}

export function onFillDragMove(app, event) {
  if (!app.fillDrag) return;
  var input = getCellInputFromPoint(app, event.clientX, event.clientY, {
    resolveSpillSource: false,
  });
  if (!input) return;

  app.fillDrag.targetId = input.id;
  highlightFillRange(app, app.fillDrag.sourceId, app.fillDrag.targetId);
}

export function finishFillDrag(app) {
  if (!app.fillDrag) return;
  app.captureHistorySnapshot('fill:' + app.activeSheetId);

  var sourceRange = getFillDragSourceRange(app, app.fillDrag);
  var target = app.parseCellId(app.fillDrag.targetId);
  var changed = {};

  if (sourceRange && target) {
    var minCol = Math.min(sourceRange.startCol, target.col);
    var maxCol = Math.max(sourceRange.endCol, target.col);
    var minRow = Math.min(sourceRange.startRow, target.row);
    var maxRow = Math.max(sourceRange.endRow, target.row);

    for (var row = minRow; row <= maxRow; row++) {
      for (var col = minCol; col <= maxCol; col++) {
        var parsedCell = { col: col, row: row };
        if (isParsedCellInRange(parsedCell, sourceRange)) continue;
        var cellId = app.formatCellId(col, row);
        var sourceCellId = getFillSourceCellId(app, sourceRange, row, col);
        var sourceParsed = app.parseCellId(sourceCellId);
        if (!cellId || !sourceCellId || !sourceParsed) continue;
        var sourceRaw = String(app.getRawCellValue(sourceCellId) || '');
        if (sourceRaw === '') continue;
        var dRow = row - sourceParsed.row;
        var dCol = col - sourceParsed.col;
        var nextValue = shouldShiftFillReferences(sourceRaw)
          ? app.shiftFormulaReferences(sourceRaw, dRow, dCol)
          : sourceRaw;
        var didApply = applyActiveSourceCellEdit(app, {
          cellId: cellId,
          rawValue: nextValue,
          meta: cloneFillCellMeta(app, sourceCellId),
          alert: false,
        });
        if (didApply) changed[cellId] = true;
      }
    }
  }

  app.fillDrag = null;
  clearFillRangeHighlight(app);
  app.aiService.notifyActiveCellChanged();
  requestRecompute(app, {
    reason: 'fill-drag',
    localMutation: true,
    computeOptions: {
      targetCellIds: buildSelectiveTargetCellIds(
        app,
        Object.keys(changed || {}),
      ),
    },
  });
}
