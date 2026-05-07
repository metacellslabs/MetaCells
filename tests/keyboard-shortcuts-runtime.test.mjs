import test from 'node:test';
import assert from 'node:assert/strict';

import { handleWorkbookGlobalKeydown } from '../imports/ui/metacell/runtime/keyboard-shortcuts-runtime.js';

function createEvent(overrides = {}) {
  return {
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
    ...overrides,
  };
}

function createShortcutApp(calls) {
  return {
    formulaInput: null,
    cellNameInput: null,
    reportEditor: null,
    activeInput: {
      id: 'B2',
      tagName: 'INPUT',
      className: 'cell-anchor-input',
      readOnly: true,
      disabled: false,
      isContentEditable: false,
    },
    isReportActive() {
      return false;
    },
    hasUnsavedFormulaBarEdit() {
      return false;
    },
    fillSelectedRangeRight() {
      calls.push('fillRight');
    },
  };
}

function createArrowNavigationApp(calls, overrides = {}) {
  const inputs = {
    A1: {
      id: 'A1',
      tagName: 'INPUT',
      className: 'cell-anchor-input',
      readOnly: true,
      disabled: false,
      isContentEditable: false,
    },
    B2: {
      id: 'B2',
      tagName: 'INPUT',
      className: 'cell-anchor-input',
      readOnly: true,
      disabled: false,
      isContentEditable: false,
    },
  };
  return {
    formulaInput: null,
    cellNameInput: null,
    reportEditor: null,
    activeCellId: '',
    activeInput: inputs.B2,
    isReportActive() {
      return false;
    },
    isEditingCell() {
      return false;
    },
    hasUnsavedFormulaBarEdit() {
      return false;
    },
    clearSelectionRange() {
      calls.push(['clear']);
    },
    setActiveInput(input) {
      this.activeInput = input;
      this.activeCellId = input && input.id ? input.id : '';
      calls.push(['active', input.id]);
    },
    getCellInput(cellId) {
      return inputs[String(cellId || '').toUpperCase()] || null;
    },
    ensureActiveCell() {
      if (this.activeInput) return;
      this.setActiveInput(inputs.A1);
    },
    moveSelectionByArrow(input, key) {
      calls.push(['extend', input.id, key]);
    },
    grid: {
      focusCellByArrow(input, key) {
        calls.push(['arrow', input.id, key]);
        return true;
      },
    },
    ...overrides,
  };
}

test('workbook global shortcuts leave Cmd+R available for browser reload', () => {
  const previousDocument = globalThis.document;

  try {
    const calls = [];
    const app = createShortcutApp(calls);
    globalThis.document = { activeElement: app.activeInput };
    const cmdR = createEvent({ key: 'r', metaKey: true });
    const handled = handleWorkbookGlobalKeydown(app, cmdR);

    assert.equal(handled, false);
    assert.equal(cmdR.preventDefaultCalled, false);
    assert.deepEqual(calls, []);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('workbook global arrows move the active cell after toolbar focus', () => {
  const previousDocument = globalThis.document;

  try {
    const calls = [];
    const toolbarButton = {
      id: 'display-mode',
      tagName: 'BUTTON',
      readOnly: false,
      disabled: false,
      isContentEditable: false,
    };
    const app = createArrowNavigationApp(calls);
    globalThis.document = { activeElement: toolbarButton };
    const arrowRight = createEvent({ key: 'ArrowRight' });
    const handled = handleWorkbookGlobalKeydown(app, arrowRight);

    assert.equal(handled, true);
    assert.equal(arrowRight.preventDefaultCalled, true);
    assert.deepEqual(calls, [
      ['clear'],
      ['arrow', 'B2', 'ArrowRight'],
    ]);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('workbook global arrows select A1 before moving when no cell is active', () => {
  const previousDocument = globalThis.document;

  try {
    const calls = [];
    const toolbarButton = {
      id: 'ai-mode',
      tagName: 'BUTTON',
      readOnly: false,
      disabled: false,
      isContentEditable: false,
    };
    const app = createArrowNavigationApp(calls, {
      activeCellId: '',
      activeInput: null,
    });
    globalThis.document = { activeElement: toolbarButton };
    const arrowDown = createEvent({ key: 'ArrowDown' });
    const handled = handleWorkbookGlobalKeydown(app, arrowDown);

    assert.equal(handled, true);
    assert.equal(arrowDown.preventDefaultCalled, true);
    assert.deepEqual(calls, [
      ['active', 'A1'],
      ['clear'],
      ['arrow', 'A1', 'ArrowDown'],
    ]);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('workbook global arrows ignore cell focus proxy to avoid double navigation', () => {
  const previousDocument = globalThis.document;

  try {
    const calls = [];
    const focusProxy = {
      id: '',
      tagName: 'BUTTON',
      className: 'cell-focus-proxy',
      readOnly: false,
      disabled: false,
      isContentEditable: false,
    };
    const app = createArrowNavigationApp(calls);
    globalThis.document = { activeElement: focusProxy };
    const arrowRight = createEvent({
      key: 'ArrowRight',
      target: focusProxy,
    });
    const handled = handleWorkbookGlobalKeydown(app, arrowRight);

    assert.equal(handled, false);
    assert.equal(arrowRight.preventDefaultCalled, false);
    assert.deepEqual(calls, []);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('workbook global shortcuts keep Ctrl+R as fill right', () => {
  const previousDocument = globalThis.document;

  try {
    const calls = [];
    const app = createShortcutApp(calls);
    globalThis.document = { activeElement: app.activeInput };
    const ctrlR = createEvent({ key: 'r', ctrlKey: true });
    const handled = handleWorkbookGlobalKeydown(app, ctrlR);

    assert.equal(handled, true);
    assert.equal(ctrlR.preventDefaultCalled, true);
    assert.deepEqual(calls, ['fillRight']);
  } finally {
    globalThis.document = previousDocument;
  }
});
