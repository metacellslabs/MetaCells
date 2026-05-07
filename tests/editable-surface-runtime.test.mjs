import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createEditableSurface,
  getEditableSurface,
  getEditableSurfaceSelection,
  getEditableSurfaceText,
  insertTextIntoEditableSurface,
  setEditableSurfaceSelection,
  setEditableSurfaceText,
} from '../imports/ui/metacell/runtime/editable-surface-runtime.js';

function createMockTextControl(value) {
  const listeners = new Map();
  return {
    nodeName: 'TEXTAREA',
    value: String(value || ''),
    selectionStart: String(value || '').length,
    selectionEnd: String(value || '').length,
    addEventListener(type, listener) {
      const bucket = listeners.get(type) || [];
      bucket.push(listener);
      listeners.set(type, bucket);
    },
    dispatchEvent(event) {
      const bucket = listeners.get(event.type) || [];
      for (const listener of bucket) {
        listener.call(this, event);
      }
      return !event.defaultPrevented;
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
  };
}

function createMockContentEditable(text) {
  const listeners = new Map();
  return {
    nodeName: 'DIV',
    textContent: String(text || ''),
    childNodes: [],
    firstChild: null,
    addEventListener(type, listener) {
      const bucket = listeners.get(type) || [];
      bucket.push(listener);
      listeners.set(type, bucket);
    },
    dispatchEvent(event) {
      const bucket = listeners.get(event.type) || [];
      for (const listener of bucket) {
        listener.call(this, event);
      }
      return !event.defaultPrevented;
    },
  };
}

test('editable surface wraps text controls with stable text and selection APIs', () => {
  const input = createMockTextControl('alpha');
  const surface = createEditableSurface(input);

  assert.equal(surface.kind, 'text-control');
  assert.equal(surface.getText(), 'alpha');

  surface.setSelectionOffsets(1, 4);
  assert.deepEqual(surface.getSelectionOffsets(), { start: 1, end: 4 });

  surface.replaceRange(1, 4, 'OMEGA');
  assert.equal(surface.getText(), 'aOMEGAa');
  assert.deepEqual(surface.getSelectionOffsets(), { start: 6, end: 6 });
});

test('editable surface insertText dispatches a compatible input event', () => {
  const input = createMockTextControl('ab');
  const events = [];
  input.addEventListener('input', (event) => {
    events.push(event.type);
  });
  input.setSelectionRange(1, 1);

  const inserted = insertTextIntoEditableSurface(input, 'X');

  assert.equal(inserted, true);
  assert.equal(input.value, 'aXb');
  assert.deepEqual(events, ['input']);
});

test('editable surface helper functions reuse the cached surface wrapper', () => {
  const input = createMockTextControl('first');
  const firstSurface = getEditableSurface(input);
  const secondSurface = getEditableSurface(input);

  assert.equal(firstSurface, secondSurface);
  setEditableSurfaceText(input, 'second');
  setEditableSurfaceSelection(input, 2, 4);

  assert.equal(getEditableSurfaceText(input), 'second');
  assert.deepEqual(getEditableSurfaceSelection(input), { start: 2, end: 4 });
});

test('contenteditable surface can perform explicit plain-text range replacement without DOM selection', () => {
  const editor = createMockContentEditable('hello world');
  const surface = createEditableSurface(editor, { kind: 'contenteditable' });
  const events = [];
  editor.addEventListener('input', (event) => {
    events.push(event.type);
  });

  assert.equal(surface.kind, 'contenteditable');
  assert.equal(surface.getText(), 'hello world');

  surface.replaceRange(6, 11, 'MetaCells');

  assert.equal(surface.getText(), 'hello MetaCells');
  assert.deepEqual(events, ['input']);
});
