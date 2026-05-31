import { requestRecompute } from './command-recompute-facade.js';
import { removeAllDirectGridCellChildren } from './grid-cell-runtime.js';
import { getAIResultMode } from '../../../lib/ai-formula.js';
import { applyDocumentCellSource } from './document-cell-facade.js';
import { applyComputedCellRender } from './compute-render-runtime.js';
import { getVisibleAIFormulaPrompt } from './cell-render-model.js';
import {
  CELL_STATUSES,
  getCellStatusName,
  normalizeCellStatusCode,
} from '../../../lib/cell-state.js';

function getSheetId(app) {
  return String((app && app.activeSheetId) || '');
}

function getSourceMeta(app, sourceCellId) {
  if (!app || typeof app.getCellMeta !== 'function') return null;
  return app.getCellMeta(String(sourceCellId || '').toUpperCase());
}

function getSourceRaw(app, sourceCellId) {
  if (!app || typeof app.getRawCellValue !== 'function') return '';
  return String(app.getRawCellValue(String(sourceCellId || '').toUpperCase()) || '');
}

function getStoredSourceCellRenderValue(app, sourceCellId) {
  if (!app || !app.storage) return { display: '', computed: '' };
  var sheetId = getSheetId(app);
  var normalizedCellId = String(sourceCellId || '').toUpperCase();
  var display =
    typeof app.storage.getCellDisplayValue === 'function'
      ? app.storage.getCellDisplayValue(sheetId, normalizedCellId)
      : '';
  var computed =
    typeof app.storage.getCellComputedValue === 'function'
      ? app.storage.getCellComputedValue(sheetId, normalizedCellId)
      : '';
  return {
    display: String(display == null ? '' : display),
    computed: String(computed == null ? '' : computed),
  };
}

export function resolveAISpillSourceCellDisplay(options) {
  var raw = String((options && options.raw) || '');
  var visiblePrompt = String((options && options.visiblePrompt) || '');
  var storedDisplay = String((options && options.storedDisplay) || '');
  var storedComputed = String((options && options.storedComputed) || '');
  var storedValue = storedDisplay || storedComputed;
  var normalizedStoredValue = String(storedValue || '').trim();
  var normalizedRaw = raw.trim();
  var normalizedVisiblePrompt = visiblePrompt.trim();
  var isResolved =
    normalizeCellStatusCode(options && options.cellState) === CELL_STATUSES.RESOLVED;

  if (
    isResolved &&
    normalizedStoredValue &&
    normalizedStoredValue !== normalizedRaw &&
    normalizedStoredValue !== normalizedVisiblePrompt
  ) {
    return storedValue;
  }

  return visiblePrompt;
}

function getPromptControls(app, sourceCellId) {
  var meta = getSourceMeta(app, sourceCellId);
  var aiMeta = meta && meta.ai && typeof meta.ai === 'object' ? meta.ai : null;
  if (!aiMeta) return { search: '', sort: null, filters: {} };
  var filters =
    aiMeta.filters && typeof aiMeta.filters === 'object' ? aiMeta.filters : {};
  return {
    search: String(aiMeta.search || '').trim(),
    sort:
      aiMeta.sort &&
      typeof aiMeta.sort === 'object' &&
      String(aiMeta.sort.column || '').trim() &&
      (String(aiMeta.sort.direction || '').toLowerCase() === 'asc' ||
        String(aiMeta.sort.direction || '').toLowerCase() === 'desc')
        ? {
            column: String(aiMeta.sort.column || '').trim(),
            direction: String(aiMeta.sort.direction || '').trim().toLowerCase(),
          }
        : null,
    filters: Object.keys(filters).reduce(function (acc, key) {
      var column = String(key || '').trim();
      var value = String(filters[key] == null ? '' : filters[key]).trim();
      if (!column || !value) return acc;
      acc[column] = value;
      return acc;
    }, {}),
  };
}

function getViewState(app, sourceCellId) {
  if (!app) return null;
  if (!app.aiSpillViewState) app.aiSpillViewState = {};
  var key = String(sourceCellId || '').toUpperCase();
  if (!key) return null;
  if (!app.aiSpillViewState[key]) {
    app.aiSpillViewState[key] = {
      search: '',
      sort: null,
      versionToken: '',
      headers: [],
      baseDataRows: [],
    };
  }
  return app.aiSpillViewState[key];
}

function cycleSortDirection(direction) {
  if (direction === 'desc') return 'asc';
  if (direction === 'asc') return '';
  return 'desc';
}

function clearMarkedRows(app, dataAttrName, datasetKey) {
  if (!app || !app.table) return;
  var selector = 'tr[' + dataAttrName + '="true"]';
  var rows = app.table.querySelectorAll(selector);
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    delete row.dataset[datasetKey];
    row.style.removeProperty('height');
    row.style.removeProperty('min-height');
    row.style.removeProperty('max-height');
  }
}

