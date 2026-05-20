import test from 'node:test';
import assert from 'node:assert/strict';

import { bindFormulaBarEvents } from '../imports/ui/metacell/runtime/formula-bar-runtime.js';
import {
  bindCellInputEditingEvents,
  bindOverlayEditingInputEvents,
} from '../imports/ui/metacell/runtime/editing-input-runtime.js';
import { applyFormulaMentionPreview } from '../imports/ui/metacell/runtime/formula-mention-runtime.js';
import {
  applyFormulaAutocompleteSelection,
  getFormulaAutocompleteContext,
  getFormulaAutocompleteItems,
  handleFormulaAutocompleteKeydown,
} from '../imports/ui/metacell/runtime/formula-autocomplete-runtime.js';
import { getRegisteredFormulas } from '../imports/engine/formulas/index.js';
import { syncFormulaBarDraft } from '../imports/ui/metacell/runtime/editor-controller-runtime.js';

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
      try {
        event.target = this;
      } catch (_error) {
        Object.defineProperty(event, 'target', {
          value: this,
          configurable: true,
        });
      }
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
    focus() {},
  };
}

function createKeyEvent(key, options = {}) {
  return {
    type: 'keydown',
    key,
    bubbles: true,
    cancelable: true,
    altKey: !!options.altKey,
    ctrlKey: !!options.ctrlKey,
    metaKey: !!options.metaKey,
    shiftKey: !!options.shiftKey,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
}

function createMockClassList() {
  const values = new Set();
  return {
    add(name) {
      values.add(name);
    },
    remove(name) {
      values.delete(name);
    },
    contains(name) {
      return values.has(name);
    },
    toggle(name, force) {
      if (force === false) {
        values.delete(name);
        return false;
      }
      if (force === true || !values.has(name)) {
        values.add(name);
        return true;
      }
      values.delete(name);
      return false;
    },
  };
}

function wait(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withNavigatorClipboard(text, fn) {
  const hadNavigator = Object.prototype.hasOwnProperty.call(globalThis, 'navigator');
  const original = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      clipboard: {
        readText: async () => text,
      },
    },
    configurable: true,
  });
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (hadNavigator) {
        Object.defineProperty(globalThis, 'navigator', {
          value: original,
          configurable: true,
        });
      } else {
        delete globalThis.navigator;
      }
    });
}

