import {
  applyRightOverflowText,
  updateWrappedRowHeights,
} from './compute-layout-runtime.js';
import {
  applyComputedCellRender,
  clearComputedCellRenderState,
} from './compute-render-runtime.js';
import {
  ensureGridCellChrome,
  focusGridCellInput,
  getDirectGridCellChild,
} from './grid-cell-runtime.js';
import { materializeGridRow } from './grid-surface-runtime.js';
import { forEachRowInRange } from './grid-view-layout-runtime.js';

function getInputRowIndex(app, input) {
  if (!input) return 0;
  var row =
    input.parentElement && input.parentElement.parentElement
      ? input.parentElement.parentElement
      : null;
  if (row && Number(row.rowIndex) > 0) return Number(row.rowIndex);
  var parsed =
    app && typeof app.parseCellId === 'function'
      ? app.parseCellId(input.id)
      : null;
  return parsed && parsed.row ? parsed.row : 0;
}

function getInputColumnIndex(app, input) {
  if (!input) return 0;
  var cell = input.parentElement || null;
  if (cell && Number(cell.cellIndex) > 0) return Number(cell.cellIndex);
  var parsed =
    app && typeof app.parseCellId === 'function'
      ? app.parseCellId(input.id)
      : null;
  return parsed && parsed.col ? parsed.col : 0;
}

function ensureDetachedRowState(app) {
  if (!app) return null;
  if (!app.detachedRowsByIndex || typeof app.detachedRowsByIndex !== 'object') {
    app.detachedRowsByIndex = {};
  }
  return app.detachedRowsByIndex;
}

function estimateRowHeight(app, rowIndex, row) {
  var explicitHeight =
    app &&
    app.storage &&
    typeof app.storage.getRowHeight === 'function'
      ? Number(app.storage.getRowHeight(app.activeSheetId, rowIndex) || 0)
      : 0;
  if (explicitHeight > 0) return explicitHeight;
  var measuredHeight = row ? Number(row.offsetHeight || 0) : 0;
  if (measuredHeight > 0) return measuredHeight;
  return Math.max(
    24,
    Number(app && app.grid ? app.grid.defaultRowHeight || 24 : 24),
  );
}

function getRowAnchorInputs(row) {
  if (!row || typeof row.querySelectorAll !== 'function') return [];
  return [].slice.call(row.querySelectorAll('.cell-anchor-input'));
}

function refreshViewportInputRegistry(app, addedInputs) {
  if (!app) return [];
  var additions = Array.isArray(addedInputs) ? addedInputs : [];
  var candidates = (Array.isArray(app.inputs) ? app.inputs : []).concat(additions);
  var seen = {};
  var inputs = [];
  for (var inputIndex = 0; inputIndex < candidates.length; inputIndex++) {
    var input = candidates[inputIndex];
    var cellId = String(input && input.id ? input.id : '').toUpperCase();
    if (!cellId || seen[cellId] || input.isConnected === false) continue;
    if (
      app.table &&
      typeof app.table.contains === 'function' &&
      !app.table.contains(input)
    ) {
      continue;
    }
    seen[cellId] = true;
    inputs.push(input);
  }
  inputs.sort(function (left, right) {
    var leftRow = getInputRowIndex(app, left);
    var rightRow = getInputRowIndex(app, right);
    if (leftRow !== rightRow) return leftRow - rightRow;
    return getInputColumnIndex(app, left) - getInputColumnIndex(app, right);
  });
  app.inputs = inputs;
  app.inputById = {};
  for (var nextIndex = 0; nextIndex < inputs.length; nextIndex++) {
    app.inputById[inputs[nextIndex].id] = inputs[nextIndex];
  }
  return additions;
}

export function buildViewportRowPlaceholder(app, rowIndex, sourceRow) {
  var placeholder = document.createElement('tr');
  placeholder.className = 'grid-row-placeholder';
  placeholder.dataset.rowPlaceholder = 'true';
  placeholder.dataset.rowIndex = String(rowIndex);
  var rowHeight = estimateRowHeight(app, rowIndex, sourceRow) + 'px';
  var cellCount =
    sourceRow && sourceRow.cells && sourceRow.cells.length
      ? sourceRow.cells.length
      : Math.max(
          1,
          Number(app.gridCols || (app.grid && app.grid.cols) || 0) + 1,
        );

  var td = document.createElement('td');
  td.classList.add('grid-row-placeholder-cell');
  td.colSpan = cellCount;
  td.setAttribute('aria-hidden', 'true');
  td.style.height = rowHeight;
  td.style.minHeight = rowHeight;
  td.style.maxHeight = rowHeight;
  td.style.boxSizing = 'border-box';
  placeholder.appendChild(td);
  placeholder.style.height = rowHeight;
  placeholder.style.minHeight = rowHeight;
  placeholder.style.maxHeight = rowHeight;
  return placeholder;
}

