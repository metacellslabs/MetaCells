import {
  buildFormulaBarRawValue,
  getFormulaBarDisplayValue,
  getFormulaBarRawValue,
} from './formula-bar-display-runtime.js';
import { shouldStartFormulaMentionNavigation } from './formula-mention-runtime.js';
import {
  canReadClipboardText,
  readClipboardText,
} from './browser-runtime.js';

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function getEditingOwnerSheetId(app) {
  return typeof app.getEditingOwnerSheetId === 'function'
    ? String(app.getEditingOwnerSheetId() || '')
    : getVisibleSheetId(app);
}

function shouldHandleFormulaMentionArrow(app, input, raw, event) {
  void event;
  return shouldStartFormulaMentionNavigation(app, input, raw);
}

function shouldKeepFormulaBarDraftOnBlur(app, event) {
  if (app.getCrossSheetPickContext && app.getCrossSheetPickContext()) {
    return true;
  }
  var related =
    event && event.relatedTarget ? event.relatedTarget : document.activeElement;
  if (!related) return false;
  if (related === app.editorOverlayInput || related === app.formulaInput) {
    return true;
  }
  if (
    app.editorOverlay &&
    app.editorOverlay.contains &&
    app.editorOverlay.contains(related)
  ) {
    return true;
  }
  if (
    app.mentionAutocomplete &&
    app.mentionAutocomplete.contains &&
    app.mentionAutocomplete.contains(related)
  ) {
    return true;
  }
  if (related.closest) {
    return !!related.closest('.mention-autocomplete, .formula-autocomplete');
  }
  return false;
}

function isPasteShortcut(event) {
  if (!event) return false;
  if (event.altKey) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  return String(event.key || '').toLowerCase() === 'v';
}

function dispatchSyntheticInputEvent(input) {
  if (!input || typeof input.dispatchEvent !== 'function') return;
  var syntheticEvent = null;
  if (typeof Event === 'function') {
    syntheticEvent = new Event('input', { bubbles: true });
  } else {
    syntheticEvent = {
      type: 'input',
      bubbles: true,
      defaultPrevented: false,
    };
  }
  input.dispatchEvent(syntheticEvent);
}

function insertTextIntoFormulaBar(input, text) {
  if (!input) return;
  var currentValue = String(input.value == null ? '' : input.value);
  var start =
    typeof input.selectionStart === 'number'
      ? input.selectionStart
      : currentValue.length;
  var end =
    typeof input.selectionEnd === 'number'
      ? input.selectionEnd
      : start;
  var insertedText = String(text == null ? '' : text);
  var nextValue =
    currentValue.slice(0, start) + insertedText + currentValue.slice(end);
  input.value = nextValue;
  if (typeof input.setSelectionRange === 'function') {
    var caret = start + insertedText.length;
    input.setSelectionRange(caret, caret);
  }
  dispatchSyntheticInputEvent(input);
}

function clearPendingFormulaBarPasteFallback(app, token) {
  if (!app || !app._pendingFormulaBarPasteFallback) return;
  if (token && app._pendingFormulaBarPasteFallback.token !== token) return;
  var pending = app._pendingFormulaBarPasteFallback;
  if (pending.timerId) {
    clearTimeout(pending.timerId);
  }
  app._pendingFormulaBarPasteFallback = null;
}

function scheduleFormulaBarPasteFallback(app) {
  if (!app || !canReadClipboardText()) return false;
  clearPendingFormulaBarPasteFallback(app);
  var token = 'formula-paste-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  app._pendingFormulaBarPasteFallback = {
    token: token,
    timerId: setTimeout(function () {
      if (
        !app._pendingFormulaBarPasteFallback ||
        app._pendingFormulaBarPasteFallback.token !== token
      ) {
        return;
      }
      app._pendingFormulaBarPasteFallback = null;
      readClipboardText().then(function (text) {
        insertTextIntoFormulaBar(app.formulaInput, String(text == null ? '' : text));
      });
    }, 0),
  };
  return true;
}

export function commitFormulaBarValue(app, options) {
  var activeInput = app.getActiveCellInput ? app.getActiveCellInput() : null;
  var crossSheetPickContext = app.getCrossSheetPickContext();
  if (!activeInput) return;
  if (
    typeof app.ensureEditableSourceCells === 'function' &&
    !app.ensureEditableSourceCells([String(activeInput.id || '').toUpperCase()])
  ) {
    return;
  }
  if (
    crossSheetPickContext &&
    getEditingOwnerSheetId(app) !== crossSheetPickContext.sourceSheetId
  ) {
    return;
  }

  var raw = buildFormulaBarRawValue(
    app,
    String(app.formulaInput ? app.formulaInput.value : ''),
  );
  app.commitFormulaBarEditing(activeInput, {
    rawValue: raw,
    origin: 'formula-bar',
    restoreFocus: !!(options && options.restoreFocus),
  });
}

