import { getSelectionRangeState } from './selection-range-facade.js';
import { focusGridCellInput } from './grid-cell-runtime.js';

function isArrowKey(key) {
  return (
    key === 'ArrowUp' ||
    key === 'ArrowDown' ||
    key === 'ArrowLeft' ||
    key === 'ArrowRight'
  );
}

function isSpaceKey(event) {
  if (!event) return false;
  return event.key === ' ' || event.key === 'Spacebar' || event.code === 'Space';
}

function isEditCellShortcut(event) {
  if (!event) return false;
  if (event.key === 'F2') return true;
  return (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    String(event.key || '').toLowerCase() === 'e'
  );
}

function focusCellByCoords(app, rowIndex, colIndex) {
  if (!app || !app.grid || typeof app.grid.getInputByCoords !== 'function') {
    return false;
  }
  var input = app.grid.getInputByCoords(rowIndex, colIndex);
  if (!input) return false;
  if (typeof app.clearSelectionRange === 'function') {
    app.clearSelectionRange();
  }
  focusGridCellInput(input);
  return true;
}

function focusRowEdge(app, input, key, options) {
  if (!app || !input || !input.parentElement) return false;
  var opts = options || {};
  var row = input.parentElement.parentElement;
  if (!row) return false;
  var rowIndex = row.rowIndex;
  var bounds =
    app.grid && typeof app.grid.getGridBounds === 'function'
      ? app.grid.getGridBounds()
      : null;
  var maxCol = bounds ? bounds.cols : row.cells.length - 1;
  var colIndex = key === 'Home' ? 1 : maxCol;
  if (opts.extend && typeof app.setSelectionRange === 'function') {
    var target = app.grid.getInputByCoords(rowIndex, colIndex);
    if (!target) return false;
    var anchor =
      (typeof app.getSelectionAnchorCellId === 'function'
        ? app.getSelectionAnchorCellId()
        : app.selectionAnchorId) || input.id;
    app.setSelectionRange(anchor, target.id);
    focusGridCellInput(target);
    return true;
  }
  return focusCellByCoords(app, rowIndex, colIndex);
}

function focusSheetEdge(app, key) {
  if (!app || !app.grid || typeof app.grid.getGridBounds !== 'function') {
    return false;
  }
  var bounds = app.grid.getGridBounds();
  var rowIndex = key === 'Home' ? 1 : bounds.rows;
  var colIndex = key === 'Home' ? 1 : bounds.cols;
  return focusCellByCoords(app, rowIndex, colIndex);
}

function restoreShortcutActiveCell(app, input) {
  if (!app || !input) return;
  if (typeof app.setSelectionAnchor === 'function') {
    app.setSelectionAnchor(input.id);
  }
  if (typeof app.setActiveInput === 'function') {
    app.extendSelectionNav = true;
    app.setActiveInput(input);
    app.extendSelectionNav = false;
  }
  focusGridCellInput(input);
}

function selectEntireRowFromShortcut(app, input, rowIndex) {
  if (!app || !input || typeof app.selectEntireRow !== 'function') return;
  app.selectEntireRow(rowIndex, rowIndex);
  restoreShortcutActiveCell(app, input);
}

function selectEntireColumnFromShortcut(app, input, colIndex) {
  if (!app || !input || typeof app.selectEntireColumn !== 'function') return;
  app.selectEntireColumn(colIndex, colIndex);
  restoreShortcutActiveCell(app, input);
}

function isFillDownShortcut(event) {
  if (!event || event.altKey || event.shiftKey) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  return String(event.key || '').toLowerCase() === 'd';
}

function isFillRightShortcut(event) {
  if (!event || event.altKey || event.shiftKey) return false;
  if (!event.ctrlKey || event.metaKey) return false;
  return String(event.key || '').toLowerCase() === 'r';
}