function finishMountedRow(app, row, options) {
  if (!row) return row;
  var opts = options && typeof options === 'object' ? options : {};
  var rowInputs = getRowAnchorInputs(row);
  if (!opts.batch) refreshViewportInputRegistry(app, rowInputs);
  if (!opts.batch && typeof app.bindGridInputEvents === 'function') {
    app.bindGridInputEvents({ inputs: rowInputs });
  }
  return row;
}

function mountViewportRow(app, rowIndex, options) {
  var placeholder =
    app.table && app.table.rows ? app.table.rows[rowIndex] : null;
  if (!placeholder) return null;
  if (placeholder.dataset.rowPlaceholder !== 'true') return placeholder;
  var row = materializeGridRow(app.grid, rowIndex, placeholder);
  if (!row) return null;
  return finishMountedRow(app, row, options);
}

function unmountViewportRow(app, rowIndex, rowOverride) {
  if (!app || rowIndex < 1) return null;
  var row =
    rowOverride ||
    (app.table && app.table.rows ? app.table.rows[rowIndex] : null);
  if (!row || row.dataset.rowPlaceholder === 'true') return null;
  var placeholder = buildViewportRowPlaceholder(app, rowIndex, row);
  row.dataset.rowMounted = 'false';
  row.dataset.gridRowIndex = String(rowIndex);
  var detachedRows = ensureDetachedRowState(app);
  if (detachedRows && detachedRows[rowIndex]) delete detachedRows[rowIndex];
  if (row.parentNode) row.parentNode.replaceChild(placeholder, row);
  return row;
}

export function getNavigationRowsToUnmount(
  mountedRowMap,
  anchorRowIndex,
  mountedRowLimit,
) {
  var rowMap =
    mountedRowMap && typeof mountedRowMap === 'object' ? mountedRowMap : {};
  var anchor = Math.max(1, Number(anchorRowIndex || 1));
  var limit = Math.max(1, Number(mountedRowLimit || 1));
  var indexes = Object.keys(rowMap)
    .map(function (rowIndex) {
      return Number(rowIndex || 0);
    })
    .filter(function (rowIndex) {
      return rowIndex >= 1 && rowIndex !== anchor;
    });
  var removeCount = Math.max(0, Object.keys(rowMap).length - limit);
  if (!removeCount) return [];
  indexes.sort(function (left, right) {
    var distanceDelta =
      Math.abs(right - anchor) - Math.abs(left - anchor);
    if (distanceDelta) return distanceDelta;
    return left - right;
  });
  return indexes.slice(0, removeCount);
}

function trimNavigationMountedRows(app, anchorRowIndex) {
  if (!app || !app.viewportMountedRowMap) return;
  var rowIndexes = getNavigationRowsToUnmount(
    app.viewportMountedRowMap,
    anchorRowIndex,
    app.viewportNavigationMountedRowLimit,
  );
  for (var rowIndex = 0; rowIndex < rowIndexes.length; rowIndex++) {
    var removeRowIndex = rowIndexes[rowIndex];
    unmountViewportRow(app, removeRowIndex);
    delete app.viewportMountedRowMap[removeRowIndex];
  }
  var remainingRows = Object.keys(app.viewportMountedRowMap)
    .map(function (rowIndex) {
      return Number(rowIndex || 0);
    })
    .filter(function (rowIndex) {
      return rowIndex >= 1;
    })
    .sort(function (left, right) {
      return left - right;
    });
  if (remainingRows.length) {
    app.mountedRowRange = {
      startRow: remainingRows[0],
      endRow: remainingRows[remainingRows.length - 1],
    };
  }
}

function syncViewportMountedRows(app, keepRowMap) {
  if (!app || !app.table || !app.table.rows || !app.table.rows.length) {
    return false;
  }
  var rowMap = keepRowMap && typeof keepRowMap === 'object' ? keepRowMap : {};
  var rows = [].slice.call(app.table.rows);
  var didChange = false;
  var addedInputs = [];
  for (var rowIndex = 1; rowIndex < rows.length; rowIndex++) {
    var row = rows[rowIndex];
    var isPlaceholder = !!(row && row.dataset.rowPlaceholder === 'true');
    if (rowMap[rowIndex]) {
      if (!isPlaceholder) continue;
      var mountedRow = mountViewportRow(app, rowIndex, { batch: true });
      addedInputs = addedInputs.concat(getRowAnchorInputs(mountedRow));
      didChange = true;
    } else {
      if (!row || isPlaceholder) continue;
      unmountViewportRow(app, rowIndex, row);
      didChange = true;
    }
  }
  if (!didChange) return false;
  refreshViewportInputRegistry(app, addedInputs);
  if (typeof app.bindGridInputEvents === 'function') {
    app.bindGridInputEvents({ inputs: addedInputs });
  }
  return true;
}

