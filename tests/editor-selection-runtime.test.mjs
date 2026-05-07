import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getEditorSelectionRange,
  setEditorSelectionRange,
} from '../imports/ui/metacell/runtime/editor-selection-runtime.js';

function createMockInput(id, value) {
  return {
    id,
    nodeName: 'TEXTAREA',
    value: String(value || ''),
    selectionStart: 0,
    selectionEnd: 0,
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
  };
}

test('editor selection runtime reads selection through the editable surface adapter', () => {
  const input = createMockInput('A1', 'abcdef');
  input.setSelectionRange(2, 5);

  assert.deepEqual(getEditorSelectionRange(null, input), { start: 2, end: 5 });
});

test('editor selection runtime sets target and active input selection through the adapter', () => {
  const activeInput = createMockInput('A1', 'abcdef');
  const overlayInput = createMockInput('overlay', 'abcdef');
  const app = { activeInput };

  setEditorSelectionRange(app, 3, 3, overlayInput);

  assert.deepEqual(getEditorSelectionRange(null, overlayInput), { start: 3, end: 3 });
  assert.deepEqual(getEditorSelectionRange(null, activeInput), { start: 3, end: 3 });
});

test('editor selection runtime clamps mirrored active input selection to its text length', () => {
  const activeInput = createMockInput('A1', 'abc');
  const overlayInput = createMockInput('overlay', 'abcdefghi');
  const app = { activeInput };

  setEditorSelectionRange(app, 7, 7, overlayInput);

  assert.deepEqual(getEditorSelectionRange(null, overlayInput), { start: 7, end: 7 });
  assert.deepEqual(getEditorSelectionRange(null, activeInput), { start: 3, end: 3 });
});
