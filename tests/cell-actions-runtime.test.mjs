import test from 'node:test';
import assert from 'node:assert/strict';

import {
  requestFloatingCellActionsHover,
  resolveFloatingCellActionsEventInput,
  showFloatingCellActions,
  syncFloatingCellActionsPosition,
} from '../imports/ui/metacell/runtime/cell-actions-runtime.js';

function createClassList(initialNames = []) {
  const values = new Set(initialNames);
  return {
    add(name) {
      values.add(String(name || ''));
    },
    remove(name) {
      values.delete(String(name || ''));
    },
    contains(name) {
      return values.has(String(name || ''));
    },
  };
}

function createMockFloatingRoot() {
  return {
    parentNode: {},
    style: {},
    classList: createClassList(),
    querySelector() {
      return null;
    },
  };
}

function createMockInput() {
  const cell = {
    classList: createClassList(),
    getBoundingClientRect() {
      return {
        top: 20,
        right: 140,
      };
    },
  };
  return {
    parentElement: cell,
  };
}

test('desktop hover delays floating cell actions visibility', async () => {
  const previousWindow = globalThis.window;
  globalThis.window = {
    matchMedia(query) {
      assert.equal(query, '(hover: hover) and (pointer: fine)');
      return { matches: true };
    },
  };

  const app = {
    tableWrap: {},
    floatingCellActionsRoot: createMockFloatingRoot(),
    floatingCellActionsInput: null,
  };
  const input = createMockInput();

  try {
    requestFloatingCellActionsHover(app, input);
    assert.equal(app.floatingCellActionsInput, null);
    assert.equal(app.floatingCellActionsRoot.classList.contains('is-visible'), false);

    await new Promise((resolve) => setTimeout(resolve, 220));

    assert.equal(app.floatingCellActionsInput, input);
    assert.equal(app.floatingCellActionsRoot.classList.contains('is-visible'), true);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('non-desktop hover shows floating cell actions immediately', () => {
  const previousWindow = globalThis.window;
  globalThis.window = {
    matchMedia() {
      return { matches: false };
    },
  };

  const app = {
    tableWrap: {},
    floatingCellActionsRoot: createMockFloatingRoot(),
    floatingCellActionsInput: null,
  };
  const input = createMockInput();

  try {
    showFloatingCellActions(app, input);
    assert.equal(app.floatingCellActionsInput, input);
    assert.equal(app.floatingCellActionsRoot.classList.contains('is-visible'), true);
  } finally {
    globalThis.window = previousWindow;
  }
});

test('syncFloatingCellActionsPosition repositions visible floating actions to the latest cell rect', () => {
  const app = {
    tableWrap: {},
    floatingCellActionsRoot: createMockFloatingRoot(),
    floatingCellActionsInput: {
      isConnected: true,
      parentElement: {
        classList: createClassList(),
        getBoundingClientRect() {
          return {
            top: 140,
            right: 260,
          };
        },
      },
    },
    isEditingCell() {
      return false;
    },
  };

  syncFloatingCellActionsPosition(app);

  assert.equal(app.floatingCellActionsRoot.style.top, '142px');
  assert.equal(app.floatingCellActionsRoot.style.left, '236px');
  assert.equal(app.floatingCellActionsRoot.style.width, '22px');
  assert.equal(app.floatingCellActionsRoot.style.height, '22px');
});

test('floating menu actions stay bound to the anchored cell instead of the cell under the popup', () => {
  const anchoredInput = createMockInput();
  const event = {
    clientX: 48,
    clientY: 60,
    target: {
      closest(selector) {
        if (
          selector === '.floating-cell-actions' ||
          selector === '.cell-action-menu-item'
        ) {
          return {};
        }
        return null;
      },
    },
  };

  const resolved = resolveFloatingCellActionsEventInput(
    {
      floatingCellActionsInput: anchoredInput,
    },
    event,
  );

  assert.equal(resolved, anchoredInput);
});
