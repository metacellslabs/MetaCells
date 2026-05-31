import { hasSelectionRange } from './selection-range-facade.js';
import { getDirectGridCellChild } from './grid-cell-runtime.js';
import {
  beginEditingSession,
  updateEditingSessionDraft,
} from './editing-session-runtime.js';
import {
  buildFormulaBarRawValue,
  getFormulaBarDisplayValue,
} from './formula-bar-display-runtime.js';
import { EDITOR_OPERATION_STATUSES } from '../../../lib/cell-state.js';

function syncDraftCellPrefixStrip(app, input, rawValue) {
  void rawValue;
  if (!input || !input.parentElement) return;
  var cell = input.parentElement;
  var prefixStrip = getDirectGridCellChild(cell, 'cell-prefix-strip');
  if (prefixStrip && prefixStrip.parentNode === cell) {
    prefixStrip.parentNode.removeChild(prefixStrip);
  }
  var channelBinding =
    app && typeof app.getCellChannelBinding === 'function'
      ? app.getCellChannelBinding(String(input.id || '').toUpperCase())
      : null;
  cell.classList.remove('has-cell-prefix');
  cell.classList.remove('has-ai-result-mode');
  cell.classList.toggle('has-channel-binding', !!(channelBinding && channelBinding.label));
  cell.style.removeProperty('--cell-prefix-inline-size');
}

function ensureEditStartSnapshot(app, input) {
  if (!input) return;
  if (!Object.prototype.hasOwnProperty.call(app.editStartRawByCell, input.id)) {
    app.editStartRawByCell[input.id] = app.getRawCellValue(input.id);
  }
}

function notifyLocalEditStarted(app, input) {
  if (!app || !app.syncController || typeof app.syncController.dispatch !== 'function') {
    return;
  }
  app.syncController.dispatch({
    type: 'LOCAL_EDIT_STARTED',
    cellId: String((input && input.id) || '').toUpperCase(),
  });
}

function notifyLocalEditFinished(app, input) {
  if (!app || !app.syncController || typeof app.syncController.dispatch !== 'function') {
    return;
  }
  app.syncController.dispatch({
    type: 'LOCAL_EDIT_FINISHED',
    cellId: String((input && input.id) || '').toUpperCase(),
  });
}

function focusEnteredEditor(app, fallbackInput) {
  if (typeof app.focusActiveEditor === 'function') {
    app.focusActiveEditor();
  } else if (fallbackInput && typeof fallbackInput.focus === 'function') {
    fallbackInput.focus();
  }
  var editor =
    app && typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : fallbackInput;
  if (
    editor &&
    typeof app.setEditorSelectionRange === 'function'
  ) {
    var valueLength = String(editor.value == null ? '' : editor.value).length;
    var hasSelection =
      typeof editor.selectionStart === 'number' &&
      typeof editor.selectionEnd === 'number';
    var start = hasSelection ? Number(editor.selectionStart) : valueLength;
    var end = hasSelection ? Number(editor.selectionEnd) : start;
    app.setEditorSelectionRange(start, end, editor);
  }
}

export function restoreFocusAfterEditingExit(app, options) {
  if (!app || typeof app.focusActiveEditor !== 'function') return;
  var opts = options || {};
  var defer = opts.defer !== false;
  if (defer) {
    requestAnimationFrame(function () {
      app.focusActiveEditor();
    });
    return;
  }
  app.focusActiveEditor();
}

function getEditingOwnerSheetId(app) {
  return typeof app.getEditingOwnerSheetId === 'function'
    ? String(app.getEditingOwnerSheetId() || '')
    : String(app.activeSheetId || '');
}

function getMentionNavigationRaw(app, input, editorInput) {
  var editor =
    editorInput && editorInput.value != null ? editorInput : input;
  var editorValue =
    editor && editor.value != null ? String(editor.value) : String(input.value || '');
  if (!app || editor !== app.editorOverlayInput) {
    return editorValue;
  }
  var baseRaw =
    typeof app.getEditingSessionDraft === 'function'
      ? app.getEditingSessionDraft(input.id)
      : null;
  return buildFormulaBarRawValue(app, editorValue, {
    cellId: input.id,
    baseRawValue: baseRaw != null ? String(baseRaw) : app.getRawCellValue(input.id),
  });
}