function createFormulaBarApp(formulaInput, activeInput) {
  return {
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
    handleCellMentionNavigation() {},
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
    syncFormulaBarDraft(_input, raw) {
      activeInput.value = raw;
    },
    syncCrossTabMentionSourceValue() {},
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

test('formula autocomplete includes APPEND command', () => {
  const items = getFormulaAutocompleteItems({}, 'app');
  const append = items.find((item) => item.name === 'APPEND');

  assert.ok(append);
  assert.equal(append.signature, 'APPEND(cellRef, text)');
  assert.match(append.summary, /Appends text/);
  assert.equal(
    getRegisteredFormulas().some((formula) => formula.name === 'APPEND'),
    false,
  );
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

test('formula bar paste fallback does not duplicate native paste', async () => {
  const formulaInput = createMockInput('formula-input', '');
  const activeInput = createMockInput('B2', '');
  const app = createFormulaBarApp(formulaInput, activeInput);

  await withNavigatorClipboard('=call("+358406214516","hello")', async () => {
    bindFormulaBarEvents(app);

    const event = createKeyEvent('v', { metaKey: true });
    formulaInput.dispatchEvent(event);
    formulaInput.value = '=call("+358406214516","hello")';
    formulaInput.setSelectionRange(formulaInput.value.length, formulaInput.value.length);
    formulaInput.dispatchEvent({ type: 'input' });

    await wait(5);

    assert.equal(formulaInput.value, '=call("+358406214516","hello")');
  });
});

test('formula bar paste fallback inserts when native paste does not change input', async () => {
  const formulaInput = createMockInput('formula-input', '');
  const activeInput = createMockInput('B2', '');
  const app = createFormulaBarApp(formulaInput, activeInput);

  await withNavigatorClipboard('=call("+358406214516","hello")', async () => {
    bindFormulaBarEvents(app);

    const event = createKeyEvent('v', { metaKey: true });
    formulaInput.dispatchEvent(event);

    await wait(5);

    assert.equal(formulaInput.value, '=call("+358406214516","hello")');
  });
});

test('formula autocomplete selection from formula bar keeps active cell editing', () => {
  const formulaInput = createMockInput('formula-input', '=SU');
  formulaInput.setSelectionRange(3, 3);
  const activeInput = createMockInput('B2', '');
  activeInput.parentElement = {
    children: [],
    classList: createMockClassList(),
    style: {
      removeProperty() {},
    },
  };

  const editingCalls = [];
  const app = {
    activeSheetId: 'sheet-1',
    formulaInput,
    activeInput,
    editStartRawByCell: {},
    editingSession: {
      sheetId: '',
      cellId: '',
      draftRaw: '',
      origin: '',
      startedAt: 0,
    },
    formulaAutocompleteState: {
      input: formulaInput,
      inputId: 'formula-input',
      start: 1,
      end: 3,
      query: 'SU',
      items: [
        {
          name: 'SUM',
          signature: 'SUM(value)',
          signatureSuffix: '(value)',
          summary: '',
          aliases: [],
        },
      ],
      activeIndex: 0,
    },
    formulaAutocompleteUiState: { visible: true },
    grid: {
      setEditing(input, editing) {
        editingCalls.push({ id: input.id, editing });
      },
    },
    getActiveCellInput() {
      return activeInput;
    },
    getCrossSheetPickContext() {
      return null;
    },
    getVisibleSheetId() {
      return this.activeSheetId;
    },
    getEditingOwnerSheetId() {
      return this.activeSheetId;
    },
    getRawCellValue() {
      return '';
    },
    getEditingSessionDraft() {
      return null;
    },
    isEditingCell(input) {
      return (
        this.editingSession.sheetId === this.activeSheetId &&
        this.editingSession.cellId === String(input.id || '').toUpperCase()
      );
    },
    parseAttachmentSource() {
      return null;
    },
    syncFormulaBarDraft(input, raw, options) {
      return syncFormulaBarDraft(this, input, raw, options);
    },
    syncCrossTabMentionSourceValue() {},
    syncAIDraftLock() {},
    syncAIModeUI() {},
    syncEditorOverlay() {},
    publishUiState() {},
    setEditorSelectionRange(start, end, target) {
      target.setSelectionRange(start, end);
    },
  };

  applyFormulaAutocompleteSelection(app, 0);

  assert.equal(formulaInput.value, '=SUM()');
  assert.equal(activeInput.value, '=SUM()');
  assert.deepEqual(editingCalls, [{ id: 'B2', editing: true }]);
  assert.equal(app.editingSession.cellId, 'B2');
  assert.equal(app.editingSession.draftRaw, '=SUM()');
  assert.equal(activeInput.parentElement.classList.contains('formula-bar-editing'), true);
});

test('formula autocomplete selection from cell editor stays in draft editing', () => {
  const input = createMockInput('C3', '=SU');
  input.setSelectionRange(3, 3);

  const draftCalls = [];
  const rawWrites = [];
  const app = {
    activeSheetId: 'sheet-1',
    formulaInput: null,
    editorOverlayInput: null,
    activeInput: input,
    formulaAutocompleteState: {
      input,
      inputId: 'C3',
      start: 1,
      end: 3,
      query: 'SU',
      items: [
        {
          name: 'SUM',
          signature: 'SUM(value)',
          signatureSuffix: '(value)',
          summary: '',
          aliases: [],
        },
      ],
      activeIndex: 0,
    },
    formulaAutocompleteUiState: { visible: true },
    handleCellInputDraft(target, options) {
      draftCalls.push({
        id: target.id,
        origin: options.origin,
        rawValue: options.rawValue,
      });
      target.value = options.rawValue;
      return { status: 'synced', raw: options.rawValue };
    },
    setRawCellValue(cellId, rawValue) {
      rawWrites.push({ cellId, rawValue });
    },
    setEditorSelectionRange(start, end, target) {
      target.setSelectionRange(start, end);
    },
    publishUiState() {},
  };

  applyFormulaAutocompleteSelection(app, 0);

  assert.equal(input.value, '=SUM()');
  assert.equal(input.selectionStart, 5);
  assert.equal(input.selectionEnd, 5);
  assert.deepEqual(draftCalls, [
    { id: 'C3', origin: 'cell', rawValue: '=SUM()' },
  ]);
  assert.deepEqual(rawWrites, []);
  assert.equal(app.formulaAutocompleteState, null);
});

test('formula autocomplete enter applies selection to current editor when state input is stale', () => {
  const staleOverlayInput = createMockInput('editor-overlay-input-C3', '=SU');
  staleOverlayInput.setSelectionRange(3, 3);
  const overlayInput = createMockInput('editor-overlay-input-C3', '=SU');
  overlayInput.setSelectionRange(3, 3);
  const sourceInput = createMockInput('C3', '=SU');

  const draftCalls = [];
  const app = {
    activeInput: sourceInput,
    formulaInput: null,
    editorOverlayInput: overlayInput,
    formulaAutocompleteState: {
      input: staleOverlayInput,
      inputId: 'editor-overlay-input-C3',
      start: 1,
      end: 3,
      query: 'SU',
      items: [
        {
          name: 'SUM',
          signature: 'SUM(value)',
          signatureSuffix: '(value)',
          summary: '',
          aliases: [],
        },
      ],
      activeIndex: 0,
    },
    formulaAutocompleteUiState: { visible: true },
    syncActiveEditorValue(value) {
      sourceInput.value = value;
    },
    updateEditingSessionDraft(raw, options) {
      draftCalls.push({ raw, options });
    },
    handleCellInputDraft(target, options) {
      draftCalls.push({
        id: target.id,
        origin: options.origin,
        rawValue: options.rawValue,
        mentionInputId: options.mentionInput && options.mentionInput.id,
      });
      target.value = options.rawValue;
      return { status: 'synced', raw: options.rawValue };
    },
    setEditorSelectionRange(start, end, target) {
      target.setSelectionRange(start, end);
    },
    publishUiState() {},
  };

  const event = createKeyEvent('Enter');
  const handled = handleFormulaAutocompleteKeydown(app, event, overlayInput);

  assert.equal(handled, true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(staleOverlayInput.value, '=SU');
  assert.equal(overlayInput.value, '=SUM()');
  assert.equal(sourceInput.value, '=SUM()');
  assert.equal(overlayInput.selectionStart, 5);
  assert.equal(overlayInput.selectionEnd, 5);
  assert.deepEqual(draftCalls, [
    { raw: '=SUM()', options: { origin: 'cell' } },
    {
      id: 'C3',
      origin: 'cell',
      rawValue: '=SUM()',
      mentionInputId: 'editor-overlay-input-C3',
    },
  ]);
  assert.equal(app.formulaAutocompleteState, null);
});

test('formula autocomplete enter applies selection to overlay when state belongs to source cell', () => {
  const sourceInput = createMockInput('C3', '=SU');
  const overlayInput = createMockInput('editor-overlay-input-C3', '=SU');
  overlayInput.setSelectionRange(3, 3);

  const draftCalls = [];
  const app = {
    activeInput: sourceInput,
    formulaInput: null,
    editorOverlayInput: overlayInput,
    fullscreenEditor: null,
    formulaAutocompleteState: {
      input: sourceInput,
      inputId: 'C3',
      start: 1,
      end: 3,
      query: 'SU',
      items: [
        {
          name: 'SUM',
          signature: 'SUM(value)',
          signatureSuffix: '(value)',
          summary: '',
          aliases: [],
        },
      ],
      activeIndex: 0,
    },
    formulaAutocompleteUiState: { visible: true },
    getActiveEditorInput() {
      return overlayInput;
    },
    syncActiveEditorValue(value) {
      sourceInput.value = value;
    },
    updateEditingSessionDraft(raw, options) {
      draftCalls.push({ raw, options });
    },
    handleCellInputDraft(target, options) {
      draftCalls.push({
        id: target.id,
        origin: options.origin,
        rawValue: options.rawValue,
        mentionInputId: options.mentionInput && options.mentionInput.id,
      });
      target.value = options.rawValue;
      return { status: 'synced', raw: options.rawValue };
    },
    setEditorSelectionRange(start, end, target) {
      target.setSelectionRange(start, end);
    },
    publishUiState() {},
  };

  const event = createKeyEvent('Enter');
  const handled = handleFormulaAutocompleteKeydown(app, event, overlayInput);

  assert.equal(handled, true);
  assert.equal(event.defaultPrevented, true);
  assert.equal(overlayInput.value, '=SUM()');
  assert.equal(sourceInput.value, '=SUM()');
  assert.equal(overlayInput.selectionStart, 5);
  assert.equal(overlayInput.selectionEnd, 5);
  assert.deepEqual(draftCalls, [
    { raw: '=SUM()', options: { origin: 'cell' } },
    {
      id: 'C3',
      origin: 'cell',
      rawValue: '=SUM()',
      mentionInputId: 'editor-overlay-input-C3',
    },
  ]);
  assert.equal(app.formulaAutocompleteState, null);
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

test('formula mention preview uses editable surface fallback without app selection helpers', () => {
  const input = createMockInput('C3', '=SUM(');
  input.setSelectionRange(5, 5);

  const app = {
    formulaMentionPreview: null,
    updateEditingSessionDraft(raw, options) {
      this.lastDraft = { raw, options };
    },
  };

  applyFormulaMentionPreview(app, input, '@B3');

  assert.equal(input.value, '=SUM(@B3');
  assert.equal(input.selectionStart, 8);
  assert.equal(input.selectionEnd, 8);
  assert.deepEqual(app.lastDraft, {
    raw: '=SUM(@B3',
    options: { origin: 'cell' },
  });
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
