import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getAttachmentContentOverlayBody,
} from '../imports/ui/metacell/runtime/attachment-preview-runtime.js';
import { collectAppUiStateSnapshot } from '../imports/ui/metacell/runtime/ui-snapshot-runtime.js';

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
