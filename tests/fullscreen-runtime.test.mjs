import test from 'node:test';
import assert from 'node:assert/strict';

import { registerMethods, getMethodHandler } from '../lib/rpc.js';
import {
  copyCellValue,
  openFullscreenCell,
} from '../imports/ui/metacell/runtime/fullscreen-runtime.js';

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function setTestNavigator(value) {
  Object.defineProperty(globalThis, 'navigator', {
    value,
    configurable: true,
    writable: true,
  });
}

function createFullscreenApp(overrides = {}) {
  const fullscreenEditor = {
    value: '',
    focus() {},
    setSelectionRange() {},
  };
  const fullscreenPreview = { innerHTML: '' };
  return {
    fullscreenOverlay: {},
    fullscreenOverlayContent: {},
    fullscreenEditor,
    fullscreenPreview,
    fullscreenCellId: '',
    fullscreenEditMode: 'value',
    fullscreenIsEditing: false,
    fullscreenFormulaDraft: '',
    fullscreenValueDraft: '',
    renderMarkdown(value) {
      return String(value || '');
    },
    publishUiState() {},
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getRawCellValue() {
      return '=AI("prompt")';
    },
    storage: {
      getCellDisplayValue() {
        return 'Short display...';
      },
      getCellComputedValue() {
        return 'Short display...';
      },
      storage: {
        getCellRecord() {
          return null;
        },
      },
    },
    ...overrides,
    fullscreenEditor,
    fullscreenPreview,
  };
}

