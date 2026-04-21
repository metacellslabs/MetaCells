import { focusGridCellInput } from './grid-cell-runtime.js';
import { resolveGridCellAtPoint } from './grid-pointer-hit-test-runtime.js';
import { getSelectionRangeState, setSelectionRangeState } from './selection-range-facade.js';

function isPointerWithinCellBounds(app, cell, event) {
  var resolved =
    app &&
    event &&
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number'
      ? resolveGridCellAtPoint(app, event.clientX, event.clientY)
      : null;
  if (resolved) {
    return resolved.cell === cell;
  }
  if (
    !cell ||
    !event ||
    typeof event.clientX !== 'number' ||
    typeof event.clientY !== 'number' ||
    typeof cell.getBoundingClientRect !== 'function'
  ) {
    return true;
  }
  var rect = cell.getBoundingClientRect();
  var tolerance = 0.5;
  return !(
    event.clientX < rect.left - tolerance ||
    event.clientX > rect.right + tolerance ||
    event.clientY < rect.top - tolerance ||
    event.clientY > rect.bottom + tolerance
  );
}

export function clearHeaderSelectionHighlight(app) {
  var maxRow = app.table.rows.length - 1;
  var maxCol = app.table.rows[0].cells.length - 1;

  for (var col = 1; col <= maxCol; col++) {
    app.table.rows[0].cells[col].classList.remove('selected-col-header');
    app.table.rows[0].cells[col].classList.remove('active-col-header');
  }
  for (var row = 1; row <= maxRow; row++) {
    app.table.rows[row].cells[0].classList.remove('selected-row-header');
    app.table.rows[row].cells[0].classList.remove('active-row-header');
  }
  app.table.rows[0].cells[0].classList.remove('selected-corner-header');
}

export function updateAxisHeaderHighlight(app) {
  var maxRow = app.table.rows.length - 1;
  var maxCol = app.table.rows[0].cells.length - 1;

  for (var col = 1; col <= maxCol; col++) {
    app.table.rows[0].cells[col].classList.remove('active-col-header');
  }
  for (var row = 1; row <= maxRow; row++) {
    app.table.rows[row].cells[0].classList.remove('active-row-header');
  }

  var selectionRange = getSelectionRangeState(app);
  if (selectionRange) {
    for (var c = selectionRange.startCol; c <= selectionRange.endCol; c++) {
      if (c < 1 || c > maxCol) continue;
      app.table.rows[0].cells[c].classList.add('active-col-header');
    }
    for (var r = selectionRange.startRow; r <= selectionRange.endRow; r++) {
      if (r < 1 || r > maxRow) continue;
      app.table.rows[r].cells[0].classList.add('active-row-header');
    }
    return;
  }

  if (!app.activeInput) return;
  var parsed = app.parseCellId(app.activeInput.id);
  if (!parsed) return;
  if (parsed.col >= 1 && parsed.col <= maxCol)
    app.table.rows[0].cells[parsed.col].classList.add('active-col-header');
  if (parsed.row >= 1 && parsed.row <= maxRow)
    app.table.rows[parsed.row].cells[0].classList.add('active-row-header');
}

export function bindHeaderSelectionEvents(app) {
  if (!app || !app.table) return;
  if (app.table.dataset.boundHeaderSelection === 'true') return;
  app.table.dataset.boundHeaderSelection = 'true';

  app.table.addEventListener('mousedown', function (event) {
    var headerTarget = resolveHeaderSelectionTarget(app, event);
    if (!headerTarget) return;
    event.preventDefault();
    startHeaderSelectionDrag(app, headerTarget.mode, headerTarget.index);
  });

  app.table.addEventListener('click', function (event) {
    var headerTarget = resolveHeaderSelectionTarget(app, event);
    if (!headerTarget) return;
    event.preventDefault();
    applyHeaderSelectionRange(
      app,
      headerTarget.mode,
      headerTarget.index,
      headerTarget.index,
    );
  });
}

