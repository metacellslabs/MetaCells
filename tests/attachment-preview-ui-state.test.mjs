import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatGeneratedXlsxContentPreview,
  getAttachmentContentOverlayBody,
  openAttachmentContentPreview,
  openAttachmentFilePreview,
  setupAttachmentLinkPreview,
} from '../imports/ui/metacell/runtime/attachment-preview-runtime.js';
import { parseAttachmentSourceValue } from '../imports/engine/attachment-source.js';
import { collectAppUiStateSnapshot } from '../imports/ui/metacell/runtime/ui-snapshot-runtime.js';
import { getRegisteredMethods, registerMethods } from '../lib/rpc.js';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;

function restoreDomGlobals() {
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

function installDomGlobals() {
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      scrollX: 0,
      scrollY: 0,
      innerWidth: 1280,
      innerHeight: 720,
    },
  });
}

function createAnchorElement() {
  return {
    contains(node) {
      return node === this;
    },
    closest(selector) {
      if (
        selector ===
        '.embedded-attachment-link.has-preview .embedded-attachment-open[data-preview-url], .attachment-select[data-preview-url]'
      ) {
        return this;
      }
      return null;
    },
    getAttribute(name) {
      if (name === 'data-preview-url') return '/preview.png';
      if (name === 'data-preview-kind') return 'image';
      if (name === 'data-preview-name') return 'Preview.png';
      if (name === 'data-preview-source-url') return '/source.png';
      return '';
    },
    getBoundingClientRect() {
      return {
        left: 100,
        top: 100,
        bottom: 140,
      };
    },
  };
}

function createFloatingPreviewChild(previewRoot) {
  return {
    closest(selector) {
      if (selector === '.floating-attachment-preview') return previewRoot;
      return null;
    },
  };
}

function buildStubApp() {
  return {
    activeSheetId: 'sheet-1',
    attachmentContentUiState: null,
    attachmentContentBody: '',
    attachmentContentBodyVersion: 0,
    floatingAttachmentPreviewUiState: null,
    editorOverlayUiState: null,
    mentionAutocompleteUiState: null,
    formulaAutocompleteUiState: null,
    fullscreenCellId: '',
    fullscreenOverlay: null,
    fullscreenEditMode: 'value',
    fullscreenIsEditing: false,
    fullscreenValueDraft: '',
    fullscreenFormulaDraft: '',
    assistantPanelOpen: false,
    assistantBusy: false,
    displayMode: 'values',
    reportMode: 'edit',
    editingSession: null,
    getWorkbookTabs() {
      return [];
    },
    getVisibleSheetId() {
      return 'sheet-1';
    },
    getEditingOwnerSheetId() {
      return 'sheet-1';
    },
    getSelectionActiveCellId() {
      return '';
    },
    getSelectionAnchorCellId() {
      return '';
    },
    getRawCellValue() {
      return '';
    },
    isReportActive() {
      return false;
    },
  };
}

test.afterEach(() => {
  restoreDomGlobals();
});

test('attachment content body stays outside UI snapshot', () => {
  const app = buildStubApp();
  app.attachmentContentUiState = {
    open: true,
    title: 'brief.txt',
    status: 'ready',
    bodyVersion: 7,
    body: 'should-not-leak',
  };
  app.attachmentContentBody = 'very large externalized preview body';

  const snapshot = collectAppUiStateSnapshot(app);

  assert.deepEqual(snapshot.attachmentContentUi, {
    open: true,
    title: 'brief.txt',
    status: 'ready',
    previewKind: '',
    sheetId: '',
    cellId: '',
    canShare: false,
    bodyVersion: 7,
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot.attachmentContentUi, 'body'),
    false,
  );
});

test('attachment content overlay body is read from detached runtime state', () => {
  const app = buildStubApp();
  app.attachmentContentBody = 'detached body';

  assert.equal(getAttachmentContentOverlayBody(app), 'detached body');
});

test('generated XLSX content preview renders table text instead of internal JSON', () => {
  const body = formatGeneratedXlsxContentPreview(
    JSON.stringify({
      version: 1,
      blocks: [
        {
          rows: [
            [{ value: 'Region' }, { value: 'Revenue' }],
            [{ value: 'North' }, { value: 12.5 }],
          ],
        },
        {
          rows: [[{ value: 'Notes' }]],
        },
      ],
    }),
  );

  assert.equal(body, 'Region\tRevenue\nNorth\t12.5\n\nNotes');
});