test('fullscreen prefers payload hydration when the local cell has a payload ref', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  let payloadCalls = 0;
  let contentCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Hydrated from payload ref' };
    },
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return { value: 'Hydrated from broader cell content' };
    },
  });

  try {
    const app = createFullscreenApp({
      sheetDocumentId: 'sheet-doc-1',
      storage: {
        getCellDisplayValue() {
          return 'Short display...';
        },
        getCellComputedValue() {
          return 'Short display...';
        },
        storage: {
          getCellRecord() {
            return {
              displayValue: 'Short display...',
              displayShort: 'Short display...',
              displayTruncated: true,
              displayValuePayloadRef: { entryId: 'payload-ref-1' },
            };
          },
        },
      },
    });
    const input = {
      id: 'A1',
      parentElement: {
        dataset: {
          computedValue: 'Short display...',
        },
      },
    };

    openFullscreenCell(app, input);
    await tick();

    assert.equal(payloadCalls, 1);
    assert.equal(contentCalls, 0);
    assert.equal(app.fullscreenValueDraft, 'Hydrated from payload ref');
    assert.equal(app.fullscreenEditor.value, 'Hydrated from payload ref');
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('fullscreen falls back to sheets.cellContent when no payload ref is present', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  let payloadCalls = 0;
  let contentCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Hydrated from payload ref' };
    },
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return { value: 'Hydrated from broader cell content' };
    },
  });

  try {
    const app = createFullscreenApp({
      sheetDocumentId: 'sheet-doc-1',
    });
    const input = {
      id: 'A1',
      parentElement: {
        dataset: {
          computedValue: 'Short display...',
        },
      },
    };

    openFullscreenCell(app, input);
    await tick();

    assert.equal(payloadCalls, 0);
    assert.equal(contentCalls, 1);
    assert.equal(app.fullscreenValueDraft, 'Hydrated from broader cell content');
    assert.equal(app.fullscreenEditor.value, 'Hydrated from broader cell content');
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('fullscreen value mode initializes formula cells from the visible display value', () => {
  const app = createFullscreenApp({
    storage: {
      getCellDisplayValue() {
        return 'Visible formula answer';
      },
      getCellComputedValue() {
        return '';
      },
      storage: {
        getCellRecord() {
          return null;
        },
      },
    },
  });
  const input = {
    id: 'A1',
    parentElement: {
      dataset: {
        computedValue: 'Rendered formula answer',
      },
    },
  };

  openFullscreenCell(app, input);

  assert.equal(app.fullscreenValueDraft, 'Visible formula answer');
  assert.equal(app.fullscreenEditor.value, 'Visible formula answer');
  assert.equal(app.fullscreenFormulaDraft, '=AI("prompt")');
});

test('fullscreen never initializes formula artifact cells from serialized computed payloads', () => {
  const attachmentPayload =
    '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","binaryArtifactId":"bin-1"}';
  const app = createFullscreenApp({
    getRawCellValue() {
      return '=video("jumping cat")';
    },
    storage: {
      getCellDisplayValue() {
        return 'VIDEO';
      },
      getCellComputedValue() {
        return attachmentPayload;
      },
      storage: {
        getCellRecord() {
          return null;
        },
      },
    },
  });
  const input = {
    id: 'P5',
    parentElement: {
      dataset: {
        computedValue: attachmentPayload,
      },
    },
  };

  openFullscreenCell(app, input);

  assert.equal(app.fullscreenValueDraft, 'VIDEO');
  assert.equal(app.fullscreenEditor.value, 'VIDEO');
  assert.equal(app.fullscreenFormulaDraft, '=video("jumping cat")');
});

test('fullscreen hydration prefers displayValue from cell content fallback', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');

  registerMethods({
    'sheets.cellPayload': async function () {
      return { value: 'Hydrated from payload ref' };
    },
    'sheets.cellContent': async function () {
      return {
        value: '=AI("prompt")',
        displayValue: 'Hydrated visible formula answer',
      };
    },
  });

  try {
    const app = createFullscreenApp({
      sheetDocumentId: 'sheet-doc-1',
      storage: {
        getCellDisplayValue() {
          return 'Visible formula answer';
        },
        getCellComputedValue() {
          return '';
        },
        storage: {
          getCellRecord() {
            return null;
          },
        },
      },
    });
    const input = {
      id: 'A1',
      parentElement: {
        dataset: {
          computedValue: 'Rendered formula answer',
        },
      },
    };

    openFullscreenCell(app, input);
    await tick();

    assert.equal(app.fullscreenValueDraft, 'Hydrated visible formula answer');
    assert.equal(app.fullscreenEditor.value, 'Hydrated visible formula answer');
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('copy cell value prefers payload hydration when the local cell has a payload ref', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  const originalNavigator = globalThis.navigator;
  let copiedText = '';
  let payloadCalls = 0;
  let contentCalls = 0;

  setTestNavigator({
    clipboard: {
      writeText(value) {
        copiedText = String(value || '');
        return Promise.resolve();
      },
    },
  });

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Copied from payload ref' };
    },
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return { value: 'Copied from cell content' };
    },
  });

  try {
    const app = createFullscreenApp({
      sheetDocumentId: 'sheet-doc-1',
      storage: {
        getCellDisplayValue() {
          return 'Short display...';
        },
        getCellComputedValue() {
          return 'Short display...';
        },
        storage: {
          getCellRecord() {
            return {
              displayValue: 'Short display...',
              displayShort: 'Short display...',
              displayTruncated: true,
              displayValuePayloadRef: { entryId: 'payload-ref-1' },
            };
          },
        },
      },
    });
    const input = {
      id: 'A1',
      parentElement: {
        dataset: {
          computedValue: 'Short display...',
        },
      },
    };

    copyCellValue(app, input);
    await tick();

    assert.equal(payloadCalls, 1);
    assert.equal(contentCalls, 0);
    assert.equal(copiedText, 'Copied from payload ref');
  } finally {
    setTestNavigator(originalNavigator);
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('copy cell value falls back to sheets.cellContent when no payload ref is present', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  const originalNavigator = globalThis.navigator;
  let copiedText = '';
  let payloadCalls = 0;
  let contentCalls = 0;

  setTestNavigator({
    clipboard: {
      writeText(value) {
        copiedText = String(value || '');
        return Promise.resolve();
      },
    },
  });

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Copied from payload ref' };
    },
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return { value: 'Copied from cell content' };
    },
  });

  try {
    const app = createFullscreenApp({
      sheetDocumentId: 'sheet-doc-1',
    });
    const input = {
      id: 'A1',
      parentElement: {
        dataset: {
          computedValue: 'Short display...',
        },
      },
    };

    copyCellValue(app, input);
    await tick();

    assert.equal(payloadCalls, 0);
    assert.equal(contentCalls, 1);
    assert.equal(copiedText, 'Copied from cell content');
  } finally {
    setTestNavigator(originalNavigator);
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});
