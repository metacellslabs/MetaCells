export function focusCellProxy(app, input) {
  if (!app || !input) return false;
  if (app.grid && typeof app.grid.ensureInputRendered === 'function') {
    app.grid.ensureInputRendered(input);
  }
  var proxy =
    app.grid && typeof app.grid.getFocusProxy === 'function'
      ? app.grid.getFocusProxy(input)
      : null;
  var target = proxy && typeof proxy.focus === 'function' ? proxy : input;
  if (!target || typeof target.focus !== 'function') return false;
  try {
    target.focus({ preventScroll: true });
  } catch (_error) {
    target.focus();
  }
  if (
    input.parentElement &&
    typeof input.parentElement.scrollIntoView === 'function'
  ) {
    input.parentElement.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    });
  }
  return true;
}

export function focusActiveEditor(app) {
  if (!app) return false;
  var activeInput =
    typeof app.getActiveCellInput === 'function'
      ? app.getActiveCellInput()
      : app.activeInput;
  var shouldPreferOverlay =
    !!(
      activeInput &&
      app.isEditingCell(activeInput) &&
      app.editorOverlayInput &&
      ((app.editorOverlayUiState && app.editorOverlayUiState.visible === true) ||
        app.editorOverlayPendingFocus === true ||
        (app.editorOverlay &&
          app.editorOverlay.style &&
          app.editorOverlay.style.display !== 'none'))
    );
  if (shouldPreferOverlay) {
    app.editorOverlayPendingFocus = true;
    if (typeof app.focusEditorOverlayInput === 'function') {
      app.focusEditorOverlayInput();
      return true;
    }
  }
  if (
    activeInput &&
    app.isEditingCell(activeInput) &&
    typeof activeInput.focus === 'function'
  ) {
    activeInput.focus();
    return true;
  }
  if (activeInput) {
    return focusCellProxy(app, activeInput);
  }
  return false;
}
