import test from 'node:test';
import assert from 'node:assert/strict';

import {
  readClipboardText,
  writeClipboardText,
} from '../imports/ui/metacell/runtime/browser-runtime.js';

const originalWindow = globalThis.window;
const originalNavigator = globalThis.navigator;

function restoreGlobals() {
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  }
  if (originalNavigator === undefined) {
    delete globalThis.navigator;
  } else {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: originalNavigator,
    });
  }
}

test.afterEach(() => {
  restoreGlobals();
});

test('writeClipboardText uses the Tauri bridge when available', async () => {
  const calls = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke(command, args) {
          calls.push({ command, args });
          return Promise.resolve();
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      clipboard: {
        writeText() {
          throw new Error('navigator clipboard should not be used');
        },
      },
    },
  });

  const copied = await writeClipboardText('desktop-copy');

  assert.equal(copied, true);
  assert.deepEqual(calls, [
    {
      command: 'clipboard_write_text',
      args: { text: 'desktop-copy' },
    },
  ]);
});

test('readClipboardText uses the Tauri bridge when available', async () => {
  const calls = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke(command) {
          calls.push(command);
          return Promise.resolve('desktop-paste');
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      clipboard: {
        readText() {
          throw new Error('navigator clipboard should not be used');
        },
      },
    },
  });

  const text = await readClipboardText();

  assert.equal(text, 'desktop-paste');
  assert.deepEqual(calls, ['clipboard_read_text']);
});

test('browser clipboard remains the fallback outside the desktop shell', async () => {
  let copiedText = null;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {},
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      clipboard: {
        writeText(text) {
          copiedText = text;
          return Promise.resolve();
        },
        readText() {
          return Promise.resolve('browser-paste');
        },
      },
    },
  });

  const copied = await writeClipboardText('browser-copy');
  const pasted = await readClipboardText();

  assert.equal(copied, true);
  assert.equal(copiedText, 'browser-copy');
  assert.equal(pasted, 'browser-paste');
});