function clearExistingControls(app) {
  if (!app || !app.table) return;
  clearMarkedRows(app, 'data-ai-spill-header-row', 'aiSpillHeaderRow');
  clearMarkedRows(app, 'data-ai-spill-control-row', 'aiSpillControlRow');
  clearMarkedRows(app, 'data-ai-spill-search-row', 'aiSpillSearchRow');
  var cells = app.table.querySelectorAll('td');
  for (var i = 0; i < cells.length; i++) {
    var cell = cells[i];
    removeAllDirectGridCellChildren(cell, 'ai-spill-cell-controls');
    cell.classList.remove('has-ai-spill-cell-controls');
    cell.classList.remove('ai-spill-service-cell');
  }
}

function clearMatrixOutlineState(app) {
  if (!app || !app.table) return;
  var cells = app.table.querySelectorAll('td');
  for (var i = 0; i < cells.length; i++) {
    var cell = cells[i];
    cell.classList.remove(
      'ai-spill-source-header',
      'ai-spill-source-header-active',
      'ai-spill-matrix-drop-preview',
      'ai-spill-matrix-drop-preview-invalid',
      'ai-spill-matrix-drop-edge-top',
      'ai-spill-matrix-drop-edge-right',
      'ai-spill-matrix-drop-edge-bottom',
      'ai-spill-matrix-drop-edge-left',
      'ai-spill-matrix-active',
      'ai-spill-matrix-edge-top',
      'ai-spill-matrix-edge-right',
      'ai-spill-matrix-edge-bottom',
      'ai-spill-matrix-edge-left',
    );
  }
}

function resolveMatrixSourceCellId(app, cellId) {
  var normalizedCellId = String(cellId || '').toUpperCase();
  if (!app || !normalizedCellId) return '';
  if (
    app.storage &&
    typeof app.storage.getGeneratedCellSource === 'function'
  ) {
    var generatedBy = String(
      app.storage.getGeneratedCellSource(getSheetId(app), normalizedCellId) || '',
    ).toUpperCase();
    if (generatedBy) return generatedBy;
  }
  var raw = getSourceRaw(app, normalizedCellId);
  var meta = getSourceMeta(app, normalizedCellId);
  var mode = getAIResultMode(raw, meta);
  return mode === 'list' || mode === 'table' ? normalizedCellId : '';
}

function getMatrixBoundsForSource(app, sourceCellId) {
  if (
    !app ||
    !sourceCellId ||
    !app.storage ||
    typeof app.storage.listGeneratedCellsBySource !== 'function' ||
    typeof app.parseCellId !== 'function'
  ) {
    return null;
  }
  var source = app.parseCellId(sourceCellId);
  if (!source) return null;
  var generatedIds =
    app.storage.listGeneratedCellsBySource(getSheetId(app), sourceCellId) || [];
  if (!generatedIds.length) return null;
  var maxRow = source.row;
  var maxCol = source.col;
  for (var i = 0; i < generatedIds.length; i++) {
    var parsed = app.parseCellId(generatedIds[i]);
    if (!parsed) continue;
    if (parsed.row > maxRow) maxRow = parsed.row;
    if (parsed.col > maxCol) maxCol = parsed.col;
  }
  return {
    startRow: source.row,
    endRow: maxRow,
    startCol: source.col,
    endCol: maxCol,
  };
}

