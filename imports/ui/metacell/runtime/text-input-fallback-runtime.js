import {
  getEditableSurface,
  getEditableSurfaceSelection,
  getEditableSurfaceText,
} from './editable-surface-runtime.js';

export function insertTextIntoTextControl(input, text, options) {
  if (!input) return false;
  var currentValue = getEditableSurfaceText(input);
  var opts = options && typeof options === 'object' ? options : {};
  var selection = getEditableSurfaceSelection(input);
  var start = typeof opts.start === 'number' ? opts.start : selection.start;
  var end = typeof opts.end === 'number' ? opts.end : selection.end;
  start = Math.max(0, Math.min(start, currentValue.length));
  end = Math.max(start, Math.min(end, currentValue.length));
  return getEditableSurface(input).replaceRange(start, end, text);
}

function getBeforeInputText(event) {
  if (!event || event.defaultPrevented || event.isComposing) return '';
  var inputType = String(event.inputType || '');
  if (inputType && inputType !== 'insertText' && inputType !== 'insertReplacementText') {
    return '';
  }
  if (typeof event.data !== 'string' || event.data.length === 0) return '';
  return event.data;
}

export function bindDeferredTextInsertionFallback(input) {
  if (!input || input.__metacellsTextInsertionFallbackBound === true) return;
  input.__metacellsTextInsertionFallbackBound = true;

  input.addEventListener('beforeinput', function (event) {
    var text = getBeforeInputText(event);
    if (!text) return;
    var beforeValue = getEditableSurfaceText(input);
    var selection = getEditableSurfaceSelection(input);
    var start = selection.start;
    var end = selection.end;
    var token = {};
    input.__metacellsPendingTextInsertionFallback = token;
    setTimeout(function () {
      if (input.__metacellsPendingTextInsertionFallback !== token) return;
      input.__metacellsPendingTextInsertionFallback = null;
      if (getEditableSurfaceText(input) !== beforeValue) return;
      getEditableSurface(input).replaceRange(start, end, text);
    }, 0);
  });

  input.addEventListener('input', function () {
    input.__metacellsPendingTextInsertionFallback = null;
  });
}
