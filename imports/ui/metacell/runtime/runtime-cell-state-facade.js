// @ts-check

import {
  CELL_STATUSES,
  getCellStatusName,
  normalizeCellState,
} from '../../../lib/cell-state.js';
import { buildCellRuntimePatch } from '../../../lib/runtime-results.js';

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
  var requestedState = Object.prototype.hasOwnProperty.call(opts, 'state')
    ? opts.state
    : getCellStatusName(CELL_STATUSES.PENDING);
  app.storage.setCellRuntimeState(sheetId, cellId, {
    value: placeholder,
    displayValue: placeholder,
    state: normalizeCellState(requestedState, getCellStatusName(CELL_STATUSES.PENDING)),
    error: String(opts.error || ''),
    ...(Object.prototype.hasOwnProperty.call(opts, 'spillBlocked')
      ? { spillBlocked: opts.spillBlocked || null }
      : {}),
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
  var requestedState = Object.prototype.hasOwnProperty.call(opts, 'state')
    ? opts.state
    : getCellStatusName(CELL_STATUSES.RESOLVED);
  app.storage.setCellRuntimeState(sheetId, cellId, {
    value: value,
    displayValue: displayValue,
    state: normalizeCellState(requestedState, getCellStatusName(CELL_STATUSES.RESOLVED)),
    error: String(opts.error || ''),
    ...(Object.prototype.hasOwnProperty.call(opts, 'spillBlocked')
      ? { spillBlocked: opts.spillBlocked || null }
      : {}),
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
  if (!Object.prototype.hasOwnProperty.call(opts, 'value')) {
    app.storage.setCellRuntimeState(sheetId, cellId, buildCellRuntimePatch({
      error: String(opts.error || 'Runtime error'),
    }));
    return true;
  }
  var value = String(opts.value == null ? '' : opts.value);
  var displayValue = Object.prototype.hasOwnProperty.call(opts, 'displayValue')
    ? String(opts.displayValue == null ? '' : opts.displayValue)
    : value;
  app.storage.setCellRuntimeState(sheetId, cellId, {
    value: value,
    displayValue: displayValue,
    state: getCellStatusName(CELL_STATUSES.FAILED),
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