function getPinnedRowIndexes(app, options) {
  var rows = {};
  var opts = options && typeof options === 'object' ? options : {};
  var includeActive = opts.includeActive !== false;

  if (includeActive) {
    var activeInput =
      app && typeof app.getActiveCellInput === 'function'
        ? app.getActiveCellInput()
        : app.activeInput;
    var activeRowIndex = getInputRowIndex(app, activeInput);
    if (activeRowIndex >= 1) rows[activeRowIndex] = true;
  }

  var alwaysIncludeInputs = Array.isArray(opts.alwaysIncludeInputs)
    ? opts.alwaysIncludeInputs
    : [];
  for (var i = 0; i < alwaysIncludeInputs.length; i++) {
    var input = alwaysIncludeInputs[i];
    var includeRowIndex = getInputRowIndex(app, input);
    if (includeRowIndex >= 1) rows[includeRowIndex] = true;
  }

  return rows;
}

function getPinnedColumnIndexes(app, options) {
  var columns = {};
  var opts = options && typeof options === 'object' ? options : {};
  var includeActive = opts.includeActive !== false;

  if (includeActive) {
    var activeInput =
      app && typeof app.getActiveCellInput === 'function'
        ? app.getActiveCellInput()
        : app.activeInput;
    var activeColumnIndex = getInputColumnIndex(app, activeInput);
    if (activeColumnIndex >= 1) columns[activeColumnIndex] = true;
  }

  var alwaysIncludeInputs = Array.isArray(opts.alwaysIncludeInputs)
    ? opts.alwaysIncludeInputs
    : [];
  for (var i = 0; i < alwaysIncludeInputs.length; i++) {
    var input = alwaysIncludeInputs[i];
    var includeColumnIndex = getInputColumnIndex(app, input);
    if (includeColumnIndex >= 1) columns[includeColumnIndex] = true;
  }

  return columns;
}

function collectViewportRowIndexes(app, inputs, options) {
  var items = Array.isArray(inputs) ? inputs : [];
  var rows = getPinnedRowIndexes(app, options);
  for (var i = 0; i < items.length; i++) {
    var input = items[i];
    var rowIndex = getInputRowIndex(app, input);
    if (rowIndex >= 1) rows[rowIndex] = true;
  }
  return rows;
}

function collectViewportKeepRowMap(app, inputs, options) {
  var rows = collectViewportRowIndexes(app, inputs, options);
  var range = getViewportRowRange(app);
  if (!range) return rows;
  for (var rowIndex = range.startRow; rowIndex <= range.endRow; rowIndex++) {
    rows[rowIndex] = true;
  }
  return rows;
}

function collectViewportKeepColumnMap(app, inputs, options) {
  var columns = getPinnedColumnIndexes(app, options);
  var items = Array.isArray(inputs) ? inputs : [];
  for (var i = 0; i < items.length; i++) {
    var columnIndex = getInputColumnIndex(app, items[i]);
    if (columnIndex >= 1) columns[columnIndex] = true;
  }
  var range = getViewportColumnRange(app);
  if (!range) return columns;
  for (
    var visibleColumnIndex = range.startCol;
    visibleColumnIndex <= range.endCol;
    visibleColumnIndex++
  ) {
    columns[visibleColumnIndex] = true;
  }
  return columns;
}

function applyMountedRowRange(app, keepRowMap) {
  if (!app || !app.table || !app.table.rows || !app.table.rows.length) return;
  var rowMap = keepRowMap && typeof keepRowMap === 'object' ? keepRowMap : {};
  var mountedStart = 0;
  var mountedEnd = 0;
  syncViewportMountedRows(app, rowMap);
  forEachRowInRange(
    app,
    function (row, rowIndex) {
      if (!row) return;
      var isMounted = !!rowMap[rowIndex];
      row.dataset.rowMounted = isMounted ? 'true' : 'false';
      if (!isMounted) return;
      if (!mountedStart) mountedStart = rowIndex;
      mountedEnd = rowIndex;
    },
    { includeAllRows: true },
  );
  if (app.table && app.table.rows && app.table.rows.length) {
    for (var rowIndex = 1; rowIndex < app.table.rows.length; rowIndex++) {
      var row =
        typeof app.getTableRowElement === 'function'
          ? app.getTableRowElement(rowIndex)
          : app.table.rows[rowIndex];
      if (!row || row.dataset.rowMounted === 'true' || rowMap[rowIndex]) {
        continue;
      }
      row.dataset.rowMounted = 'false';
    }
  }
  app.mountedRowRange =
    mountedStart && mountedEnd
      ? { startRow: mountedStart, endRow: mountedEnd }
      : null;
}

