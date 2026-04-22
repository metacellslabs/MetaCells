import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getAttachmentContentOverlayBody,
  openAttachmentContentPreview,
} from '../imports/ui/metacell/runtime/attachment-preview-runtime.js';
import { collectAppUiStateSnapshot } from '../imports/ui/metacell/runtime/ui-snapshot-runtime.js';
import { getRegisteredMethods, registerMethods } from '../lib/rpc.js';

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
      var raw = String(value || '');
      if (!raw.startsWith('__ATTACHMENT__:')) return null;
      return JSON.parse(raw.slice('__ATTACHMENT__:'.length));
    };

    await openAttachmentContentPreview(app, 'sheet-1', 'B4');

    assert.equal(getAttachmentContentOverlayBody(app), 'Delivery body');
    assert.deepEqual(app.attachmentContentUiState, {
      open: true,
      title: 'Delivery Report.pdf',
      status: 'ready',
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
      var raw = String(value || '');
      if (!raw.startsWith('__ATTACHMENT__:')) return null;
      return JSON.parse(raw.slice('__ATTACHMENT__:'.length));
    };

    await openAttachmentContentPreview(app, 'sheet-1', 'C7');

    assert.equal(getAttachmentContentOverlayBody(app), '# SLA\n\nPurpose section');
    assert.deepEqual(app.attachmentContentUiState, {
      open: true,
      title: 'Delivery Service Level Agreement (SLA).docx',
      status: 'ready',
      bodyVersion: 2,
    });
  } finally {
    registerMethods(previousMethods);
  }
});
