import { rpc } from '../../../../lib/rpc-client.js';
import { normalizeAttachmentThumbnails } from '../../../lib/attachment-thumbnails.js';
import {
  buildSelectiveTargetCellIds,
  requestRecompute,
} from './command-recompute-facade.js';
import {
  canPreviewAttachmentFile,
  openAttachmentContentPreview,
  openAttachmentFilePreview,
} from './attachment-preview-runtime.js';
import {
  buildAttachmentHref,
  getAttachmentDisplayLabel,
} from './attachment-render-runtime.js';
import {
  resolveCellAttachment,
  restoreAttachmentCellSource,
  setPendingAttachmentCell,
  setResolvedAttachmentCell,
} from './attachment-cell-facade.js';
import {
  clearAttachmentToPlaceholder,
  startAttachmentSelectionFromSource,
} from './attachment-selection-facade.js';
import { ensureAttachFileInputBinding } from './attachment-picker-facade.js';
import { applyComputedCellRender } from './compute-render-runtime.js';
import { isAttachmentFormulaRaw } from './attachment-formula-runtime.js';
import { notifyRuntimeError } from './app-notification-runtime.js';
import {
  ensureGridCellChrome,
  getDirectGridCellChild,
} from './grid-cell-runtime.js';
import {
  ARTIFACT_LIFECYCLES,
  RUNTIME_STATUS_CODES,
  getAttachmentLifecycle,
  runtimeStatusText,
} from '../../../lib/cell-state.js';

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

var ATTACHMENT_RPC_TIMEOUT_MS = 185000;

function buildAttachmentQueueMeta(app, ctx) {
  var sourceApp = app && typeof app === 'object' ? app : {};
  var sourceCtx = ctx && typeof ctx === 'object' ? ctx : {};
  var sheetDocumentId = String(sourceApp.sheetDocumentId || '').trim();
  var activeSheetId = String(sourceCtx.sheetId || '').trim();
  var sourceCellId = String(sourceCtx.cellId || '').toUpperCase().trim();
  if (!sheetDocumentId || !activeSheetId || !sourceCellId) return null;
  var cellMeta =
    sourceApp && typeof sourceApp.getCellMeta === 'function'
      ? sourceApp.getCellMeta(sourceCellId)
      : null;
  var aiMeta = cellMeta && cellMeta.ai && typeof cellMeta.ai === 'object'
    ? cellMeta.ai
    : null;
  var sourceVersion = 0;
  try {
    if (
      sourceApp.storage &&
      typeof sourceApp.storage.getCellVersionInfo === 'function'
    ) {
      var versionInfo = sourceApp.storage.getCellVersionInfo(
        activeSheetId,
        sourceCellId,
      );
      sourceVersion =
        Number(versionInfo && versionInfo.sourceVersion) ||
        Number(versionInfo && versionInfo.version) ||
        0;
    }
  } catch (e) {
    sourceVersion = 0;
  }
  return {
    sheetDocumentId: sheetDocumentId,
    activeSheetId: activeSheetId,
    sourceCellId: sourceCellId,
    sourceVersion: sourceVersion,
    attachmentRequestId: String(sourceCtx.attachmentRequestId || '').trim(),
    providerId: String((aiMeta && aiMeta.providerId) || '').trim(),
    modelId: String((aiMeta && aiMeta.modelId) || '').trim(),
  };
}

function isImageAttachmentWithoutContent(attachment) {
  var source = attachment && typeof attachment === 'object' ? attachment : {};
  return (
    String(source.type || '').toLowerCase().indexOf('image/') === 0 &&
    !!String(source.binaryArtifactId || '').trim() &&
    !String(source.content || '').trim() &&
    !String(source.contentArtifactId || '').trim()
  );
}

