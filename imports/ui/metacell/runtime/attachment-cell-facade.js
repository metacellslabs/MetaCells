import {
  applyDocumentCellSource,
  buildCellHistoryKey,
} from './document-cell-facade.js';
import {
  inferAttachmentFromFormulaRaw,
  isAttachmentFormulaRaw,
} from './attachment-formula-runtime.js';
import { isMaterializedAttachment } from './cell-ui-projection-runtime.js';

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function resolveEvaluatedGeneratedAttachment(app, sheetId, cellId, rawValue) {
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.evaluateCell !== 'function' ||
    typeof app.parseAttachmentSource !== 'function'
  ) {
    return null;
  }
  var raw = String(rawValue || '').trim();
  if (!isAttachmentFormulaRaw(raw)) return null;
  try {
    var evaluated = app.runWithAISuppressed(function () {
      return app.formulaEngine.evaluateCell(
        String(sheetId || ''),
        String(cellId || '').toUpperCase(),
        {},
        { forceRefreshAI: false },
      );
    });
    return app.parseAttachmentSource(evaluated);
  } catch (_error) {
    return null;
  }
}

export function resolveAttachmentFromStoredValues(
  app,
  rawValue,
  computedValue,
  displayValue,
) {
  if (!app || typeof app.parseAttachmentSource !== 'function') return null;
  var rawAttachment = app.parseAttachmentSource(rawValue);
  if (rawAttachment) return rawAttachment;
  return (
    app.parseAttachmentSource(computedValue) ||
    app.parseAttachmentSource(displayValue)
  );
}

export function resolveAttachmentFromCellRecord(app, record) {
  var source = record && typeof record === 'object' ? record : null;
  if (!source) return null;
  return resolveAttachmentFromStoredValues(
    app,
    source.source,
    source.value,
    source.displayValue,
  );
}

export function resolveCellAttachment(app, sheetId, cellId) {
  if (!app || !cellId) return null;
  var targetSheetId = String(sheetId || getVisibleSheetId(app) || '');
  var targetCellId = String(cellId || '').toUpperCase();
  if (!targetSheetId || !targetCellId) return null;
  var rawValue = app.storage.getCellValue(targetSheetId, targetCellId);
  var resolved = resolveAttachmentFromStoredValues(
    app,
    rawValue,
    app.storage.getCellComputedValue(targetSheetId, targetCellId),
    app.storage.getCellDisplayValue(targetSheetId, targetCellId),
  );
  if (resolved) return resolved;
  var evaluated = resolveEvaluatedGeneratedAttachment(
    app,
    targetSheetId,
    targetCellId,
    rawValue,
  );
  if (evaluated) return evaluated;
  if (String(rawValue == null ? '' : rawValue).trim() === '') return null;
  return inferAttachmentFromFormulaRaw(rawValue);
}

export function resolveMaterializedCellAttachment(app, sheetId, cellId) {
  var attachment = resolveCellAttachment(app, sheetId, cellId);
  return isMaterializedAttachment(attachment) ? attachment : null;
}

export function setPendingAttachmentCell(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  var sheetId = String(opts.sheetId || getVisibleSheetId(app) || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var payload =
    opts.payload && typeof opts.payload === 'object' ? opts.payload : {};
  return applyDocumentCellSource(app, {
    sheetId: sheetId,
    cellId: cellId,
    rawValue: app.buildAttachmentSource(payload),
    historyKey: opts.withHistory
      ? buildCellHistoryKey('attachment', sheetId, cellId)
      : '',
    clearComputed: opts.clearComputed === true,
    renderMode: opts.renderMode || 'none',
  });
}

export function setResolvedAttachmentCell(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  var sheetId = String(opts.sheetId || getVisibleSheetId(app) || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var payload =
    opts.payload && typeof opts.payload === 'object' ? opts.payload : {};
  return applyDocumentCellSource(app, {
    sheetId: sheetId,
    cellId: cellId,
    rawValue: app.buildAttachmentSource(payload),
    historyKey:
      opts.withHistory === false
        ? ''
        : buildCellHistoryKey('attachment', sheetId, cellId),
    clearComputed: opts.clearComputed === true,
    renderMode: opts.renderMode || 'none',
  });
}

export function restoreAttachmentCellSource(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  return applyDocumentCellSource(app, {
    sheetId: opts.sheetId,
    cellId: opts.cellId,
    rawValue: String(opts.rawValue == null ? '' : opts.rawValue),
    clearComputed: opts.clearComputed === true,
    renderMode: opts.renderMode || 'none',
  });
}