function applyMatrixOutlineForSource(app, sourceCellId) {
  var bounds = getMatrixBoundsForSource(app, sourceCellId);
  if (!bounds) return;
  var sourceCell = app.getCellElement(sourceCellId);
  if (sourceCell) {
    sourceCell.classList.add('ai-spill-source-header', 'ai-spill-source-header-active');
  }
  for (var row = bounds.startRow; row <= bounds.endRow; row++) {
    for (var col = bounds.startCol; col <= bounds.endCol; col++) {
      var cell = app.getCellElementByCoords(row, col);
      if (!cell) continue;
      cell.classList.add('ai-spill-matrix-active');
      if (row === bounds.startRow) cell.classList.add('ai-spill-matrix-edge-top');
      if (row === bounds.endRow) cell.classList.add('ai-spill-matrix-edge-bottom');
      if (col === bounds.startCol) cell.classList.add('ai-spill-matrix-edge-left');
      if (col === bounds.endCol) cell.classList.add('ai-spill-matrix-edge-right');
    }
  }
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

function getCellInputFromPoint(app, clientX, clientY) {
  var elements = getPointTargetElements(clientX, clientY);
  for (var i = 0; i < elements.length; i++) {
    var el = elements[i];
    if (!el || !el.closest) continue;
    var td = el.closest('td');
    if (!td) continue;
    if (app && app.table && td.closest('table') !== app.table) continue;
    var input = td.querySelector('.cell-anchor-input');
    if (input) return input;
  }
  return null;
}

function buildMovedCellSnapshots(app, sourceCellId) {
  var sheetId = getSheetId(app);
  var source = app.parseCellId(sourceCellId);
  if (!source) return [];
  var snapshots = [
    {
      sourceCellId: sourceCellId,
      rowOffset: 0,
      colOffset: 0,
      raw: getSourceRaw(app, sourceCellId),
      meta: getSourceMeta(app, sourceCellId),
      displayValue:
        app.storage && typeof app.storage.getCellDisplayValue === 'function'
          ? String(app.storage.getCellDisplayValue(sheetId, sourceCellId) || '')
          : '',
      computedValue:
        app.storage && typeof app.storage.getCellComputedValue === 'function'
          ? String(app.storage.getCellComputedValue(sheetId, sourceCellId) || '')
          : '',
      cellState:
        app.storage && typeof app.storage.getCellState === 'function'
          ? String(app.storage.getCellState(sheetId, sourceCellId) || '')
          : '',
      errorHint:
        app.storage && typeof app.storage.getCellError === 'function'
          ? String(app.storage.getCellError(sheetId, sourceCellId) || '')
          : '',
      schedule:
        typeof app.getCellSchedule === 'function' ? app.getCellSchedule(sourceCellId) : null,
      isSource: true,
    },
  ];
  var generatedIds =
    app.storage && typeof app.storage.listGeneratedCellsBySource === 'function'
      ? app.storage.listGeneratedCellsBySource(sheetId, sourceCellId) || []
      : [];
  for (var i = 0; i < generatedIds.length; i++) {
    var cellId = String(generatedIds[i] || '').toUpperCase();
    var parsed = app.parseCellId(cellId);
    if (!parsed) continue;
      snapshots.push({
        sourceCellId: cellId,
        rowOffset: parsed.row - source.row,
        colOffset: parsed.col - source.col,
        raw: String(app.getRawCellValue(cellId) || ''),
        meta: null,
        displayValue:
          app.storage && typeof app.storage.getCellDisplayValue === 'function'
            ? String(app.storage.getCellDisplayValue(sheetId, cellId) || '')
            : '',
        computedValue:
          app.storage && typeof app.storage.getCellComputedValue === 'function'
            ? String(app.storage.getCellComputedValue(sheetId, cellId) || '')
            : '',
        cellState:
          app.storage && typeof app.storage.getCellState === 'function'
            ? String(app.storage.getCellState(sheetId, cellId) || '')
            : '',
        errorHint:
          app.storage && typeof app.storage.getCellError === 'function'
            ? String(app.storage.getCellError(sheetId, cellId) || '')
            : '',
        schedule:
          typeof app.getCellSchedule === 'function' ? app.getCellSchedule(cellId) : null,
        isSource: false,
    });
  }
  return snapshots;
}

function isMatrixDropAllowed(app, sourceCellId, targetCellId, snapshots) {
  if (!app || !sourceCellId || !targetCellId) return false;
  var target = app.parseCellId(targetCellId);
  if (!target) return false;
  var source = app.parseCellId(sourceCellId);
  if (!source) return false;
  var items = Array.isArray(snapshots) ? snapshots : [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    var row = target.row + Number(item.rowOffset || 0);
    var col = target.col + Number(item.colOffset || 0);
    var cellId = app.formatCellId(col, row);
    var input =
      typeof app.getCellInput === 'function' ? app.getCellInput(cellId) : null;
    if (!input) return false;
    var owner = resolveMatrixSourceCellId(app, cellId);
    if (owner && owner !== sourceCellId) return false;
  }
  return true;
}

function paintDropPreview(app, targetCellId, snapshots, isValid) {
  if (!app || !targetCellId || !Array.isArray(snapshots)) return;
  var target = app.parseCellId(targetCellId);
  if (!target) return;
  var minRow = target.row;
  var maxRow = target.row;
  var minCol = target.col;
  var maxCol = target.col;
  for (var i = 0; i < snapshots.length; i++) {
    var row = target.row + Number(snapshots[i].rowOffset || 0);
    var col = target.col + Number(snapshots[i].colOffset || 0);
    if (row < minRow) minRow = row;
    if (row > maxRow) maxRow = row;
    if (col < minCol) minCol = col;
    if (col > maxCol) maxCol = col;
  }
  for (var r = minRow; r <= maxRow; r++) {
    for (var c = minCol; c <= maxCol; c++) {
      var cell = app.getCellElementByCoords(r, c);
      if (!cell) continue;
      cell.classList.add('ai-spill-matrix-drop-preview');
      if (!isValid) cell.classList.add('ai-spill-matrix-drop-preview-invalid');
      if (r === minRow) cell.classList.add('ai-spill-matrix-drop-edge-top');
      if (r === maxRow) cell.classList.add('ai-spill-matrix-drop-edge-bottom');
      if (c === minCol) cell.classList.add('ai-spill-matrix-drop-edge-left');
      if (c === maxCol) cell.classList.add('ai-spill-matrix-drop-edge-right');
    }
  }
}

function moveSpillMatrix(app, sourceCellId, targetCellId, snapshots) {
  if (!app || !sourceCellId || !targetCellId) return false;
  var items = Array.isArray(snapshots) ? snapshots : [];
  if (!items.length) return false;
  var target = app.parseCellId(targetCellId);
  if (!target) return false;
  if (typeof app.captureHistorySnapshot === 'function') {
    app.captureHistorySnapshot('spill-move:' + getSheetId(app) + ':' + sourceCellId);
  }
  app.runWithAISuppressed(function () {
    for (var clearIndex = 0; clearIndex < items.length; clearIndex++) {
      var clearItem = items[clearIndex];
      if (typeof app.setCellSchedule === 'function') {
        app.setCellSchedule(clearItem.sourceCellId, null);
      }
      applyDocumentCellSource(app, {
        sheetId: getSheetId(app),
        cellId: clearItem.sourceCellId,
        rawValue: '',
        meta: {
          ai: { resultMode: '' },
          locked: false,
          generatedBy: '',
        },
      });
      if (app.storage && typeof app.storage.setCellRuntimeState === 'function') {
        app.storage.setCellRuntimeState(getSheetId(app), clearItem.sourceCellId, {
          value: '',
          displayValue: '',
          state: getCellStatusName(CELL_STATUSES.RESOLVED),
          error: '',
        });
      }
    }
    for (var writeIndex = 0; writeIndex < items.length; writeIndex++) {
      var item = items[writeIndex];
      var nextCellId = app.formatCellId(
        target.col + Number(item.colOffset || 0),
        target.row + Number(item.rowOffset || 0),
      );
      applyDocumentCellSource(app, {
        sheetId: getSheetId(app),
        cellId: nextCellId,
        rawValue: item.raw,
        meta: item.isSource
          ? item.meta || {}
          : { generatedBy: String(targetCellId || '').toUpperCase() },
      });
      if (typeof app.setCellSchedule === 'function' && item.schedule) {
        app.setCellSchedule(nextCellId, item.schedule);
      }
      if (app.storage && typeof app.storage.setCellRuntimeState === 'function') {
        var itemCellState = getCellStatusName(
          normalizeCellStatusCode(item.cellState, CELL_STATUSES.RESOLVED),
          getCellStatusName(CELL_STATUSES.RESOLVED),
        );
        app.storage.setCellRuntimeState(getSheetId(app), nextCellId, {
          value: String(item.computedValue || item.displayValue || item.raw || ''),
          displayValue: String(item.displayValue || item.computedValue || item.raw || ''),
          state: itemCellState,
          error: String(item.errorHint || ''),
        });
      }
    }
  });
  if (typeof app.renderCurrentSheetFromStorage === 'function') {
    app.renderCurrentSheetFromStorage();
  }
  if (app.storage && typeof app.getCellInput === 'function') {
    for (var renderIndex = 0; renderIndex < items.length; renderIndex++) {
      var renderItem = items[renderIndex];
      var renderCellId = app.formatCellId(
        target.col + Number(renderItem.colOffset || 0),
        target.row + Number(renderItem.rowOffset || 0),
      );
      var renderInput = app.getCellInput(renderCellId);
      if (!renderInput) continue;
      applyComputedCellRender(app, renderInput, {
        storedDisplay: String(
          renderItem.displayValue || renderItem.computedValue || renderItem.raw || '',
        ),
        storedComputed: String(
          renderItem.computedValue || renderItem.displayValue || renderItem.raw || '',
        ),
        cellState: getCellStatusName(
          normalizeCellStatusCode(renderItem.cellState, CELL_STATUSES.RESOLVED),
          getCellStatusName(CELL_STATUSES.RESOLVED),
        ),
        errorHint: String(renderItem.errorHint || ''),
        generatedBy: renderItem.isSource
          ? ''
          : String(targetCellId || '').toUpperCase(),
      });
    }
  }
  var nextInput =
    typeof app.getCellInput === 'function' ? app.getCellInput(targetCellId) : null;
  if (nextInput && typeof app.setActiveInput === 'function') {
    app.setActiveInput(nextInput);
  }
  return true;
}

function finishSpillMatrixDrag(app) {
  if (!app || !app.aiSpillDrag) return;
  var drag = app.aiSpillDrag;
  app.aiSpillDrag = null;
  if (
    drag.isValid &&
    drag.targetCellId &&
    drag.targetCellId !== drag.sourceCellId
  ) {
    moveSpillMatrix(app, drag.sourceCellId, drag.targetCellId, drag.snapshots);
    return;
  }
  syncAISpillMatrixOutline(app);
}

function bindMatrixDragHandlers(app) {
  if (!app || !app.tableWrap || app.aiSpillMatrixDragBound) return;
  app.aiSpillMatrixDragBound = true;
  app.tableWrap.addEventListener('mousedown', function (event) {
    if (event.button !== 0) return;
    var target = event.target && event.target.closest ? event.target.closest('td') : null;
    if (!target) return;
    var input = target.querySelector('.cell-anchor-input');
    var cellId = input && input.id ? String(input.id || '').toUpperCase() : '';
    var sourceCellId = resolveMatrixSourceCellId(app, cellId);
    if (!sourceCellId || sourceCellId !== cellId) return;
    if (event.target.closest && event.target.closest('.ai-spill-cell-controls')) return;
    var snapshots = buildMovedCellSnapshots(app, sourceCellId);
    if (snapshots.length < 2) return;
    app.aiSpillDrag = {
      sourceCellId: sourceCellId,
      snapshots: snapshots,
      targetCellId: sourceCellId,
      isValid: true,
      moved: false,
    };
    event.preventDefault();
    event.stopPropagation();
    var onMove = function (moveEvent) {
      if (!app.aiSpillDrag) return;
      var hoveredInput = getCellInputFromPoint(app, moveEvent.clientX, moveEvent.clientY);
      if (!hoveredInput) {
        app.aiSpillDrag.isValid = false;
        syncAISpillMatrixOutline(app);
        return;
      }
      app.aiSpillDrag.moved = true;
      app.aiSpillDrag.targetCellId = String(hoveredInput.id || '').toUpperCase();
      app.aiSpillDrag.isValid = isMatrixDropAllowed(
        app,
        sourceCellId,
        app.aiSpillDrag.targetCellId,
        snapshots,
      );
      syncAISpillMatrixOutline(app);
    };
    var onUp = function () {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      finishSpillMatrixDrag(app);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, true);
}

function bindMatrixHoverHandlers(app) {
  if (!app || !app.tableWrap || app.aiSpillMatrixHoverBound) return;
  app.aiSpillMatrixHoverBound = true;
  app.tableWrap.addEventListener('mousemove', function (event) {
    var target = event.target && event.target.closest ? event.target.closest('td') : null;
    if (!target) return;
    var input = target.querySelector('.cell-anchor-input');
    var nextSourceCellId = resolveMatrixSourceCellId(
      app,
      input && input.id ? input.id : '',
    );
    if (nextSourceCellId === String(app.aiSpillHoveredSourceCellId || '')) return;
    app.aiSpillHoveredSourceCellId = nextSourceCellId;
    syncAISpillMatrixOutline(app);
  });
  app.tableWrap.addEventListener('mouseleave', function () {
    if (!app.aiSpillHoveredSourceCellId) return;
    app.aiSpillHoveredSourceCellId = '';
    syncAISpillMatrixOutline(app);
  });
}

function persistPromptControls(app, sourceCellId, nextControls, options) {
  if (!app || !sourceCellId || typeof app.setCellMeta !== 'function') return;
  var currentMeta = getSourceMeta(app, sourceCellId) || {};
  var currentControls = getPromptControls(app, sourceCellId);
  var raw = getSourceRaw(app, sourceCellId);
  var next = nextControls && typeof nextControls === 'object' ? nextControls : {};
  var opts = options && typeof options === 'object' ? options : {};
  var nextSearch = Object.prototype.hasOwnProperty.call(next, 'search')
    ? String(next.search || '').trim()
    : currentControls.search;
  var nextSort = Object.prototype.hasOwnProperty.call(next, 'sort')
    ? next.sort
    : currentControls.sort;
  var nextFilters = Object.prototype.hasOwnProperty.call(next, 'filters')
    ? next.filters
    : currentControls.filters;
  var mode = getAIResultMode(raw, currentMeta);
  if (!mode) return;
  if (
    nextSearch === currentControls.search &&
    JSON.stringify(nextSort || null) === JSON.stringify(currentControls.sort || null) &&
    JSON.stringify(nextFilters || {}) === JSON.stringify(currentControls.filters || {})
  ) {
    return;
  }

  if (typeof app.captureHistorySnapshot === 'function') {
    app.captureHistorySnapshot(
      'ai-spill-controls:' + getSheetId(app) + ':' + String(sourceCellId || ''),
    );
  }

  app.setCellMeta(String(sourceCellId || '').toUpperCase(), {
    ai: {
      resultMode: mode,
      search: nextSearch,
      sort: nextSort,
      filters: nextFilters,
    },
  });

  if (opts.render !== false && typeof app.renderCurrentSheetFromStorage === 'function') {
    app.renderCurrentSheetFromStorage();
  }
  if (opts.recompute !== true) return;

  var run = function () {
    requestRecompute(app, {
      reason: 'ai-spill-controls',
      localMutation: true,
      computeOptions: {
        bypassPendingEdit: true,
        manualTriggerAI: true,
        forceRefreshAI: true,
        targetCellIds: [String(sourceCellId || '').toUpperCase()],
      },
    });
  };
  if (app.aiService && typeof app.aiService.withManualTrigger === 'function') {
    app.aiService.withManualTrigger(run);
    return;
  }
  run();
}

function buildToolbarButton(label, className, onClick) {
  var button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });
  return button;
}

function applyViewToCell(app, cellId, value) {
  var input =
    typeof app.getCellInput === 'function' ? app.getCellInput(cellId) : null;
  if (!input || !app.grid || typeof app.grid.renderCellValue !== 'function') return;
  app.grid.renderCellValue(input, value, false, false, {});
}

function renderSourcePromptCell(app, sourceCellId) {
  if (!app || !sourceCellId) return;
  var input =
    typeof app.getCellInput === 'function' ? app.getCellInput(sourceCellId) : null;
  if (!input) return;
  var raw = getSourceRaw(app, sourceCellId);
  var meta = getSourceMeta(app, sourceCellId);
  if (app.displayMode !== 'formulas') {
    var visiblePrompt = getVisibleAIFormulaPrompt(app, raw, meta);
    var storedValue = getStoredSourceCellRenderValue(app, sourceCellId);
    var cellState =
      app.storage && typeof app.storage.getCellState === 'function'
        ? app.storage.getCellState(getSheetId(app), sourceCellId)
        : '';
    var displayValue = resolveAISpillSourceCellDisplay({
      raw: raw,
      visiblePrompt: visiblePrompt,
      storedDisplay: storedValue.display,
      storedComputed: storedValue.computed,
      cellState: cellState,
    });
    applyComputedCellRender(app, input, {
      showFormulas: false,
      raw: raw,
      storedDisplay: displayValue,
      storedComputed: displayValue,
      cellState: cellState,
      errorHint: '',
      generatedBy: '',
    });
    return;
  }
  applyComputedCellRender(app, input, {
    showFormulas: true,
    raw: raw,
  });
}

function buildSortedFilteredRows(baseRows, search, sort, headerLabels) {
  var rows = Array.isArray(baseRows) ? baseRows.slice() : [];
  var normalizedSearch = String(search || '').trim().toLowerCase();
  if (normalizedSearch) {
    rows = rows.filter(function (row) {
      var values = Array.isArray(row) ? row : [row];
      return values.some(function (value) {
        return String(value == null ? '' : value).toLowerCase().indexOf(normalizedSearch) >= 0;
      });
    });
  }
  if (
    sort &&
    sort.column &&
    (sort.direction === 'asc' || sort.direction === 'desc')
  ) {
    var sortIndex = (Array.isArray(headerLabels) ? headerLabels : []).indexOf(
      String(sort.column || ''),
    );
    if (sortIndex >= 0) {
      rows.sort(function (left, right) {
        var a = Array.isArray(left) ? left[sortIndex] : '';
        var b = Array.isArray(right) ? right[sortIndex] : '';
        var aNum = parseFloat(a);
        var bNum = parseFloat(b);
        var cmp = 0;
        if (!isNaN(aNum) && !isNaN(bNum)) {
          cmp = aNum === bNum ? 0 : aNum < bNum ? -1 : 1;
        } else {
          cmp = String(a == null ? '' : a).localeCompare(String(b == null ? '' : b), undefined, {
            numeric: true,
            sensitivity: 'base',
          });
        }
        return sort.direction === 'desc' ? cmp * -1 : cmp;
      });
    }
  }
  return rows;
}

function applyLiveView(app, sourceCellId, presentation) {
  var state = getViewState(app, sourceCellId);
  if (!state || !presentation) return;
  var rows = buildSortedFilteredRows(
    state.baseDataRows,
    state.search,
    state.sort,
    state.headers,
  );
  var maxRows = Math.max(
    Array.isArray(state.baseDataRows) ? state.baseDataRows.length : 0,
    Array.isArray(rows) ? rows.length : 0,
  );
  for (var rowOffset = 0; rowOffset < maxRows; rowOffset++) {
    for (var colOffset = 0; colOffset < presentation.width; colOffset++) {
      var targetCellId = app.formatCellId(
        presentation.startCol + colOffset,
        presentation.dataStartRow + rowOffset,
      );
      var row = rows[rowOffset];
      var value =
        row && Array.isArray(row) && typeof row[colOffset] !== 'undefined'
          ? String(row[colOffset] == null ? '' : row[colOffset])
          : '';
      applyViewToCell(app, targetCellId, value);
    }
  }
}

function setLocalSearch(app, sourceCellId, search) {
  var state = getViewState(app, sourceCellId);
  if (!state) return;
  state.search = String(search || '').trim();
  syncAISpillControls(app);
}

function setLocalSort(app, sourceCellId, sort) {
  var state = getViewState(app, sourceCellId);
  if (!state) return;
  state.sort = sort || null;
  syncAISpillControls(app);
}

function buildFilterInput(app, sourceCellId, columnName, controls) {
  var input = document.createElement('input');
  input.type = 'text';
  input.className = 'ai-spill-filter-input';
  input.placeholder = 'Filter';
  input.value = String((controls.filters && controls.filters[columnName]) || '');
  input.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    var nextFilters = { ...(controls.filters || {}) };
    var value = String(input.value || '').trim();
    if (value) nextFilters[columnName] = value;
    else delete nextFilters[columnName];
    var state = getViewState(app, sourceCellId);
    persistPromptControls(
      app,
      sourceCellId,
      {
        search: '',
        sort: state ? state.sort : null,
        filters: nextFilters,
      },
      { recompute: true },
    );
  });
  return input;
}