function createAttachmentRequestId() {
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

function withClientTimeout(promise, timeoutMs, errorMessage) {
  var settled = false;
  return Promise.race([
    Promise.resolve(promise).then(function (value) {
      settled = true;
      return value;
    }),
    new Promise(function (_, reject) {
      setTimeout(function () {
        if (settled) return;
        reject(new Error(String(errorMessage || 'Request timed out')));
      }, Math.max(1000, Number(timeoutMs) || ATTACHMENT_RPC_TIMEOUT_MS));
    }),
  ]);
}

function getAttachmentDisplayValue(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  var attachment = app.parseAttachmentSource(raw);
  if (!attachment) return raw;
  return getAttachmentDisplayLabel(attachment);
}

function isFormulaAttachmentPreviewRaw(rawValue) {
  return isAttachmentFormulaRaw(rawValue);
}

function syncActiveAttachmentValue(app, cellId, rawValue) {
  if (String(app.activeCellId || '') !== String(cellId || '').toUpperCase()) {
    return;
  }
  var displayValue = getAttachmentDisplayValue(app, rawValue);
  app.syncActiveEditorValue(displayValue);
}

function refreshAttachmentUi(app, sheetId) {
  if (!app) return;
  var visibleSheetId = getVisibleSheetId(app);
  var targetSheetId = String(sheetId || visibleSheetId || '');
  if (
    targetSheetId &&
    visibleSheetId === targetSheetId &&
    typeof app.renderCurrentSheetFromStorage === 'function'
  ) {
    app.renderCurrentSheetFromStorage();
    return;
  }
  if (typeof app.renderReportLiveValues === 'function') {
    app.renderReportLiveValues(true);
  }
}

function forceRenderAttachmentCell(app, sheetId, cellId) {
  if (!app || !cellId) return;
  var targetSheetId = String(sheetId || getVisibleSheetId(app) || '');
  var targetCellId = String(cellId || '').toUpperCase();
  if (!targetSheetId || !targetCellId) return;
  if (getVisibleSheetId(app) !== targetSheetId) return;
  var input =
    typeof app.getCellInput === 'function'
      ? app.getCellInput(targetCellId)
      : app.inputById
      ? app.inputById[targetCellId]
        : null;
  if (!input) return;
  if (input.parentElement) {
    input.parentElement.removeAttribute('data-render-signature');
  }
  if (
    app.cellContentStore &&
    typeof app.cellContentStore.resetCell === 'function'
  ) {
    app.cellContentStore.resetCell(targetCellId);
  }
  var raw = app.storage.getCellValue(targetSheetId, targetCellId);
  var attachment = app.parseAttachmentSource(raw);
  if (input.parentElement && attachment) {
    ensureGridCellChrome(input.parentElement, input);
    var directOutput = getDirectGridCellChild(input.parentElement, 'cell-output');
    if (directOutput) {
      directOutput.innerHTML = app.grid.renderAttachmentValue(attachment);
    }
  }
  try {
    applyComputedCellRender(app, input, {
      showFormulas: app.displayMode === 'formulas',
      raw: raw,
      storedDisplay: app.storage.getCellDisplayValue(targetSheetId, targetCellId),
      storedComputed: app.storage.getCellComputedValue(targetSheetId, targetCellId),
      cellState: app.storage.getCellState(targetSheetId, targetCellId),
      errorHint: app.storage.getCellError(targetSheetId, targetCellId),
      generatedBy: app.storage.getGeneratedCellSource(targetSheetId, targetCellId),
    });
  } catch (_error) {}
}

function flushAttachmentPersistence(app) {
  if (
    !app ||
    !app.syncController ||
    typeof app.syncController.dispatch !== 'function'
  ) {
    return;
  }
  app.syncController.dispatch({ type: 'SAVE_TIMER_FIRED' });
}

function revealAttachmentCell(app, sheetId, cellId) {
  if (!app || !app.grid) return;
  var targetSheetId = String(sheetId || '');
  var targetCellId = String(cellId || '').toUpperCase();
  if (!targetSheetId || !targetCellId) return;
  if (getVisibleSheetId(app) !== targetSheetId) return;
  var input =
    typeof app.getCellInput === 'function'
      ? app.getCellInput(targetCellId)
      : app.inputById
        ? app.inputById[targetCellId]
        : null;
  if (!input || typeof app.grid.setEditing !== 'function') return;
  app.grid.setEditing(input, false);
}

function getClipboardFile(clipboardData) {
  if (!clipboardData) return null;
  var items = clipboardData.items;
  if (items && typeof items.length === 'number') {
    for (var index = 0; index < items.length; index++) {
      var item = items[index];
      if (!item || item.kind !== 'file' || typeof item.getAsFile !== 'function') {
        continue;
      }
      var file = item.getAsFile();
      if (file) return file;
    }
  }
  var files = clipboardData.files;
  if (files && typeof files.length === 'number' && files.length > 0) {
    return files[0] || null;
  }
  return null;
}

function hasClipboardFileSignal(clipboardData) {
  if (!clipboardData) return false;
  if (
    clipboardData.files &&
    typeof clipboardData.files.length === 'number' &&
    clipboardData.files.length > 0
  ) {
    return true;
  }
  var types = clipboardData.types;
  if (!types || typeof types.length !== 'number') return false;
  for (var index = 0; index < types.length; index++) {
    var type = String(types[index] || '').toLowerCase();
    if (
      type === 'files' ||
      type === 'text/uri-list' ||
      type === 'public.file-url'
    ) {
      return true;
    }
  }
  return false;
}

function getClipboardFileUrl(clipboardData) {
  if (!clipboardData || typeof clipboardData.getData !== 'function') return '';
  var uriList = String(clipboardData.getData('text/uri-list') || '').trim();
  if (uriList) {
    var lines = uriList
      .split(/\r?\n/)
      .map(function (line) {
        return String(line || '').trim();
      })
      .filter(function (line) {
        return !!line && line.charAt(0) !== '#';
      });
    if (lines.length) return lines[0];
  }
  return String(clipboardData.getData('public.file-url') || '').trim();
}

function inferAttachmentNameFromUrl(fileUrl) {
  var value = String(fileUrl || '').trim();
  if (!value) return '';
  try {
    var normalized = value.replace(/^file:\/\//i, '');
    var lastSegment = normalized.split(/[\\/]/).pop() || '';
    return decodeURIComponent(String(lastSegment || '').trim());
  } catch (_error) {
    var fallback = value.split(/[\\/]/).pop() || '';
    return String(fallback || '').trim();
  }
}

function readClipboardFileFallback() {
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
      return Promise.resolve(null);
    }
    return navigator.clipboard.read().then(function (items) {
      var list = Array.isArray(items) ? items : [];
      for (var itemIndex = 0; itemIndex < list.length; itemIndex++) {
        var item = list[itemIndex];
        var itemTypes = Array.isArray(item && item.types) ? item.types : [];
        for (var typeIndex = 0; typeIndex < itemTypes.length; typeIndex++) {
          var type = String(itemTypes[typeIndex] || '').toLowerCase();
          if (!type || type.indexOf('image/') === 0 || type === 'application/pdf') {
            return item.getType(itemTypes[typeIndex]).then(function (blob) {
              if (!blob) return null;
              var fallbackType = String(blob.type || 'application/octet-stream');
              var extension =
                fallbackType.indexOf('image/png') === 0
                  ? '.png'
                  : fallbackType.indexOf('image/jpeg') === 0
                    ? '.jpg'
                    : fallbackType.indexOf('application/pdf') === 0
                      ? '.pdf'
                      : '';
              var fileName = 'Pasted file' + extension;
              try {
                return new File([blob], fileName, { type: fallbackType });
              } catch (error) {
                blob.name = fileName;
                return blob;
              }
            });
          }
        }
      }
      return null;
    }).catch(function () {
      return null;
    });
  } catch (error) {
    return Promise.resolve(null);
  }
}

