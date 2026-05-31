import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bindCellInputEditingEvents,
  bindOverlayEditingInputEvents,
} from '../imports/ui/metacell/runtime/editing-input-runtime.js';
import { bindFormulaBarEvents } from '../imports/ui/metacell/runtime/formula-bar-runtime.js';

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;

function restoreWindow() {
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  }
}

function createMockInput(id, value) {
  const listeners = new Map();
  return {
    id,
    value: String(value || ''),
    selectionStart: String(value || '').length,
    selectionEnd: String(value || '').length,
    dataset: {},
    parentElement: {
      classList: {
        remove() {},
      },
    },
    addEventListener(type, listener) {
      const bucket = listeners.get(type) || [];
      bucket.push(listener);
      listeners.set(type, bucket);
    },
    dispatchEvent(event) {
      const bucket = listeners.get(event.type) || [];
      for (const listener of bucket) {
        const adaptedEvent =
          event && (event.target == null || event.currentTarget == null)
            ? {
                type: event.type,
                key: event.key,
                data: event.data,
                inputType: event.inputType,
                isComposing: !!event.isComposing,
                metaKey: event.metaKey,
                ctrlKey: event.ctrlKey,
                altKey: event.altKey,
                shiftKey: event.shiftKey,
                bubbles: event.bubbles,
                cancelable: event.cancelable,
                defaultPrevented: !!event.defaultPrevented,
                target: this,
                currentTarget: this,
                preventDefault() {
                  this.defaultPrevented = true;
                  if (typeof event.preventDefault === 'function') {
                    event.preventDefault();
                  }
                },
                stopPropagation() {
                  if (typeof event.stopPropagation === 'function') {
                    event.stopPropagation();
                  }
                },
                stopImmediatePropagation() {
                  if (typeof event.stopImmediatePropagation === 'function') {
                    event.stopImmediatePropagation();
                  }
                },
              }
            : event;
        listener.call(this, adaptedEvent);
      }
      return !event.defaultPrevented;
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
  };
}

function createKeyEvent(key) {
  return {
    type: 'keydown',
    key,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
}

test.afterEach(() => {
  restoreWindow();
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

test('cell blur does not commit while focus moves to the formula bar', () => {
  const input = createMockInput('A1', 'draft');
  const formulaInput = createMockInput('formula', 'draft');
  const blurCalls = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      activeElement: formulaInput,
    },
  });
  const app = {
    formulaInput,
    isEditingCell(target) {
      return target === input;
    },
    setActiveInput() {},
    syncAIDraftLock() {},
    handleCellEditingBlur(target, options) {
      blurCalls.push({ id: target.id, options });
    },
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    handleCellEditingEnter() {},
    handleCellEditingEscape() {},
    handleCellInputDraft() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    updateFormulaAutocomplete() {},
  };

  bindCellInputEditingEvents(app, input);
  input.dispatchEvent({
    type: 'blur',
    relatedTarget: formulaInput,
    defaultPrevented: false,
  });

  assert.deepEqual(blurCalls, []);
});

test('formula bar blur commits the current draft instead of cancelling it', () => {
  const formulaInput = createMockInput('formula-input', '=SUM(A1:A2)');
  const activeInput = createMockInput('C3', '');
  const commits = [];
  const cancels = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      activeElement: null,
    },
  });
  const app = {
    formulaBar: null,
    formulaInput,
    editorOverlayInput: null,
    editorOverlay: null,
    mentionAutocomplete: null,
    getActiveCellInput() {
      return activeInput;
    },
    getCrossSheetPickContext() {
      return null;
    },
    isEditingCell(target) {
      return target === activeInput;
    },
    syncAIDraftLock() {},
    syncAIModeUI() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    commitFormulaBarValue(options) {
      commits.push({
        value: formulaInput.value,
        restoreFocus: !!(options && options.restoreFocus),
      });
    },
    cancelCellEditing(input) {
      cancels.push(input && input.id);
    },
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
  };

  bindFormulaBarEvents(app);
  formulaInput.dispatchEvent({
    type: 'blur',
    relatedTarget: null,
    defaultPrevented: false,
  });

  assert.deepEqual(commits, [{ value: '=SUM(A1:A2)', restoreFocus: false }]);
  assert.deepEqual(cancels, []);
});

test('desktop paste shortcut inserts plain text into an editing cell', async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke(command) {
          assert.equal(command, 'clipboard_read_text');
          return Promise.resolve('hello');
        },
      },
    },
  });

  const input = createMockInput('A1', 'ab');
  input.setSelectionRange(1, 1);
  const drafts = [];
  const app = {
    isEditingCell(target) {
      return target === input;
    },
    setActiveInput() {},
    syncAIDraftLock() {},
    handleCellEditingBlur() {},
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    handleCellEditingEnter() {},
    handleCellEditingEscape() {},
    handleCellInputDraft(target) {
      drafts.push(target.value);
    },
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    updateFormulaAutocomplete() {},
  };

  bindCellInputEditingEvents(app, input);

  const event = createKeyEvent('v');
  input.dispatchEvent(event);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(event.defaultPrevented, false);
  assert.equal(input.value, 'ahellob');
  assert.deepEqual(drafts, ['ahellob']);
});