function pruneOffscreenCellContent(app, keepRowMap, keepColumnMap) {
  var mountedInputs =
    app && typeof app.getMountedInputs === 'function'
      ? app.getMountedInputs()
      : app && Array.isArray(app.inputs)
        ? app.inputs
        : [];
  if (!app || !mountedInputs.length) return;
  var rowMap = keepRowMap && typeof keepRowMap === 'object' ? keepRowMap : {};
  var columnMap =
    keepColumnMap && typeof keepColumnMap === 'object' ? keepColumnMap : {};
  for (var i = 0; i < mountedInputs.length; i++) {
    var input = mountedInputs[i];
    if (!input || !input.parentElement || !input.parentElement.parentElement) {
      continue;
    }
    var cell = input.parentElement;
    var rowIndex = cell.parentElement.rowIndex;
    var columnIndex = getInputColumnIndex(app, input);
    var isEditing =
      typeof app.isEditingCell === 'function' && app.isEditingCell(input);
    if ((rowMap[rowIndex] && columnMap[columnIndex]) || isEditing) {
      cell.removeAttribute('data-viewport-pruned');
      continue;
    }
    if (cell.dataset.viewportPruned === 'true') continue;

    var output = getDirectGridCellChild(cell, 'cell-output');
    var statusNode = getDirectGridCellChild(cell, 'cell-status');
    var scheduleNode = getDirectGridCellChild(cell, 'cell-schedule-indicator');
    var focusProxy = getDirectGridCellChild(cell, 'cell-focus-proxy');
    var actions = getDirectGridCellChild(cell, 'cell-actions');
    var fillHandle = getDirectGridCellChild(cell, 'fill-handle');
    if (output && output.parentNode === cell) cell.removeChild(output);
    if (statusNode && statusNode.parentNode === cell) cell.removeChild(statusNode);
    if (scheduleNode && scheduleNode.parentNode === cell) cell.removeChild(scheduleNode);
    if (focusProxy && focusProxy.parentNode === cell) cell.removeChild(focusProxy);
    if (actions && actions.parentNode === cell) cell.removeChild(actions);
    if (fillHandle && fillHandle.parentNode === cell) cell.removeChild(fillHandle);
    cell.removeAttribute('data-render-signature');
    cell.setAttribute('data-viewport-pruned', 'true');
    if (
      app.cellContentStore &&
      typeof app.cellContentStore.resetCell === 'function'
    ) {
      app.cellContentStore.resetCell(input.id);
    }
  }
}

export function getViewportRowRange(app) {
  if (
    !app ||
    !app.tableWrap ||
    !app.table ||
    !app.table.rows ||
    !app.table.rows.length
  ) {
    return null;
  }

  var viewportTop = Math.max(0, Number(app.tableWrap.scrollTop || 0));
  var viewportBottom =
    viewportTop + Math.max(0, Number(app.tableWrap.clientHeight || 0));
  var firstVisibleRow = 1;
  var lastVisibleRow = Math.max(1, app.table.rows.length - 1);
  var foundFirstVisibleRow = false;
  var foundLastVisibleRow = false;

  forEachRowInRange(
    app,
    function (row, rowIndex) {
      if (foundFirstVisibleRow) return;
      var rowTop = Number(row.offsetTop || 0);
      var rowBottom = rowTop + Math.max(1, Number(row.offsetHeight || 0));
      if (rowBottom >= viewportTop) {
        firstVisibleRow = rowIndex;
        foundFirstVisibleRow = true;
      }
    },
    { includeAllRows: true },
  );

  forEachRowInRange(
    app,
    function (visibleRow, visibleRowIndex) {
      if (foundLastVisibleRow) return;
      if (visibleRowIndex < firstVisibleRow) return;
      var visibleRowTop = Number(visibleRow.offsetTop || 0);
      if (visibleRowTop > viewportBottom) {
        lastVisibleRow = Math.max(firstVisibleRow, visibleRowIndex - 1);
        foundLastVisibleRow = true;
        return;
      }
      lastVisibleRow = visibleRowIndex;
    },
    { includeAllRows: true },
  );

  var overscan = Math.max(0, Number(app.viewportOverscanRows || 0));
  return {
    startRow: Math.max(1, firstVisibleRow - overscan),
    endRow: Math.min(app.table.rows.length - 1, lastVisibleRow + overscan),
  };
}

