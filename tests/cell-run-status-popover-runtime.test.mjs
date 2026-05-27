import test from 'node:test';
import assert from 'node:assert/strict';

import { openCellRunStatusPopoverForCell } from '../imports/ui/metacell/runtime/cell-run-status-popover-runtime.js';

function installFakeDom() {
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const body = {
    children: [],
    appendChild(node) {
      this.children.push(node);
      node.parentNode = this;
    },
    removeChild(node) {
      this.children = this.children.filter((child) => child !== node);
      node.parentNode = null;
    },
  };
  globalThis.window = {
    innerWidth: 1024,
    innerHeight: 768,
  };
  globalThis.document = {
    body,
    createElement() {
      return {
        className: '',
        hidden: false,
        dataset: {},
        style: {},
        offsetWidth: 280,
        offsetHeight: 160,
        parentNode: null,
        attributes: {},
        innerHTML: '',
        setAttribute(name, value) {
          this.attributes[name] = String(value);
        },
        querySelector() {
          return null;
        },
      };
    },
  };
  return () => {
    globalThis.document = previousDocument;
    globalThis.window = previousWindow;
  };
}

test('cell run status popover can open directly from a cell id', () => {
  const restoreDom = installFakeDom();
  try {
    let focusedCellId = '';
    const statusNode = {
      dataset: {
        runState: 'error',
        runReason: 'empty_response',
        runOwnership: 'provider',
        runTitle: 'No result returned',
        runDetail: 'The AI provider returned an empty response.',
        runRecoverable: 'true',
        runPrimaryAction: 'retry',
        runPrimaryLabel: 'Retry',
      },
      closest(selector) {
        return selector === 'td' ? cell : null;
      },
      getBoundingClientRect() {
        return { left: 24, top: 32, right: 160, bottom: 56, width: 136, height: 24 };
      },
    };
    const cell = {
      dataset: {
        cellId: 'A1',
        sheetId: 'sheet-1',
      },
      querySelector(selector) {
        return selector === '.cell-status[data-run-title]' ? statusNode : null;
      },
    };
    const input = {
      id: 'A1',
      parentElement: cell,
    };
    const app = {
      getCellInput(cellId) {
        return cellId === 'A1' ? input : null;
      },
      focusCellProxy(focusedInput) {
        focusedCellId = focusedInput.id;
      },
    };

    const opened = openCellRunStatusPopoverForCell(app, 'a1');

    assert.equal(opened, true);
    assert.equal(focusedCellId, 'A1');
    assert.equal(app.cellRunStatusPopover.hidden, false);
    assert.equal(app.cellRunStatusPopover.dataset.cellId, 'A1');
    assert.equal(app.cellRunStatusPopover.dataset.sheetId, 'sheet-1');
    assert.match(app.cellRunStatusPopover.innerHTML, /No result returned/);
    assert.match(app.cellRunStatusPopover.innerHTML, /Your input is saved/);
  } finally {
    restoreDom();
  }
});
