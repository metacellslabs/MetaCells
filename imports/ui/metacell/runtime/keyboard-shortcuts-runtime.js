import { applyPresentationToSelection } from './toolbar-actions-runtime.js';
import { getActiveSourceCellId } from './selection-source-runtime.js';

function shouldLogWorkbookPasteDiagnostics() {
  if (typeof window === 'undefined' || !window) return false;
  if (window.__METACELLS_DEBUG_PASTE__ === true) return true;
  if (window.__METACELLS_DEBUG_PASTE__ === false) return false;
  return typeof process !== 'undefined'
    ? process.env.NODE_ENV !== 'production'
    : true;
}

function describePasteElement(element) {
  if (!element) return null;
  return {
    id: String(element.id || ''),
    tagName: String(element.tagName || ''),
    className:
      typeof element.className === 'string'
        ? element.className
        : String(element.className || ''),
    isContentEditable: element.isContentEditable === true,
    readOnly: element.readOnly === true,
    disabled: element.disabled === true,
  };
}

function logWorkbookPasteDiagnostics(payload) {
  if (!shouldLogWorkbookPasteDiagnostics()) return;
  try {
    console.log(
      JSON.stringify({
        scope: 'workbook',
        event: 'global.paste',
        ts: Date.now(),
        ...payload,
      }),
    );
  } catch (_error) {}
}

function canUseWorkbookActiveCellShortcut(app, activeEl, isEditableTarget) {
  if (!app || app.isReportActive() || !app.activeInput) return false;
  if (!isEditableTarget) return true;
  return activeEl === app.activeInput || activeEl === app.formulaInput;
}

function isSpaceKey(event) {
  if (!event) return false;
  return event.key === ' ' || event.key === 'Spacebar' || event.code === 'Space';
}

function isArrowKey(key) {
  return (
    key === 'ArrowUp' ||
    key === 'ArrowDown' ||
    key === 'ArrowLeft' ||
    key === 'ArrowRight'
  );
}

function isReportActive(app) {
  return !!(app && typeof app.isReportActive === 'function' && app.isReportActive());
}

function elementHasClass(element, className) {
  if (!element || !className) return false;
  if (
    element.classList &&
    typeof element.classList.contains === 'function' &&
    element.classList.contains(className)
  ) {
    return true;
  }
  return String(element.className || '')
    .split(/\s+/)
    .includes(className);
}

function isGridKeyboardTarget(element) {
  if (!element) return false;
  if (
    elementHasClass(element, 'cell-focus-proxy') ||
    elementHasClass(element, 'cell-anchor-input')
  ) {
    return true;
  }
  return !!(
    element.closest &&
    element.closest('td') &&
    (element.closest('.cell-focus-proxy') ||
      element.closest('.cell-anchor-input'))
  );
}

function restoreActiveInputAfterShortcutSelection(app, input) {
  if (!app || !input) return;
  if (typeof app.setSelectionAnchor === 'function') {
    app.setSelectionAnchor(input.id);
  }
  if (typeof app.setActiveInput === 'function') {
    app.extendSelectionNav = true;
    app.setActiveInput(input);
    app.extendSelectionNav = false;
  }
  if (typeof app.focusCellProxy === 'function') {
    app.focusCellProxy(input);
  }
}

function handleRowColumnSpaceShortcut(app, event, isEditableTarget) {
  if (!app || !event || isEditableTarget || isReportActive(app) || !app.activeInput) {
    return false;
  }
  if (event.altKey || !isSpaceKey(event)) return false;
  var isRowShortcut = event.shiftKey && !event.metaKey && !event.ctrlKey;
  var isColumnShortcut =
    !event.shiftKey && (event.metaKey || event.ctrlKey);
  if (!isRowShortcut && !isColumnShortcut) return false;
  var originalInput = app.activeInput;
  var parsed =
    typeof app.parseCellId === 'function'
      ? app.parseCellId(originalInput.id)
      : null;
  if (!parsed) return false;
  event.preventDefault();
  if (isRowShortcut && typeof app.selectEntireRow === 'function') {
    app.selectEntireRow(parsed.row, parsed.row);
    restoreActiveInputAfterShortcutSelection(app, originalInput);
    return true;
  }
  if (isColumnShortcut && typeof app.selectEntireColumn === 'function') {
    app.selectEntireColumn(parsed.col, parsed.col);
    restoreActiveInputAfterShortcutSelection(app, originalInput);
    return true;
  }
  return true;
}