export function getViewportColumnRange(app, options) {
  if (
    !app ||
    !app.tableWrap ||
    !app.table ||
    !app.table.rows ||
    !app.table.rows.length ||
    !app.table.rows[0] ||
    !app.table.rows[0].cells ||
    app.table.rows[0].cells.length <= 1
  ) {
    return null;
  }

  var headerCells = app.table.rows[0].cells;
  var viewportLeft = Math.max(0, Number(app.tableWrap.scrollLeft || 0));
  var viewportRight =
    viewportLeft + Math.max(0, Number(app.tableWrap.clientWidth || 0));
  var firstVisibleColumn = 1;
  var lastVisibleColumn = Math.max(1, headerCells.length - 1);
  var foundFirstVisibleColumn = false;
  var foundLastVisibleColumn = false;

  for (var columnIndex = 1; columnIndex < headerCells.length; columnIndex++) {
    var cell = headerCells[columnIndex];
    if (!cell) continue;
    var columnLeft = Number(cell.offsetLeft || 0);
    var columnRight = columnLeft + Math.max(1, Number(cell.offsetWidth || 0));
    if (!foundFirstVisibleColumn && columnRight >= viewportLeft) {
      firstVisibleColumn = columnIndex;
      foundFirstVisibleColumn = true;
    }
    if (foundFirstVisibleColumn && columnLeft > viewportRight) {
      lastVisibleColumn = Math.max(firstVisibleColumn, columnIndex - 1);
      foundLastVisibleColumn = true;
      break;
    }
    if (foundFirstVisibleColumn) lastVisibleColumn = columnIndex;
  }

  if (!foundFirstVisibleColumn) {
    firstVisibleColumn = Math.max(1, headerCells.length - 1);
    lastVisibleColumn = firstVisibleColumn;
  } else if (!foundLastVisibleColumn) {
    lastVisibleColumn = Math.max(firstVisibleColumn, lastVisibleColumn);
  }

  var opts = options && typeof options === 'object' ? options : {};
  var overscan =
    opts.includeOverscan === false
      ? 0
      : Math.max(0, Number(app.viewportOverscanColumns || 0));
  return {
    startCol: Math.max(1, firstVisibleColumn - overscan),
    endCol: Math.min(headerCells.length - 1, lastVisibleColumn + overscan),
  };
}

export function getViewportInputRenderTargets(app, inputs, options) {
  var items = Array.isArray(inputs) ? inputs : [];
  if (!app || !app.viewportRenderingEnabled) return items;

  var rowRange = getViewportRowRange(app);
  var columnRange = getViewportColumnRange(app);
  if (!rowRange || !columnRange) return items;

  var pinnedRows = getPinnedRowIndexes(app, options);
  var pinnedColumns = getPinnedColumnIndexes(app, options);
  var targets = [];
  for (var i = 0; i < items.length; i++) {
    var input = items[i];
    var rowIndex = getInputRowIndex(app, input);
    var columnIndex = getInputColumnIndex(app, input);
    if (!rowIndex || !columnIndex) continue;
    if (
      (pinnedRows[rowIndex] ||
        (rowIndex >= rowRange.startRow && rowIndex <= rowRange.endRow)) &&
      (pinnedColumns[columnIndex] ||
        (columnIndex >= columnRange.startCol &&
          columnIndex <= columnRange.endCol))
    ) {
      targets.push(input);
    }
  }
  return targets;
}

export function shouldRenderViewportInput(input) {
  var cell = input && input.parentElement ? input.parentElement : null;
  if (!cell || !cell.dataset) return true;
  return (
    cell.dataset.viewportPruned === 'true' ||
    !String(cell.dataset.renderSignature || '')
  );
}

export function getNavigationInputRenderTargets(app, input, key) {
  if (!input) return [];
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return [input];

  var row =
    input.parentElement && input.parentElement.parentElement
      ? input.parentElement.parentElement
      : null;
  var columnRange = getViewportColumnRange(app, { includeOverscan: false });
  if (!row || !row.cells || !columnRange) return [input];

  var targets = [];
  var seen = {};
  for (
    var columnIndex = columnRange.startCol;
    columnIndex <= columnRange.endCol;
    columnIndex++
  ) {
    var cell = row.cells[columnIndex];
    var rowInput = getDirectGridCellChild(cell, 'cell-anchor-input');
    if (!rowInput || seen[rowInput.id]) continue;
    seen[rowInput.id] = true;
    targets.push(rowInput);
  }
  if (!seen[input.id]) targets.push(input);
  return targets;
}

export function getNavigationCellPreviewValue(app, input) {
  if (!app || !app.storage || !input) return '';
  var sheetId =
    typeof app.getVisibleSheetId === 'function'
      ? app.getVisibleSheetId()
      : app.activeSheetId;
  var cellId = String(input.id || '').toUpperCase();
  var raw = app.storage.getCellValue(sheetId, cellId);
  var rawText = String(raw == null ? '' : raw);
  if (app.displayMode === 'formulas') return rawText;

  var storedDisplay = app.storage.getCellDisplayValue(sheetId, cellId);
  var displayText = String(storedDisplay == null ? '' : storedDisplay);
  if (rawText.trim().charAt(0) !== '=') return displayText || rawText;
  if (displayText) return displayText;
  var storedComputed = app.storage.getCellComputedValue(sheetId, cellId);
  return String(storedComputed == null ? '' : storedComputed);
}

