function dispatchEditableInputEvent(element) {
  if (!element || typeof element.dispatchEvent !== 'function') return;
  var event = null;
  if (typeof Event === 'function') {
    event = new Event('input', { bubbles: true });
  } else {
    event = {
      type: 'input',
      bubbles: true,
      defaultPrevented: false,
    };
  }
  element.dispatchEvent(event);
}

function isTextControl(element) {
  var nodeName = String((element && element.nodeName) || '').toUpperCase();
  return nodeName === 'INPUT' || nodeName === 'TEXTAREA' || 'value' in (element || {});
}

function clampOffset(offset, length) {
  var next = Number(offset);
  if (!Number.isFinite(next)) return 0;
  return Math.max(0, Math.min(next, Math.max(0, Number(length) || 0)));
}

function getEditableText(element) {
  if (!element) return '';
  if (isTextControl(element)) {
    return String(element.value == null ? '' : element.value);
  }
  return String(element.textContent == null ? '' : element.textContent);
}

function setEditableText(element, text) {
  if (!element) return;
  var next = String(text == null ? '' : text);
  if (isTextControl(element)) {
    element.value = next;
    return;
  }
  element.textContent = next;
}

function getTextControlSelection(element) {
  var value = getEditableText(element);
  var start =
    typeof element.selectionStart === 'number'
      ? element.selectionStart
      : value.length;
  var end =
    typeof element.selectionEnd === 'number' ? element.selectionEnd : start;
  start = clampOffset(start, value.length);
  end = clampOffset(end, value.length);
  if (end < start) end = start;
  return { start: start, end: end };
}

function setTextControlSelection(element, start, end) {
  if (!element) return;
  var value = getEditableText(element);
  var normalizedStart = clampOffset(start, value.length);
  var normalizedEnd = clampOffset(end, value.length);
  if (normalizedEnd < normalizedStart) normalizedEnd = normalizedStart;
  if (typeof element.setSelectionRange === 'function') {
    element.setSelectionRange(normalizedStart, normalizedEnd);
  } else {
    element.selectionStart = normalizedStart;
    element.selectionEnd = normalizedEnd;
  }
}

function getDocument(element) {
  return (element && element.ownerDocument) || (typeof document !== 'undefined' ? document : null);
}

function walkTextNodes(root, visitor) {
  if (!root || typeof visitor !== 'function') return false;
  function visit(node) {
    if (!node) return false;
    if (node.nodeType === 3) {
      if (visitor(node) === false) return true;
      return false;
    }
    for (var next = node.firstChild; next; next = next.nextSibling) {
      if (visit(next)) return true;
    }
    return false;
  }
  for (var child = root.firstChild; child; child = child.nextSibling) {
    if (visit(child)) return true;
  }
  return false;
}

function containsNode(root, node) {
  if (!root || !node) return false;
  if (root === node) return true;
  return typeof root.contains === 'function' ? root.contains(node) : false;
}

function getOffsetForDomPoint(root, container, offset) {
  if (!root || !container) return 0;
  var total = 0;
  if (container === root) {
    var childIndex = 0;
    for (var child = root.firstChild; child; child = child.nextSibling) {
      if (childIndex >= offset) break;
      total += String(child.textContent || '').length;
      childIndex += 1;
    }
    return total;
  }
  walkTextNodes(root, function (textNode) {
    if (textNode === container) {
      total += clampOffset(offset, String(textNode.nodeValue || '').length);
      return false;
    }
    total += String(textNode.nodeValue || '').length;
    return true;
  });
  return total;
}

function getContentEditableSelection(element) {
  var value = getEditableText(element);
  if (
    !element ||
    typeof window === 'undefined' ||
    !window.getSelection
  ) {
    return { start: value.length, end: value.length };
  }
  var selection = window.getSelection();
  if (!selection || selection.rangeCount < 1) {
    return { start: value.length, end: value.length };
  }
  var range = selection.getRangeAt(0);
  if (
    !containsNode(element, range.startContainer) ||
    !containsNode(element, range.endContainer)
  ) {
    return { start: value.length, end: value.length };
  }
  var start = getOffsetForDomPoint(element, range.startContainer, range.startOffset);
  var end = getOffsetForDomPoint(element, range.endContainer, range.endOffset);
  if (end < start) {
    var swapped = start;
    start = end;
    end = swapped;
  }
  return {
    start: clampOffset(start, value.length),
    end: clampOffset(end, value.length),
  };
}

function findDomPointForOffset(root, offset) {
  var remaining = clampOffset(offset, getEditableText(root).length);
  var found = null;
  walkTextNodes(root, function (textNode) {
    var length = String(textNode.nodeValue || '').length;
    if (remaining <= length) {
      found = { node: textNode, offset: remaining };
      return false;
    }
    remaining -= length;
    return true;
  });
  if (found) return found;
  return { node: root, offset: root && root.childNodes ? root.childNodes.length : 0 };
}

