function getRelativeCellRect(container, element) {
  if (!container || !element) return null;
  var containerRect = container.getBoundingClientRect();
  var elementRect = element.getBoundingClientRect();
  return {
    left: elementRect.left - containerRect.left + container.scrollLeft,
    top: elementRect.top - containerRect.top + container.scrollTop,
    width: elementRect.width,
    height: elementRect.height,
  };
}

function getViewportCellRect(element) {
  if (!element) return null;
  var rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function getEditorOverlaySourceInput(app) {
  if (!app) return null;
  if (app.editorOverlayReturnTarget === 'formula' && app.formulaInput) {
    return app.formulaInput;
  }
  return app.activeInput || null;
}

function getActiveEditorRaw(app) {
  if (!app) return '';
  if (
    app.activeInput &&
    typeof app.getEditingSessionDraft === 'function'
  ) {
    var draft = app.getEditingSessionDraft(app.activeInput.id);
    if (draft != null) return String(draft);
  }
  var editorInput =
    typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null;
  if (editorInput && editorInput.value != null) {
    return String(editorInput.value);
  }
  if (app.activeInput && app.activeInput.value != null) {
    return String(app.activeInput.value);
  }
  return '';
}

function updateEditorOverlayUiState(app, nextState) {
  if (!app) return;
  var next =
    nextState && typeof nextState === 'object'
      ? {
          visible: nextState.visible === true,
          cellId: String(nextState.cellId || ''),
          left: Number(nextState.left || 0),
          top: Number(nextState.top || 0),
          width: Number(nextState.width || 0),
          height: Number(nextState.height || 0),
          inputLeft: Number(nextState.inputLeft || 0),
          inputTop: Number(nextState.inputTop || 0),
          inputWidth: Number(nextState.inputWidth || 0),
          inputHeight: Number(nextState.inputHeight || 0),
          selectionStart: Number.isFinite(nextState.selectionStart)
            ? Number(nextState.selectionStart)
            : null,
          selectionEnd: Number.isFinite(nextState.selectionEnd)
            ? Number(nextState.selectionEnd)
            : null,
          saving: nextState.saving === true,
        }
      : {
          visible: false,
          cellId: '',
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          inputLeft: 0,
          inputTop: 0,
          inputWidth: 0,
          inputHeight: 0,
          selectionStart: null,
          selectionEnd: null,
          saving: false,
        };
  var prev = app.editorOverlayUiState;
  var changed =
    !prev ||
    prev.visible !== next.visible ||
    prev.cellId !== next.cellId ||
    prev.left !== next.left ||
    prev.top !== next.top ||
    prev.width !== next.width ||
    prev.height !== next.height ||
    prev.inputLeft !== next.inputLeft ||
    prev.inputTop !== next.inputTop ||
    prev.inputWidth !== next.inputWidth ||
    prev.inputHeight !== next.inputHeight ||
    prev.selectionStart !== next.selectionStart ||
    prev.selectionEnd !== next.selectionEnd ||
    prev.saving !== next.saving;
  if (!changed) return;
  app.editorOverlayUiState = next;
  if (typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

function setSourceOverlayEditingState(app, active) {
  if (!app || !app.activeInput) return;
  app.activeInput.classList.toggle('overlay-source-editing', !!active);
}

export function focusEditorOverlayInput(app) {
  if (!app || !app.editorOverlayInput || !app.activeInput) return;
  if (
    !app.editorOverlayUiState ||
    app.editorOverlayUiState.visible !== true ||
    !app.isEditingCell(app.activeInput)
  ) {
    return;
  }
  app.editorOverlayPendingFocus = false;
  var selectionStart =
    app.editorOverlayUiState &&
    Number.isFinite(app.editorOverlayUiState.selectionStart)
      ? Number(app.editorOverlayUiState.selectionStart)
      : null;
  var selectionEnd =
    app.editorOverlayUiState &&
    Number.isFinite(app.editorOverlayUiState.selectionEnd)
      ? Number(app.editorOverlayUiState.selectionEnd)
      : null;
  var sourceInput = getEditorOverlaySourceInput(app);
  var sourceFocused = !!sourceInput && document.activeElement === sourceInput;
  if (selectionStart == null || selectionEnd == null) {
    if (sourceInput) {
      if (typeof sourceInput.selectionStart === 'number') {
        selectionStart = Number(sourceInput.selectionStart);
      }
      if (typeof sourceInput.selectionEnd === 'number') {
        selectionEnd = Number(sourceInput.selectionEnd);
      }
    }
  } else if (sourceFocused && sourceInput) {
    if (typeof sourceInput.selectionStart === 'number') {
      selectionStart = Number(sourceInput.selectionStart);
    }
    if (typeof sourceInput.selectionEnd === 'number') {
      selectionEnd = Number(sourceInput.selectionEnd);
    }
  }
  app.editorOverlayInput.focus();
  if (
    typeof app.setEditorSelectionRange === 'function' &&
    typeof app.editorOverlayInput.setSelectionRange === 'function'
  ) {
    var valueLength = String(app.editorOverlayInput.value || '').length;
    var normalized =
      typeof app.resolveEditorSelectionRange === 'function'
        ? app.resolveEditorSelectionRange({
            valueLength: valueLength,
            selectionStart: selectionStart,
            selectionEnd: selectionEnd,
            sourceFocused: sourceFocused,
          })
        : {
            start:
              selectionStart == null
                ? valueLength
                : Math.max(0, Math.min(selectionStart, valueLength)),
            end:
              selectionEnd == null
                ? selectionStart == null
                  ? valueLength
                  : Math.max(0, Math.min(selectionStart, valueLength))
                : Math.max(0, Math.min(selectionEnd, valueLength)),
          };
    app.setEditorSelectionRange(
      normalized.start,
      normalized.end,
      app.editorOverlayInput,
    );
  }
}

export function dismissEditorOverlay(app) {
  if (!app || !app.activeInput) return;
  var activeInput = app.activeInput;
  var overlayInput = app.editorOverlayInput || null;
  var draftValue = String(
    overlayInput && overlayInput.value != null
      ? overlayInput.value
      : activeInput.value == null
        ? ''
        : activeInput.value,
  );
  app.editorOverlayDismissedCellId = String(app.activeInput.id || '');
  app.editorOverlayPendingFocus = false;
  app.editorOverlayClosing = true;
  app.editorOverlayForceOpenCellId = '';
  app.editorOverlaySavePendingCellId = '';
  if (app._overlayBlurCommitTimer) {
    clearTimeout(app._overlayBlurCommitTimer);
    app._overlayBlurCommitTimer = null;
  }
  if (typeof app.syncActiveEditorValue === 'function') {
    app.syncActiveEditorValue(draftValue, { syncOverlay: false });
  } else {
    activeInput.value = draftValue;
  }
  if (
    activeInput.parentElement &&
    activeInput.parentElement.classList &&
    activeInput.parentElement.classList.contains('formula-bar-editing')
  ) {
    activeInput.parentElement.classList.remove('formula-bar-editing');
  }
  if (app.grid && typeof app.grid.setEditing === 'function') {
    app.grid.setEditing(activeInput, false);
  }
  if (typeof app.clearEditingSession === 'function') {
    app.clearEditingSession({ cellId: activeInput.id });
  }
  setSourceOverlayEditingState(app, false);
  updateEditorOverlayUiState(app, null);
  if (
    overlayInput &&
    typeof overlayInput.blur === 'function' &&
    document.activeElement === overlayInput
  ) {
    overlayInput.blur();
  }
  if (
    activeInput &&
    typeof activeInput.blur === 'function' &&
    document.activeElement === activeInput
  ) {
    activeInput.blur();
  }

  requestAnimationFrame(function () {
    if (activeInput && typeof app.focusCellProxy === 'function') {
      app.focusCellProxy(activeInput);
    }
    app.editorOverlayClosing = false;
    requestAnimationFrame(function () {
      if (
        activeInput &&
        typeof app.focusCellProxy === 'function' &&
        document.activeElement !==
          (app.grid && typeof app.grid.getFocusProxy === 'function'
            ? app.grid.getFocusProxy(activeInput)
            : null)
      ) {
        app.focusCellProxy(activeInput);
      }
    });
  });
}

export function syncEditorOverlay(app) {
  if (!app || !app.editorOverlay || !app.tableWrap) return;
  var overlayFocused =
    !!app.editorOverlayInput && document.activeElement === app.editorOverlayInput;
  var activeCellId = String(
    app.activeInput && app.activeInput.id ? app.activeInput.id : '',
  );
  var savePendingForCell =
    !!activeCellId &&
    String(app.editorOverlaySavePendingCellId || '') === activeCellId;
  var persistencePending =
    !!(
      app &&
      typeof app.hasPendingPersistence === 'function' &&
      app.hasPendingPersistence()
    );
  if (savePendingForCell && !persistencePending) {
    var completedInput = app.activeInput;
    var returnTarget = String(app.editorOverlayReturnTarget || '');
    app.editorOverlaySavePendingCellId = '';
    app.editorOverlayForceOpenCellId = '';
    hideEditorOverlay(app);
    requestAnimationFrame(function () {
      if (returnTarget === 'formula' && app.formulaInput) {
        app.formulaInput.focus();
        return;
      }
      if (completedInput && typeof app.focusCellProxy === 'function') {
        app.focusCellProxy(completedInput);
      }
    });
    return;
  }
  if (
    !app.activeInput ||
    !app.activeInput.parentElement ||
    (!app.isEditingCell(app.activeInput) && !savePendingForCell) ||
    (app.isReportActive && app.isReportActive())
  ) {
    setSourceOverlayEditingState(app, false);
    hideEditorOverlay(app);
    return;
  }

  var raw = getActiveEditorRaw(app);
  var isMentionMode =
    !!(
      app &&
      typeof app.canInsertFormulaMention === 'function' &&
      app.canInsertFormulaMention(raw)
    );
  var shouldForceShow =
    !!activeCellId &&
    String(app.editorOverlayForceOpenCellId || '') === activeCellId;
  var overlayAlreadyActive =
    !!(
      app.editorOverlayUiState &&
      app.editorOverlayUiState.visible === true &&
      app.editorOverlayUiState.cellId === activeCellId
    );
  var shouldShow =
    savePendingForCell ||
    shouldForceShow ||
    String(raw || '').length > 7 ||
    overlayFocused ||
    overlayAlreadyActive;
  if (
    shouldShow &&
    app.editorOverlayDismissedCellId &&
    String(app.editorOverlayDismissedCellId) === activeCellId
  ) {
    setSourceOverlayEditingState(app, false);
    updateEditorOverlayUiState(app, null);
    return;
  }
  if (!shouldShow) {
    setSourceOverlayEditingState(app, false);
    app.editorOverlayDismissedCellId = '';
    app.editorOverlayForceOpenCellId = '';
    hideEditorOverlay(app);
    return;
  }

  var td = app.activeInput.parentElement;
  var relativeRect = getRelativeCellRect(app.tableWrap, td);
  var viewportRect = getViewportCellRect(td);
  if (!relativeRect || !viewportRect) {
    setSourceOverlayEditingState(app, false);
    hideEditorOverlay(app);
    return;
  }

  var wasVisible =
    !!(
      app.editorOverlayUiState &&
      app.editorOverlayUiState.visible === true &&
      app.editorOverlayUiState.cellId === activeCellId
    );
  var activeEditorInput =
    typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null;
  if (
    !wasVisible &&
    !overlayFocused &&
    !savePendingForCell &&
    !shouldForceShow &&
    activeEditorInput === app.activeInput &&
    app.formulaInput
  ) {
    app.editorOverlayPendingFocus = true;
    app.editorOverlayReturnTarget = 'formula';
    if (
      app.activeInput &&
      app.activeInput.parentElement &&
      app.activeInput.parentElement.classList
    ) {
      app.activeInput.parentElement.classList.add('formula-bar-editing');
    }
    if (typeof app.formulaInput.focus === 'function') {
      app.formulaInput.focus();
    }
    if (typeof app.setEditorSelectionRange === 'function') {
      var handoffCaret =
        activeEditorInput && typeof activeEditorInput.selectionEnd === 'number'
          ? Number(activeEditorInput.selectionEnd)
          : String(raw || '').length;
      app.setEditorSelectionRange(
        handoffCaret,
        handoffCaret,
        app.formulaInput,
      );
    }
    activeEditorInput = app.formulaInput;
  }
  var activeEditorFocused =
    !!activeEditorInput &&
    typeof document !== 'undefined' &&
    document.activeElement === activeEditorInput;
  var selectionStart = null;
  var selectionEnd = null;
  if (
    activeEditorInput &&
    typeof activeEditorInput.selectionStart === 'number' &&
    typeof activeEditorInput.selectionEnd === 'number'
  ) {
    selectionStart = Number(activeEditorInput.selectionStart);
    selectionEnd = Number(activeEditorInput.selectionEnd);
  }
  if (
    !wasVisible &&
    !overlayFocused &&
    !activeEditorFocused &&
    (selectionStart == null || selectionEnd == null)
  ) {
    var editorValueLength = String(
      activeEditorInput && activeEditorInput.value != null
        ? activeEditorInput.value
        : raw,
    ).length;
    selectionStart = editorValueLength;
    selectionEnd = editorValueLength;
  }
  if (!wasVisible && !overlayFocused && !savePendingForCell) {
    app.editorOverlayPendingFocus = true;
    if (!app.editorOverlayReturnTarget) {
      app.editorOverlayReturnTarget =
        activeEditorInput && activeEditorInput === app.formulaInput
          ? 'formula'
          : 'cell';
    }
  }

  updateEditorOverlayUiState(app, {
    visible: true,
    cellId: activeCellId,
    left: Math.round(relativeRect.left),
    top: Math.round(relativeRect.top),
    width: Math.max(0, Math.round(relativeRect.width)),
    height: Math.max(0, Math.round(relativeRect.height)),
    inputLeft: Math.round(viewportRect.left),
    inputTop: Math.round(viewportRect.top),
    inputWidth: Math.max(0, Math.round(viewportRect.width)),
    inputHeight: Math.max(0, Math.round(viewportRect.height)),
    selectionStart: selectionStart,
    selectionEnd: selectionEnd,
    saving: savePendingForCell && persistencePending,
  });
  app.editorOverlay.classList.toggle('is-mention-mode', isMentionMode);
  setSourceOverlayEditingState(app, true);
  if (app.editorOverlayInput && app.editorOverlayPendingFocus && !savePendingForCell) {
    focusEditorOverlayInput(app);
  }
  if (shouldForceShow) {
    app.editorOverlayForceOpenCellId = '';
  }
}

export function hideEditorOverlay(app) {
  if (!app || !app.editorOverlay) return;
  if (app._overlayBlurCommitTimer) {
    clearTimeout(app._overlayBlurCommitTimer);
    app._overlayBlurCommitTimer = null;
  }
  app.editorOverlay.classList.remove('is-mention-mode');
  setSourceOverlayEditingState(app, false);
  app.editorOverlayPendingFocus = false;
  app.editorOverlayClosing = false;
  app.editorOverlayForceOpenCellId = '';
  app.editorOverlayReturnTarget = '';
  updateEditorOverlayUiState(app, null);
}

export function setupEditorOverlay(app) {
  if (!app || !app.tableWrap) return;
  if (getComputedStyle(app.tableWrap).position === 'static') {
    app.tableWrap.style.position = 'relative';
  }

  var overlay = app.tableWrap.querySelector('.cell-editor-overlay');
  if (!overlay) return;
  var overlayInput = overlay.querySelector('.cell-editor-overlay-input');
  if (!overlayInput) return;
  var inputChanged = app.editorOverlayInput && app.editorOverlayInput !== overlayInput;
  app.editorOverlay = overlay;
  app.editorOverlayInput = overlayInput;
  if (inputChanged) {
    app.editorOverlayInputBound = false;
  }
  app.editorOverlayPendingFocus = false;
  app.editorOverlayDismissedCellId = '';
  app.editorOverlayReturnTarget = '';
  app.editorOverlayClosing = false;
  updateEditorOverlayUiState(app, null);

  if (
    typeof app.bindGridInputEvents === 'function' &&
    app.editorOverlayInput &&
    app.editorOverlayInputBound !== true
  ) {
    app.bindGridInputEvents();
  }

  if (app.handleEditorOverlayViewportSync) return;

  var sync = function () {
    syncEditorOverlay(app);
  };
  app.handleEditorOverlayViewportSync = sync;
  app.tableWrap.addEventListener('scroll', sync, { passive: true });
  window.addEventListener('resize', sync);
}
