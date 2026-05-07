import test from 'node:test';
import assert from 'node:assert/strict';

import { installWorkbookUiMethods } from '../imports/ui/metacell/runtime/app-methods-workbook-ui.js';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;

function restoreGlobals() {
  if (originalDocument === undefined) {
    delete globalThis.document;
  } else {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: originalDocument,
    });
  }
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

function createButton() {
  const listeners = [];
  return {
    addEventListener(type, handler) {
      listeners.push({ type, handler });
    },
    get listeners() {
      return listeners;
    },
  };
}

function createDocument() {
  const listeners = [];
  return {
    addEventListener(type, handler) {
      listeners.push({ type, handler });
    },
    get listeners() {
      return listeners;
    },
  };
}

function createWindow() {
  const listeners = [];
  return {
    addEventListener(type, handler) {
      listeners.push({ type, handler });
    },
    get listeners() {
      return listeners;
    },
  };
}

test.afterEach(() => {
  restoreGlobals();
});

test('setupButtons does not attach legacy undo/redo click listeners when React shell owns toolbar buttons', () => {
  class SpreadsheetApp {}
  installWorkbookUiMethods(SpreadsheetApp);
  const undoButton = createButton();
  const redoButton = createButton();
  const app = new SpreadsheetApp();
  app.useReactShellControls = true;
  app.undoButton = undoButton;
  app.redoButton = redoButton;
  app.addTabMenu = { style: { display: 'none' } };
  app.addTabButton = null;
  app.hideAddTabMenu = () => {};
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: createDocument(),
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: createWindow(),
  });

  app.setupButtons();

  assert.deepEqual(undoButton.listeners, []);
  assert.deepEqual(redoButton.listeners, []);
});

test('setupButtons keeps legacy undo/redo click listeners for non-React toolbar controls', () => {
  class SpreadsheetApp {}
  installWorkbookUiMethods(SpreadsheetApp);
  const undoButton = createButton();
  const redoButton = createButton();
  const app = new SpreadsheetApp();
  app.useReactShellControls = false;
  app.undoButton = undoButton;
  app.redoButton = redoButton;
  app.addTabMenu = { style: { display: 'none' } };
  app.addTabButton = null;
  app.hideAddTabMenu = () => {};
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: createDocument(),
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: createWindow(),
  });

  app.setupButtons();

  assert.deepEqual(
    undoButton.listeners.map((listener) => listener.type),
    ['click'],
  );
  assert.deepEqual(
    redoButton.listeners.map((listener) => listener.type),
    ['click'],
  );
});
