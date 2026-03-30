import {
  handleCellEditingArrowNavigate,
  moveAfterCellEditingEnter,
} from './editor-controller-runtime.js';

import { buildFormulaBarRawValue } from './formula-bar-display-runtime.js';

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
      baseRaw != null ? String(baseRaw) : String(sourceInput.value || ''),
  });
}

export function bindCellInputEditingEvents(app, input) {
  if (!input || input.dataset.boundEditing === 'true') return;
  input.dataset.boundEditing = 'true';

  input.addEventListener('focus', function (e) {
    app.setActiveInput(e.target);
    app.syncAIDraftLock();
  });

  input.addEventListener('blur', function (e) {
    if (
      app.editorOverlayPendingFocus ||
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
    if (
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight') &&
      app.canInsertFormulaMention(getCurrentEditingRaw(app, input))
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
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight')
    ) {
      e.preventDefault();
      handleCellEditingArrowNavigate(app, input, e.key, { origin: 'cell' });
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
    if (typeof app.updateFormulaAutocomplete === 'function') {
      app.updateFormulaAutocomplete(input);
    }
  });

  input.addEventListener('blur', function () {
    app.syncAIDraftLock();
    // Don't hide mention autocomplete if focus is moving to the editor overlay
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
      app.handleCellEditingBlur(sourceInput, {
        wasEditing: true,
        origin: 'cell',
        rawValue: buildFormulaBarRawValue(
          app,
          String(overlayInput.value || ''),
          { cellId: sourceInput.id },
        ),
      });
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
      app.isEditingCell(sourceInput) &&
      !e.metaKey &&
      !e.ctrlKey &&
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight')
    ) {
      var mentionResult = app.handleCellMentionNavigation(sourceInput, e.key, {
        jump: false,
        extendRange: !!e.shiftKey,
        origin: 'cell',
      });
      if (mentionResult && mentionResult.status === 'applied') {
        e.preventDefault();
        return;
      }
    }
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
    if (
      app.isEditingCell(sourceInput) &&
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight') &&
      app.canInsertFormulaMention(getCurrentEditingRaw(app, sourceInput))
    ) {
      e.preventDefault();
      app.handleCellMentionNavigation(sourceInput, e.key, {
        jump: !!(e.metaKey || e.ctrlKey),
        extendRange: !!e.shiftKey,
        origin: 'cell',
      });
      app.syncActiveEditorValue(sourceInput.value);
      return;
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      app.isEditingCell(sourceInput) &&
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight')
    ) {
      e.preventDefault();
      var overlayArrowRaw = getOverlayDraftRaw(app, sourceInput, overlayInput);
      app.syncActiveEditorValue(overlayArrowRaw, { syncOverlay: false });
      handleCellEditingArrowNavigate(app, sourceInput, e.key, {
        origin: 'cell',
      });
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
    if (typeof app.updateFormulaAutocomplete === 'function') {
      app.updateFormulaAutocomplete(overlayInput);
    }
  });

  overlayInput.addEventListener('paste', function (e) {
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
