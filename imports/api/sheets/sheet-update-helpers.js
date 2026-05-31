import { defineModel } from '../../../lib/orm.js';
import { withDatabaseBusyRetry } from '../../../lib/db.js';
import { buildCellRuntimePatch } from '../../lib/runtime-results.js';

const SheetsWithoutTimestamps = defineModel('sheets', { timestamps: false });

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function buildSheetUpdate(setFields, unsetFields) {
  const update = {};
  if (isPlainObject(setFields) && Object.keys(setFields).length) {
    update.$set = { ...setFields };
  }
  if (isPlainObject(unsetFields) && Object.keys(unsetFields).length) {
    update.$unset = { ...unsetFields };
  }
  return update;
}

export async function updateSheetDocumentFields(sheetId, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const nextSet = isPlainObject(opts.set) ? { ...opts.set } : {};
  const nextUnset = isPlainObject(opts.unset) ? { ...opts.unset } : {};
  if (nextSet.updatedAt === undefined) {
    nextSet.updatedAt = new Date();
  }
  return withDatabaseBusyRetry(() =>
    SheetsWithoutTimestamps.updateAsync(
      { _id: String(sheetId || '') },
      buildSheetUpdate(nextSet, nextUnset),
    ),
  );
}

export async function updateSheetRuntimeFields(sheetId, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const nextSet = isPlainObject(opts.set) ? { ...opts.set } : {};
  const nextUnset = isPlainObject(opts.unset) ? { ...opts.unset } : {};
  return withDatabaseBusyRetry(() =>
    SheetsWithoutTimestamps.updateAsync(
      { _id: String(sheetId || '') },
      buildSheetUpdate(nextSet, nextUnset),
    ),
  );
}

export async function updateSheetRuntimeCellDisplayValue(sheetId, activeSheetId, cellId, patch = {}) {
  const normalizedSheetId = String(sheetId || '');
  const normalizedActiveSheetId = String(activeSheetId || '').trim();
  const normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedSheetId || !normalizedActiveSheetId || !normalizedCellId) return null;
  const sheetDoc = await SheetsWithoutTimestamps.findOneAsync(normalizedSheetId);
  const runtimeWorkbook = structuredClone(
    isPlainObject(sheetDoc && sheetDoc.runtimeWorkbook) ? sheetDoc.runtimeWorkbook : {},
  );
  const runtimeSheets = isPlainObject(runtimeWorkbook.sheets) ? runtimeWorkbook.sheets : {};
  const runtimeSheet = isPlainObject(runtimeSheets[normalizedActiveSheetId])
    ? runtimeSheets[normalizedActiveSheetId]
    : {};
  const cells = isPlainObject(runtimeSheet.cells) ? runtimeSheet.cells : {};
  const existingCell = isPlainObject(cells[normalizedCellId]) ? cells[normalizedCellId] : {};
  if (!Object.keys(existingCell).length) return null;
  const displayValue = String(patch.displayValue || patch.value || '').trim();
  if (!displayValue) return null;
  const normalizedPatch = buildCellRuntimePatch({
    state: existingCell.state,
    ...patch,
  });
  const error = String(normalizedPatch.error || '').trim();
  const metaPatch = isPlainObject(patch.meta) ? patch.meta : null;
  const existingMeta = isPlainObject(existingCell.meta) ? existingCell.meta : {};
  cells[normalizedCellId] = {
    ...existingCell,
    state: normalizedPatch.state,
    value: normalizedPatch.value || displayValue,
    displayValue: normalizedPatch.displayValue || displayValue,
    displayShort: normalizedPatch.displayShort || normalizedPatch.displayValue || displayValue,
    ...(metaPatch
      ? {
          meta: {
            ...existingMeta,
            ...metaPatch,
            voice: {
              ...(isPlainObject(existingMeta.voice) ? existingMeta.voice : {}),
              ...(isPlainObject(metaPatch.voice) ? metaPatch.voice : {}),
            },
          },
        }
      : {}),
    error,
  };
  runtimeSheet.cells = cells;
  runtimeSheets[normalizedActiveSheetId] = runtimeSheet;
  runtimeWorkbook.sheets = runtimeSheets;
  await updateSheetRuntimeFields(normalizedSheetId, {
    set: {
      runtimeWorkbook,
      runtimeUpdatedAt: new Date(),
    },
  });
  return cells[normalizedCellId];
}
