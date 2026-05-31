import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCellActionMenuItems,
  requestFloatingCellActionsHover,
  resolveFloatingCellActionsEventInput,
  showFloatingCellActions,
  syncFloatingCellActionsPosition,
} from '../imports/ui/metacell/runtime/cell-actions-runtime.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';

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
    dataset: {},
    classList: createClassList(),
    querySelector() {
      return null;
    },
  };
}

function createMockInput(rect = {}) {
  const cell = {
    classList: createClassList(),
    getBoundingClientRect() {
      return {
        top: Number(rect.top ?? 20),
        left: Number(rect.left ?? 20),
        right: Number(rect.right ?? 140),
        width: Number(rect.width ?? Math.max(0, Number(rect.right ?? 140) - Number(rect.left ?? 20))),
        height: Number(rect.height ?? 24),
      };
    },
  };
  return {
    parentElement: cell,
  };
}

function createAttachmentActionApp(attachmentSource) {
  return {
    activeSheetId: 'sheet-1',
    grid: {},
    activeInput: { id: 'P5' },
    aiService: {
      getMode() {
        return 'manual';
      },
    },
    getCellMeta() {
      return null;
    },
    getRawCellValue(cellId) {
      return cellId === 'P5' ? '=VIDEO(@A1)' : '';
    },
    parseAttachmentSource(value) {
      return parseAttachmentSourceValue(value);
    },
    storage: {
      getCellValue(sheetId, cellId) {
        void sheetId;
        return cellId === 'P5' ? '=VIDEO(@A1)' : '';
      },
      getCellDisplayValue(sheetId, cellId) {
        void sheetId;
        return cellId === 'P5' ? attachmentSource : '';
      },
      getCellComputedValue(sheetId, cellId) {
        void sheetId;
        return cellId === 'P5' ? attachmentSource : '';
      },
    },
  };
}

function getActionIds(items) {
  return items.map((item) => item.id);
}

test('cell action menu hides Remove File for generated video while it is generating', () => {
  const pendingVideo =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":true,"artifactStatus":"generating"}';
  const items = buildCellActionMenuItems(
    createAttachmentActionApp(pendingVideo),
    { id: 'P5' },
  );

  assert.equal(getActionIds(items).includes('attachment-remove'), false);
});

test('cell action menu hides Remove File for generated video with generating artifact status', () => {
  const generatingVideo =
    '__ATTACHMENT__:{"name":"clip.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"generating","downloadUrl":"/artifacts/video"}';
  const items = buildCellActionMenuItems(
    createAttachmentActionApp(generatingVideo),
    { id: 'P5' },
  );

  assert.equal(getActionIds(items).includes('attachment-remove'), false);
});

test('cell action menu keeps Remove File for regular attachments', () => {
  const uploadedFile =
    '__ATTACHMENT__:{"name":"notes.txt","type":"text/plain","content":"hello"}';
  const items = buildCellActionMenuItems(
    createAttachmentActionApp(uploadedFile),
    { id: 'P5' },
  );

  assert.equal(getActionIds(items).includes('attachment-remove'), true);
});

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

    await new Promise((resolve) => setTimeout(resolve, 300));

    assert.equal(app.floatingCellActionsInput, null);
    assert.equal(app.floatingCellActionsRoot.classList.contains('is-visible'), false);

    await new Promise((resolve) => setTimeout(resolve, 260));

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

test('syncFloatingCellActionsPosition keeps the trigger inside the active cell while tracking its rect', () => {
  const app = {
    tableWrap: {
      getBoundingClientRect() {
        return {
          left: 0,
          right: 480,
          width: 480,
        };
      },
    },
    floatingCellActionsRoot: createMockFloatingRoot(),
    floatingCellActionsInput: {
      isConnected: true,
      parentElement: {
        classList: createClassList(),
        getBoundingClientRect() {
          return {
            top: 140,
            left: 140,
            right: 260,
            width: 120,
            height: 24,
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
  assert.equal(app.floatingCellActionsRoot.dataset.side, 'right');
});

test('floating cell actions keep the trigger inside the cell even when menus should open left', () => {
  const app = {
    tableWrap: {
      getBoundingClientRect() {
        return {
          left: 0,
          right: 480,
          width: 480,
        };
      },
    },
    floatingCellActionsRoot: createMockFloatingRoot(),
    floatingCellActionsInput: null,
  };

  showFloatingCellActions(
    app,
    createMockInput({
      top: 64,
      left: 360,
      right: 456,
      width: 96,
      height: 24,
    }),
  );

  assert.equal(app.floatingCellActionsRoot.style.top, '66px');
  assert.equal(app.floatingCellActionsRoot.style.left, '432px');
  assert.equal(app.floatingCellActionsRoot.dataset.side, 'left');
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