test('attachment content preview formats generated XLSX payloads', async () => {
  const app = buildStubApp();
  app.publishUiState = function () {};
  app.storage = {
    getCellValue(sheetId, cellId) {
      assert.equal(sheetId, 'sheet-1');
      assert.equal(cellId, 'H11');
      return (
        '__ATTACHMENT__:' +
        JSON.stringify({
          name: 'report.xlsx',
          type:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          generated: true,
          generatedAs: 'XLSX',
          encoding: 'utf8',
          content: JSON.stringify({
            version: 1,
            blocks: [
              {
                rows: [[{ value: 1 }], [{ value: 2 }]],
              },
            ],
          }),
        })
      );
    },
    getCellComputedValue() {
      return '';
    },
    getCellDisplayValue() {
      return 'report.xlsx';
    },
  };
  app.parseAttachmentSource = function (value) {
    return parseAttachmentSourceValue(value);
  };

  await openAttachmentContentPreview(app, 'sheet-1', 'H11');

  assert.equal(getAttachmentContentOverlayBody(app), '1\n2');
  assert.deepEqual(app.attachmentContentUiState, {
    open: true,
    title: 'report.xlsx',
    status: 'ready',
    previewKind: 'text',
    sheetId: 'sheet-1',
    cellId: 'H11',
    canShare: true,
    bodyVersion: 2,
  });
});

test('HTML attachment content preview is marked for rendered iframe preview', async () => {
  const app = buildStubApp();
  app.publishUiState = function () {};
  app.storage = {
    getCellValue(sheetId, cellId) {
      assert.equal(sheetId, 'sheet-1');
      assert.equal(cellId, 'H12');
      return (
        '__ATTACHMENT__:' +
        JSON.stringify({
          name: 'website.html',
          type: 'text/html; charset=utf-8',
          generated: true,
          generatedAs: 'WEBSITE',
          encoding: 'utf8',
          content:
            '<!doctype html><html><body><main>Rendered website</main></body></html>',
        })
      );
    },
    getCellComputedValue() {
      return '';
    },
    getCellDisplayValue() {
      return 'WEBSITE';
    },
  };
  app.parseAttachmentSource = function (value) {
    return parseAttachmentSourceValue(value);
  };

  await openAttachmentContentPreview(app, 'sheet-1', 'H12');

  assert.match(getAttachmentContentOverlayBody(app), /Rendered website/);
  assert.deepEqual(app.attachmentContentUiState, {
    open: true,
    title: 'website.html',
    status: 'ready',
    previewKind: 'html',
    sheetId: 'sheet-1',
    cellId: 'H12',
    canShare: true,
    bodyVersion: 2,
  });
});

test('attachment content preview prefers artifact text over inline attachment placeholder', async () => {
  const previousMethods = getRegisteredMethods();
  registerMethods({
    'artifacts.get'(artifactId) {
      assert.equal(artifactId, 'art-1');
      return {
        kind: 'text',
        text: 'Delivery body',
      };
    },
  });

  try {
    const app = buildStubApp();
    app.publishUiState = function () {};
    app.storage = {
      getCellValue(sheetId, cellId) {
        assert.equal(sheetId, 'sheet-1');
        assert.equal(cellId, 'B4');
        return '__ATTACHMENT__:{"name":"Delivery Report.pdf","type":"application/pdf","content":"- [Attached file: Delivery Report.pdf]","contentArtifactId":"art-1"}';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return 'Delivery Report.pdf';
      },
    };
    app.parseAttachmentSource = function (value) {
      return parseAttachmentSourceValue(value);
    };

    await openAttachmentContentPreview(app, 'sheet-1', 'B4');

    assert.equal(getAttachmentContentOverlayBody(app), 'Delivery body');
    assert.deepEqual(app.attachmentContentUiState, {
      open: true,
      title: 'Delivery Report.pdf',
      status: 'ready',
      previewKind: 'text',
      sheetId: 'sheet-1',
      cellId: 'B4',
      canShare: true,
      bodyVersion: 2,
    });
  } finally {
    registerMethods(previousMethods);
  }
});

test('attachment content preview prefers artifact text over binary-like inline content', async () => {
  const previousMethods = getRegisteredMethods();
  registerMethods({
    'artifacts.get'(artifactId) {
      assert.equal(artifactId, 'art-docx-1');
      return {
        kind: 'text',
        text: '# SLA\n\nPurpose section',
      };
    },
  });

  try {
    const app = buildStubApp();
    app.publishUiState = function () {};
    app.storage = {
      getCellValue(sheetId, cellId) {
        assert.equal(sheetId, 'sheet-1');
        assert.equal(cellId, 'C7');
        return '__ATTACHMENT__:{"name":"Delivery Service Level Agreement (SLA).docx","type":"application/vnd.openxmlformats-officedocument.wordprocessingml.document","content":"PK\\u0003\\u0004\\u0014\\u0000\\u0006\\u0000\\b\\u0000word/document.xml","contentArtifactId":"art-docx-1"}';
      },
      getCellComputedValue() {
        return '';
      },
      getCellDisplayValue() {
        return 'Delivery Service Level Agreement (SLA).docx';
      },
    };
    app.parseAttachmentSource = function (value) {
      return parseAttachmentSourceValue(value);
    };

    await openAttachmentContentPreview(app, 'sheet-1', 'C7');

    assert.equal(getAttachmentContentOverlayBody(app), '# SLA\n\nPurpose section');
    assert.deepEqual(app.attachmentContentUiState, {
      open: true,
      title: 'Delivery Service Level Agreement (SLA).docx',
      status: 'ready',
      previewKind: 'text',
      sheetId: 'sheet-1',
      cellId: 'C7',
      canShare: true,
      bodyVersion: 2,
    });
  } finally {
    registerMethods(previousMethods);
  }
});