export async function applyAttachmentFileToCell(app, ctx, file) {
  if (!app || !ctx || !file) return false;
  try {
    var startedAt = String(
      ctx.startedAt || new Date().toISOString(),
    ).trim();
    ctx.startedAt = startedAt;
    var attachmentRequestId = String(
      ctx.attachmentRequestId || createAttachmentRequestId(),
    ).trim();
    ctx.attachmentRequestId = attachmentRequestId;
    setPendingAttachmentCell(app, {
      sheetId: ctx.sheetId,
      cellId: ctx.cellId,
      payload: {
        name: file.name || 'Attached file',
        type: file.type || '',
        statusText: runtimeStatusText(RUNTIME_STATUS_CODES.CONVERTING_FILE),
        error: '',
        startedAt: startedAt,
        sheetDocumentId: String((app && app.sheetDocumentId) || ''),
        sheetId: String((ctx && ctx.sheetId) || ''),
        cellId: String((ctx && ctx.cellId) || '').toUpperCase(),
        attachmentRequestId: attachmentRequestId,
        pending: true,
        converting: true,
      },
    });
    syncActiveAttachmentValue(
      app,
      ctx.cellId,
      app.storage.getCellValue(ctx.sheetId, ctx.cellId),
    );
    revealAttachmentCell(app, ctx.sheetId, ctx.cellId);
    refreshAttachmentUi(app, ctx.sheetId);

    var base64 = await file.arrayBuffer().then(function (buffer) {
      return arrayBufferToBase64(app, buffer);
    }).catch(function (error) {
      var message = String(error && error.message ? error.message : error || '');
      if (
        String(error && error.name || '').trim() === 'NotReadableError' ||
        /requested file could not be read|permission problems/i.test(message)
      ) {
        throw new Error(
          'The selected file could not be read. Re-select the file and try again. If it is in iCloud, Downloads, or another protected folder, copy it to a local folder first.',
        );
      }
      throw error;
    });
    var extracted = await readAttachedFileContent(app, file, base64, ctx);
    if (
      extracted &&
      typeof extracted === 'object' &&
      extracted.accepted === true
    ) {
      forceRenderAttachmentCell(app, ctx.sheetId, ctx.cellId);
      refreshAttachmentUi(app, ctx.sheetId);
      return true;
    }
    setResolvedAttachmentCell(app, {
      sheetId: ctx.sheetId,
      cellId: ctx.cellId,
      payload: {
        name: file.name || 'Attached file',
        type: file.type || '',
        content: extracted && extracted.content,
        contentArtifactId: extracted && extracted.contentArtifactId,
        binaryArtifactId: extracted && extracted.binaryArtifactId,
        downloadUrl: extracted && extracted.downloadUrl,
        previewUrl: extracted && extracted.previewUrl,
        ...(normalizeAttachmentThumbnails(extracted && extracted.thumbnails)
          ? { thumbnails: normalizeAttachmentThumbnails(extracted && extracted.thumbnails) }
          : {}),
        info: extracted && extracted.info,
        statusText: '',
        error: '',
        startedAt: '',
        sheetDocumentId: String((app && app.sheetDocumentId) || ''),
        sheetId: String((ctx && ctx.sheetId) || ''),
        cellId: String((ctx && ctx.cellId) || '').toUpperCase(),
        attachmentRequestId: '',
        pending: false,
        converting: false,
      },
    });
    flushAttachmentPersistence(app);
    requestRecompute(app, {
      reason: 'attachment',
      localMutation: true,
      computeOptions: {
        bypassPendingEdit: true,
        skipExpectedRevision: true,
        forceRefreshAI: true,
        targetCellIds: buildSelectiveTargetCellIds(app, [ctx.cellId], {
          sheetId: ctx.sheetId,
        }),
      },
    });
    syncActiveAttachmentValue(
      app,
      ctx.cellId,
      app.storage.getCellValue(ctx.sheetId, ctx.cellId),
    );
    revealAttachmentCell(app, ctx.sheetId, ctx.cellId);
    forceRenderAttachmentCell(app, ctx.sheetId, ctx.cellId);
    refreshAttachmentUi(app, ctx.sheetId);
    return true;
  } catch (error) {
    console.error('[attachment] applyAttachmentFileToCell.failed', {
      sheetId: String(ctx && ctx.sheetId || ''),
      cellId: String(ctx && ctx.cellId || ''),
      fileName: String(file && file.name || ''),
      fileType: String(file && file.type || ''),
      message: error && error.message ? error.message : String(error),
    });
    restoreAttachmentCellSource(app, {
      sheetId: ctx.sheetId,
      cellId: ctx.cellId,
      rawValue: ctx.previousValue,
    });
    syncActiveAttachmentValue(app, ctx.cellId, ctx.previousValue);
    revealAttachmentCell(app, ctx.sheetId, ctx.cellId);
    refreshAttachmentUi(app, ctx.sheetId);
    notifyRuntimeError(error, 'Failed to read file');
    return false;
  }
}

