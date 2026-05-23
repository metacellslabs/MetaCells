import { moveAfterCellEditingEnter } from './editor-controller-runtime.js';

import { buildFormulaBarRawValue } from './formula-bar-display-runtime.js';
import { shouldStartFormulaMentionNavigation } from './formula-mention-runtime.js';
import {
  canReadClipboardText,
  readClipboardText,
} from './browser-runtime.js';
import {
  bindDeferredTextInsertionFallback,
  insertTextIntoTextControl,
} from './text-input-fallback-runtime.js';
import {
  bindMentionTokenHighlight,
  syncMentionTokenHighlight,
} from './mention-token-highlight-runtime.js';

function getCurrentEditingRaw(app, input) {
  if (!app || !input) return '';
  if (typeof app.getEditingSessionDraft === 'function') {
    var draft = app.getEditingSessionDraft(input.id);
    if (draft != null) return String(draft);
  }
  var editorInput =
    typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null;
  if (editorInput && editorInput.value != null) {
    return String(editorInput.value);
  }
  return String(input.value == null ? '' : input.value);
}

function getOverlayDraftRaw(app, sourceInput, overlayInput) {
  if (!app || !sourceInput || !overlayInput) return '';
  var baseRaw =
    typeof app.getEditingSessionDraft === 'function'
      ? app.getEditingSessionDraft(sourceInput.id)
      : null;
  return buildFormulaBarRawValue(app, String(overlayInput.value || ''), {
    cellId: sourceInput.id,
    baseRawValue:
      baseRaw != null
        ? String(baseRaw)
        : String(
            (typeof app.getRawCellValue === 'function'
              ? app.getRawCellValue(sourceInput.id)
              : '') || '',
          ),
  });
}

function shouldHandleFormulaMentionArrow(app, input, raw, event) {
  void event;
  return shouldStartFormulaMentionNavigation(app, input, raw);
}

function isArrowKey(key) {
  return (
    key === 'ArrowUp' ||
    key === 'ArrowDown' ||
    key === 'ArrowLeft' ||
    key === 'ArrowRight'
  );
}

function shouldCommitCellEditByArrow(raw, event) {
  if (!event) return false;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    return false;
  }
  if (!isArrowKey(event.key)) return false;
  return String(raw == null ? '' : raw).charAt(0) !== '=';
}

function getClipboardText(clipboardData) {
  if (!clipboardData || typeof clipboardData.getData !== 'function') return '';
  return String(clipboardData.getData('text/plain') || '');
}

function isStructuredGridPasteText(text) {
  var normalized = String(text || '').replace(/\r/g, '');
  if (!normalized) return false;
  return normalized.indexOf('\t') !== -1 || normalized.indexOf('\n') !== -1;
}