function applyNavigationCellPreview(app, input) {
  if (!input || !input.parentElement) return input || null;
  var cell = input.parentElement;
  ensureGridCellChrome(cell, input);
  var value = getNavigationCellPreviewValue(app, input);
  var output = getDirectGridCellChild(cell, 'cell-output');
  input.value = value;
  cell.dataset.computedValue = value;
  cell.classList.toggle('has-display-value', value !== '');
  if (output) output.textContent = value;
  cell.removeAttribute('data-viewport-pruned');
  return input;
}

export function syncNavigationActiveVisualState(app, input) {
  if (!app || !input) return input || null;
  var previousInput = app.activeInput || null;
  if (
    previousInput &&
    previousInput !== input &&
    previousInput.parentElement &&
    previousInput.parentElement.classList
  ) {
    previousInput.parentElement.classList.remove('active-cell');
  }

  app.activeInput = input;
  var activeCellId = String(input.id || '').toUpperCase();
  if (typeof app.setSelectionActiveCellId === 'function') {
    app.setSelectionActiveCellId(activeCellId);
  } else {
    app.activeCellId = activeCellId;
  }
  if (input.parentElement && input.parentElement.classList) {
    input.parentElement.classList.add('active-cell');
  }

  if (
    !input.parentElement ||
    typeof input.parentElement.getBoundingClientRect !== 'function' ||
    !app.table ||
    typeof app.table.getBoundingClientRect !== 'function' ||
    !app.tableWrap ||
    typeof app.tableWrap.querySelector !== 'function'
  ) {
    return input;
  }

  var cellRect = input.parentElement.getBoundingClientRect();
  var tableRect = app.table.getBoundingClientRect();
  var relativeLeft = Number(cellRect.left || 0) - Number(tableRect.left || 0);
  var relativeTop = Number(cellRect.top || 0) - Number(tableRect.top || 0);
  var width = Math.max(0, Number(cellRect.width || 0));
  var height = Math.max(0, Number(cellRect.height || 0));
  var activeOverlay = app.tableWrap.querySelector('.selection-overlay-active');
  if (activeOverlay) {
    activeOverlay.dataset.activeCellId = activeCellId;
    activeOverlay.style.left = relativeLeft - 1.5 + 'px';
    activeOverlay.style.top = relativeTop - 0.5 + 'px';
    activeOverlay.style.width = width + 1 + 'px';
    activeOverlay.style.height = height + 1 + 'px';
  }

  var fillHandle = app.tableWrap.querySelector(
    '.selection-overlay-fill-handle',
  );
  if (fillHandle) {
    fillHandle.style.left = relativeLeft + Math.max(0, width - 8) + 0.5 + 'px';
    fillHandle.style.top = relativeTop + Math.max(0, height - 8) + 1.5 + 'px';
  }
  return input;
}