test('attachment file preview ignores generated artifacts that are still generating', () => {
  const app = buildStubApp();
  app.publishUiState = function () {};
  app.storage = {
    getCellValue(sheetId, cellId) {
      assert.equal(sheetId, 'sheet-1');
      assert.equal(cellId, 'P5');
      return '__ATTACHMENT__:{"name":"jumping-cat.mp4","type":"video/mp4","generated":true,"generatedAs":"VIDEO","pending":false,"artifactStatus":"generating","downloadUrl":"/artifacts/video","previewUrl":"/artifacts/video"}';
    },
    getCellComputedValue() {
      return '';
    },
    getCellDisplayValue() {
      return 'Generating video...';
    },
  };
  app.parseAttachmentSource = function (value) {
    return parseAttachmentSourceValue(value);
  };

  openAttachmentFilePreview(app, 'sheet-1', 'P5', null);

  assert.equal(app.floatingAttachmentPreviewUiState, null);
});

test('attachment hover preview stays open when pointer moves from anchor into preview surface', () => {
  installDomGlobals();
  const app = buildStubApp();
  app.publishUiState = function () {};
  const anchor = createAnchorElement();
  const previewRoot = {
    contains(node) {
      return node === this;
    },
    closest(selector) {
      if (selector === '.floating-attachment-preview') return this;
      return null;
    },
  };
  const previewChild = createFloatingPreviewChild(previewRoot);

  setupAttachmentLinkPreview(app);
  app.attachmentPreviewAnchor = anchor;
  app.floatingAttachmentPreviewUiState = {
    open: true,
    left: 80,
    top: 40,
    previewUrl: '/preview.png',
    sourceUrl: '/source.png',
    previewKind: 'image',
    previewName: 'Preview.png',
  };

  app.handleAttachmentPreviewMouseOut({
    target: anchor,
    relatedTarget: previewChild,
  });

  assert.deepEqual(app.floatingAttachmentPreviewUiState, {
    open: true,
    left: 80,
    top: 40,
    previewUrl: '/preview.png',
    sourceUrl: '/source.png',
    previewKind: 'image',
    previewName: 'Preview.png',
  });
});

test('attachment hover preview tolerates the gap between anchor and preview surface', async () => {
  installDomGlobals();
  const app = buildStubApp();
  app.publishUiState = function () {};
  const anchor = createAnchorElement();
  const previewRoot = {
    contains(node) {
      return node === this;
    },
    closest(selector) {
      if (selector === '.floating-attachment-preview') return this;
      return null;
    },
  };
  const previewChild = createFloatingPreviewChild(previewRoot);

  setupAttachmentLinkPreview(app);
  app.attachmentPreviewAnchor = anchor;
  app.floatingAttachmentPreviewUiState = {
    open: true,
    left: 80,
    top: 40,
    previewUrl: '/preview.png',
    sourceUrl: '/source.png',
    previewKind: 'image',
    previewName: 'Preview.png',
  };

  app.handleAttachmentPreviewMouseOut({
    target: anchor,
    relatedTarget: null,
  });

  assert.ok(app.attachmentPreviewHideTimer);
  assert.equal(app.floatingAttachmentPreviewUiState.open, true);

  app.handleAttachmentPreviewMouseOver({
    target: previewChild,
  });

  assert.equal(app.attachmentPreviewHideTimer, null);
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(app.floatingAttachmentPreviewUiState.open, true);
});

test('attachment hover preview closes when pointer leaves preview surface entirely', async () => {
  installDomGlobals();
  const app = buildStubApp();
  app.publishUiState = function () {};
  const anchor = createAnchorElement();
  const previewRoot = {
    contains(node) {
      return node === this;
    },
    closest(selector) {
      if (selector === '.floating-attachment-preview') return this;
      return null;
    },
  };
  const previewChild = createFloatingPreviewChild(previewRoot);

  setupAttachmentLinkPreview(app);
  app.attachmentPreviewAnchor = anchor;
  app.floatingAttachmentPreviewUiState = {
    open: true,
    left: 80,
    top: 40,
    previewUrl: '/preview.png',
    sourceUrl: '/source.png',
    previewKind: 'image',
    previewName: 'Preview.png',
  };

  app.handleAttachmentPreviewMouseOut({
    target: previewChild,
    relatedTarget: null,
  });

  assert.ok(app.attachmentPreviewHideTimer);
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(app.floatingAttachmentPreviewUiState, null);
  assert.equal(app.attachmentPreviewAnchor, null);
});