function resolveHeaderSelectionTarget(app, event) {
  if (!event || event.button !== 0 || !event.target || !event.target.closest) {
    return null;
  }
  var cell = event.target.closest('td');
  if (!cell || !cell.parentElement) return null;
  if (!isPointerWithinCellBounds(app, cell, event)) return null;

  var rowIndex = cell.parentElement.rowIndex;
  var cellIndex = cell.cellIndex;
  if (rowIndex === 0 && cellIndex > 0) {
    if (
      event.target.closest('.col-resize-handle') ||
      event.target.closest('.sort-button')
    ) {
      return null;
    }
    return {
      mode: 'col',
      index: cellIndex,
    };
  }
  if (rowIndex > 0 && cellIndex === 0) {
    if (event.target.closest('.row-resize-handle')) return null;
    return {
      mode: 'row',
      index: rowIndex,
    };
  }
  return null;
}

export function startHeaderSelectionDrag(app, mode, anchorIndex) {
  if (mode !== 'row' && mode !== 'col') return;
  if (!anchorIndex || anchorIndex < 1) return;
  app.headerSelectionDrag = {
    mode: mode,
    anchorIndex: anchorIndex,
    targetIndex: anchorIndex,
  };

  applyHeaderSelectionRange(app, mode, anchorIndex, anchorIndex);

  var onMove = (e) => onHeaderSelectionDragMove(app, e);
  var onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    app.headerSelectionDrag = null;
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

export function onHeaderSelectionDragMove(app, event) {
  if (!app.headerSelectionDrag) return;
  var resolved =
    event &&
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number'
      ? resolveGridCellAtPoint(app, event.clientX, event.clientY)
      : null;
  var td = resolved && resolved.cell ? resolved.cell : null;
  if (
    !td &&
    typeof document !== 'undefined' &&
    document &&
    typeof document.elementFromPoint === 'function'
  ) {
    var el = document.elementFromPoint(event.clientX, event.clientY);
    td = el && el.closest ? el.closest('td') : null;
  }
  if (!td) return;
  var mode = app.headerSelectionDrag.mode;
  var index =
    mode === 'row'
      ? td.parentElement
        ? td.parentElement.rowIndex
        : 0
      : td.cellIndex;
  if (mode === 'row' && td.cellIndex !== 0) return;
  if (mode === 'col' && (!td.parentElement || td.parentElement.rowIndex !== 0))
    return;
  if (index < 1 || index === app.headerSelectionDrag.targetIndex) return;

  app.headerSelectionDrag.targetIndex = index;
  applyHeaderSelectionRange(
    app,
    mode,
    app.headerSelectionDrag.anchorIndex,
    index,
  );
}

export function applyHeaderSelectionRange(app, mode, fromIndex, toIndex) {
  var start = Math.min(fromIndex, toIndex);
  var end = Math.max(fromIndex, toIndex);
  if (mode === 'row') {
    selectEntireRow(app, start, end);
  } else if (mode === 'col') {
    selectEntireColumn(app, start, end);
  }
}

export function selectEntireRow(app, startRow, endRow) {
  var maxCol = app.table.rows[0].cells.length - 1;
  var from = Math.max(1, Math.min(startRow, endRow));
  var to = Math.max(1, Math.max(startRow, endRow));
  var anchorId = app.formatCellId(1, from);
  app.setSelectionAnchor(anchorId);
  setSelectionRangeState(app, {
    startCol: 1,
    endCol: maxCol,
    startRow: from,
    endRow: to,
  });
  app.highlightSelectionRange();
  var target = app.inputById[app.formatCellId(1, from)];
  if (target) {
    app.extendSelectionNav = true;
    app.setActiveInput(target);
    app.extendSelectionNav = false;
    focusGridCellInput(target);
  }
}

export function selectEntireColumn(app, startCol, endCol) {
  var maxRow = app.table.rows.length - 1;
  var from = Math.max(1, Math.min(startCol, endCol));
  var to = Math.max(1, Math.max(startCol, endCol));
  var anchorId = app.formatCellId(from, 1);
  app.setSelectionAnchor(anchorId);
  setSelectionRangeState(app, {
    startCol: from,
    endCol: to,
    startRow: 1,
    endRow: maxRow,
  });
  app.highlightSelectionRange();
  var target = app.inputById[app.formatCellId(from, 1)];
  if (target) {
    app.extendSelectionNav = true;
    app.setActiveInput(target);
    app.extendSelectionNav = false;
    focusGridCellInput(target);
  }
}
