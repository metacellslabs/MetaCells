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

export function insertTextIntoTextControl(input, text, options) {
  if (!input) return false;
  var currentValue = String(input.value == null ? '' : input.value);
  var opts = options && typeof options === 'object' ? options : {};
  var start =
    typeof opts.start === 'number'
      ? opts.start
      : typeof input.selectionStart === 'number'
        ? input.selectionStart
        : currentValue.length;
  var end =
    typeof opts.end === 'number'
      ? opts.end
      : typeof input.selectionEnd === 'number'
        ? input.selectionEnd
        : start;
  start = Math.max(0, Math.min(start, currentValue.length));
  end = Math.max(start, Math.min(end, currentValue.length));
  var insertedText = String(text == null ? '' : text);
  var nextValue =
    currentValue.slice(0, start) + insertedText + currentValue.slice(end);
  input.value = nextValue;
  var caret = start + insertedText.length;
  if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(caret, caret);
  } else {
    input.selectionStart = caret;
    input.selectionEnd = caret;
  }
  dispatchSyntheticInputEvent(input);
  return true;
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
    var beforeValue = String(input.value == null ? '' : input.value);
    var start =
      typeof input.selectionStart === 'number'
        ? input.selectionStart
        : beforeValue.length;
    var end =
      typeof input.selectionEnd === 'number'
        ? input.selectionEnd
        : start;
    var token = {};
    input.__metacellsPendingTextInsertionFallback = token;
    setTimeout(function () {
      if (input.__metacellsPendingTextInsertionFallback !== token) return;
      input.__metacellsPendingTextInsertionFallback = null;
      if (String(input.value == null ? '' : input.value) !== beforeValue) return;
      insertTextIntoTextControl(input, text, { start: start, end: end });
    }, 0);
  });

  input.addEventListener('input', function () {
    input.__metacellsPendingTextInsertionFallback = null;
  });
}