function resolveKeyboardNavigationInput(app) {
  if (!app) return null;
  if (app.activeInput && app.activeInput.id) return app.activeInput;
  var activeCellId = String(app.activeCellId || '').toUpperCase();
  if (activeCellId && typeof app.getCellInput === 'function') {
    var activeCellInput = app.getCellInput(activeCellId);
    if (activeCellInput) {
      if (typeof app.setActiveInput === 'function') {
        app.setActiveInput(activeCellInput);
      }
      return activeCellInput;
    }
  }
  if (typeof app.ensureActiveCell === 'function') {
    app.ensureActiveCell();
  }
  return app.activeInput && app.activeInput.id ? app.activeInput : null;
}

function handleGlobalArrowNavigation(app, event, isEditableTarget) {
  var eventTarget = event && event.target ? event.target : null;
  var activeElement =
    typeof document !== 'undefined' && document ? document.activeElement : null;
  if (
    !app ||
    !event ||
    !isArrowKey(event.key) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget ||
    isReportActive(app) ||
    isGridKeyboardTarget(eventTarget) ||
    isGridKeyboardTarget(activeElement) ||
    !app.grid ||
    typeof app.grid.focusCellByArrow !== 'function'
  ) {
    return false;
  }
  var navigationInput = resolveKeyboardNavigationInput(app);
  if (!navigationInput) return false;
  if (
    typeof app.isEditingCell === 'function' &&
    app.isEditingCell(navigationInput)
  ) {
    return false;
  }
  event.preventDefault();
  if (event.shiftKey && typeof app.moveSelectionByArrow === 'function') {
    app.moveSelectionByArrow(navigationInput, event.key);
    return true;
  }
  if (event.shiftKey) return true;
  if (typeof app.clearSelectionRange === 'function') {
    app.clearSelectionRange();
  }
  app.grid.focusCellByArrow(navigationInput, event.key);
  return true;
}

export function handleWorkbookGlobalClick(app, e) {
  if (!app.addTabMenu || app.addTabMenu.style.display === 'none') return;
  if (e.target === app.addTabButton) return;
  if (
    app.addTabButton &&
    app.addTabButton.contains &&
    app.addTabButton.contains(e.target)
  ) {
    return;
  }
  if (app.addTabMenu.contains && app.addTabMenu.contains(e.target)) return;
  app.hideAddTabMenu();
}

export function handleWorkbookGlobalPaste(app, e) {
  var activeEl = document.activeElement;
  var isEditableTarget = !!(
    activeEl &&
    ((activeEl.tagName === 'INPUT' && !activeEl.readOnly && !activeEl.disabled) ||
      activeEl === app.formulaInput ||
      activeEl === app.cellNameInput ||
      activeEl === app.reportEditor ||
      (activeEl.tagName === 'TEXTAREA' &&
        activeEl !== app.activeInput &&
        activeEl !== app.formulaInput) ||
      (activeEl.tagName === 'INPUT' &&
        activeEl !== app.activeInput &&
        activeEl !== app.formulaInput &&
        activeEl !== app.cellNameInput) ||
      activeEl.isContentEditable)
  );
  logWorkbookPasteDiagnostics({
    phase: 'enter',
    isEditableTarget: isEditableTarget,
    isReportActive: !!(app && typeof app.isReportActive === 'function' && app.isReportActive()),
    hasActiveInput: !!(app && app.activeInput),
    activeElement: describePasteElement(activeEl),
    activeInput: describePasteElement(app && app.activeInput),
    formulaInput: describePasteElement(app && app.formulaInput),
    clipboardTypes:
      e && e.clipboardData && typeof e.clipboardData.types !== 'undefined'
        ? Array.from(e.clipboardData.types || [])
        : [],
    defaultPrevented: !!(e && e.defaultPrevented),
  });
  if (isEditableTarget || app.isReportActive() || !app.activeInput) return false;
  var clipboardData = e.clipboardData || null;
  if (typeof app.handleAttachmentPaste === 'function') {
    var handledAttachment = app.handleAttachmentPaste(app.activeInput, clipboardData);
    if (handledAttachment) {
      logWorkbookPasteDiagnostics({
        phase: 'exit',
        result: 'attachment',
        activeElement: describePasteElement(activeEl),
        activeInput: describePasteElement(app.activeInput),
      });
      e.preventDefault();
      return true;
    }
  }
  var text =
    clipboardData && typeof clipboardData.getData === 'function'
      ? String(clipboardData.getData('text/plain') || '')
      : '';
  if (!text) {
    logWorkbookPasteDiagnostics({
      phase: 'exit',
      result: 'empty_clipboard',
      activeElement: describePasteElement(activeEl),
      activeInput: describePasteElement(app.activeInput),
    });
    return false;
  }
  e.preventDefault();
  logWorkbookPasteDiagnostics({
    phase: 'exit',
    result: 'apply_text',
    textLength: text.length,
    textPreview: text.slice(0, 120),
    activeElement: describePasteElement(activeEl),
    activeInput: describePasteElement(app.activeInput),
  });
  app.applyPastedText(text);
  return true;
}

