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

test('focus proxy supports spreadsheet navigation and selection shortcuts', () => {
  const proxy = createProxy();
  const input = {
    id: 'B2',
    parentElement: {
      parentElement: { rowIndex: 2 },
      cellIndex: 2,
      querySelector(selector) {
        if (selector === '.cell-focus-proxy') return proxy;
        return null;
      },
    },
  };
  const focused = [];
  const cells = {
    '1:1': {
      id: 'A1',
      parentElement: {},
      focus() {
        focused.push('A1');
      },
    },
    '3:2': {
      id: 'C2',
      parentElement: {},
      focus() {
        focused.push('C2');
      },
    },
  };
  const calls = [];
  const app = {
    selectionAnchorId: 'B2',
    isEditingCell() {
      return false;
    },
    isDirectTypeKey() {
      return false;
    },
    parseCellId(cellId) {
      if (cellId === 'B2') return { col: 2, row: 2 };
      return null;
    },
    clearSelectionRange() {
      calls.push(['clear']);
    },
    setSelectionRange(anchor, target) {
      calls.push(['range', anchor, target]);
    },
    selectEntireRow(rowStart, rowEnd) {
      calls.push(['row', rowStart, rowEnd]);
    },
    selectEntireColumn(colStart, colEnd) {
      calls.push(['col', colStart, colEnd]);
    },
    startEditingCell(target) {
      calls.push(['edit', target.id]);
    },
    fillSelectedRangeDown() {
      calls.push(['fillDown']);
    },
    fillSelectedRangeRight() {
      calls.push(['fillRight']);
    },
    grid: {
      getGridBounds() {
        return { rows: 10, cols: 3 };
      },
      getInputByCoords(row, col) {
        return cells[`${col}:${row}`] || null;
      },
      getFocusProxy(target) {
        return target.parentElement.querySelector('.cell-focus-proxy');
      },
      focusCellByArrow() {
        return false;
      },
    },
  };
  bindCellFocusProxyEvents(app, input);

  const event = (overrides) => ({
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
    ...overrides,
  });

  const f2 = event({ key: 'F2' });
  proxy.listeners.keydown(f2);
  const shiftSpace = event({ key: ' ', shiftKey: true });
  proxy.listeners.keydown(shiftSpace);
  const ctrlSpace = event({ key: ' ', ctrlKey: true });
  proxy.listeners.keydown(ctrlSpace);
  const ctrlHome = event({ key: 'Home', ctrlKey: true });
  proxy.listeners.keydown(ctrlHome);
  const shiftEnd = event({ key: 'End', shiftKey: true });
  proxy.listeners.keydown(shiftEnd);
  const ctrlD = event({ key: 'd', ctrlKey: true });
  proxy.listeners.keydown(ctrlD);
  const ctrlR = event({ key: 'r', ctrlKey: true });
  proxy.listeners.keydown(ctrlR);

  assert.deepEqual(calls, [
    ['edit', 'B2'],
    ['row', 2, 2],
    ['col', 2, 2],
    ['clear'],
    ['range', 'B2', 'C2'],
    ['fillDown'],
    ['fillRight'],
  ]);
  assert.deepEqual(focused, ['A1', 'C2']);
  assert.equal(f2.preventDefaultCalled, true);
  assert.equal(ctrlHome.preventDefaultCalled, true);
  assert.equal(shiftEnd.preventDefaultCalled, true);
});