async function applyAttachmentResultToCell(app, ctx, result) {
  if (!app || !ctx || !result) return false;
  var thumbnails = normalizeAttachmentThumbnails(result && result.thumbnails);
  setResolvedAttachmentCell(app, {
    sheetId: ctx.sheetId,
    cellId: ctx.cellId,
    payload: {
      name: result && result.name,
      type: result && result.type,
      content: result && result.content,
      contentArtifactId: result && result.contentArtifactId,
      binaryArtifactId: result && result.binaryArtifactId,
      downloadUrl: result && result.downloadUrl,
      previewUrl: result && result.previewUrl,
      ...(thumbnails ? { thumbnails: thumbnails } : {}),
      info: result && result.info,
      statusText: '',
      error: '',
      startedAt: '',
      sheetDocumentId: String((app && app.sheetDocumentId) || ''),
      sheetId: String((ctx && ctx.sheetId) || ''),
      cellId: String((ctx && ctx.cellId) || '').toUpperCase(),
      attachmentRequestId: '',
      pending: false,
      converting: false,
    },
  });
  flushAttachmentPersistence(app);
  requestRecompute(app, {
    reason: 'attachment',
    localMutation: true,
    computeOptions: {
      bypassPendingEdit: true,
      skipExpectedRevision: true,
      forceRefreshAI: true,
      targetCellIds: buildSelectiveTargetCellIds(app, [ctx.cellId], {
        sheetId: ctx.sheetId,
      }),
    },
  });
  syncActiveAttachmentValue(
    app,
    ctx.cellId,
    app.storage.getCellValue(ctx.sheetId, ctx.cellId),
  );
  revealAttachmentCell(app, ctx.sheetId, ctx.cellId);
  forceRenderAttachmentCell(app, ctx.sheetId, ctx.cellId);
  refreshAttachmentUi(app, ctx.sheetId);
  return true;
}