export function bindCellFocusProxyEvents(app, input) {
  var proxy =
    app.grid && typeof app.grid.getFocusProxy === 'function'
      ? app.grid.getFocusProxy(input)
      : input.parentElement.querySelector('.cell-focus-proxy');
  if (!proxy || proxy.dataset.bound === 'true') return;
  proxy.dataset.bound = 'true';

  proxy.addEventListener('keydown', function (e) {
    var targetInput = input;
    if (
      app.isEditingCell(targetInput) &&
      app.handleMentionAutocompleteKeydown &&
      app.handleMentionAutocompleteKeydown(e, targetInput)
    ) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (
      app.isEditingCell(targetInput) &&
      typeof app.handleFormulaAutocompleteKeydown === 'function' &&
      app.handleFormulaAutocompleteKeydown(e, targetInput)
    ) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (
      !app.isEditingCell(targetInput) &&
      !e.metaKey &&
      !e.altKey &&
      e.shiftKey &&
      isSpaceKey(e)
    ) {
      e.preventDefault();
      var parsedForRow = app.parseCellId(targetInput.id);
      if (parsedForRow) {
        selectEntireRowFromShortcut(app, targetInput, parsedForRow.row);
      }
      return;
    }
    if (
      !app.isEditingCell(targetInput) &&
      !e.metaKey &&
      !e.altKey &&
      e.ctrlKey &&
      isSpaceKey(e)
    ) {
      e.preventDefault();
      var parsedForCol = app.parseCellId(targetInput.id);
      if (parsedForCol) {
        selectEntireColumnFromShortcut(app, targetInput, parsedForCol.col);
      }
      return;
    }
    if (!app.isEditingCell(targetInput) && isEditCellShortcut(e)) {
      e.preventDefault();
      if (typeof app.startEditingCell === 'function') {
        app.startEditingCell(targetInput);
      } else {
        app.handleCellEditingEnter(targetInput, { origin: 'cell' });
      }
      return;
    }
    if (app.isEditingCell(targetInput) && app.isDirectTypeKey(e)) {
      var editorInput =
        (typeof app.getActiveEditorInput === 'function'
          ? app.getActiveEditorInput()
          : null) ||
        app.formulaInput ||
        targetInput;
      var currentValue =
        typeof app.getEditingSessionDraft === 'function'
          ? app.getEditingSessionDraft(targetInput.id)
          : targetInput.value;
      var raw = String(
        currentValue == null ? '' : currentValue,
      );
      var insertText =
        typeof app.getDirectTypeValue === 'function'
          ? app.getDirectTypeValue(e)
          : String(e.key || '');
      var start =
        editorInput &&
        typeof editorInput.selectionStart === 'number' &&
        document.activeElement === editorInput
          ? editorInput.selectionStart
          : raw.length;
      var end =
        editorInput &&
        typeof editorInput.selectionEnd === 'number' &&
        document.activeElement === editorInput
          ? editorInput.selectionEnd
          : raw.length;
      var nextRaw =
        raw.slice(0, start) + insertText + raw.slice(end);
      e.preventDefault();
      if (typeof app.syncActiveEditorValue === 'function') {
        app.syncActiveEditorValue(nextRaw);
      } else {
        targetInput.value = nextRaw;
      }
      if (typeof app.syncCellDraft === 'function') {
        app.syncCellDraft(targetInput, nextRaw, {
          origin: 'cell',
        });
      }
      var nextCaret = start + insertText.length;
      if (typeof app.focusActiveEditor === 'function') {
        app.focusActiveEditor();
      }
      var nextEditor =
        typeof app.getActiveEditorInput === 'function'
          ? app.getActiveEditorInput()
          : null;
      if (!nextEditor) {
        nextEditor = editorInput || targetInput;
        if (nextEditor && typeof nextEditor.focus === 'function') {
          nextEditor.focus();
        }
      }
      if (
        nextEditor &&
        typeof app.setEditorSelectionRange === 'function'
      ) {
        app.setEditorSelectionRange(
          nextCaret,
          nextCaret,
          nextEditor,
        );
      }
      return;
    }
    if (!app.isEditingCell(targetInput) && app.isDirectTypeKey(e)) {
      var directTypeValue =
        typeof app.getDirectTypeValue === 'function'
          ? app.getDirectTypeValue(e)
          : String(e.key || '');
      e.preventDefault();
      app.handleCellDirectType(targetInput, directTypeValue, {
        clearSelection: true,
        origin: 'cell',
      });
      return;
    }
    if (!e.metaKey && !e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      app.handleCellEditingEnter(targetInput, { origin: 'cell' });
      app.clearSelectionRange();
      return;
    }
    if (!app.isEditingCell(targetInput) && (e.key === 'Home' || e.key === 'End')) {
      if (e.altKey) return;
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) focusSheetEdge(app, e.key);
      else focusRowEdge(app, targetInput, e.key, { extend: !!e.shiftKey });
      return;
    }
    if (
      !app.isEditingCell(targetInput) &&
      (isFillDownShortcut(e) || isFillRightShortcut(e))
    ) {
      e.preventDefault();
      if (isFillDownShortcut(e)) {
        if (typeof app.fillSelectedRangeDown === 'function') {
          app.fillSelectedRangeDown();
        }
      } else if (typeof app.fillSelectedRangeRight === 'function') {
        app.fillSelectedRangeRight();
      }
      return;
    }
    if (!e.metaKey && !e.ctrlKey && e.key === 'Tab') {
      e.preventDefault();
      app.grid.focusCellByArrow(targetInput, e.shiftKey ? 'ArrowLeft' : 'ArrowRight');
      return;
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      (e.key === 'Delete' || e.key === 'Backspace')
    ) {
      e.preventDefault();
      app.clearSelectedCells();
      return;
    }
    if (
      !app.isEditingCell(targetInput) &&
      (e.metaKey || e.ctrlKey) &&
      (e.key === 'a' || e.key === 'A')
    ) {
      e.preventDefault();
      var now = Date.now();
      var isDoublePress = now - app.lastSelectAllShortcutTs < 500;
      app.lastSelectAllShortcutTs = now;
      if (isDoublePress) app.selectWholeSheetRegion();
      else app.selectNearestValueRegionFromActive(input);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      app.copySelectedRangeToClipboard();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'v' || e.key === 'V')) {
      e.preventDefault();
      if (typeof app.pasteFromClipboard === 'function') {
        app.pasteFromClipboard();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'x' || e.key === 'X')) {
      e.preventDefault();
      if (typeof app.cutSelectedRangeToClipboard === 'function') {
        app.cutSelectedRangeToClipboard();
      }
      return;
    }
    if (
      !app.isEditingCell(targetInput) &&
      (e.metaKey || e.ctrlKey) &&
      isArrowKey(e.key)
    ) {
      e.preventDefault();
      if (e.shiftKey) {
        var currentSelectionRange = getSelectionRangeState(app);
        var hadSelection = !!currentSelectionRange;
        var jumpSource = app.getSelectionEdgeInputForDirection(
          targetInput,
          e.key,
        );
        app.extendSelectionNav = true;
        var jumpTargetInput = app.moveToNextFilledCell(
          jumpSource || targetInput,
          e.key,
        );
        app.extendSelectionNav = false;
        if (jumpTargetInput) {
          if (
            hadSelection && getSelectionRangeState(app)
          ) {
            app.extendSelectionRangeTowardCell(jumpTargetInput.id, e.key);
          } else {
            var anchor =
              (typeof app.getSelectionAnchorCellId === 'function'
                ? app.getSelectionAnchorCellId()
                : app.selectionAnchorId) || targetInput.id;
            app.setSelectionRange(anchor, jumpTargetInput.id);
          }
        }
      } else {
        app.clearSelectionRange();
        app.moveToNextFilledCell(targetInput, e.key);
      }
      return;
    }
    if (
      e.shiftKey &&
      isArrowKey(e.key)
    ) {
      e.preventDefault();
      app.moveSelectionByArrow(targetInput, e.key);
      return;
    }
    if (!e.shiftKey && e.key === 'Enter') {
      app.clearSelectionRange();
    }
    if (app.grid.focusCellByArrow(targetInput, e.key)) {
      e.preventDefault();
    }
  });
}