function buildSearchInput(app, sourceCellId, state) {
  var input = document.createElement('input');
  input.type = 'text';
  input.className = 'ai-spill-filter-input ai-spill-global-search-input';
  input.placeholder = 'Search';
  input.value = String((state && state.search) || '');
  input.addEventListener('input', function (event) {
    event.stopPropagation();
    setLocalSearch(app, sourceCellId, input.value);
  });
  input.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    setLocalSearch(app, sourceCellId, input.value);
  });
  return input;
}

function buildSortButton(app, sourceCellId, columnName, state) {
  var currentDirection =
    state && state.sort && state.sort.column === columnName
      ? state.sort.direction
      : '';
  var label =
    currentDirection === 'desc'
      ? '↓'
      : currentDirection === 'asc'
        ? '↑'
        : '↕';
  var button = buildToolbarButton(label, 'ai-spill-sort-toggle', function () {
    var nextDirection = cycleSortDirection(currentDirection);
    setLocalSort(
      app,
      sourceCellId,
      nextDirection ? { column: columnName, direction: nextDirection } : null,
    );
  });
  button.classList.toggle('is-active', !!currentDirection);
  return button;
}

function buildResetButton(app, sourceCellId) {
  return buildToolbarButton('Reset', 'ai-spill-reset-button', function () {
    var state = getViewState(app, sourceCellId);
    if (state) {
      state.search = '';
      state.sort = null;
    }
    var controls = getPromptControls(app, sourceCellId);
    if (Object.keys(controls.filters || {}).length || controls.sort) {
      persistPromptControls(
        app,
        sourceCellId,
        { search: '', sort: null, filters: {} },
        { recompute: true },
      );
      return;
    }
    syncAISpillControls(app);
  });
}

