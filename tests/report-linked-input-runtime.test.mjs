import test from 'node:test';
import assert from 'node:assert/strict';

import { registerMethods, getMethodHandler } from '../lib/rpc.js';
import {
  createLinkedReportFileElement,
  createLinkedReportInputElement,
  refreshLinkedReportInputValue,
} from '../imports/ui/metacell/runtime/report-linked-input-runtime.js';

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createReportApp(overrides = {}) {
  return {
    sheetDocumentId: 'sheet-doc-1',
    storage: {
      getCellValue() {
        return '=AI("prompt")';
      },
      getCellMeta() {
        return null;
      },
      storage: {
        getCellRecord() {
          return null;
        },
      },
    },
    readCellComputedValue() {
      return 'Short preview...';
    },
    ...overrides,
  };
}

function createFakeElement(tagName) {
  const element = {
    tagName: String(tagName || '').toUpperCase(),
    className: '',
    dataset: {},
    children: [],
    style: {},
    textContent: '',
    title: '',
    type: '',
    value: '',
    placeholder: '',
    readOnly: false,
    disabled: false,
    rows: 0,
    spellcheck: false,
    src: '',
    alt: '',
    appendChild(child) {
      this.children.push(child);
      return child;
    },
  };
  element.classList = {
    add(...tokens) {
      const current = new Set(
        String(element.className || '')
          .split(/\s+/)
          .map((token) => String(token || '').trim())
          .filter(Boolean),
      );
      tokens.forEach((token) => {
        const normalized = String(token || '').trim();
        if (normalized) current.add(normalized);
      });
      element.className = Array.from(current).join(' ');
    },
  };
  return element;
}

test('createLinkedReportInputElement uses a multiline textarea for idea-sized report inputs', () => {
  const originalDocument = global.document;
  global.document = {
    createElement(tagName) {
      return createFakeElement(tagName);
    },
  };

  try {
    const app = createReportApp({
      storage: {
        getCellValue() {
          return 'Draft a launch-week short video idea';
        },
        getCellMeta() {
          return null;
        },
      },
    });

    const input = createLinkedReportInputElement(app, {
      sheetId: 'sheet-1',
      cellId: 'A1',
      placeholder: 'Idea',
    });

    assert.equal(input.tagName, 'TEXTAREA');
    assert.equal(input.rows, 3);
    assert.equal(input.value, 'Draft a launch-week short video idea');
    assert.equal(input.placeholder, 'Idea');
    assert.equal(input.className, 'report-linked-input');
  } finally {
    global.document = originalDocument;
  }
});

test('report linked input refresh prefers payload hydration when the local cell has a payload ref', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  let payloadCalls = 0;
  let contentCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Hydrated report input from payload ref' };
    },
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return { value: 'Hydrated report input from cell content' };
    },
  });

  try {
    const app = createReportApp({
      storage: {
        getCellValue() {
          return '=AI("prompt")';
        },
        getCellMeta() {
          return null;
        },
        storage: {
          getCellRecord() {
            return {
              displayValue: 'Short preview...',
              displayShort: 'Short preview...',
              displayTruncated: true,
              displayValuePayloadRef: { entryId: 'payload-ref-1' },
            };
          },
        },
      },
      readCellComputedValue() {
        return 'Short preview...';
      },
    });
    const input = {
      dataset: {
        sheetId: 'sheet-1',
        cellId: 'A1',
      },
      value: '',
    };

    refreshLinkedReportInputValue(app, input);
    await tick();

    assert.equal(payloadCalls, 1);
    assert.equal(contentCalls, 0);
    assert.equal(input.value, 'Hydrated report input from payload ref');
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('report linked input refresh falls back to cell content when no payload ref is present', async () => {
  const originalCellPayload = getMethodHandler('sheets.cellPayload');
  const originalCellContent = getMethodHandler('sheets.cellContent');
  let payloadCalls = 0;
  let contentCalls = 0;

  registerMethods({
    'sheets.cellPayload': async function () {
      payloadCalls += 1;
      return { value: 'Hydrated report input from payload ref' };
    },
    'sheets.cellContent': async function () {
      contentCalls += 1;
      return { value: 'Hydrated report input from cell content' };
    },
  });

  try {
    const app = createReportApp();
    const input = {
      dataset: {
        sheetId: 'sheet-1',
        cellId: 'A1',
      },
      value: '',
    };

    refreshLinkedReportInputValue(app, input);
    await tick();

    assert.equal(payloadCalls, 0);
    assert.equal(contentCalls, 1);
    assert.equal(input.value, 'Hydrated report input from cell content');
  } finally {
    registerMethods({
      'sheets.cellPayload': originalCellPayload || undefined,
      'sheets.cellContent': originalCellContent || undefined,
    });
  }
});

test('createLinkedReportFileElement uses the cell thumbnail for inline report image previews', () => {
  const originalDocument = global.document;
  global.document = {
    createElement(tagName) {
      return createFakeElement(tagName);
    },
  };

  try {
    const app = createReportApp({
      storage: {
        getCellValue() {
          return '__ATTACHMENT__:{"name":"poster.png","type":"image/png","downloadUrl":"/artifacts/original","previewUrl":"/artifacts/original","thumbnails":{"cell":{"url":"/artifacts/cell-thumb"},"preview":{"url":"/artifacts/preview-thumb"}}}';
        },
        getCellComputedValue() {
          return '';
        },
        getCellDisplayValue() {
          return '';
        },
        getCellMeta() {
          return null;
        },
        storage: {
          getCellRecord() {
            return null;
          },
        },
      },
      parseAttachmentSource(raw) {
        const value = String(raw || '');
        if (!value.startsWith('__ATTACHMENT__:')) return null;
        return JSON.parse(value.slice('__ATTACHMENT__:'.length));
      },
    });

    const shell = createLinkedReportFileElement(app, {
      sheetId: 'sheet-1',
      cellId: 'A1',
      placeholder: '',
    });
    const imageFrame = shell.children[0];
    const previewImage = imageFrame.children[0];

    assert.equal(previewImage.src, '/artifacts/cell-thumb');
  } finally {
    global.document = originalDocument;
  }
});
