import test from 'node:test';
import assert from 'node:assert/strict';

import { handleWorkbookGlobalKeydown } from '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js';

const originalDocument = globalThis.document;

test.afterEach(() => {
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

test('Escape closes the attachment content overlay before other workbook shortcuts run', () => {
  let closed = 0;
  let mentionCalls = 0;
  const app = {
    attachmentContentUiState: {
      open: true,
    },
    hideAttachmentContentOverlay() {
      closed += 1;
    },
    mentionAutocompleteState: {
      open: true,
    },
    handleMentionAutocompleteKeydown() {
      mentionCalls += 1;
      return true;
    },
  };

  const event = {
    key: 'Escape',
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };

  const handled = handleWorkbookGlobalKeydown(app, event);

  assert.equal(handled, true);
  assert.equal(event.preventDefaultCalled, true);
  assert.equal(closed, 1);
  assert.equal(mentionCalls, 0);
});

test('Escape clears copied range highlight when no higher-priority overlay handles it', () => {
  let clearCalls = 0;
  const app = {
    clearCopiedRangeHighlight() {
      clearCalls += 1;
      return true;
    },
  };

  const event = {
    key: 'Escape',
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      activeElement: null,
    },
  });

  const handled = handleWorkbookGlobalKeydown(app, event);

  assert.equal(handled, true);
  assert.equal(event.preventDefaultCalled, true);
  assert.equal(clearCalls, 1);
});

test('global Shift+Space selects active row and keeps the active cell', () => {
  const calls = [];
  const originalInput = { id: 'B2' };
  const app = {
    activeInput: originalInput,
    isReportActive() {
      return false;
    },
    parseCellId(cellId) {
      assert.equal(cellId, 'B2');
      return { col: 2, row: 2 };
    },
    selectEntireRow(rowStart, rowEnd) {
      calls.push(['row', rowStart, rowEnd]);
      this.activeInput = { id: 'A2' };
    },
    setSelectionAnchor(cellId) {
      calls.push(['anchor', cellId]);
    },
    setActiveInput(input) {
      calls.push(['active', input.id, this.extendSelectionNav === true]);
      this.activeInput = input;
    },
    focusCellProxy(input) {
      calls.push(['focus', input.id]);
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: { activeElement: null },
  });
  const event = {
    key: ' ',
    code: 'Space',
    shiftKey: true,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };

  const handled = handleWorkbookGlobalKeydown(app, event);

  assert.equal(handled, true);
  assert.equal(event.preventDefaultCalled, true);
  assert.equal(app.activeInput, originalInput);
  assert.deepEqual(calls, [
    ['row', 2, 2],
    ['anchor', 'B2'],
    ['active', 'B2', true],
    ['focus', 'B2'],
  ]);
});

test('global Cmd+Space selects active column and keeps the active cell', () => {
  const calls = [];
  const originalInput = { id: 'B2' };
  const app = {
    activeInput: originalInput,
    isReportActive() {
      return false;
    },
    parseCellId(cellId) {
      assert.equal(cellId, 'B2');
      return { col: 2, row: 2 };
    },
    selectEntireColumn(colStart, colEnd) {
      calls.push(['col', colStart, colEnd]);
      this.activeInput = { id: 'B1' };
    },
    setSelectionAnchor(cellId) {
      calls.push(['anchor', cellId]);
    },
    setActiveInput(input) {
      calls.push(['active', input.id, this.extendSelectionNav === true]);
      this.activeInput = input;
    },
    focusCellProxy(input) {
      calls.push(['focus', input.id]);
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: { activeElement: null },
  });
  const event = {
    key: 'Spacebar',
    code: 'Space',
    shiftKey: false,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };

  const handled = handleWorkbookGlobalKeydown(app, event);

  assert.equal(handled, true);
  assert.equal(event.preventDefaultCalled, true);
  assert.equal(app.activeInput, originalInput);
  assert.deepEqual(calls, [
    ['col', 2, 2],
    ['anchor', 'B2'],
    ['active', 'B2', true],
    ['focus', 'B2'],
  ]);
});

test('global Cmd+C copies the selected workbook range', () => {
  const calls = [];
  const app = {
    activeInput: { id: 'B2' },
    isReportActive() {
      return false;
    },
    hasUnsavedFormulaBarEdit() {
      return false;
    },
    copySelectedRangeToClipboard() {
      calls.push('copy');
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: { activeElement: null },
  });
  const event = {
    key: 'c',
    code: 'KeyC',
    shiftKey: false,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };

  const handled = handleWorkbookGlobalKeydown(app, event);

  assert.equal(handled, true);
  assert.equal(event.preventDefaultCalled, true);
  assert.deepEqual(calls, ['copy']);
});

test('global Cmd+V pastes from the workbook clipboard when an active cell exists', () => {
  const calls = [];
  const app = {
    activeInput: { id: 'B2' },
    isReportActive() {
      return false;
    },
    hasUnsavedFormulaBarEdit() {
      return false;
    },
    pasteFromClipboard() {
      calls.push('paste');
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: { activeElement: null },
  });
  const event = {
    key: 'v',
    code: 'KeyV',
    shiftKey: false,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };

  const handled = handleWorkbookGlobalKeydown(app, event);

  assert.equal(handled, true);
  assert.equal(event.preventDefaultCalled, true);
  assert.deepEqual(calls, ['paste']);
});