export async function refreshImageAttachmentDescription(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  var sheetId = String(opts.sheetId || getVisibleSheetId(app) || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var attachment = resolveCellAttachment(app, sheetId, cellId);
  if (!isImageAttachmentWithoutContent(attachment)) return false;
  var result = await withClientTimeout(
    rpc('files.describeImageAttachment', String(attachment.binaryArtifactId || ''), {
      queueMeta: buildAttachmentQueueMeta(app, {
        sheetId: sheetId,
        cellId: cellId,
      }),
    }),
    ATTACHMENT_RPC_TIMEOUT_MS,
    'Image description timed out',
  );
  await applyAttachmentResultToCell(
    app,
    {
      sheetId: sheetId,
      cellId: cellId,
    },
    {
      ...(attachment || {}),
      ...(result && typeof result === 'object' ? result : {}),
    },
  );
  return true;
}

export function prepareActiveCellAttachmentSelection(app) {
  if (!app) return false;
  var cellId = '';
  if (typeof app.getSelectionActiveCellId === 'function') {
    cellId = String(app.getSelectionActiveCellId() || '').toUpperCase();
  }
  if (!cellId && app.activeInput && app.activeInput.id) {
    cellId = String(app.activeInput.id || '').toUpperCase();
  }
  if (!cellId) {
    cellId = String(app.activeCellId || '').toUpperCase();
  }
  var visibleSheetId = getVisibleSheetId(app);
  if (!app.hasSingleSelectedCell() || !cellId) return false;
  var previousValue = app.getRawCellValue(cellId);
  var started = startAttachmentSelectionFromSource(app, {
    sheetId: visibleSheetId,
    cellId: cellId,
    previousValue: String(previousValue == null ? '' : previousValue),
    showPendingPlaceholder: !resolveCellAttachment(app, visibleSheetId, cellId),
    renderMode: 'sheet',
  });
  if (!started) return false;
  syncActiveAttachmentValue(
    app,
    cellId,
    app.storage.getCellValue(visibleSheetId, cellId),
  );
  revealAttachmentCell(app, visibleSheetId, cellId);
  forceRenderAttachmentCell(app, visibleSheetId, cellId);
  refreshAttachmentUi(app, visibleSheetId);
  return true;
}

export async function commitPendingAttachmentSelection(app, file) {
  if (!app) return false;
  var ctx = app.pendingAttachmentContext;
  app.pendingAttachmentContext = null;
  app.pendingAttachmentPickerState = null;
  if (!ctx) return false;
  if (!file) {
    restoreAttachmentCellSource(app, {
      sheetId: ctx.sheetId,
      cellId: ctx.cellId,
      rawValue: ctx.previousValue,
      renderMode: String(ctx.renderMode || ''),
    });
    syncActiveAttachmentValue(app, ctx.cellId, ctx.previousValue);
    revealAttachmentCell(app, ctx.sheetId, ctx.cellId);
    refreshAttachmentUi(app, ctx.sheetId);
    return false;
  }
  return applyAttachmentFileToCell(app, ctx, file);
}

export function arrayBufferToBase64(app, buffer) {
  var bytes = new Uint8Array(buffer || new ArrayBuffer(0));
  var chunkSize = 0x8000;
  var binary = '';
  for (var i = 0; i < bytes.length; i += chunkSize) {
    var chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return window.btoa(binary);
}

export function readAttachedFileContent(app, file, preparedBase64, ctx) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    return Promise.reject(new Error('Failed to read file'));
  }
  var base64Promise =
    typeof preparedBase64 === 'string' && preparedBase64
      ? Promise.resolve(preparedBase64)
      : file.arrayBuffer().then(function (buffer) {
          return arrayBufferToBase64(app, buffer);
        });
  return base64Promise
    .then(function (base64) {
      var rpcMethod = buildAttachmentQueueMeta(app, ctx)
        ? 'files.extractContentAccepted'
        : 'files.extractContent';
      return withClientTimeout(
        rpc(
          rpcMethod,
          String(file.name || 'Attached file'),
          String(file.type || ''),
          base64,
          {
            queueMeta: buildAttachmentQueueMeta(app, ctx),
          },
        ),
        ATTACHMENT_RPC_TIMEOUT_MS,
        'File conversion timed out',
      );
    })
    .then(function (result) {
      if (result && typeof result === 'object' && result.accepted === true) {
        return {
          accepted: true,
          jobId: String(result.jobId || ''),
        };
      }
      return {
        content: String(result && result.content != null ? result.content : ''),
        contentArtifactId: String((result && result.contentArtifactId) || ''),
        binaryArtifactId: String((result && result.binaryArtifactId) || ''),
        downloadUrl: String((result && result.downloadUrl) || ''),
        previewUrl: String((result && result.previewUrl) || ''),
        thumbnails: normalizeAttachmentThumbnails(result && result.thumbnails),
        info: String((result && result.info) || ''),
      };
    });
}

