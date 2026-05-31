import { getFormulaBarDisplayValue } from './formula-bar-display-runtime.js';
import {
  getAttachmentUiLabel,
  resolveCellUiProjection,
} from './cell-ui-projection-runtime.js';
import { parseAttachmentSourceValue } from '../../../engine/attachment-source.js';

export function resolveOverlayFormulaDraft(app, cellId, overlayValue) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  const overlay = String(overlayValue == null ? '' : overlayValue);
  const overlayAttachmentLabel = getAttachmentUiLabel(parseAttachmentSourceValue(overlay), '');
  if (overlayAttachmentLabel && (!app || typeof app.getRawCellValue !== 'function')) {
    return overlayAttachmentLabel;
  }
  if (overlayAttachmentLabel) {
    const sourceRaw = String(app.getRawCellValue(normalizedCellId) || '');
    if (sourceRaw && !parseAttachmentSourceValue(sourceRaw)) {
      return getFormulaBarDisplayValue(app, sourceRaw, normalizedCellId);
    }
    return overlayAttachmentLabel;
  }
  return getFormulaBarDisplayValue(app, overlay, normalizedCellId);
}

export function resolveOverlayValueDraft(app, cellId, rawValue, options) {
  const normalizedCellId = String(cellId || '').toUpperCase();
  const raw = String(rawValue == null ? '' : rawValue);
  const opts = options && typeof options === 'object' ? options : {};
  return resolveCellUiProjection(app, opts.sheetId || '', normalizedCellId, {
    rawValue: raw,
    preferDisplay: opts.preferDisplay === true,
  }).valueLabel;
}
