import test from 'node:test';
import assert from 'node:assert/strict';

import { bindCellFocusProxyEvents } from '../imports/ui/metacell/runtime/keyboard-focus-proxy-runtime.js';

function createProxy() {
  const listeners = {};
  return {
    dataset: {},
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    get listeners() {
      return listeners;
    },
  };
}

function createFocusableInput(id) {
  return {
    id,
    selectionStart: 0,
    selectionEnd: 0,
    focusCalls: 0,
    focus() {
      this.focusCalls += 1;
    },
  };
}

test('focus proxy binds keyboard handling without per-cell mouse listeners', () => {
  const proxy = createProxy();
  const input = {
    id: 'A1',
    parentElement: {
      querySelector(selector) {
        if (selector === '.cell-focus-proxy') return proxy;
        return null;
      },
    },
  };
  const app = {
    isEditingCell() {
      return false;
    },
    isDirectTypeKey() {
      return false;
    },
    grid: null,
  };

  bindCellFocusProxyEvents(app, input);

  assert.equal(typeof proxy.listeners.keydown, 'function');
  assert.equal(proxy.listeners.click, undefined);
  assert.equal(proxy.listeners.dblclick, undefined);
  assert.equal(proxy.listeners.focus, undefined);
});

test('focus proxy keeps focus on the active editor when the overlay opens mid-typing', () => {
  const proxy = createProxy();
  const input = {
    id: 'A1',
    value: 'capital',
    parentElement: {
      querySelector(selector) {
        if (selector === '.cell-focus-proxy') return proxy;
        return null;
      },
    },
  };
  const formulaInput = createFocusableInput('formula');
  const overlayInput = createFocusableInput('editor-overlay-input-A1');
  const selectionCalls = [];
  let draft = 'capital';
  let activeEditor = input;
  let overlayVisible = false;
  const app = {
    formulaInput,
    editorOverlayInput: overlayInput,
    isEditingCell() {
      return true;
    },
    isDirectTypeKey(event) {
      return event.key.length === 1;
    },
    getDirectTypeValue(event) {
      return event.key;
    },
    getEditingSessionDraft() {
      return draft;
    },
    getActiveEditorInput() {
      return activeEditor;
    },
    syncActiveEditorValue(value) {
      input.value = value;
    },
    syncCellDraft(_target, value) {
      draft = value;
      input.value = value;
      if (value.length > 7) {
        overlayVisible = true;
      }
    },
    focusActiveEditor() {
      activeEditor = overlayVisible ? overlayInput : input;
      if (typeof activeEditor.focus === 'function') {
        activeEditor.focus();
      }
      return true;
    },
    setEditorSelectionRange(start, end, target) {
      target.selectionStart = start;
      target.selectionEnd = end;
      selectionCalls.push({ start, end, target });
    },
    grid: {
      focusCellByArrow() {
        return false;
      },
    },
  };

  bindCellFocusProxyEvents(app, input);

  const event = {
    key: ' ',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };

  proxy.listeners.keydown(event);

  assert.equal(event.preventDefaultCalled, true);
  assert.equal(draft, 'capital ');
  assert.equal(overlayInput.focusCalls, 1);
  assert.equal(formulaInput.focusCalls, 0);
  assert.deepEqual(selectionCalls, [
    {
      start: 8,
      end: 8,
      target: overlayInput,
    },
  ]);
});