export function handleAttachmentPaste(app, input, clipboardData) {
  if (!app || !input) return false;
  var cellId = String(input.id || '').toUpperCase();
  var visibleSheetId = getVisibleSheetId(app);
  if (!cellId || !visibleSheetId) return false;
  var previousValue = app.getRawCellValue(cellId);
  var ctx = {
    sheetId: visibleSheetId,
    cellId: cellId,
    previousValue: String(previousValue == null ? '' : previousValue),
  };
  var file = getClipboardFile(clipboardData);
  if (file) {
    void applyAttachmentFileToCell(app, ctx, file);
    return true;
  }
  var fileUrl = getClipboardFileUrl(clipboardData);
  if (fileUrl) {
    var inferredName = inferAttachmentNameFromUrl(fileUrl);
    var attachmentRequestId = createAttachmentRequestId();
    ctx.attachmentRequestId = attachmentRequestId;
    setPendingAttachmentCell(app, {
      sheetId: ctx.sheetId,
      cellId: ctx.cellId,
      payload: {
        name: inferredName || 'Attached file',
        statusText: runtimeStatusText(RUNTIME_STATUS_CODES.CONVERTING_FILE),
        error: '',
        startedAt: new Date().toISOString(),
        sheetDocumentId: String((app && app.sheetDocumentId) || ''),
        sheetId: String((ctx && ctx.sheetId) || ''),
        cellId: String((ctx && ctx.cellId) || '').toUpperCase(),
        attachmentRequestId: attachmentRequestId,
        pending: true,
        converting: true,
      },
    });
    syncActiveAttachmentValue(
      app,
      ctx.cellId,
      app.storage.getCellValue(ctx.sheetId, ctx.cellId),
    );
    revealAttachmentCell(app, ctx.sheetId, ctx.cellId);
    forceRenderAttachmentCell(app, ctx.sheetId, ctx.cellId);
    refreshAttachmentUi(app, ctx.sheetId);
    void withClientTimeout(
      rpc('files.extractContentFromPathAccepted', fileUrl, {
        queueMeta: buildAttachmentQueueMeta(app, ctx),
      }),
      ATTACHMENT_RPC_TIMEOUT_MS,
      'File conversion timed out',
    )
      .then(function (result) {
        if (!result) return false;
        if (result && typeof result === 'object' && result.accepted === true) {
          forceRenderAttachmentCell(app, ctx.sheetId, ctx.cellId);
          refreshAttachmentUi(app, ctx.sheetId);
          return true;
        }
        return applyAttachmentResultToCell(app, ctx, result);
      })
      .catch(function () {
        restoreAttachmentCellSource(app, {
          sheetId: ctx.sheetId,
          cellId: ctx.cellId,
          rawValue: ctx.previousValue,
        });
        syncActiveAttachmentValue(app, ctx.cellId, ctx.previousValue);
        revealAttachmentCell(app, ctx.sheetId, ctx.cellId);
        forceRenderAttachmentCell(app, ctx.sheetId, ctx.cellId);
        refreshAttachmentUi(app, ctx.sheetId);
      });
    return true;
  }
  if (!hasClipboardFileSignal(clipboardData)) return false;
  void readClipboardFileFallback().then(function (fallbackFile) {
    if (!fallbackFile) return;
    return applyAttachmentFileToCell(app, ctx, fallbackFile);
  });
  return true;
}