export function enterCellEditing(app, input, options) {
  if (!app || !input) return { status: EDITOR_OPERATION_STATUSES.NOOP, draftRaw: '' };
  var opts = options || {};
  var origin = String(opts.origin || 'cell');
  app.editorOverlayDismissedCellId = '';
  var wasEditing = app.isEditingCell(input);
  if (!wasEditing) {
    app.grid.setEditing(input, true);
    notifyLocalEditStarted(app, input);
  }
  ensureEditStartSnapshot(app, input);
  app.formulaRefCursorId = input.id;
  app.formulaMentionPreview = null;

  var rawValue = app.getRawCellValue(input.id);
  var attachment = app.parseAttachmentSource(rawValue);
  var draftRaw =
    opts.draftRaw != null
      ? String(opts.draftRaw)
      : attachment
        ? String(attachment.name || '')
        : String(rawValue == null ? '' : rawValue);

  input.value = getFormulaBarDisplayValue(app, draftRaw, input.id);
  app.beginEditingSession(input, {
    draftRaw: draftRaw,
    origin: origin,
  });
  if (typeof app.syncActiveEditorValue === 'function') {
    app.syncActiveEditorValue(draftRaw, { syncOverlay: false });
  }
  if (typeof app.syncEditorOverlay === 'function') {
    app.syncEditorOverlay();
  }
  syncDraftCellPrefixStrip(app, input, draftRaw);
  app.syncAIDraftLock();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(function () {
      focusEnteredEditor(app, input);
    });
  } else {
    focusEnteredEditor(app, input);
  }
  if (typeof app.publishUiState === 'function') app.publishUiState();
  return { status: EDITOR_OPERATION_STATUSES.STARTED, draftRaw: draftRaw };
}

export function enterFormulaBarEditing(app, input, options) {
  if (!app || !input) return { status: EDITOR_OPERATION_STATUSES.NOOP, draftRaw: '' };
  var opts = options || {};
  var result = enterCellEditing(app, input, {
    draftRaw: opts.draftRaw,
    origin: String(opts.origin || 'formula-bar'),
  });
  if (input.parentElement) {
    input.parentElement.classList.add('formula-bar-editing');
  }
  return result;
}

export function syncCellDraft(app, input, rawValue, options) {
  if (!input) return;
  var opts = options || {};
  var raw = String(rawValue == null ? '' : rawValue);
  input.value = getFormulaBarDisplayValue(app, raw, input.id);
  app.updateEditingSessionDraft(raw, {
    origin: String(opts.origin || 'cell'),
  });
  if (app.activeInput === input && app.formulaInput && opts.syncFormula !== false) {
    app.formulaInput.value = getFormulaBarDisplayValue(app, raw, input.id);
  }
  if (typeof app.syncEditorOverlay === 'function') {
    app.syncEditorOverlay();
  }
  syncDraftCellPrefixStrip(app, input, raw);
  if (typeof app.publishUiState === 'function') app.publishUiState();
}