function buildPresentation(app, generatedIds, mode) {
  var items = Array.isArray(generatedIds) ? generatedIds : [];
  if (!items.length || typeof app.parseCellId !== 'function') return null;
  var parsed = items
    .map(function (cellId) {
      var info = app.parseCellId(cellId);
      return info
        ? { cellId: String(cellId || '').toUpperCase(), row: info.row, col: info.col }
        : null;
    })
    .filter(Boolean)
    .sort(function (left, right) {
      if (left.row !== right.row) return left.row - right.row;
      return left.col - right.col;
    });
  if (!parsed.length) return null;
  var minRow = parsed[0].row;
  var maxRow = parsed[parsed.length - 1].row;
  var minCol = parsed[0].col;
  var maxCol = parsed[0].col;
  for (var i = 0; i < parsed.length; i++) {
    if (parsed[i].col < minCol) minCol = parsed[i].col;
    if (parsed[i].col > maxCol) maxCol = parsed[i].col;
  }
  var searchRowIndex = minRow;
  var headerRowIndex = minRow + 1;
  var controlRowIndex = minRow + 2;
  var dataStartRow = minRow + 3;
  var headers = [];
  var columns = [];
  for (var col = minCol; col <= maxCol; col++) {
    var headerCellId = app.formatCellId(col, headerRowIndex);
    var label =
      mode === 'table'
        ? String(
            app.storage.getCellDisplayValue(getSheetId(app), headerCellId) || '',
          ).trim() || app.columnIndexToLabel(col)
        : 'Value';
    headers.push(label);
    columns.push({
      col: col,
      label: label,
      controlCell: app.getCellElementByCoords(controlRowIndex, col),
    });
  }
  return {
    searchRowIndex: searchRowIndex,
    headerRowIndex: headerRowIndex,
    controlRowIndex: controlRowIndex,
    dataStartRow: dataStartRow,
    startCol: minCol,
    width: maxCol - minCol + 1,
    maxDataRows: Math.max(0, maxRow - dataStartRow + 1),
    headers: headers,
    columns: columns,
  };
}