export function handleWorkbookGlobalKeydown(app, e) {
  if (
    e &&
    e.key === 'Escape' &&
    app &&
    app.attachmentContentUiState &&
    app.attachmentContentUiState.open === true &&
    typeof app.hideAttachmentContentOverlay === 'function'
  ) {
    e.preventDefault();
    app.hideAttachmentContentOverlay();
    return true;
  }

  var activeEl = document.activeElement;
  if (
    app.mentionAutocompleteState &&
    (e.key === 'ArrowDown' ||
      e.key === 'ArrowUp' ||
      e.key === 'Enter' ||
      e.key === 'Tab' ||
      e.key === 'Escape')
  ) {
    var mentionInput = app.formulaInput || app.activeInput;
    if (mentionInput && app.handleMentionAutocompleteKeydown(e, mentionInput)) {
      return true;
    }
  }
  if (
    app.formulaAutocompleteState &&
    typeof app.handleFormulaAutocompleteKeydown === 'function' &&
    (e.key === 'ArrowDown' ||
      e.key === 'ArrowUp' ||
      e.key === 'Enter' ||
      e.key === 'Tab' ||
      e.key === 'Escape')
  ) {
    var formulaInput =
      app.formulaAutocompleteState.input ||
      (typeof app.getActiveEditorInput === 'function'
        ? app.getActiveEditorInput()
        : null) ||
      app.formulaInput ||
      app.activeInput;
    if (formulaInput && app.handleFormulaAutocompleteKeydown(e, formulaInput)) {
      return true;
    }
  }
  if (
    e &&
    e.key === 'Escape' &&
    app &&
    typeof app.clearCopiedRangeHighlight === 'function' &&
    app.clearCopiedRangeHighlight()
  ) {
    e.preventDefault();
    return true;
  }
  var isEditableTarget = !!(
    activeEl &&
    ((activeEl.tagName === 'INPUT' && !activeEl.readOnly && !activeEl.disabled) ||
      activeEl === app.formulaInput ||
      activeEl === app.cellNameInput ||
      activeEl === app.reportEditor ||
      (activeEl.tagName === 'TEXTAREA' &&
        activeEl !== app.activeInput &&
        activeEl !== app.formulaInput) ||
      (activeEl.tagName === 'INPUT' &&
        activeEl !== app.activeInput &&
        activeEl !== app.formulaInput &&
        activeEl !== app.cellNameInput) ||
      activeEl.isContentEditable)
  );
  if (handleRowColumnSpaceShortcut(app, e, isEditableTarget)) {
    return true;
  }
  if (handleGlobalArrowNavigation(app, e, isEditableTarget)) {
    return true;
  }
  if (
    !e.metaKey &&
    !e.ctrlKey &&
    (e.key === 'Delete' || e.key === 'Backspace') &&
    !isEditableTarget &&
    !isReportActive(app) &&
    app.activeInput
  ) {
    e.preventDefault();
    app.clearSelectedCells();
    return true;
  }

  if ((e.metaKey || e.ctrlKey) && !e.altKey) {
    var key = String(e.key || '').toLowerCase();
    var isReportEditing = !!(
      activeEl &&
      app.reportEditor &&
      activeEl === app.reportEditor &&
      app.reportMode === 'edit'
    );
    var shouldUseWorkbookHistory = !app.hasUnsavedFormulaBarEdit() && !isReportEditing;
    var isDisplayModeShortcut =
      key === '/' ||
      key === '?' ||
      key === '`' ||
      e.code === 'Backquote' ||
      e.code === 'Slash' ||
      e.code === 'NumpadDivide';
    if (!isEditableTarget && !isReportActive(app) && key === 'c' && app.activeInput) {
      e.preventDefault();
      app.copySelectedRangeToClipboard();
      return true;
    }
    if (!isEditableTarget && !isReportActive(app) && key === 'v' && app.activeInput) {
      e.preventDefault();
      if (typeof app.pasteFromClipboard === 'function') {
        app.pasteFromClipboard();
      }
      return true;
    }
    if (!isEditableTarget && !isReportActive(app) && key === 'x' && app.activeInput) {
      e.preventDefault();
      if (typeof app.cutSelectedRangeToClipboard === 'function') {
        app.cutSelectedRangeToClipboard();
      }
      return true;
    }
    if (!isEditableTarget && !isReportActive(app) && key === 'd' && app.activeInput) {
      e.preventDefault();
      if (typeof app.fillSelectedRangeDown === 'function') {
        app.fillSelectedRangeDown();
      }
      return true;
    }
    if (
      !isEditableTarget &&
      !isReportActive(app) &&
      key === 'r' &&
      e.ctrlKey &&
      !e.metaKey &&
      app.activeInput
    ) {
      e.preventDefault();
      if (typeof app.fillSelectedRangeRight === 'function') {
        app.fillSelectedRangeRight();
      }
      return true;
    }
    if (shouldUseWorkbookHistory && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) app.redo();
      else app.undo();
      return true;
    }
    if (shouldUseWorkbookHistory && key === 'y') {
      e.preventDefault();
      app.redo();
      return true;
    }
    if (!isReportEditing && isDisplayModeShortcut) {
      e.preventDefault();
      app.setDisplayMode(app.displayMode === 'formulas' ? 'values' : 'formulas');
      return true;
    }
    if (!isReportEditing && key === 'k' && !isReportActive(app)) {
      e.preventDefault();
      if (typeof app.runManualAIUpdate === 'function') {
        app.runManualAIUpdate();
      }
      return true;
    }
    if (
      !isReportEditing &&
      canUseWorkbookActiveCellShortcut(app, activeEl, isEditableTarget)
    ) {
      if (key === '1' || key === '2' || key === '3' || key === '4') {
        e.preventDefault();
        if (typeof app.applyAIResultMode === 'function') {
          app.applyAIResultMode(
            key === '1'
              ? 'none'
              : key === '2'
                ? 'value'
                : key === '3'
                  ? 'list'
                  : 'table',
          );
        }
        return true;
      }
      if (key === '5') {
        e.preventDefault();
        if (typeof app.prepareActiveCellAttachmentSelection === 'function') {
          app.prepareActiveCellAttachmentSelection();
        }
        return true;
      }
      if (key === '0') {
        e.preventDefault();
        import('./cell-debug-ticket-runtime.js').then(function (runtime) {
          runtime.openActiveCellDebugTicketPrompt(app);
        });
        return true;
      }
    }
    if (!isReportEditing && key === '7' && !isReportActive(app)) {
      e.preventDefault();
      if (e.shiftKey) {
        if (typeof app.copySelectedRangeDebugToClipboard === 'function') {
          app.copySelectedRangeDebugToClipboard();
        }
        return true;
      }
      var trimCellId = getActiveSourceCellId(app);
      if (!trimCellId) return true;
      var currentTrimPresentation = app.storage.getCellPresentation(
        app.activeSheetId,
        trimCellId,
      );
      applyPresentationToSelection(
        app,
        { trimDisplayValue: !(currentTrimPresentation && currentTrimPresentation.trimDisplayValue) },
        'cell-trim-display-value',
      );
      return true;
    }
    if (!isReportEditing && key === '8' && !isReportActive(app)) {
      e.preventDefault();
      if (e.shiftKey) {
        if (typeof app.copySelectedRangeDebugToClipboard === 'function') {
          app.copySelectedRangeDebugToClipboard();
        }
        return true;
      }
      if (typeof app.runManualAIUpdate === 'function') {
        app.runManualAIUpdate({ forceRefreshAI: true });
      }
      return true;
    }
    if (!isReportEditing && key === 'b' && app.activeInput && !isReportActive(app)) {
      e.preventDefault();
      var boldCellId = getActiveSourceCellId(app);
      if (!boldCellId) return true;
      var currentBold = app.storage.getCellPresentation(
        app.activeSheetId,
        boldCellId,
      );
      applyPresentationToSelection(app, { bold: !currentBold.bold }, 'cell-bold');
      return true;
    }
    if (!isReportEditing && key === 'i' && app.activeInput && !isReportActive(app)) {
      e.preventDefault();
      var italicCellId = getActiveSourceCellId(app);
      if (!italicCellId) return true;
      var currentItalic = app.storage.getCellPresentation(
        app.activeSheetId,
        italicCellId,
      );
      applyPresentationToSelection(app, { italic: !currentItalic.italic }, 'cell-italic');
      return true;
    }
  }
  if (e.key !== 'Escape') return false;
  app.hideAddTabMenu();
  app.hideFormulaTrackerPanel();
  return false;
}
