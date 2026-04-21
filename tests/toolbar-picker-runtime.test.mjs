import test from 'node:test';
import assert from 'node:assert/strict';

import {
  setupCellFormatControls,
  setupCellPresentationControls,
} from '../imports/ui/metacell/runtime/toolbar-picker-runtime.js';

function createClassList() {
  return {
    toggle() {},
    add() {},
    remove() {},
  };
}

function createListenerNode() {
  const listeners = {};
  const attributes = {};
  return {
    dataset: {},
    disabled: false,
    hidden: true,
    classList: createClassList(),
    style: {
      setProperty() {},
    },
    addEventListener(type, handler) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(handler);
    },
    setAttribute(name, value) {
      attributes[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : null;
    },
    contains(target) {
      return target === this;
    },
    querySelectorAll() {
      return [];
    },
    get listeners() {
      return listeners;
    },
  };
}

function createFormatOption(value) {
  const option = createListenerNode();
  option.getAttribute = function (name) {
    if (name === 'data-format') return value;
    return null;
  };
  return option;
}

function createDocumentMock() {
  const listeners = {};
  return {
    addEventListener(type, handler) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(handler);
    },
    get listeners() {
      return listeners;
    },
  };
}

test('cell format controls use popover delegation instead of per-option click listeners', () => {
  const previousDocument = globalThis.document;
  globalThis.document = createDocumentMock();

  try {
    const button = createListenerNode();
    const popover = createListenerNode();
    const textOption = createFormatOption('text');
    const currencyOption = createFormatOption('currency');
    const calls = [];
    const app = {
      cellFormatButton: button,
      cellFormatPopover: popover,
      cellFormatOptions: [textOption, currencyOption],
      activeCellId: 'A1',
      useReactShellControls: false,
      isReportActive() {
        return false;
      },
      getSelectedCellIds() {
        return ['A1', 'B1'];
      },
      getCellFormat() {
        return 'text';
      },
      syncCellFormatControl() {},
      captureHistorySnapshot(label) {
        this.snapshotLabel = label;
      },
      setCellFormat(cellId, format) {
        calls.push([cellId, format]);
      },
      renderCurrentSheetFromStorage() {
        this.rendered = true;
      },
      publishUiState() {},
    };

    setupCellFormatControls(app);

    assert.equal(textOption.listeners.click, undefined);
    assert.equal(currencyOption.listeners.click, undefined);
    assert.equal(popover.listeners.click.length, 1);

    popover.hidden = false;
    popover.listeners.click[0]({
      target: {
        closest(selector) {
          return selector === '.cell-format-option' ? currencyOption : null;
        },
      },
      preventDefault() {},
    });

    assert.equal(app.snapshotLabel, 'cell-format');
    assert.deepEqual(calls, [
      ['A1', 'currency'],
      ['B1', 'currency'],
    ]);
    assert.equal(app.rendered, true);
    assert.equal(popover.hidden, true);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('toolbar picker dismiss handlers are shared across format and presentation controls', () => {
  const previousDocument = globalThis.document;
  globalThis.document = createDocumentMock();

  try {
    const app = {
      useReactShellControls: false,
      cellFormatButton: createListenerNode(),
      cellFormatPopover: createListenerNode(),
      cellFormatOptions: [createFormatOption('text')],
      cellAlignButtons: [],
      cellBordersButton: createListenerNode(),
      cellBordersPopover: createListenerNode(),
      cellBgColorButton: createListenerNode(),
      cellBgColorPopover: createListenerNode(),
      cellBgColorCustomInput: createListenerNode(),
      cellFontFamilyButton: createListenerNode(),
      cellFontFamilyPopover: createListenerNode(),
      syncCellFormatControl() {},
      syncCellPresentationControls() {},
      isReportActive() {
        return false;
      },
      getCellFormat() {
        return 'text';
      },
      getSelectedCellIds() {
        return ['A1'];
      },
      captureHistorySnapshot() {},
      setCellFormat() {},
      renderCurrentSheetFromStorage() {},
      publishUiState() {},
    };

    setupCellFormatControls(app);
    setupCellPresentationControls(app);

    assert.equal(globalThis.document.listeners.click.length, 1);
    assert.equal(globalThis.document.listeners.keydown.length, 1);
  } finally {
    globalThis.document = previousDocument;
  }
});
