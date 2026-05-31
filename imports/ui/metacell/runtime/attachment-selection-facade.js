import {
  setPendingAttachmentCell,
  setResolvedAttachmentCell,
} from './attachment-cell-facade.js';
import { ensureAttachFileInputBinding } from './attachment-picker-facade.js';
import {
  buildSelectiveTargetCellIds,
  requestRecompute,
} from './command-recompute-facade.js';
import {
  RUNTIME_STATUS_CODES,
  runtimeStatusText,
} from '../../../lib/cell-state.js';

function normalizeRenderMode(renderMode) {
  var mode = String(renderMode || '').toLowerCase();
  return mode === 'report' ? 'report' : 'sheet';
}

function createPendingAttachmentRequestId() {
  if (
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return String(globalThis.crypto.randomUUID());
  }
  return (
    String(Date.now()) +
    ':' +
    Math.random().toString(36).slice(2) +
    ':' +
    Math.random().toString(36).slice(2)
  );
}

export function clearAttachmentToPlaceholder(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  var sheetId = String(opts.sheetId || '').trim();
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  setResolvedAttachmentCell(app, {
    sheetId: sheetId,
    cellId: cellId,
    payload: {
      name: '',
      type: '',
      content: '',
      contentArtifactId: '',
      binaryArtifactId: '',
      downloadUrl: '',
      previewUrl: '',
      statusText: '',
      error: '',
      pending: false,
      converting: false,
    },
    withHistory: opts.withHistory === true,
    clearComputed: opts.clearComputed === true,
    renderMode: normalizeRenderMode(opts.renderMode),
  });
  requestRecompute(app, {
    reason: 'attachment-clear',
    localMutation: true,
    computeOptions: {
      bypassPendingEdit: true,
      skipExpectedRevision: true,
      targetCellIds: buildSelectiveTargetCellIds(app, [cellId], {
        sheetId: sheetId,
      }),
    },
  });
  return true;
}

export function startAttachmentSelectionFromSource(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  if (app.pendingAttachmentContext) return false;
  var sheetId = String(opts.sheetId || '').trim();
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var renderMode = normalizeRenderMode(opts.renderMode);
  var attachFileInput = ensureAttachFileInputBinding(app);
  if (!attachFileInput) return false;

  var previousValue = String(
    Object.prototype.hasOwnProperty.call(opts, 'previousValue')
      ? opts.previousValue
      : app.storage.getCellValue(sheetId, cellId) || '',
  );
  var startedAt = new Date().toISOString();
  var attachmentRequestId = String(
    opts.attachmentRequestId || createPendingAttachmentRequestId(),
  ).trim();

  var pickerToken = String(Date.now()) + ':' + Math.random().toString(36).slice(2);
  app.pendingAttachmentContext = {
    sheetId: sheetId,
    cellId: cellId,
    previousValue: previousValue,
    renderMode: renderMode,
    startedAt: startedAt,
    attachmentRequestId: attachmentRequestId,
    pickerToken: pickerToken,
  };
  app.pendingAttachmentPickerState = {
    token: pickerToken,
    changeSeen: false,
  };

  if (opts.showPendingPlaceholder !== false) {
    setPendingAttachmentCell(app, {
      sheetId: sheetId,
      cellId: cellId,
      payload: {
        statusText: runtimeStatusText(RUNTIME_STATUS_CODES.CHOOSE_FILE),
        startedAt: startedAt,
        sheetDocumentId: String((app && app.sheetDocumentId) || ''),
        sheetId: sheetId,
        cellId: cellId,
        attachmentRequestId: attachmentRequestId,
        pending: true,
      },
      renderMode: renderMode,
      withHistory: opts.withHistory === true,
      clearComputed: opts.clearComputed === true,
    });
  }

  attachFileInput.value = '';
  attachFileInput.click();
  return true;
}