function getSourceVersionToken(app, sourceCellId, generatedIds) {
  var ids = Array.isArray(generatedIds) ? generatedIds.slice().sort() : [];
  var preview = ids
    .slice(0, 8)
    .map(function (cellId) {
      return String(
        app.storage.getCellDisplayValue(getSheetId(app), String(cellId || '').toUpperCase()) || '',
      );
    });
  return JSON.stringify({
    sourceCellId: String(sourceCellId || '').toUpperCase(),
    sourceRaw: getSourceRaw(app, sourceCellId),
    generatedCount: ids.length,
    preview: preview,
  });
}

function hydrateBaseRows(app, sourceCellId, presentation, versionToken, controls) {
  var state = getViewState(app, sourceCellId);
  if (!state || !presentation) return state;
  if (state.versionToken === versionToken) return state;
  var rows = [];
  for (var rowIndex = 0; rowIndex < presentation.maxDataRows; rowIndex++) {
    var row = [];
    var hasAny = false;
    for (var colOffset = 0; colOffset < presentation.width; colOffset++) {
      var cellId = app.formatCellId(
        presentation.startCol + colOffset,
        presentation.dataStartRow + rowIndex,
      );
      var value = String(
        app.storage.getCellDisplayValue(getSheetId(app), cellId) || '',
      );
      if (value.trim() !== '') hasAny = true;
      row.push(value);
    }
    if (hasAny) rows.push(row);
  }
  state.versionToken = versionToken;
  state.headers = presentation.headers.slice();
  state.baseDataRows = rows;
  state.sort =
    controls && controls.sort && controls.sort.column ? controls.sort : state.sort;
  return state;
}

