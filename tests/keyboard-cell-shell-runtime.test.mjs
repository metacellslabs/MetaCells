import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bindDelegatedCellShellEvents,
  isViewportNavigationFocus,
} from '../imports/ui/metacell/runtime/keyboard-cell-shell-runtime.js';

function createClassList(names = []) {
  const values = new Set(names);
  return {
    contains(name) {
      return values.has(String(name || ''));
    },
    remove(name) {
      values.delete(String(name || ''));
    },
  };
}

function createTargetCell(id, table) {
  const input = {
    id,
    classList: createClassList(['cell-anchor-input']),
    parentElement: null,
  };
  const cell = {
    children: [input],
    classList: createClassList(),
    getBoundingClientRect() {
      return { left: 0, right: 100, top: 0, bottom: 24 };
    },
    closest(selector) {
      if (selector === 'td') return cell;
      if (selector === 'table') return table;
      return null;
    },
  };
  input.parentElement = cell;
  return { cell, input };
}

function createTable() {
  const listeners = {};
  return {
    dataset: {},
    rows: [],
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
    querySelectorAll() {
      return [];
    },
    get listeners() {
      return listeners;
    },
  };
}

function createEvent(target, options = {}) {
  return {
    target,
    detail: Number(options.detail || 1),
    shiftKey: options.shiftKey === true,
    clientX: 10,
    clientY: 10,
    timeStamp: Number(options.timeStamp || 100),
    preventDefaultCalls: 0,
    preventDefault() {
      this.preventDefaultCalls += 1;
    },
  };
}

function bindApp(table, input) {
  const calls = [];
  const app = {
    table,
    setActiveInput(target) {
      calls.push(['setActiveInput', target.id]);
    },
    startEditingCell(target, options) {
      calls.push(['startEditingCell', target.id, options]);
    },
    syncEditorOverlay() {
      calls.push(['syncEditorOverlay']);
    },
    openFullscreenCell(target) {
      calls.push(['openFullscreenCell', target.id]);
    },
    get calls() {
      return calls;
    },
  };
  void input;
  bindDelegatedCellShellEvents(app);
  return app;
}

test.beforeEach(() => {
  globalThis.document = {
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
  };
});

test('second click opens editor overlay for short or empty cells', () => {
  const table = createTable();
  const { cell, input } = createTargetCell('B2', table);
  const app = bindApp(table, input);

  const event = createEvent(cell, { detail: 2, timeStamp: 200 });
  table.listeners.click(event);

  assert.deepEqual(app.calls, [
    ['setActiveInput', 'B2'],
    ['startEditingCell', 'B2', { forceOverlay: true }],
    ['syncEditorOverlay'],
  ]);
  assert.equal(event.preventDefaultCalls, 1);
});

test('shift second click opens fullscreen instead of range selection or overlay edit', () => {
  const table = createTable();
  const { cell, input } = createTargetCell('C3', table);
  const app = bindApp(table, input);

  const event = createEvent(cell, { detail: 2, shiftKey: true, timeStamp: 300 });
  table.listeners.click(event);

  assert.deepEqual(app.calls, [
    ['setActiveInput', 'C3'],
    ['openFullscreenCell', 'C3'],
  ]);
  assert.equal(event.preventDefaultCalls, 1);
});

test('native dblclick is ignored after second click handled the same gesture', () => {
  const table = createTable();
  const { cell, input } = createTargetCell('D4', table);
  const app = bindApp(table, input);

  table.listeners.click(createEvent(cell, { detail: 2, timeStamp: 400 }));
  table.listeners.dblclick(createEvent(cell, { detail: 2, timeStamp: 410 }));

  assert.deepEqual(app.calls, [
    ['setActiveInput', 'D4'],
    ['startEditingCell', 'D4', { forceOverlay: true }],
    ['syncEditorOverlay'],
  ]);
});

test('viewport navigation focus skips the repeated heavy active-cell sync', () => {
  const input = { id: 'C7' };
  const app = {
    activeInput: input,
    viewportNavigationActiveCellId: 'c7',
  };

  assert.equal(isViewportNavigationFocus(app, input), true);
  assert.equal(isViewportNavigationFocus(app, { id: 'C7' }), false);
  app.viewportNavigationActiveCellId = 'D7';
  assert.equal(isViewportNavigationFocus(app, input), false);
});

test('delegated focusin leaves viewport navigation on the lightweight path', () => {
  const table = createTable();
  const { cell, input } = createTargetCell('E8', table);
  const app = bindApp(table, input);
  app.activeInput = input;
  app.viewportNavigationActiveCellId = 'E8';

  table.listeners.focusin(createEvent(cell));

  assert.deepEqual(app.calls, []);
});
