import test from 'node:test';
import assert from 'node:assert/strict';

import { registerMethods, getMethodHandler } from '../lib/rpc.js';
import {
  applyLinkedReportInput,
  createLinkedReportFileElement,
  createLinkedReportInputElement,
  refreshLinkedReportInputValue,
} from '../imports/ui/metacell/runtime/report-linked-input-runtime.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';
import { parseSelectDisplayValue } from '../imports/engine/formulas/select-runtime.js';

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

test('createLinkedReportInputElement renders SELECT formulas as report dropdown inputs', () => {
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
          return '=SELECT(@region)';
        },
        getCellDisplayValue() {
          return '__SELECT__:{"options":["North","South"],"selected":"South"}';
        },
        getCellMeta() {
          return null;
        },
      },
      readCellComputedValue() {
        return 'South';
      },
    });

    const input = createLinkedReportInputElement(app, {
      sheetId: 'sheet-1',
      cellId: 'A1',
      placeholder: 'Region',
    });

    assert.equal(input.tagName, 'SELECT');
    assert.equal(input.className, 'report-linked-input report-linked-select');
    assert.equal(input.dataset.control, 'select');
    assert.equal(input.children.length, 2);
    assert.equal(input.children[1].value, 'South');
    assert.equal(input.children[1].selected, true);
  } finally {
    global.document = originalDocument;
  }
});

test('createLinkedReportInputElement shows typed SELECT labels while using values', () => {
  const originalDocument = global.document;
  global.document = {
    createElement(tagName) {
      return createFakeElement(tagName);
    },
  };

  try {
    const attachmentValue =
      '__ATTACHMENT__:' +
      JSON.stringify({
        name: 'deck.pdf',
        type: 'application/pdf',
        binaryArtifactId: 'artifact-1',
      });
    const displayValue =
      '__SELECT__:' +
      JSON.stringify({
        options: [
          {
            label: 'deck.pdf',
            value: attachmentValue,
            kind: 'pdf',
          },
          {
            label: 'Plain',
            value: 'plain-value',
            kind: 'text',
          },
        ],
        selectedValue: attachmentValue,
        selected: 'deck.pdf',
      });
    const app = createReportApp({
      storage: {
        getCellValue() {
          return '=SELECT(@files)';
        },
        getCellDisplayValue() {
          return displayValue;
        },
        getCellMeta() {
          return null;
        },
      },
      readCellComputedValue() {
        return attachmentValue;
      },
    });

    const input = createLinkedReportInputElement(app, {
      sheetId: 'sheet-1',
      cellId: 'A1',
      placeholder: 'File',
    });

    assert.equal(input.tagName, 'SELECT');
    assert.equal(input.value, attachmentValue);
    assert.equal(input.children[0].value, attachmentValue);
    assert.equal(input.children[0].textContent, 'deck.pdf');
    assert.equal(input.children[0].selected, true);
    assert.equal(input.children[1].value, 'plain-value');
    assert.equal(input.children[1].textContent, 'Plain');
  } finally {
    global.document = originalDocument;
  }
});

test('createLinkedReportInputElement rebuilds SELECT dropdowns from truncated display payloads', () => {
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
          return '=select(@F4:F5)';
        },
        getCellDisplayValue() {
          return '__SELECT__:{"options":["aaa","bbb"],"selected":"aa...';
        },
        getCellMeta() {
          return null;
        },
      },
      formulaEngine: {
        evaluateCell(_sheetId, _cellId, _context, options) {
          options.runtimeMeta.displayValue =
            '__SELECT__:{"options":["aaa","bbb"],"selected":"aaa"}';
          return 'aaa';
        },
      },
      readCellComputedValue() {
        return 'aaa';
      },
    });

    const input = createLinkedReportInputElement(app, {
      sheetId: 'sheet-1',
      cellId: 'A1',
      placeholder: 'Choice',
    });

    assert.equal(input.tagName, 'SELECT');
    assert.equal(input.children.length, 2);
    assert.equal(input.children[0].value, 'aaa');
    assert.equal(input.children[0].selected, true);
    assert.equal(input.children[1].value, 'bbb');
  } finally {
    global.document = originalDocument;
  }
});

test('applyLinkedReportInput updates SELECT runtime value without replacing formula source', () => {
  let runtimePatch = null;
  let rendered = false;
  const app = createReportApp({
    storage: {
      getCellValue() {
        return '=SELECT(@region)';
      },
      getCellDisplayValue() {
        return '__SELECT__:{"options":["North","South"],"selected":"South"}';
      },
      getCellMeta() {
        return null;
      },
      setCellRuntimeState(sheetId, cellId, patch) {
        runtimePatch = { sheetId, cellId, patch };
      },
    },
    readCellComputedValue() {
      return 'South';
    },
    renderReportLiveValues() {
      rendered = true;
    },
  });

  applyLinkedReportInput(app, {
    dataset: {
      sheetId: 'sheet-1',
      cellId: 'A1',
    },
    value: 'North',
  });

  assert.equal(runtimePatch.sheetId, 'sheet-1');
  assert.equal(runtimePatch.cellId, 'A1');
  assert.equal(runtimePatch.patch.value, 'North');
  assert.equal(runtimePatch.patch.state, 'resolved');
  assert.equal(runtimePatch.patch.error, '');
  const selectDisplay = parseSelectDisplayValue(runtimePatch.patch.displayValue);
  assert.deepEqual(selectDisplay.options, ['North', 'South']);
  assert.equal(selectDisplay.selected, 'North');
  assert.equal(selectDisplay.selectedValue, 'North');
  assert.equal(rendered, true);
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
        return parseAttachmentSourceValue(raw);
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

test('createLinkedReportFileElement does not render pending generated image as a file preview', () => {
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
          return '=IMAGE("poster")';
        },
        getCellComputedValue() {
          return '__ATTACHMENT__:{"name":"poster.png","type":"image/png","generated":true,"generatedAs":"IMAGE","pending":false,"artifactStatus":"generating","downloadUrl":"/artifacts/original","previewUrl":"/artifacts/original"}';
        },
        getCellDisplayValue() {
          return 'Generating image...';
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
    });

    const shell = createLinkedReportFileElement(app, {
      sheetId: 'sheet-1',
      cellId: 'A1',
      placeholder: 'Select poster',
    });

    assert.equal(shell.className, 'report-file-shell');
    assert.equal(shell.children.length, 1);
    assert.equal(shell.children[0].className, 'report-file-button');
    assert.equal(shell.children[0].textContent, 'Select poster');
  } finally {
    global.document = originalDocument;
  }
});