export function syncFormulaBarDraft(app, input, rawValue, options) {
  if (!app || !input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var raw = String(rawValue == null ? '' : rawValue);
  var wasEditing = app.isEditingCell(input);
  if (!wasEditing) {
    if (app.grid && typeof app.grid.setEditing === 'function') {
      app.grid.setEditing(input, true);
    }
    if (input.parentElement) {
      input.parentElement.classList.add('formula-bar-editing');
    }
    ensureEditStartSnapshot(app, input);
    notifyLocalEditStarted(app, input);
    app.formulaRefCursorId = input.id;
    beginEditingSession(app, input, {
      draftRaw: raw,
      origin: String(opts.origin || 'formula-bar'),
    });
  } else {
    updateEditingSessionDraft(app, raw, {
      origin: String(opts.origin || 'formula-bar'),
    });
  }
  input.value = getFormulaBarDisplayValue(app, raw, input.id);
  syncDraftCellPrefixStrip(app, input, raw);
  if (typeof app.publishUiState === 'function') app.publishUiState();
  return {
    status: wasEditing
      ? EDITOR_OPERATION_STATUSES.SYNCED
      : EDITOR_OPERATION_STATUSES.STARTED,
    raw: raw,
  };
}

export function cancelCellEditing(app, input, options) {
  if (!input) return '';
  var opts = options || {};
  app.editorOverlayDismissedCellId = '';
  var restoreValue = Object.prototype.hasOwnProperty.call(
    app.editStartRawByCell,
    input.id,
  )
    ? app.editStartRawByCell[input.id]
    : app.getRawCellValue(input.id);
  input.value = getFormulaBarDisplayValue(app, restoreValue, input.id);
  if (app.activeInput === input && app.formulaInput && opts.syncFormula !== false) {
    app.formulaInput.value = getFormulaBarDisplayValue(app, restoreValue, input.id);
  }
  if (input.parentElement) {
    input.parentElement.classList.remove('formula-bar-editing');
  }
  syncDraftCellPrefixStrip(app, input, restoreValue);
  app.grid.setEditing(input, false);
  app.clearEditingSession({ cellId: input.id });
  delete app.editStartRawByCell[input.id];
  app.formulaRefCursorId = null;
  app.formulaMentionPreview = null;
  notifyLocalEditFinished(app, input);
  app.syncAIDraftLock();
  if (typeof app.publishUiState === 'function') app.publishUiState();
  return restoreValue;
}

export function commitCellEditing(app, input, options) {
  if (!input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  app.editorOverlayDismissedCellId = '';
  var raw =
    opts.rawValue != null
      ? String(opts.rawValue)
      : buildFormulaBarRawValue(
          app,
          String(input.value == null ? '' : input.value),
          { cellId: input.id },
        );
  var origin = String(opts.origin || 'cell');
  var deferRender = opts.deferRender === true;
  app.updateEditingSessionDraft(raw, { origin: origin });

  var existingRaw = String(app.getRawCellValue(input.id) || '');
  var existingAttachment = app.parseAttachmentSource(existingRaw);
  if (existingAttachment && raw === String(existingAttachment.name || '')) {
    if (input.parentElement) {
      input.parentElement.classList.remove('formula-bar-editing');
    }
    app.grid.setEditing(input, false);
    app.clearEditingSession({ cellId: input.id });
    delete app.editStartRawByCell[input.id];
    notifyLocalEditFinished(app, input);
    return { status: EDITOR_OPERATION_STATUSES.ATTACHMENT_NAME };
  }

  if (app.aiService && typeof app.aiService.setEditDraftLock === 'function') {
    app.aiService.setEditDraftLock(false);
  }
  app.syncServerEditLock(false);

  if (app.runTablePromptForCell(input.id, raw, input)) {
    if (input.parentElement) {
      input.parentElement.classList.remove('formula-bar-editing');
    }
    app.grid.setEditing(input, false);
    app.clearEditingSession({ cellId: input.id });
    delete app.editStartRawByCell[input.id];
    notifyLocalEditFinished(app, input);
    return { status: EDITOR_OPERATION_STATUSES.TABLE_PROMPT };
  }

  input.value = getFormulaBarDisplayValue(app, raw, input.id);
  if (input.parentElement) {
    input.parentElement.classList.remove('formula-bar-editing');
  }
  app.commitRawCellEdit(
    input.id,
    raw,
    app.beginCellUpdateTrace(input.id, raw),
    { deferRender: deferRender },
  );
  app.grid.setEditing(input, false);
  app.clearEditingSession({ cellId: input.id });
  delete app.editStartRawByCell[input.id];
  notifyLocalEditFinished(app, input);
  return { status: EDITOR_OPERATION_STATUSES.COMMITTED, raw: raw };
}

export function commitFormulaBarEditing(app, input, options) {
  if (!app || !input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var result = commitCellEditing(app, input, {
    rawValue:
      opts.rawValue != null
        ? String(opts.rawValue)
        : String(input.value == null ? '' : input.value),
    origin: String(opts.origin || 'formula-bar'),
  });
  app.grid.setEditing(input, false);
  app.syncAIDraftLock();
  if (typeof app.publishUiState === 'function') app.publishUiState();
  if (opts.restoreFocus) {
    restoreFocusAfterEditingExit(app);
  }
  return result;
}

export function handleCellEditingBlur(app, input, options) {
  if (!input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var raw =
    opts.rawValue != null
      ? String(opts.rawValue)
      : buildFormulaBarRawValue(
          app,
          String(input.value == null ? '' : input.value),
          { cellId: input.id },
        );
  var wasEditing =
    opts.wasEditing != null ? !!opts.wasEditing : app.isEditingCell(input);

  if (!wasEditing) return { status: EDITOR_OPERATION_STATUSES.NOT_EDITING };
  return commitCellEditing(app, input, {
    rawValue: raw,
    origin: String(opts.origin || 'cell'),
  });
}

export function handleCellDirectType(app, input, key, options) {
  if (!input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var nextRaw = String(key == null ? '' : key);
  if (opts.clearSelection !== false) {
    app.clearSelectionRange();
  }
  enterCellEditing(app, input, {
    draftRaw: nextRaw,
    origin: String(opts.origin || 'cell'),
  });
  if (input && typeof input.focus === 'function') {
    input.focus();
    if (typeof app.setEditorSelectionRange === 'function') {
      app.setEditorSelectionRange(nextRaw.length, nextRaw.length, input);
    }
  }
  return { status: EDITOR_OPERATION_STATUSES.STARTED, raw: nextRaw };
}

export function handleCellEditingEscape(app, input) {
  if (!input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  cancelCellEditing(app, input, { syncFormula: true });
  restoreFocusAfterEditingExit(app, { defer: false });
  return { status: EDITOR_OPERATION_STATUSES.CANCELLED };
}

export function handleCellEditingEnter(app, input, options) {
  if (!input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var raw = String(input.value == null ? '' : input.value);
  if (!app.isEditingCell(input)) {
    enterCellEditing(app, input, {
      origin: String(opts.origin || 'cell'),
    });
    return { status: EDITOR_OPERATION_STATUSES.STARTED };
  }
  return commitCellEditing(app, input, {
    rawValue: buildFormulaBarRawValue(
      app,
      String(raw == null ? '' : raw),
      { cellId: input.id },
    ),
    origin: String(opts.origin || 'cell'),
    deferRender: true,
  });
}

export function handleCellMentionNavigation(app, input, key, options) {
  if (!input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var editorInput =
    app && typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : input;
  var mentionRaw = getMentionNavigationRaw(app, input, editorInput);
  var hasPreview =
    !!(
      app &&
      app.formulaMentionPreview &&
      editorInput &&
      String(app.formulaMentionPreview.inputId || '') ===
        String(editorInput.id || '')
    );
  if (
    !app.isEditingCell(input) ||
    (!hasPreview && !app.canInsertFormulaMention(mentionRaw)) ||
    !(
      key === 'ArrowUp' ||
      key === 'ArrowDown' ||
      key === 'ArrowLeft' ||
      key === 'ArrowRight'
    )
  ) {
    return { status: EDITOR_OPERATION_STATUSES.IGNORED };
  }

  var baseCellId = app.getFormulaMentionBaseCellId(input.id, key);
  var targetCellId =
    opts.jump
      ? app.findJumpTargetCellId(baseCellId, key)
      : app.findAdjacentCellId(baseCellId, key);
  if (!targetCellId) return { status: EDITOR_OPERATION_STATUSES.NO_TARGET };

  if (opts.extendRange) {
    if (!hasSelectionRange(app)) {
      app.setSelectionAnchor(baseCellId);
      app.setSelectionRange(baseCellId, targetCellId);
    } else {
      app.extendSelectionRangeTowardCell(targetCellId, key);
    }
  } else {
    app.setSelectionAnchor(targetCellId);
    app.setSelectionRange(targetCellId, targetCellId);
  }

  app.formulaRefCursorId = targetCellId;
  var mentionToken = app.buildMentionTokenForSelection(
    targetCellId,
    !!opts.extendRange,
  );
  app.applyFormulaMentionPreview(editorInput || input, mentionToken);
  var nextRaw = String(
    editorInput && editorInput.value != null ? editorInput.value : input.value,
  );
  if (editorInput && editorInput !== input && editorInput !== app.formulaInput) {
    input.value = nextRaw;
  }
  if (editorInput === app.formulaInput || String(opts.origin || '') === 'formula-bar') {
    syncFormulaBarDraft(app, input, nextRaw, {
      origin: 'formula-bar',
    });
  } else {
    syncCellDraft(app, input, nextRaw, {
      origin: String(opts.origin || 'cell'),
    });
  }
  return { status: EDITOR_OPERATION_STATUSES.APPLIED, targetCellId: targetCellId };
}

export function handleCellInputDraft(app, input, options) {
  if (!input || !app.isEditingCell(input)) {
    return { status: EDITOR_OPERATION_STATUSES.IGNORED };
  }
  var opts = options || {};
  var nextRaw =
    opts.rawValue != null ? String(opts.rawValue) : String(input.value || '');
  syncCellDraft(app, input, nextRaw, {
    origin: String(opts.origin || 'cell'),
  });
  app.syncAIDraftLock();
  app.updateMentionAutocomplete(opts.mentionInput || input);
  if (typeof app.updateFormulaAutocomplete === 'function') {
    app.updateFormulaAutocomplete(opts.mentionInput || input);
  }
  return { status: EDITOR_OPERATION_STATUSES.SYNCED, raw: nextRaw };
}

export function moveAfterCellEditingEnter(app, input, options) {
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
  var moved = app.grid.focusCellByArrow(
    input,
    opts.reverse ? 'ArrowUp' : 'ArrowDown',
  );
  if (!moved) {
    restoreFocusAfterEditingExit(app, { defer: false });
  }
}

export function moveAfterCellEditingArrow(app, input, key) {
  if (
    !app ||
    !input ||
    !app.grid ||
    typeof app.grid.focusCellByArrow !== 'function'
  ) {
    return;
  }
  app.clearSelectionRange();
  var moved = app.grid.focusCellByArrow(input, key);
  if (!moved) {
    restoreFocusAfterEditingExit(app, { defer: false });
  }
}

export function handleCellEditingArrowNavigate(app, input, key, options) {
  if (!app || !input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var raw = String(input.value == null ? '' : input.value);
  var result = resolveCellEditingExit(app, input, {
    wasEditing: true,
    rawValue: raw,
    origin: String(opts.origin || 'cell'),
    reason: 'arrow',
  });
  moveAfterCellEditingArrow(app, input, key);
  return result;
}

export function resolveCellEditingExit(app, input, options) {
  if (!app || !input) return { status: EDITOR_OPERATION_STATUSES.NOOP };
  var opts = options || {};
  var reason = String(opts.reason || 'blur');
  var raw =
    opts.rawValue != null
      ? String(opts.rawValue)
      : String(input.value == null ? '' : input.value);
  var wasEditing =
    opts.wasEditing != null ? !!opts.wasEditing : app.isEditingCell(input);
  var origin = String(opts.origin || 'cell');

  if (reason === 'cancel') {
    if (!wasEditing) return { status: EDITOR_OPERATION_STATUSES.NOT_EDITING };
    cancelCellEditing(app, input, { syncFormula: true });
    restoreFocusAfterEditingExit(app);
    return { status: EDITOR_OPERATION_STATUSES.CANCELLED };
  }

  app.grid.setEditing(input, false);
  app.clearEditingSession({ cellId: input.id });
  app.syncAIDraftLock();

  if (!wasEditing) return { status: EDITOR_OPERATION_STATUSES.NOT_EDITING };

  if (app.suppressBlurCommitOnce) {
    app.suppressBlurCommitOnce = false;
    delete app.editStartRawByCell[input.id];
    notifyLocalEditFinished(app, input);
    restoreFocusAfterEditingExit(app);
    return { status: EDITOR_OPERATION_STATUSES.SUPPRESSED };
  }
  var crossSheetPickContext = app.getCrossSheetPickContext();
  if (
    crossSheetPickContext &&
    getEditingOwnerSheetId(app) !== crossSheetPickContext.sourceSheetId
  ) {
    if (app.activeInput === input && app.formulaInput) {
      app.formulaInput.value = crossSheetPickContext.value;
    }
    delete app.editStartRawByCell[input.id];
    notifyLocalEditFinished(app, input);
    restoreFocusAfterEditingExit(app);
    return { status: EDITOR_OPERATION_STATUSES.CROSS_TAB };
  }

  app.formulaRefCursorId = null;
  app.formulaMentionPreview = null;

  var existingRaw = String(app.getRawCellValue(input.id) || '');
  var existingAttachment = app.parseAttachmentSource(existingRaw);
  if (existingAttachment && raw === String(existingAttachment.name || '')) {
    delete app.editStartRawByCell[input.id];
    if (app.activeInput === input && app.formulaInput) {
      app.formulaInput.value = String(existingAttachment.name || '');
    }
    notifyLocalEditFinished(app, input);
    restoreFocusAfterEditingExit(app);
    return { status: EDITOR_OPERATION_STATUSES.ATTACHMENT_NAME };
  }

  var hasChanged = app.hasRawCellChanged(input.id, raw);
  if (!hasChanged) {
    if (app.activeInput === input && app.formulaInput) {
      app.formulaInput.value = raw;
    }
    delete app.editStartRawByCell[input.id];
    notifyLocalEditFinished(app, input);
    restoreFocusAfterEditingExit(app);
    return { status: EDITOR_OPERATION_STATUSES.UNCHANGED };
  }
  var result = commitCellEditing(app, input, {
    rawValue: raw,
    origin: origin,
    deferRender: reason === 'arrow',
  });
  restoreFocusAfterEditingExit(app);
  return result;
}
