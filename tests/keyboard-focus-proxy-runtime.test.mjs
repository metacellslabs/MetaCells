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
