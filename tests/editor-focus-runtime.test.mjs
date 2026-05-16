import test from 'node:test';
import assert from 'node:assert/strict';

import {
  enterCellEditing,
  handleCellDirectType,
} from '../imports/ui/metacell/runtime/editor-controller-runtime.js';
import {
  focusEditorOverlayInput,
  syncEditorOverlay,
} from '../imports/ui/metacell/runtime/editor-overlay-runtime.js';
import { focusActiveEditor } from '../imports/ui/metacell/runtime/grid-focus-helpers-runtime.js';

const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalDocument = globalThis.document;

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
  if (originalDocument === undefined) {
    delete globalThis.document;
  } else {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: originalDocument,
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

test('focusEditorOverlayInput prefers the live source caret over a stale overlay snapshot', () => {
  const activeInput = createMockInput('B2', 'what is t');
  activeInput.selectionStart = 9;
  activeInput.selectionEnd = 9;
  const overlayInput = createMockInput('editor-overlay-input-B2', 'what is t');
  overlayInput.setSelectionRange = function (start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  };
  overlayInput.focus = function () {
    globalThis.document.activeElement = this;
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      activeElement: activeInput,
    },
  });
  const app = {
    activeInput,
    editorOverlayInput: overlayInput,
    editorOverlayUiState: {
      visible: true,
      selectionStart: 7,
      selectionEnd: 7,
    },
    isEditingCell(target) {
      return target === activeInput;
    },
    setEditorSelectionRange(start, end, input) {
      input.setSelectionRange(start, end);
    },
  };

  focusEditorOverlayInput(app);

  assert.equal(overlayInput.selectionStart, 9);
  assert.equal(overlayInput.selectionEnd, 9);
});

test('syncEditorOverlay hands off cell typing to the formula bar before the overlay takes focus', () => {
  const activeInput = createMockInput('B2', 'what is ');
  activeInput.selectionStart = 8;
  activeInput.selectionEnd = 8;
  activeInput.classList = {
    toggle() {},
  };
  activeInput.parentElement.getBoundingClientRect = () => ({
    left: 10,
    top: 20,
    width: 120,
    height: 24,
  });
  activeInput.parentElement.classList.add = function () {};
  const formulaInput = createMockInput('formula', 'what is ');
  formulaInput.focus = function () {
    globalThis.document.activeElement = this;
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      activeElement: activeInput,
    },
  });
  const selectionCalls = [];
  const app = {
    activeInput,
    formulaInput,
    editorOverlay: {
      classList: {
        toggle() {},
      },
    },
    editorOverlayUiState: null,
    tableWrap: {
      scrollLeft: 0,
      scrollTop: 0,
      getBoundingClientRect() {
        return {
          left: 0,
          top: 0,
          width: 800,
          height: 600,
        };
      },
    },
    isEditingCell(target) {
      return target === activeInput;
    },
    isReportActive() {
      return false;
    },
    getEditingSessionDraft() {
      return 'what is ';
    },
    getActiveEditorInput() {
      return globalThis.document.activeElement === formulaInput
        ? formulaInput
        : activeInput;
    },
    canInsertFormulaMention() {
      return false;
    },
    setEditorSelectionRange(start, end, input) {
      input.selectionStart = start;
      input.selectionEnd = end;
      selectionCalls.push({ start, end, id: input.id });
    },
    publishUiState() {},
  };

  syncEditorOverlay(app);

  assert.equal(globalThis.document.activeElement, formulaInput);
  assert.equal(app.editorOverlayReturnTarget, 'formula');
  assert.equal(app.editorOverlayPendingFocus, true);
  assert.deepEqual(selectionCalls, [{ start: 8, end: 8, id: 'formula' }]);
});

test('syncEditorOverlay opens for an empty cell when force-opened', () => {
  const activeInput = createMockInput('C3', '');
  activeInput.selectionStart = 0;
  activeInput.selectionEnd = 0;
  activeInput.classList = {
    toggle() {},
  };
  activeInput.parentElement.getBoundingClientRect = () => ({
    left: 10,
    top: 20,
    width: 120,
    height: 24,
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      activeElement: activeInput,
    },
  });
  const app = {
    activeInput,
    formulaInput: createMockInput('formula', ''),
    editorOverlay: {
      classList: {
        toggle() {},
      },
    },
    editorOverlayInput: createMockInput('editor-overlay-input-C3', ''),
    editorOverlayUiState: null,
    editorOverlayForceOpenCellId: 'C3',
    tableWrap: {
      scrollLeft: 0,
      scrollTop: 0,
      getBoundingClientRect() {
        return {
          left: 0,
          top: 0,
          width: 800,
          height: 600,
        };
      },
    },
    isEditingCell(target) {
      return target === activeInput;
    },
    isReportActive() {
      return false;
    },
    getEditingSessionDraft() {
      return '';
    },
    getActiveEditorInput() {
      return activeInput;
    },
    canInsertFormulaMention() {
      return false;
    },
    setEditorSelectionRange(start, end, input) {
      input.selectionStart = start;
      input.selectionEnd = end;
    },
    publishUiState() {},
  };

  syncEditorOverlay(app);

  assert.equal(app.editorOverlayUiState.visible, true);
  assert.equal(app.editorOverlayUiState.cellId, 'C3');
  assert.equal(app.editorOverlayForceOpenCellId, '');
});

test('direct typing into a long active cell replaces with the typed draft before overlay sync', () => {
  const input = createMockInput('D4', 'A long previous value');
  const overlaySyncValues = [];
  const selectionCalls = [];
  let draft = null;
  const app = {
    editStartRawByCell: {},
    formulaRefCursorId: null,
    formulaMentionPreview: null,
    grid: {
      setEditing() {},
    },
    clearSelectionRange() {},
    isEditingCell() {
      return draft != null;
    },
    getRawCellValue() {
      return 'A long previous value';
    },
    parseAttachmentSource() {
      return null;
    },
    beginEditingSession(_target, options) {
      draft = String(options && options.draftRaw != null ? options.draftRaw : '');
    },
    getEditingSessionDraft() {
      return draft;
    },
    updateEditingSessionDraft(value) {
      draft = String(value || '');
    },
    syncActiveEditorValue(value) {
      input.value = String(value || '');
    },
    syncEditorOverlay() {
      overlaySyncValues.push(draft);
    },
    syncAIDraftLock() {},
    publishUiState() {},
    setEditorSelectionRange(start, end, target) {
      selectionCalls.push({ start, end, id: target.id });
    },
  };

  const result = handleCellDirectType(app, input, 'x', { origin: 'cell' });

  assert.equal(result.raw, 'x');
  assert.equal(draft, 'x');
  assert.equal(input.value, 'x');
  assert.deepEqual(overlaySyncValues, ['x']);
  assert.deepEqual(selectionCalls, [
    { start: 1, end: 1, id: 'D4' },
    { start: 1, end: 1, id: 'D4' },
  ]);
});