function endCellEditingForStructuredPaste(app, input) {
  if (!app || !input || !app.isEditingCell(input)) return;
  if (input.parentElement) {
    input.parentElement.classList.remove('formula-bar-editing');
  }
  if (app.grid && typeof app.grid.setEditing === 'function') {
    app.grid.setEditing(input, false);
  }
  if (typeof app.clearEditingSession === 'function') {
    app.clearEditingSession({ cellId: input.id });
  }
  if (app.editStartRawByCell) {
    delete app.editStartRawByCell[input.id];
  }
  app.formulaRefCursorId = null;
  app.formulaMentionPreview = null;
  if (typeof app.syncAIDraftLock === 'function') {
    app.syncAIDraftLock();
  }
  if (typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

function handleStructuredGridPaste(app, input, clipboardData) {
  if (!app || typeof app.applyPastedText !== 'function') return false;
  var text = getClipboardText(clipboardData);
  if (!isStructuredGridPasteText(text)) return false;
  endCellEditingForStructuredPaste(app, input);
  app.applyPastedText(text);
  return true;
}

function isPasteShortcut(event) {
  if (!event) return false;
  if (event.altKey) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  return String(event.key || '').toLowerCase() === 'v';
}

function insertTextIntoEditor(input, text) {
  return insertTextIntoTextControl(input, text);
}

function moveAfterCellEditingTab(app, input, options) {
  if (
    !app ||
    !input ||
    !app.grid ||
    typeof app.grid.focusCellByArrow !== 'function'
  ) {
    return;
  }
  var opts = options || {};
  app.clearSelectionRange();
  app.grid.focusCellByArrow(input, opts.reverse ? 'ArrowLeft' : 'ArrowRight');
}

function clearPendingPasteFallback(app, token) {
  if (!app || !app._pendingEditablePasteFallback) return;
  if (token && app._pendingEditablePasteFallback.token !== token) return;
  var pending = app._pendingEditablePasteFallback;
  if (pending.timerId) {
    clearTimeout(pending.timerId);
  }
  app._pendingEditablePasteFallback = null;
}

function schedulePendingPasteFallback(app, task) {
  if (!app || !task || typeof task.run !== 'function') return false;
  clearPendingPasteFallback(app);
  var token = 'paste-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  var pending = {
    token: token,
    timerId: setTimeout(function () {
      if (
        !app._pendingEditablePasteFallback ||
        app._pendingEditablePasteFallback.token !== token
      ) {
        return;
      }
      app._pendingEditablePasteFallback = null;
      task.run();
    }, 0),
  };
  app._pendingEditablePasteFallback = pending;
  return true;
}

function maybeHandleCellPasteShortcut(app, input, event) {
  if (!canReadClipboardText() || !isPasteShortcut(event)) return false;
  schedulePendingPasteFallback(app, {
    run: function () {
      readClipboardText().then(function (text) {
        var normalized = String(text == null ? '' : text);
        if (isStructuredGridPasteText(normalized)) {
          endCellEditingForStructuredPaste(app, input);
          if (typeof app.applyPastedText === 'function') {
            app.applyPastedText(normalized);
          }
          return;
        }
        insertTextIntoEditor(input, normalized);
      });
    },
  });
  return true;
}

function maybeHandleOverlayPasteShortcut(app, overlayInput, sourceInput, event) {
  if (!canReadClipboardText() || !isPasteShortcut(event)) return false;
  if (!sourceInput || !app.isEditingCell(sourceInput)) return false;
  schedulePendingPasteFallback(app, {
    run: function () {
      readClipboardText().then(function (text) {
        insertTextIntoEditor(overlayInput, String(text == null ? '' : text));
      });
    },
  });
  return true;
}

export function bindCellInputEditingEvents(app, input) {
  if (!input || input.dataset.boundEditing === 'true') return;
  input.dataset.boundEditing = 'true';
  bindDeferredTextInsertionFallback(input);
  bindMentionTokenHighlight(input);

  input.addEventListener('focus', function (e) {
    app.setActiveInput(e.target);
    app.syncAIDraftLock();
  });

  input.addEventListener('blur', function (e) {
    if (
      app.editorOverlayPendingFocus ||
      app.formulaInput &&
      (e.relatedTarget === app.formulaInput ||
        document.activeElement === app.formulaInput) ||
      app.editorOverlayInput &&
      (e.relatedTarget === app.editorOverlayInput ||
        document.activeElement === app.editorOverlayInput)
    ) {
      return;
    }
    app.handleCellEditingBlur(e.target, {
      wasEditing: app.isEditingCell(e.target),
      origin: 'cell',
    });
  });

  input.addEventListener('keydown', function (e) {
    if (!app.isEditingCell(input)) return;
    var currentRaw = getCurrentEditingRaw(app, input);
    if (app.handleMentionAutocompleteKeydown(e, input)) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (
      typeof app.handleFormulaAutocompleteKeydown === 'function' &&
      app.handleFormulaAutocompleteKeydown(e, input)
    ) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (maybeHandleCellPasteShortcut(app, input, e)) {
      return;
    }
    if (!e.metaKey && !e.ctrlKey && e.altKey && e.key === 'Enter') {
      e.preventDefault();
      insertTextIntoEditor(input, '\n');
      syncMentionTokenHighlight(input);
      return;
    }
    if (
      isArrowKey(e.key) &&
      shouldHandleFormulaMentionArrow(app, input, currentRaw, e)
    ) {
      e.preventDefault();
      app.handleCellMentionNavigation(input, e.key, {
        jump: !!(e.metaKey || e.ctrlKey),
        extendRange: !!e.shiftKey,
        origin: 'cell',
      });
      return;
    }
    if (
      typeof app.handleCellEditingArrowNavigate === 'function' &&
      shouldCommitCellEditByArrow(currentRaw, e)
    ) {
      e.preventDefault();
      app.handleCellEditingArrowNavigate(input, e.key, { origin: 'cell' });
      return;
    }
    if (!e.metaKey && !e.ctrlKey && e.key === 'Enter') {
      if (app.finishCrossTabMentionAndReturnToSource()) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      app.handleCellEditingEnter(input, { origin: 'cell' });
      moveAfterCellEditingEnter(app, input, { reverse: !!e.shiftKey });
      return;
    }
    if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key === 'Tab') {
      if (app.finishCrossTabMentionAndReturnToSource()) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      app.handleCellEditingEnter(input, { origin: 'cell' });
      moveAfterCellEditingTab(app, input, { reverse: !!e.shiftKey });
      return;
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      e.key === 'Escape' &&
      app.isEditingCell(input)
    ) {
      e.preventDefault();
      app.handleCellEditingEscape(input);
      return;
    }
  });

  input.addEventListener('input', function () {
    if (!app.isEditingCell(input)) return;
    app.handleCellInputDraft(input, { origin: 'cell' });
    syncMentionTokenHighlight(input);
    if (typeof app.updateFormulaAutocomplete === 'function') {
      app.updateFormulaAutocomplete(input);
    }
  });

  input.addEventListener('blur', function () {
    app.syncAIDraftLock();
    // Don't hide mention autocomplete if focus is moving to the editor overlay
    if (
      app.formulaInput &&
      document.activeElement === app.formulaInput
    ) {
      return;
    }
    if (
      app.editorOverlayInput &&
      (document.activeElement === app.editorOverlayInput ||
        app.editorOverlayPendingFocus)
    ) {
      return;
    }
    app.hideMentionAutocompleteSoon();
    if (typeof app.hideFormulaAutocompleteSoon === 'function') {
      app.hideFormulaAutocompleteSoon();
    }
  });

  input.addEventListener('paste', function (e) {
    clearPendingPasteFallback(app);
    if (!app.isEditingCell(input)) return;
    if (typeof app.handleAttachmentPaste === 'function') {
      var handledAttachmentPaste = app.handleAttachmentPaste(
        input,
        e.clipboardData || null,
      );
      if (handledAttachmentPaste) {
        e.preventDefault();
        return;
      }
    }
    if (handleStructuredGridPaste(app, input, e.clipboardData || null)) {
      e.preventDefault();
    }
  });

  input.addEventListener('copy', function (e) {
    if (!app.isEditingCell(input)) return;
    if (
      typeof input.selectionStart === 'number' &&
      typeof input.selectionEnd === 'number' &&
      input.selectionStart !== input.selectionEnd
    ) {
      return;
    }
    var text = app.getSelectedRangeText();
    if (!text) return;
    if (e.clipboardData && e.clipboardData.setData) {
      e.preventDefault();
      e.clipboardData.setData('text/plain', text);
    }
  });

  input.addEventListener('cut', function (e) {
    if (!app.isEditingCell(input)) return;
    if (
      typeof input.selectionStart === 'number' &&
      typeof input.selectionEnd === 'number' &&
      input.selectionStart !== input.selectionEnd
    ) {
      return;
    }
    var text = app.getSelectedRangeText();
    if (!text || !e.clipboardData || !e.clipboardData.setData) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', text);
    app.clearSelectedCells();
  });
}