test('desktop paste shortcut routes structured text through grid paste for editing cells', async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke() {
          return Promise.resolve('A\tB\nC\tD');
        },
      },
    },
  });

  const input = createMockInput('A1', 'old');
  const pasted = [];
  const gridEditingCalls = [];
  const app = {
    editStartRawByCell: { A1: 'old' },
    formulaMentionPreview: { inputId: 'A1' },
    formulaRefCursorId: 'A1',
    grid: {
      setEditing(target, editing) {
        gridEditingCalls.push({ id: target.id, editing: !!editing });
      },
    },
    isEditingCell(target) {
      return target === input;
    },
    setActiveInput() {},
    syncAIDraftLock() {},
    handleCellEditingBlur() {},
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    handleCellEditingEnter() {},
    handleCellEditingEscape() {},
    handleCellInputDraft() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    publishUiState() {},
    clearEditingSession() {},
    applyPastedText(text) {
      pasted.push(text);
    },
  };

  bindCellInputEditingEvents(app, input);

  const event = createKeyEvent('v');
  input.dispatchEvent(event);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(pasted, ['A\tB\nC\tD']);
  assert.deepEqual(gridEditingCalls, [{ id: 'A1', editing: false }]);
});

test('desktop paste shortcut inserts text into the overlay editor', async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke() {
          return Promise.resolve(' overlay ');
        },
      },
    },
  });

  const sourceInput = createMockInput('B2', 'seed');
  const overlayInput = createMockInput('editor-overlay-input-B2', 'base');
  overlayInput.setSelectionRange(2, 2);
  const drafts = [];
  const app = {
    activeInput: sourceInput,
    editorOverlayInput: overlayInput,
    editorOverlay: { contains() { return false; } },
    editorOverlayInputBound: false,
    editorOverlayClosing: false,
    editorOverlayPendingFocus: false,
    mentionAutocomplete: null,
    formulaInput: null,
    isEditingCell(target) {
      return target === sourceInput;
    },
    getEditingSessionDraft() {
      return '=seed';
    },
    getRawCellValue() {
      return '=seed';
    },
    syncActiveEditorValue() {},
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation() {},
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    syncAIDraftLock() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    handleCellInputDraft(_target, options) {
      drafts.push(options.rawValue);
    },
    updateFormulaAutocomplete() {},
  };

  bindOverlayEditingInputEvents(app);

  const event = createKeyEvent('v');
  overlayInput.dispatchEvent(event);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(event.defaultPrevented, false);
  assert.equal(overlayInput.value, 'ba overlay se');
  assert.equal(drafts.length, 1);
});

test('desktop paste shortcut inserts text into the formula bar', async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke() {
          return Promise.resolve('x');
        },
      },
    },
  });

  const formulaInput = createMockInput('formula-input', '=A1');
  formulaInput.setSelectionRange(1, 1);
  const activeInput = createMockInput('C3', '=A1');
  const drafts = [];
  const app = {
    formulaBar: null,
    formulaInput,
    editorOverlayInput: null,
    editorOverlay: null,
    mentionAutocomplete: null,
    getActiveCellInput() {
      return activeInput;
    },
    getCrossSheetPickContext() {
      return null;
    },
    isCellLocked() {
      return false;
    },
    getRawCellValue() {
      return '=A1';
    },
    syncFormulaBarDraft(_input, raw) {
      drafts.push(raw);
    },
    updateEditingSessionDraft() {},
    syncCrossTabMentionSourceValue() {},
    syncAIDraftLock() {},
    syncAIModeUI() {},
    updateMentionAutocomplete() {},
    updateFormulaAutocomplete() {},
    syncEditorOverlay() {},
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation() {},
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    commitFormulaBarValue() {},
    cancelCellEditing() {},
    restoreFocusAfterEditingExit() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
  };

  bindFormulaBarEvents(app);

  const event = createKeyEvent('v');
  formulaInput.dispatchEvent(event);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(event.defaultPrevented, false);
  assert.equal(formulaInput.value, '=xA1');
  assert.equal(drafts.length, 1);
});

test('deferred text insertion fallback applies dictation-style text in the formula bar', async () => {
  const formulaInput = createMockInput('formula-input', '');
  const activeInput = createMockInput('D4', '');
  const drafts = [];
  const app = {
    formulaBar: null,
    formulaInput,
    editorOverlayInput: null,
    editorOverlay: null,
    mentionAutocomplete: null,
    getActiveCellInput() {
      return activeInput;
    },
    getCrossSheetPickContext() {
      return null;
    },
    isCellLocked() {
      return false;
    },
    getRawCellValue() {
      return '';
    },
    syncFormulaBarDraft(_input, raw) {
      drafts.push(raw);
    },
    updateEditingSessionDraft() {},
    syncCrossTabMentionSourceValue() {},
    syncAIDraftLock() {},
    syncAIModeUI() {},
    updateMentionAutocomplete() {},
    updateFormulaAutocomplete() {},
    syncEditorOverlay() {},
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation() {},
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    commitFormulaBarValue() {},
    cancelCellEditing() {},
    restoreFocusAfterEditingExit() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
  };

  bindFormulaBarEvents(app);
  formulaInput.dispatchEvent({
    type: 'beforeinput',
    inputType: 'insertText',
    data: 'hello from dictation',
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(formulaInput.value, 'hello from dictation');
  assert.deepEqual(drafts, ['hello from dictation']);
});

test('deferred text insertion fallback does not duplicate normal native insertion', async () => {
  const input = createMockInput('A1', '');
  const drafts = [];
  const app = {
    isEditingCell(target) {
      return target === input;
    },
    setActiveInput() {},
    syncAIDraftLock() {},
    handleCellEditingBlur() {},
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    handleCellEditingEnter() {},
    handleCellEditingEscape() {},
    handleCellInputDraft(target) {
      drafts.push(target.value);
    },
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    updateFormulaAutocomplete() {},
  };

  bindCellInputEditingEvents(app, input);
  input.dispatchEvent({
    type: 'beforeinput',
    inputType: 'insertText',
    data: 'native',
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  });
  input.value = 'native';
  input.dispatchEvent({ type: 'input', defaultPrevented: false });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(input.value, 'native');
  assert.deepEqual(drafts, ['native']);
});