function setContentEditableSelection(element, start, end) {
  var doc = getDocument(element);
  if (
    !element ||
    !doc ||
    typeof window === 'undefined' ||
    !window.getSelection ||
    typeof doc.createRange !== 'function'
  ) {
    return;
  }
  var startPoint = findDomPointForOffset(element, start);
  var endPoint = findDomPointForOffset(element, end);
  var range = doc.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  var selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function replaceTextControlRange(element, start, end, text) {
  var value = getEditableText(element);
  var normalizedStart = clampOffset(start, value.length);
  var normalizedEnd = clampOffset(end, value.length);
  if (normalizedEnd < normalizedStart) normalizedEnd = normalizedStart;
  var insertedText = String(text == null ? '' : text);
  setEditableText(
    element,
    value.slice(0, normalizedStart) + insertedText + value.slice(normalizedEnd),
  );
  var caret = normalizedStart + insertedText.length;
  setTextControlSelection(element, caret, caret);
  dispatchEditableInputEvent(element);
  return true;
}

function replaceContentEditableRange(element, start, end, text) {
  var doc = getDocument(element);
  if (
    !element ||
    !doc ||
    typeof window === 'undefined' ||
    !window.getSelection ||
    typeof doc.createRange !== 'function'
  ) {
    return replaceTextControlRange(element, start, end, text);
  }
  var value = getEditableText(element);
  var normalizedStart = clampOffset(start, value.length);
  var normalizedEnd = clampOffset(end, value.length);
  if (normalizedEnd < normalizedStart) normalizedEnd = normalizedStart;
  var startPoint = findDomPointForOffset(element, normalizedStart);
  var endPoint = findDomPointForOffset(element, normalizedEnd);
  var range = doc.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  range.deleteContents();
  var insertedText = String(text == null ? '' : text);
  var insertedNode = doc.createTextNode(insertedText);
  range.insertNode(insertedNode);
  var caret = normalizedStart + insertedText.length;
  setContentEditableSelection(element, caret, caret);
  dispatchEditableInputEvent(element);
  return true;
}

function getContentEditableCaretRect(element) {
  if (
    !element ||
    typeof window === 'undefined' ||
    !window.getSelection
  ) {
    return null;
  }
  var selection = window.getSelection();
  if (!selection || selection.rangeCount < 1) return null;
  var range = selection.getRangeAt(0).cloneRange();
  if (!containsNode(element, range.startContainer)) return null;
  range.collapse(false);
  if (typeof range.getBoundingClientRect === 'function') {
    var rect = range.getBoundingClientRect();
    if (rect && (rect.width || rect.height || rect.left || rect.top)) return rect;
  }
  if (typeof element.getBoundingClientRect === 'function') {
    return element.getBoundingClientRect();
  }
  return null;
}

export function createEditableSurface(element, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var forceKind = String(opts.kind || '');
  var textControl = forceKind === 'text-control' || (!forceKind && isTextControl(element));
  return {
    element: element || null,
    kind: textControl ? 'text-control' : 'contenteditable',
    getText: function () {
      return getEditableText(element);
    },
    setText: function (text) {
      setEditableText(element, text);
    },
    focus: function () {
      if (element && typeof element.focus === 'function') element.focus();
    },
    blur: function () {
      if (element && typeof element.blur === 'function') element.blur();
    },
    getSelectionOffsets: function () {
      return textControl
        ? getTextControlSelection(element)
        : getContentEditableSelection(element);
    },
    setSelectionOffsets: function (start, end) {
      if (textControl) {
        setTextControlSelection(element, start, end);
      } else {
        setContentEditableSelection(element, start, end);
      }
    },
    replaceRange: function (start, end, text) {
      return textControl
        ? replaceTextControlRange(element, start, end, text)
        : replaceContentEditableRange(element, start, end, text);
    },
    insertText: function (text) {
      var selection = this.getSelectionOffsets();
      return this.replaceRange(selection.start, selection.end, text);
    },
    getCaretClientRect: function () {
      if (!textControl) return getContentEditableCaretRect(element);
      if (element && typeof element.getBoundingClientRect === 'function') {
        return element.getBoundingClientRect();
      }
      return null;
    },
    syncDecorations: function () {
      if (typeof opts.syncDecorations === 'function') {
        return opts.syncDecorations(element);
      }
      return false;
    },
  };
}

export function getEditableSurface(element, options) {
  if (!element) return createEditableSurface(null, options);
  if (!element.__metacellsEditableSurface) {
    element.__metacellsEditableSurface = createEditableSurface(element, options);
  }
  return element.__metacellsEditableSurface;
}

export function getEditableSurfaceText(element) {
  return getEditableSurface(element).getText();
}

export function setEditableSurfaceText(element, text) {
  getEditableSurface(element).setText(text);
}

export function getEditableSurfaceSelection(element) {
  return getEditableSurface(element).getSelectionOffsets();
}

export function setEditableSurfaceSelection(element, start, end) {
  getEditableSurface(element).setSelectionOffsets(start, end);
}

export function insertTextIntoEditableSurface(element, text) {
  return getEditableSurface(element).insertText(text);
}