export function bindOverlayEditingInputEvents(app) {
  if (!app || !app.editorOverlayInput || app.editorOverlayInputBound) return;
  var overlayInput = app.editorOverlayInput;
  app.editorOverlayInputBound = true;
  bindDeferredTextInsertionFallback(overlayInput);
  bindMentionTokenHighlight(overlayInput);

  var getSourceInput = function () {
    return app.activeInput || null;
  };

  overlayInput.addEventListener('focus', function () {
    app.editorOverlayPendingFocus = false;
    app.syncAIDraftLock();
  });

  overlayInput.addEventListener('blur', function (e) {
    var sourceInput = getSourceInput();
    if (!sourceInput) return;
    if (app.editorOverlayClosing) {
      app.syncAIDraftLock();
      app.hideMentionAutocompleteSoon();
      return;
    }
    // Check if focus moved to a related element within the overlay or toolbar
    var related = e.relatedTarget;
    if (related) {
      if (app.editorOverlay && app.editorOverlay.contains(related)) return;
      if (
        app.mentionAutocomplete &&
        app.mentionAutocomplete.contains(related)
      ) {
        return;
      }
      if (related === app.formulaInput) return;
    }
    // Debounce the commit to handle transient focus changes
    if (app._overlayBlurCommitTimer) {
      clearTimeout(app._overlayBlurCommitTimer);
    }
    app._overlayBlurCommitTimer = setTimeout(function () {
      app._overlayBlurCommitTimer = null;
      // Re-check if focus returned to the overlay or a related element
      if (
        document.activeElement === overlayInput ||
        (app.editorOverlay &&
          app.editorOverlay.contains(document.activeElement)) ||
        document.activeElement === app.formulaInput
      ) {
        return;
      }
      if (!app.isEditingCell(sourceInput)) return;
      if (typeof app.dismissEditorOverlay === 'function') {
        app.dismissEditorOverlay();
      }
      app.syncAIDraftLock();
      app.hideMentionAutocompleteSoon();
      if (typeof app.hideFormulaAutocompleteSoon === 'function') {
        app.hideFormulaAutocompleteSoon();
      }
    }, 150);
  });

  overlayInput.addEventListener('keydown', function (e) {
    var sourceInput = getSourceInput();
    if (!sourceInput) return;
    var overlayRaw = getOverlayDraftRaw(app, sourceInput, overlayInput);
    app.syncActiveEditorValue(overlayRaw, { syncOverlay: false });
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      e.key === 'Escape' &&
      app.isEditingCell(sourceInput)
    ) {
      e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      if (typeof app.dismissEditorOverlay === 'function') {
        app.dismissEditorOverlay();
      }
      return;
    }
    if (app.handleMentionAutocompleteKeydown(e, overlayInput)) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (
      typeof app.handleFormulaAutocompleteKeydown === 'function' &&
      app.handleFormulaAutocompleteKeydown(e, overlayInput)
    ) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return;
    }
    if (maybeHandleOverlayPasteShortcut(app, overlayInput, sourceInput, e)) {
      return;
    }
    if (!e.metaKey && !e.ctrlKey && e.altKey && e.key === 'Enter') {
      e.preventDefault();
      insertTextIntoEditor(overlayInput, '\n');
      syncMentionTokenHighlight(overlayInput);
      return;
    }
    if (
      isArrowKey(e.key) &&
      shouldHandleFormulaMentionArrow(app, overlayInput, overlayRaw, e)
    ) {
      e.preventDefault();
      app.handleCellMentionNavigation(sourceInput, e.key, {
        jump: !!(e.metaKey || e.ctrlKey),
        extendRange: !!e.shiftKey,
        origin: 'cell',
      });
      return;
    }
    if (
      typeof app.handleCellEditingArrowNavigate === 'function' &&
      shouldCommitCellEditByArrow(overlayRaw, e)
    ) {
      e.preventDefault();
      app.handleCellEditingArrowNavigate(sourceInput, e.key, {
        origin: 'cell',
      });
      if (typeof app.hideEditorOverlay === 'function') {
        app.hideEditorOverlay();
      }
      return;
    }
    if (!e.metaKey && !e.ctrlKey && e.key === 'Enter') {
      if (app.finishCrossTabMentionAndReturnToSource()) {
        e.preventDefault();
        return;
      }
      return;
    }
  });

  overlayInput.addEventListener('input', function () {
    var sourceInput = getSourceInput();
    if (!sourceInput || !app.isEditingCell(sourceInput)) return;
    var overlayRaw = getOverlayDraftRaw(app, sourceInput, overlayInput);
    app.syncActiveEditorValue(overlayRaw, { syncOverlay: false });
    app.handleCellInputDraft(sourceInput, {
      origin: 'cell',
      mentionInput: overlayInput,
      rawValue: overlayRaw,
    });
    syncMentionTokenHighlight(overlayInput);
    if (typeof app.updateFormulaAutocomplete === 'function') {
      app.updateFormulaAutocomplete(overlayInput);
    }
  });

  var syncOverlayFormulaAutocompletePosition = function () {
    if (typeof app.updateFormulaAutocomplete !== 'function') return;
    requestAnimationFrame(function () {
      var sourceInput = getSourceInput();
      if (!sourceInput || !app.isEditingCell(sourceInput)) return;
      app.updateFormulaAutocomplete(overlayInput);
    });
  };

  overlayInput.addEventListener('keyup', syncOverlayFormulaAutocompletePosition);
  overlayInput.addEventListener('click', syncOverlayFormulaAutocompletePosition);
  overlayInput.addEventListener('select', syncOverlayFormulaAutocompletePosition);

  overlayInput.addEventListener('paste', function (e) {
    clearPendingPasteFallback(app);
    var sourceInput = getSourceInput();
    if (!sourceInput || !app.isEditingCell(sourceInput)) return;
    if (typeof app.handleAttachmentPaste === 'function') {
      var handledAttachmentPaste = app.handleAttachmentPaste(
        sourceInput,
        e.clipboardData || null,
      );
      if (handledAttachmentPaste) {
        e.preventDefault();
        return;
      }
    }
  });

  overlayInput.addEventListener('copy', function (e) {
    var sourceInput = getSourceInput();
    if (!sourceInput || !app.isEditingCell(sourceInput)) return;
    if (
      typeof overlayInput.selectionStart === 'number' &&
      typeof overlayInput.selectionEnd === 'number' &&
      overlayInput.selectionStart !== overlayInput.selectionEnd
    ) {
      return;
    }
    var text = app.getSelectedRangeText();
    if (!text) return;
    if (e.clipboardData && e.clipboardData.setData) {
      e.preventDefault();
      e.clipboardData.setData('text/plain', text);
    }
  });

  overlayInput.addEventListener('cut', function (e) {
    var sourceInput = getSourceInput();
    if (!sourceInput || !app.isEditingCell(sourceInput)) return;
    if (
      typeof overlayInput.selectionStart === 'number' &&
      typeof overlayInput.selectionEnd === 'number' &&
      overlayInput.selectionStart !== overlayInput.selectionEnd
    ) {
      return;
    }
    var text = app.getSelectedRangeText();
    if (!text || !e.clipboardData || !e.clipboardData.setData) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', text);
    app.clearSelectedCells();
  });
}
