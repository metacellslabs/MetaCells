import {
  getEditableSurfaceSelection,
  getEditableSurfaceText,
  setEditableSurfaceSelection,
} from './editable-surface-runtime.js';

export function getEditorSelectionRange(app, input) {
  var target =
    input ||
    (app && typeof app.getActiveEditorInput === 'function'
      ? app.getActiveEditorInput()
      : null);
  if (!target) return { start: 0, end: 0 };
  return getEditableSurfaceSelection(target);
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
  void opts.sourceFocused;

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
  if (!target) return;
  setEditableSurfaceSelection(target, start, end);
  if (
    app &&
    app.activeInput &&
    target !== app.activeInput
  ) {
    var valueLength = getEditableSurfaceText(app.activeInput).length;
    var normalizedStart = Math.max(0, Math.min(Number(start) || 0, valueLength));
    var normalizedEnd = Math.max(
      normalizedStart,
      Math.min(Number(end) || 0, valueLength),
    );
    setEditableSurfaceSelection(app.activeInput, normalizedStart, normalizedEnd);
  }
}
