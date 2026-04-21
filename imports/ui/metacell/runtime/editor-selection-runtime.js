export function getEditorSelectionRange(app, input) {
  var target =
    input ||
    (app && typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null);
  var value = String(target && target.value != null ? target.value : '');
  var start =
    target && typeof target.selectionStart === 'number'
      ? target.selectionStart
      : value.length;
  var end =
    target && typeof target.selectionEnd === 'number'
      ? target.selectionEnd
      : start;
  return { start: start, end: end };
}

export function resolveEditorSelectionRange(options) {
  var opts = options || {};
  var valueLength = Math.max(0, Number(opts.valueLength) || 0);
  var start = Number.isFinite(opts.selectionStart)
    ? Math.max(0, Math.min(Number(opts.selectionStart), valueLength))
    : null;
  var end = Number.isFinite(opts.selectionEnd)
    ? Math.max(0, Math.min(Number(opts.selectionEnd), valueLength))
    : null;
  var sourceFocused = opts.sourceFocused === true;
  var collapsedNearEnd =
    start != null &&
    end != null &&
    start === end &&
    valueLength > 0 &&
    start >= valueLength - 1;

  // Ignore stale collapsed caret snapshots captured from a source editor
  // that already blurred while the overlay/dialog is opening.
  if (!sourceFocused && collapsedNearEnd) {
    start = valueLength;
    end = valueLength;
  }

  if (start == null) {
    start = valueLength;
  }
  if (end == null) {
    end = start;
  }

  return { start: start, end: end };
}

export function setEditorSelectionRange(app, start, end, input) {
  var target =
    input ||
    (app && typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null);
  if (!target || typeof target.setSelectionRange !== 'function') return;
  target.setSelectionRange(start, end);
  if (
    app &&
    app.activeInput &&
    target !== app.activeInput &&
    typeof app.activeInput.setSelectionRange === 'function'
  ) {
    app.activeInput.setSelectionRange(start, end);
  }
}
