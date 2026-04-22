import test from 'node:test';
import assert from 'node:assert/strict';

import { bindFormulaBarEvents } from '../imports/ui/metacell/runtime/formula-bar-runtime.js';
import {
  bindCellInputEditingEvents,
  bindOverlayEditingInputEvents,
} from '../imports/ui/metacell/runtime/editing-input-runtime.js';
import { applyFormulaMentionPreview } from '../imports/ui/metacell/runtime/formula-mention-runtime.js';
import {
  getFormulaAutocompleteContext,
} from '../imports/ui/metacell/runtime/formula-autocomplete-runtime.js';

function createMockInput(id, value) {
  const listeners = new Map();
  return {
    id,
    value: String(value || ''),
    selectionStart: String(value || '').length,
    selectionEnd: String(value || '').length,
    dataset: {},
    addEventListener(type, listener) {
      const bucket = listeners.get(type) || [];
      bucket.push(listener);
      listeners.set(type, bucket);
    },
    dispatchEvent(event) {
      event.target = this;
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

function createKeyEvent(key) {
  return {
    type: 'keydown',
    key,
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

test('formula autocomplete waits for the first function character', () => {
  const input = createMockInput('formula-input', '=');
  input.setSelectionRange(1, 1);

  assert.equal(getFormulaAutocompleteContext({}, input), null);

  input.value = '=SU';
  input.setSelectionRange(3, 3);

  assert.deepEqual(getFormulaAutocompleteContext({}, input), {
    query: 'SU',
    start: 1,
    end: 3,
  });

  input.value = '=A1+';
  input.setSelectionRange(4, 4);

  assert.equal(getFormulaAutocompleteContext({}, input), null);
});

test('formula bar arrows start formula mention navigation at a formula boundary', () => {
  const formulaInput = createMockInput('formula-input', '=A1+');
  formulaInput.setSelectionRange(4, 4);
  const activeInput = createMockInput('B2', '');

  const navigationCalls = [];
  const app = {
    formulaBar: null,
    formulaInput,
    activeInput,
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
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation(_input, key, options) {
      navigationCalls.push({ key, options });
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    commitFormulaBarValue() {},
    cancelCellEditing() {},
    restoreFocusAfterEditingExit() {},
    syncAIDraftLock() {},
    syncAIModeUI() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    updateMentionAutocomplete() {},
    updateFormulaAutocomplete() {},
    syncEditorOverlay() {},
  };

  bindFormulaBarEvents(app);

  const event = createKeyEvent('ArrowRight');
  formulaInput.dispatchEvent(event);

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(navigationCalls, [
    {
      key: 'ArrowRight',
      options: { jump: false, extendRange: false, origin: 'formula-bar' },
    },
  ]);
});

test('cell editor arrows start formula mention navigation at an operator boundary', () => {
  const input = createMockInput('C3', '=A1+');
  input.setSelectionRange(4, 4);

  const navigationCalls = [];
  const app = {
    isEditingCell(target) {
      return target === input;
    },
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation(target, key, options) {
      navigationCalls.push({ id: target.id, key, options });
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    handleCellEditingEnter() {},
    handleCellEditingEscape() {},
    handleCellInputDraft() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    setActiveInput() {},
    syncAIDraftLock() {},
    handleCellEditingBlur() {},
  };

  bindCellInputEditingEvents(app, input);

  const event = createKeyEvent('ArrowDown');
  input.dispatchEvent(event);

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(navigationCalls, [
    {
      id: 'C3',
      key: 'ArrowDown',
      options: { jump: false, extendRange: false, origin: 'cell' },
    },
  ]);
});

test('formula mention preview after equals does not insert a leading space', () => {
  const input = createMockInput('C3', '=');
  input.setSelectionRange(1, 1);

  const app = {
    formulaMentionPreview: null,
    setEditorSelectionRange(start, end, target) {
      target.setSelectionRange(start, end);
    },
    updateEditingSessionDraft() {},
  };

  applyFormulaMentionPreview(app, input, '@B3');

  assert.equal(input.value, '=@B3');
  assert.deepEqual(app.formulaMentionPreview, {
    inputId: 'C3',
    start: 1,
    end: 4,
  });
  assert.equal(input.selectionStart, 4);
  assert.equal(input.selectionEnd, 4);
});

test('cell editor arrows commit plain text and move active cell', () => {
  const input = createMockInput('C3', 'hello');
  input.setSelectionRange(2, 2);

  const arrowNavigationCalls = [];
  const app = {
    isEditingCell(target) {
      return target === input;
    },
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation() {
      assert.fail('formula mention navigation should not run for plain text');
    },
    handleCellEditingArrowNavigate(target, key, options) {
      arrowNavigationCalls.push({ id: target.id, key, options });
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    handleCellEditingEnter() {},
    handleCellEditingEscape() {},
    handleCellInputDraft() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    setActiveInput() {},
    syncAIDraftLock() {},
    handleCellEditingBlur() {},
  };

  bindCellInputEditingEvents(app, input);

  const event = createKeyEvent('ArrowRight');
  input.dispatchEvent(event);

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(arrowNavigationCalls, [
    {
      id: 'C3',
      key: 'ArrowRight',
      options: { origin: 'cell' },
    },
  ]);
});

test('overlay editor arrows start formula mention navigation at an operator boundary', () => {
  const sourceInput = createMockInput('D4', '');
  const overlayInput = createMockInput('editor-overlay-input-D4', '=A1+');
  overlayInput.setSelectionRange(4, 4);

  const navigationCalls = [];
  const app = {
    activeInput: sourceInput,
    editorOverlayInput: overlayInput,
    editorOverlay: { contains() { return false; } },
    editorOverlayInputBound: false,
    editorOverlayClosing: false,
    editorOverlayPendingFocus: false,
    isEditingCell(target) {
      return target === sourceInput;
    },
    getEditingSessionDraft() {
      return '=A1+';
    },
    getRawCellValue() {
      return '=A1+';
    },
    syncActiveEditorValue() {},
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation(target, key, options) {
      navigationCalls.push({ id: target.id, key, options });
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    syncAIDraftLock() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    handleAttachmentPaste() {
      return false;
    },
    handleCellInputDraft() {},
    updateFormulaAutocomplete() {},
    clearSelectedCells() {},
    getSelectedRangeText() {
      return '';
    },
  };

  bindCellInputEditingEvents(app, sourceInput);
  bindOverlayEditingInputEvents(app);

  const event = createKeyEvent('ArrowLeft');
  overlayInput.dispatchEvent(event);

  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(navigationCalls, [
    {
      id: 'D4',
      key: 'ArrowLeft',
      options: { jump: false, extendRange: false, origin: 'cell' },
    },
  ]);
});

test('overlay editor arrows commit plain text and move active cell', () => {
  const sourceInput = createMockInput('D4', '');
  const overlayInput = createMockInput('editor-overlay-input-D4', 'hello');
  overlayInput.setSelectionRange(2, 2);

  const arrowNavigationCalls = [];
  let overlayHidden = false;
  const app = {
    activeInput: sourceInput,
    editorOverlayInput: overlayInput,
    editorOverlay: { contains() { return false; } },
    editorOverlayInputBound: false,
    editorOverlayClosing: false,
    editorOverlayPendingFocus: false,
    isEditingCell(target) {
      return target === sourceInput;
    },
    getEditingSessionDraft() {
      return 'hello';
    },
    getRawCellValue() {
      return 'hello';
    },
    syncActiveEditorValue(value) {
      sourceInput.value = value;
    },
    handleMentionAutocompleteKeydown() {
      return false;
    },
    handleFormulaAutocompleteKeydown() {
      return false;
    },
    handleCellMentionNavigation() {
      assert.fail('formula mention navigation should not run for plain text');
    },
    handleCellEditingArrowNavigate(target, key, options) {
      arrowNavigationCalls.push({ id: target.id, key, options });
    },
    hideEditorOverlay() {
      overlayHidden = true;
    },
    finishCrossTabMentionAndReturnToSource() {
      return false;
    },
    syncAIDraftLock() {},
    hideMentionAutocompleteSoon() {},
    hideFormulaAutocompleteSoon() {},
    handleAttachmentPaste() {
      return false;
    },
    handleCellInputDraft() {},
    updateFormulaAutocomplete() {},
    clearSelectedCells() {},
    getSelectedRangeText() {
      return '';
    },
  };

  bindCellInputEditingEvents(app, sourceInput);
  bindOverlayEditingInputEvents(app);

  const event = createKeyEvent('ArrowLeft');
  overlayInput.dispatchEvent(event);

  assert.equal(event.defaultPrevented, true);
  assert.equal(sourceInput.value, 'hello');
  assert.equal(overlayHidden, true);
  assert.deepEqual(arrowNavigationCalls, [
    {
      id: 'D4',
      key: 'ArrowLeft',
      options: { origin: 'cell' },
    },
  ]);
});