export function renderViewportRows(app, options) {
  var mountedInputs =
    app && typeof app.getMountedInputs === 'function'
      ? app.getMountedInputs()
      : app && Array.isArray(app.inputs)
        ? app.inputs
        : [];
  if (!app || !mountedInputs.length) return;
  var targets = getViewportInputRenderTargets(app, mountedInputs, options);
  var keepRowMap = collectViewportKeepRowMap(app, targets, options);
  var keepColumnMap = collectViewportKeepColumnMap(app, targets, options);
  if (app.table && app.table.dataset) {
    app.table.dataset.viewportKeepRows = String(Object.keys(keepRowMap).length);
    app.table.dataset.viewportRenderTargets = String(targets.length);
  }
  applyMountedRowRange(app, keepRowMap);
  var postMountInputs =
    typeof app.getMountedInputs === 'function'
      ? app.getMountedInputs()
      : mountedInputs;
  var finalTargets = [];
  for (var i = 0; i < postMountInputs.length; i++) {
    var input = postMountInputs[i];
    var rowIndex = getInputRowIndex(app, input);
    var columnIndex = getInputColumnIndex(app, input);
    if (
      !rowIndex ||
      !columnIndex ||
      !keepRowMap[rowIndex] ||
      !keepColumnMap[columnIndex]
    ) {
      continue;
    }
    if (shouldRenderViewportInput(input)) finalTargets.push(input);
  }
  for (var targetIndex = 0; targetIndex < finalTargets.length; targetIndex++) {
    var targetInput = finalTargets[targetIndex];
    try {
      applyComputedCellRender(app, targetInput, {
        showFormulas: app.displayMode === 'formulas',
      });
    } catch (error) {
      clearComputedCellRenderState(targetInput, app);
    }
  }
  if (finalTargets.length && typeof app.bindGridInputEvents === 'function') {
    app.bindGridInputEvents({ inputs: finalTargets });
  }
  pruneOffscreenCellContent(app, keepRowMap, keepColumnMap);

  var rowIndexes = [];
  var seenRows = {};
  for (
    var renderTargetIndex = 0;
    renderTargetIndex < finalTargets.length;
    renderTargetIndex++
  ) {
    var renderedInput = finalTargets[renderTargetIndex];
    var renderedRowIndex = getInputRowIndex(app, renderedInput);
    if (!renderedRowIndex || seenRows[renderedRowIndex]) continue;
    seenRows[renderedRowIndex] = true;
    rowIndexes.push(renderedRowIndex);
  }
  if (rowIndexes.length) {
    updateWrappedRowHeights(app, { rowIndexes: rowIndexes });
    applyRightOverflowText(app, { rowIndexes: rowIndexes });
  }
  syncViewportMountedRows(app, keepRowMap);
  app.viewportMountedRowMap = {};
  var mountedRowIndexes = Object.keys(keepRowMap);
  for (
    var mountedRowIndex = 0;
    mountedRowIndex < mountedRowIndexes.length;
    mountedRowIndex++
  ) {
    app.viewportMountedRowMap[mountedRowIndexes[mountedRowIndex]] = true;
  }
  app.viewportNavigationMountedRowLimit = Math.max(
    24,
    mountedRowIndexes.length,
  );
  var activeCellId = String(
    app.activeInput && app.activeInput.id ? app.activeInput.id : '',
  ).toUpperCase();
  var settledActiveInput =
    activeCellId && app.inputById && app.inputById[activeCellId]
      ? app.inputById[activeCellId]
      : activeCellId && app.table && typeof app.table.querySelector === 'function'
        ? app.table.querySelector('#' + activeCellId)
        : null;
  var settledActiveTargets = settledActiveInput
    ? getNavigationInputRenderTargets(app, settledActiveInput, 'ArrowDown')
    : [];
  var settledRenderedTargets = [];
  for (
    var settledTargetIndex = 0;
    settledTargetIndex < settledActiveTargets.length;
    settledTargetIndex++
  ) {
    var settledTarget = settledActiveTargets[settledTargetIndex];
    if (!settledTarget || !shouldRenderViewportInput(settledTarget)) continue;
    try {
      applyComputedCellRender(app, settledTarget, {
        showFormulas: app.displayMode === 'formulas',
      });
    } catch (error) {
      clearComputedCellRenderState(settledTarget, app);
    }
    settledRenderedTargets.push(settledTarget);
  }
  if (
    settledRenderedTargets.length &&
    typeof app.bindGridInputEvents === 'function'
  ) {
    app.bindGridInputEvents({ inputs: settledRenderedTargets });
  }
  var navigationActiveCellId = String(
    app.viewportNavigationActiveCellId || '',
  ).toUpperCase();
  if (navigationActiveCellId) {
    var navigationActiveInput =
      app.inputById && app.inputById[navigationActiveCellId]
        ? app.inputById[navigationActiveCellId]
        : app.table && typeof app.table.querySelector === 'function'
          ? app.table.querySelector('#' + navigationActiveCellId)
          : null;
    if (navigationActiveInput && navigationActiveInput.isConnected !== false) {
      if (typeof app.setActiveInput === 'function') {
        app.setActiveInput(navigationActiveInput);
      }
      focusGridCellInput(navigationActiveInput);
    }
    app.viewportNavigationActiveCellId = '';
  }
  if (typeof app.syncEditorOverlay === 'function') app.syncEditorOverlay();
}