export function bindFormulaBarEvents(app) {
  if (app.formulaBar) {
    app.formulaBar.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      var button = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!button || button.disabled) return;
      e.preventDefault();
    });
  }

  app.formulaInput.addEventListener('input', function (e) {
    var activeInput = app.getActiveCellInput ? app.getActiveCellInput() : null;
    var crossSheetPickContext = app.getCrossSheetPickContext();
    if (!activeInput) return;
    if (
      typeof app.isCellLocked === 'function' &&
      app.isCellLocked(String(activeInput.id || '').toUpperCase())
    ) {
      e.target.value = getFormulaBarDisplayValue(
        app,
        String(app.getRawCellValue(activeInput.id) || ''),
        activeInput.id,
      );
      return;
    }
    var displayValue = e.target.value;
    var currentRaw = getFormulaBarRawValue(app, activeInput.id);
    var raw = buildFormulaBarRawValue(app, displayValue, {
      cellId: activeInput.id,
      baseRawValue: currentRaw,
    });
    if (!crossSheetPickContext) {
      if (typeof app.syncFormulaBarDraft === 'function') {
        app.syncFormulaBarDraft(activeInput, raw, {
          origin: 'formula-bar',
        });
      } else {
        app.updateEditingSessionDraft(raw, {
          origin: 'formula-bar',
          publish: false,
        });
      }
    } else {
      app.updateEditingSessionDraft(raw, {
        origin: 'formula-bar',
        publish: false,
      });
    }
    app.syncCrossTabMentionSourceValue(raw);
    app.syncAIDraftLock();
    app.syncAIModeUI({ publish: false });
    app.updateMentionAutocomplete(app.formulaInput);
    if (typeof app.updateFormulaAutocomplete === 'function') {
      app.updateFormulaAutocomplete(app.formulaInput);
    }
    if (typeof app.syncEditorOverlay === 'function') {
      app.syncEditorOverlay();
    }
    var normalizedDisplay = getFormulaBarDisplayValue(app, raw, activeInput.id);
    if (
      String(app.formulaInput.value || '') !== normalizedDisplay &&
      app.formulaMentionPreview
    ) {
      app.formulaMentionPreview = null;
    }
  });

  app.formulaInput.addEventListener('keydown', function (e) {
    var activeInput = app.getActiveCellInput ? app.getActiveCellInput() : null;
    if (!activeInput) return;
    if (
      typeof app.isCellLocked === 'function' &&
      app.isCellLocked(String(activeInput.id || '').toUpperCase())
    ) {
      if (
        e.key.length === 1 ||
        e.key === 'Backspace' ||
        e.key === 'Delete' ||
        e.key === 'Enter'
      ) {
        e.preventDefault();
        app.showLockedCellsNotice([String(activeInput.id || '').toUpperCase()]);
      }
      return;
    }
    if (app.handleMentionAutocompleteKeydown(e, app.formulaInput)) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (
      typeof app.handleFormulaAutocompleteKeydown === 'function' &&
      app.handleFormulaAutocompleteKeydown(e, app.formulaInput)
    ) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (isPasteShortcut(e) && scheduleFormulaBarPasteFallback(app)) {
      return;
    }
    if (
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight') &&
      shouldHandleFormulaMentionArrow(
        app,
        app.formulaInput,
        String(
          app.formulaInput && app.formulaInput.value != null
            ? app.formulaInput.value
            : '',
        ),
        e,
      )
    ) {
      e.preventDefault();
      app.handleCellMentionNavigation(activeInput, e.key, {
        jump: !!(e.metaKey || e.ctrlKey),
        extendRange: !!e.shiftKey,
        origin: 'formula-bar',
      });
      return;
    }
    if (e.key === 'Enter' && app.finishCrossTabMentionAndReturnToSource()) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      app.commitFormulaBarValue({ restoreFocus: true });
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      app.cancelCellEditing(activeInput);
      app.suppressFormulaBarBlurCommitOnce = true;
      app.restoreFocusAfterEditingExit();
    }
  });

  app.formulaInput.addEventListener('blur', function (event) {
    clearPendingFormulaBarPasteFallback(app);
    var suppressCommit = app.suppressFormulaBarBlurCommitOnce;
    app.suppressFormulaBarBlurCommitOnce = false;
    var activeInput = app.getActiveCellInput ? app.getActiveCellInput() : null;
    if (
      !suppressCommit &&
      !shouldKeepFormulaBarDraftOnBlur(app, event) &&
      activeInput &&
      app.isEditingCell(activeInput)
    ) {
      app.cancelCellEditing(activeInput, { syncFormula: true });
    }
    app.syncAIDraftLock();
    app.syncAIModeUI({ publish: false });
    app.hideMentionAutocompleteSoon();
    if (typeof app.hideFormulaAutocompleteSoon === 'function') {
      app.hideFormulaAutocompleteSoon();
    }
  });

  app.formulaInput.addEventListener('paste', function () {
    clearPendingFormulaBarPasteFallback(app);
  });
}
