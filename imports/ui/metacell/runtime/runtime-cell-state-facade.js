// @ts-check

import { normalizeCellState } from '../../../lib/cell-state.js';

/** @typedef {import('../../../types/cell-state').PendingRuntimeStateOptions} PendingRuntimeStateOptions */
/** @typedef {import('../../../types/cell-state').ResolvedRuntimeStateOptions} ResolvedRuntimeStateOptions */
/** @typedef {import('../../../types/cell-state').ErrorRuntimeStateOptions} ErrorRuntimeStateOptions */
/** @typedef {import('../../../types/cell-state').RuntimeStateSnapshotEntry} RuntimeStateSnapshotEntry */

/**
 * @param {any} app
 * @param {PendingRuntimeStateOptions=} options
 */
export function applyPendingRuntimeState(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app || !app.storage) return false;
  var sheetId = String(opts.sheetId || app.activeSheetId || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var placeholder = String(opts.placeholder == null ? '...' : opts.placeholder);
  app.storage.setCellRuntimeState(sheetId, cellId, {
    value: placeholder,
    displayValue: placeholder,
    state: normalizeCellState(opts.state, 'pending'),
    error: String(opts.error || ''),
  });
  return true;
}

/**
 * @param {any} app
 * @param {ResolvedRuntimeStateOptions=} options
 */
export function applyResolvedRuntimeState(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app || !app.storage) return false;
  var sheetId = String(opts.sheetId || app.activeSheetId || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var value = String(opts.value == null ? '' : opts.value);
  var displayValue = Object.prototype.hasOwnProperty.call(opts, 'displayValue')
    ? String(opts.displayValue == null ? '' : opts.displayValue)
    : value;
  app.storage.setCellRuntimeState(sheetId, cellId, {
    value: value,
    displayValue: displayValue,
    state: normalizeCellState(opts.state, 'resolved'),
    error: String(opts.error || ''),
  });
  return true;
}

/**
 * @param {any} app
 * @param {ErrorRuntimeStateOptions=} options
 */
export function applyErrorRuntimeState(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app || !app.storage) return false;
  var sheetId = String(opts.sheetId || app.activeSheetId || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var value = String(opts.value == null ? '#ERROR' : opts.value);
  var displayValue = Object.prototype.hasOwnProperty.call(opts, 'displayValue')
    ? String(opts.displayValue == null ? '' : opts.displayValue)
    : value;
  app.storage.setCellRuntimeState(sheetId, cellId, {
    value: value,
    displayValue: displayValue,
    state: 'error',
    error: String(opts.error || value),
  });
  return true;
}

/**
 * @param {any} app
 * @param {RuntimeStateSnapshotEntry=} entry
 */
export function restoreRuntimeStateSnapshot(app, entry) {
  var source = entry && typeof entry === 'object' ? entry : null;
  if (!app || !source || !source.sheetId || !source.cellId) return false;
  app.storage.setCellRuntimeState(source.sheetId, source.cellId, {
    value: source.value,
    displayValue: source.displayValue,
    state: normalizeCellState(source.state, ''),
    error: source.error,
  });
  return true;
}