function buildControlNode(app, sourceCellId, columnName, controls, state, options) {
  var node = document.createElement('div');
  node.className = 'ai-spill-cell-controls';
  var opts = options && typeof options === 'object' ? options : {};
  node.appendChild(buildSortButton(app, sourceCellId, columnName, state));
  node.appendChild(buildFilterInput(app, sourceCellId, columnName, controls));
  if (opts.includeReset) {
    node.appendChild(buildResetButton(app, sourceCellId));
  }
  return node;
}

function renderSearchRow(app, sourceCellId, presentation, state) {
  if (!presentation) return;
  var searchRow = app.getTableRowElement(presentation.searchRowIndex);
  if (searchRow) {
    searchRow.dataset.aiSpillSearchRow = 'true';
    searchRow.style.height = '32px';
    searchRow.style.minHeight = '32px';
    searchRow.style.maxHeight = '32px';
  }
  for (var colOffset = 0; colOffset < presentation.width; colOffset++) {
    var serviceCell = app.getCellElementByCoords(
      presentation.searchRowIndex,
      presentation.startCol + colOffset,
    );
    if (serviceCell) serviceCell.classList.add('ai-spill-service-cell');
  }
  var searchCell = app.getCellElementByCoords(presentation.searchRowIndex, presentation.startCol);
  if (!searchCell) return;
  var node = document.createElement('div');
  node.className = 'ai-spill-cell-controls ai-spill-search-row-controls';
  node.appendChild(buildSearchInput(app, sourceCellId, state));
  node.appendChild(buildResetButton(app, sourceCellId));
  searchCell.appendChild(node);
  searchCell.classList.add('has-ai-spill-cell-controls');
}