export function pasteAttachmentFromSystemClipboard(app, input) {
  if (!app || !input) return Promise.resolve(false);
  var cellId = String(input.id || '').toUpperCase();
  var visibleSheetId = getVisibleSheetId(app);
  if (!cellId || !visibleSheetId) return Promise.resolve(false);
  var previousValue = app.getRawCellValue(cellId);
  var ctx = {
    sheetId: visibleSheetId,
    cellId: cellId,
    previousValue: String(previousValue == null ? '' : previousValue),
  };
  return readClipboardFileFallback().then(function (file) {
    if (!file) return false;
    return applyAttachmentFileToCell(app, ctx, file).then(function () {
      return true;
    });
  });
}

function isCellInspectorSidebarOpen() {
  return !!(
    typeof document !== 'undefined' &&
    typeof document.querySelector === 'function' &&
    document.querySelector('.cell-inspector-sidebar.is-open')
  );
}

export function setupAttachmentUploadControls(app) {
  app.syncAttachButtonState();

  if (app.table) {
    app.table.addEventListener('click', function (e) {
      var contentPreviewButton =
        e.target && e.target.closest
          ? e.target.closest(
              '.attachment-content-preview, .generated-attachment-content-preview',
            )
          : null;
      var downloadLink =
        e.target && e.target.closest
          ? e.target.closest('.attachment-download')
          : null;
      var selectButton =
        e.target && e.target.closest
          ? e.target.closest('.attachment-select')
          : null;
      var removeButton =
        e.target && e.target.closest
          ? e.target.closest('.attachment-remove')
          : null;
      if (contentPreviewButton) {
        var previewTd =
          e.target && e.target.closest ? e.target.closest('td') : null;
        var previewInput = previewTd
          ? previewTd.querySelector('.cell-anchor-input')
          : null;
        if (!previewInput) return;
        e.preventDefault();
        e.stopPropagation();
        openAttachmentContentPreview(
          app,
          getVisibleSheetId(app),
          String(previewInput.id || '').toUpperCase(),
        );
        return;
      }
      if (downloadLink) {
        e.stopPropagation();
        return;
      }
      if (!selectButton && !removeButton) return;
      var td = e.target && e.target.closest ? e.target.closest('td') : null;
      var input = td ? td.querySelector('.cell-anchor-input') : null;
      if (!input) return;
      e.preventDefault();
      e.stopPropagation();
      app.setActiveInput(input);
      if (removeButton) {
        var visibleSheetId = getVisibleSheetId(app);
        var removeCellId = String(input.id || '').toUpperCase();
        clearAttachmentToPlaceholder(app, {
          sheetId: visibleSheetId,
          cellId: removeCellId,
          withHistory: true,
          clearComputed: true,
          renderMode: 'sheet',
        });
        syncActiveAttachmentValue(
          app,
          input.id,
          app.storage.getCellValue(visibleSheetId, removeCellId),
        );
        revealAttachmentCell(app, visibleSheetId, removeCellId);
        forceRenderAttachmentCell(app, visibleSheetId, removeCellId);
        refreshAttachmentUi(app, visibleSheetId);
        if (typeof app.renderCurrentSheetFromStorage === 'function') {
          app.renderCurrentSheetFromStorage();
        }
        return;
      }
      var visibleSheetId = getVisibleSheetId(app);
      var existingAttachment = resolveCellAttachment(
        app,
        visibleSheetId,
        String(input.id || '').toUpperCase(),
      );
      if (
        existingAttachment &&
        getAttachmentLifecycle(existingAttachment) === ARTIFACT_LIFECYCLES.PENDING &&
        existingAttachment.generated === true
      ) {
        return;
      }
      if (
        existingAttachment &&
        getAttachmentLifecycle(existingAttachment) !== ARTIFACT_LIFECYCLES.PENDING
      ) {
        if (isCellInspectorSidebarOpen()) {
          return;
        }
        if (canPreviewAttachmentFile(existingAttachment)) {
          openAttachmentFilePreview(
            app,
            visibleSheetId,
            String(input.id || '').toUpperCase(),
            input,
          );
          return;
        }
        if (
          String(existingAttachment.content || '').trim() ||
          String(existingAttachment.contentArtifactId || '').trim()
        ) {
          openAttachmentContentPreview(
            app,
            visibleSheetId,
            String(input.id || '').toUpperCase(),
          );
          return;
        }
      }
      var rawValue = app.getRawCellValue(input.id);
      if (isFormulaAttachmentPreviewRaw(rawValue)) {
        return;
      }
      var previousRaw = app.getRawCellValue(input.id);
      startAttachmentSelectionFromSource(app, {
        sheetId: visibleSheetId,
        cellId: String(input.id || '').toUpperCase(),
        previousValue: String(previousRaw == null ? '' : previousRaw),
        showPendingPlaceholder: !resolveCellAttachment(
          app,
          visibleSheetId,
          String(input.id || '').toUpperCase(),
        ),
        renderMode: 'sheet',
      });
    });
  }

  ensureAttachFileInputBinding(app);
}