export function setupViewportRendering(app) {
  if (!app || !app.tableWrap || app.viewportRenderingRuntimeBound) return;
  app.viewportRenderingRuntimeBound = true;
  app.viewportRenderingEnabled = true;
  app.viewportDestroyOffscreenRows = true;
  app.viewportOverscanRows = Math.max(
    8,
    Number(app.viewportOverscanRows || 12),
  );
  app.viewportOverscanColumns = Math.max(
    2,
    Number(app.viewportOverscanColumns || 4),
  );
  app.viewportRenderThreshold = Math.max(
    100,
    Number(app.viewportRenderThreshold || 160),
  );
  app.viewportRenderFramePending = false;
  app.viewportRenderDebounceTimer = null;
  app.viewportRenderDebounceMs = Math.max(
    48,
    Number(app.viewportRenderDebounceMs || 120),
  );
  var ensureInputsRendered = function (inputs) {
    var items = Array.isArray(inputs) ? inputs : [];
    var renderTargets = [];
    for (var inputIndex = 0; inputIndex < items.length; inputIndex++) {
      var renderInput = items[inputIndex];
      if (!renderInput || !shouldRenderViewportInput(renderInput)) continue;
      try {
        applyComputedCellRender(app, renderInput, {
          showFormulas: app.displayMode === 'formulas',
        });
      } catch (error) {
        clearComputedCellRenderState(renderInput, app);
      }
      renderTargets.push(renderInput);
    }
    if (
      renderTargets.length &&
      typeof app.bindGridInputEvents === 'function'
    ) {
      app.bindGridInputEvents({ inputs: renderTargets });
    }
    return renderTargets;
  };
  app.grid.ensureInputRendered = function (input) {
    ensureInputsRendered(input ? [input] : []);
    return input;
  };
  app.grid.ensureNavigationTargetRendered = function (input, key) {
    if (input) syncNavigationActiveVisualState(app, input);
    app.viewportNavigationActiveCellId = String(
      input && input.id ? input.id : '',
    ).toUpperCase();
    var targets = getNavigationInputRenderTargets(app, input, key);
    var activeInputPreviewed = false;
    for (var targetIndex = 0; targetIndex < targets.length; targetIndex++) {
      var target = targets[targetIndex];
      if (!target || !shouldRenderViewportInput(target)) continue;
      applyNavigationCellPreview(app, target);
      if (target === input) activeInputPreviewed = true;
    }
    if (
      activeInputPreviewed &&
      typeof app.bindGridInputEvents === 'function'
    ) {
      app.bindGridInputEvents({ inputs: [input] });
    }
    return input || null;
  };
  var scheduleViewportRender = function () {
    if (app.viewportRenderDebounceTimer) {
      clearTimeout(app.viewportRenderDebounceTimer);
    }
    app.viewportRenderDebounceTimer = setTimeout(function () {
      app.viewportRenderDebounceTimer = null;
      if (app.viewportRenderFramePending) return;
      app.viewportRenderFramePending = true;
      requestAnimationFrame(function () {
        app.viewportRenderFramePending = false;
        if (app.isReportActive && app.isReportActive()) return;
        renderViewportRows(app, { reason: 'scroll' });
      });
    }, app.viewportRenderDebounceMs);
  };
  app.grid.deferViewportRender = function () {
    scheduleViewportRender();
  };
  app.ensureViewportRowMounted = function (rowIndex) {
    var parsedRowIndex = Number(rowIndex || 0);
    if (!Number.isFinite(parsedRowIndex) || parsedRowIndex < 1) return null;
    var row = mountViewportRow(app, parsedRowIndex);
    if (row && app.viewportMountedRowMap) {
      app.viewportMountedRowMap[parsedRowIndex] = true;
      trimNavigationMountedRows(app, parsedRowIndex);
    }
    return row;
  };
  app.remountAllViewportRows = function () {
    ensureDetachedRowState(app);
    var rowCount = Math.max(0, Number(app.gridRows || 0));
    for (var rowIndex = 1; rowIndex <= rowCount; rowIndex++) {
      mountViewportRow(app, rowIndex, { batch: true });
    }
    if (typeof app.refreshGridReferences === 'function') {
      app.refreshGridReferences();
    }
    if (typeof app.bindGridInputEvents === 'function') {
      app.bindGridInputEvents();
    }
    app.mountedRowRange = null;
  };
  app.handleViewportRenderSync = function () {
    scheduleViewportRender();
  };
  app.tableWrap.addEventListener('scroll', app.handleViewportRenderSync, {
    passive: true,
  });
  if (!(app.isReportActive && app.isReportActive())) {
    renderViewportRows(app, { reason: 'setup' });
  }
}

export function cleanupViewportRendering(app) {
  if (!app || !app.tableWrap || !app.handleViewportRenderSync) return;
  app.tableWrap.removeEventListener('scroll', app.handleViewportRenderSync);
  if (app.viewportRenderDebounceTimer) {
    clearTimeout(app.viewportRenderDebounceTimer);
  }
  app.handleViewportRenderSync = null;
  app.ensureViewportRowMounted = null;
  app.remountAllViewportRows = null;
  app.viewportRenderFramePending = false;
  app.viewportRenderDebounceTimer = null;
  app.viewportMountedRowMap = null;
  app.viewportNavigationMountedRowLimit = null;
  app.viewportNavigationActiveCellId = '';
  app.viewportRenderingRuntimeBound = false;
  if (app.grid) {
    app.grid.ensureInputRendered = null;
    app.grid.ensureNavigationTargetRendered = null;
    app.grid.deferViewportRender = null;
  }
}