function renderControlRow(app, sourceCellId, presentation, controls, state) {
  if (!presentation || !Array.isArray(presentation.columns)) return;
  var headerRow = app.getTableRowElement(presentation.headerRowIndex);
  if (headerRow) {
    headerRow.dataset.aiSpillHeaderRow = 'true';
  }
  var controlRow = app.getTableRowElement(presentation.controlRowIndex);
  if (controlRow) {
    controlRow.dataset.aiSpillControlRow = 'true';
    controlRow.style.height = '32px';
    controlRow.style.minHeight = '32px';
    controlRow.style.maxHeight = '32px';
  }
  for (var i = 0; i < presentation.columns.length; i++) {
    var column = presentation.columns[i];
    if (!column || !column.controlCell) continue;
    var headerCell = app.getCellElementByCoords(presentation.headerRowIndex, column.col);
    if (headerCell) headerCell.classList.add('ai-spill-service-cell');
    column.controlCell.classList.add('ai-spill-service-cell');
    column.controlCell.appendChild(
      buildControlNode(app, sourceCellId, column.label, controls, state, {
        includeReset: i === presentation.columns.length - 1,
      }),
    );
    column.controlCell.classList.add('has-ai-spill-cell-controls');
  }
}

function renderControlsForSource(app, sourceCellId) {
  var sheetId = getSheetId(app);
  if (!sheetId || !sourceCellId) return;
  if (
    !app.storage ||
    typeof app.storage.listGeneratedCellsBySource !== 'function'
  ) {
    return;
  }
  var raw = getSourceRaw(app, sourceCellId);
  var meta = getSourceMeta(app, sourceCellId);
  var mode = getAIResultMode(raw, meta);
  if (mode !== 'list' && mode !== 'table') return;
  var generatedIds = app.storage.listGeneratedCellsBySource(sheetId, sourceCellId) || [];
  if (!generatedIds.length) return;
  renderSourcePromptCell(app, sourceCellId);
}

export function syncAISpillControls(app) {
  if (!app || !app.table || app.isReportActive()) return;
  bindMatrixHoverHandlers(app);
  bindMatrixDragHandlers(app);
  clearExistingControls(app);
  var mountedInputs =
    typeof app.getMountedInputs === 'function' ? app.getMountedInputs() : app.inputs || [];
  for (var i = 0; i < mountedInputs.length; i++) {
    var input = mountedInputs[i];
    var sourceCellId = String((input && input.id) || '').toUpperCase();
    if (!sourceCellId) continue;
    renderControlsForSource(app, sourceCellId);
  }
  syncAISpillMatrixOutline(app);
}

export function syncAISpillMatrixOutline(app) {
  if (!app || !app.table || app.isReportActive()) return;
  clearMatrixOutlineState(app);
  var seen = Object.create(null);
  var activeSource = resolveMatrixSourceCellId(
    app,
    app && app.activeInput && app.activeInput.id ? app.activeInput.id : '',
  );
  var hoveredSource = String(app.aiSpillHoveredSourceCellId || '').toUpperCase();
  var sources = [activeSource, hoveredSource];
  for (var i = 0; i < sources.length; i++) {
    var sourceCellId = String(sources[i] || '').toUpperCase();
    if (!sourceCellId || seen[sourceCellId]) continue;
    seen[sourceCellId] = true;
    applyMatrixOutlineForSource(app, sourceCellId);
  }
  if (app.aiSpillDrag && app.aiSpillDrag.targetCellId) {
    paintDropPreview(
      app,
      app.aiSpillDrag.targetCellId,
      app.aiSpillDrag.snapshots,
      app.aiSpillDrag.isValid !== false,
    );
  }
}
