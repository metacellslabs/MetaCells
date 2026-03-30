import {
  buildFormulaBarRawValue,
  getFormulaBarDisplayValue,
  getFormulaBarRawValue,
} from './formula-bar-display-runtime.js';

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

export function commitFormulaBarValue(app, options) {
  var activeInput = app.getActiveCellInput ? app.getActiveCellInput() : null;
  var crossSheetPickContext = app.getCrossSheetPickContext();
  if (!activeInput) return;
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
    var displayValue = e.target.value;
    var currentRaw = getFormulaBarRawValue(app, activeInput.id);
    var raw = buildFormulaBarRawValue(app, displayValue, {
      cellId: activeInput.id,
      baseRawValue: currentRaw,
    });
    if (!crossSheetPickContext) {
      if (!app.isEditingCell(activeInput)) {
        app.enterFormulaBarEditing(activeInput, {
          draftRaw: raw,
          origin: 'formula-bar',
        });
      }
      app.syncCellDraft(activeInput, raw, {
        origin: 'formula-bar',
        syncFormula: false,
      });
    }
    app.updateEditingSessionDraft(raw, {
      origin: 'formula-bar',
      publish: false,
    });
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
    if (
      (e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight') &&
      app.canInsertFormulaMention(
        String(app.formulaInput && app.formulaInput.value != null
          ? app.formulaInput.value
          : ''),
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

  app.formulaInput.addEventListener('blur', function () {
    var suppressCommit = app.suppressFormulaBarBlurCommitOnce;
    app.suppressFormulaBarBlurCommitOnce = false;
    if (!suppressCommit) {
      app.commitFormulaBarValue({ restoreFocus: false });
    }
    app.syncAIDraftLock();
    app.syncAIModeUI({ publish: false });
    app.hideMentionAutocompleteSoon();
    if (typeof app.hideFormulaAutocompleteSoon === 'function') {
      app.hideFormulaAutocompleteSoon();
    }
  });
}
