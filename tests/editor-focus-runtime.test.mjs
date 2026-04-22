import test from 'node:test';
import assert from 'node:assert/strict';

import { enterCellEditing } from '../imports/ui/metacell/runtime/editor-controller-runtime.js';
import { focusActiveEditor } from '../imports/ui/metacell/runtime/grid-focus-helpers-runtime.js';

const originalRequestAnimationFrame = globalThis.requestAnimationFrame;

function createMockInput(id, value) {
  return {
    id,
    value: String(value || ''),
    parentElement: {
      classList: {
        add() {},
        remove() {},
        toggle() {},
      },
      style: {
        removeProperty() {},
      },
    },
    focusCalls: 0,
    focus() {
      this.focusCalls += 1;
    },
  };
}

test('enterCellEditing focuses the active editor when editing starts', () => {
  const input = createMockInput('A1', '');
  const focusCalls = [];
  const selectionCalls = [];
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value(callback) {
      callback();
      return 1;
    },
  });
  const app = {
    editStartRawByCell: {},
    formulaRefCursorId: null,
    formulaMentionPreview: null,
    grid: {
      setEditing() {},
    },
    isEditingCell() {
      return false;
    },
    getRawCellValue() {
      return 'hello';
    },
    parseAttachmentSource() {
      return null;
    },
    beginEditingSession() {},
    syncActiveEditorValue() {},
    syncEditorOverlay() {},
    syncAIDraftLock() {},
    publishUiState() {},
    focusActiveEditor() {
      focusCalls.push('focus');
    },
    setEditorSelectionRange(start, end, target) {
      selectionCalls.push({ start, end, id: target.id });
    },
  };

  const result = enterCellEditing(app, input, { origin: 'cell' });

  assert.equal(result.status, 'started');
  assert.deepEqual(focusCalls, ['focus']);
  assert.deepEqual(selectionCalls, [{ start: 5, end: 5, id: 'A1' }]);
});

test.afterEach(() => {
  if (originalRequestAnimationFrame === undefined) {
    delete globalThis.requestAnimationFrame;
  } else {
    Object.defineProperty(globalThis, 'requestAnimationFrame', {
      configurable: true,
      writable: true,
      value: originalRequestAnimationFrame,
    });
  }
});

test('focusActiveEditor prefers the overlay editor when it is visible', () => {
  const activeInput = createMockInput('B2', 'cell');
  const overlayInput = createMockInput('editor-overlay-input-B2', 'overlay');
  const focusCalls = [];
  const app = {
    activeInput,
    editorOverlayInput: overlayInput,
    editorOverlayUiState: { visible: true },
    editorOverlayPendingFocus: false,
    focusEditorOverlayInput() {
      focusCalls.push('overlay');
    },
    isEditingCell(target) {
      return target === activeInput;
    },
  };

  const focused = focusActiveEditor(app);

  assert.equal(focused, true);
  assert.deepEqual(focusCalls, ['overlay']);
});
