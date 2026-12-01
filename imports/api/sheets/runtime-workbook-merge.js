import { decodeWorkbookDocument } from './workbook-codec.js';
import {
  getCellDisplayValueText,
  getCellRuntimeValueText,
  getCellSourceText,
  getCellStateText,
  getWorkbookCellRecord,
} from './cell-record-helpers.js';
import {
  listWorkbookSheetCellEntries,
  listWorkbookSheetIds,
  setWorkbookCellRecord,
} from './cell-snapshot-facade.js';

function omitRuntimeTopLevelFields(cellValue) {
  const source =
    cellValue && typeof cellValue === 'object' && !Array.isArray(cellValue)
      ? { ...cellValue }
      : {};
  delete source.value;
  delete source.valuePayloadRef;
  delete source.displayValue;
  delete source.displayValuePayloadRef;
  delete source.displayShort;
  delete source.displayTruncated;
  delete source.state;
  delete source.error;
  delete source.generatedBy;
  delete source.computedVersion;
  delete source.dependencyVersion;
  delete source.dependencySignature;
  delete source.runtime;
  return source;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getRuntimeDependencyToken(cellValue) {
  const cell = isPlainObject(cellValue) ? cellValue : {};
  const runtime = isPlainObject(cell.runtime) ? cell.runtime : {};
  return {
    sourceVersion:
      Number(runtime.sourceVersion) ||
      Number(cell.sourceVersion) ||
      Number(cell.version) ||
      0,
    dependencyVersion:
      Number(runtime.dependencyVersion) ||
      Number(cell.dependencyVersion) ||
      0,
    dependencySignature: String(
      runtime.dependencySignature != null
        ? runtime.dependencySignature
        : cell.dependencySignature || '',
    ),
  };
}

export function isRuntimeDependencyTokenRegression(
  candidateCellValue,
  currentCellValue,
) {
  const candidate = getRuntimeDependencyToken(candidateCellValue);
  const current = getRuntimeDependencyToken(currentCellValue);
  if (
    candidate.sourceVersion &&
    current.sourceVersion &&
    candidate.sourceVersion !== current.sourceVersion
  ) {
    return false;
  }
  if (current.dependencyVersion > candidate.dependencyVersion) {
    return true;
  }
  return (
    current.dependencyVersion > 0 &&
    current.dependencyVersion === candidate.dependencyVersion &&
    !!current.dependencySignature &&
    candidate.dependencySignature !== current.dependencySignature
  );
}

function mergeRuntimeCellMeta(previousMeta, runtimeMeta) {
  const previous = isPlainObject(previousMeta) ? previousMeta : null;
  const runtime = isPlainObject(runtimeMeta) ? runtimeMeta : null;
  const runtimeVoice = runtime && isPlainObject(runtime.voice) ? runtime.voice : null;
  if (!runtimeVoice) return previousMeta;
  return {
    ...(previous || {}),
    voice: {
      ...(previous && isPlainObject(previous.voice) ? previous.voice : {}),
      ...runtimeVoice,
    },
  };
}

function isFormulaLikeDocumentCell(cell) {
  if (!isPlainObject(cell)) return false;
  const source = getCellSourceText(cell).trim();
  const sourceType = String(cell.sourceType || '').trim().toLowerCase();
  const meta = isPlainObject(cell.meta) ? cell.meta : null;
  return !!(
    source &&
    (sourceType === 'formula' ||
      source.charAt(0) === '=' ||
      (meta && isPlainObject(meta.ai)))
  );
}

function isExplicitEmptyRawRuntimeCell(cell, previousCell) {
  if (!isPlainObject(cell)) return false;
  const state = getCellStateText(cell).trim().toLowerCase();
  const value = getCellRuntimeValueText(cell).trim();
  const displayValue = getCellDisplayValueText(cell).trim();
  const isEmptyRuntimeResult = !value && !displayValue;
  const runtimeVersion = Number(cell.version) || 0;
  const documentVersion =
    Number(previousCell && previousCell.version) ||
    Number(previousCell && previousCell.sourceVersion) ||
    0;
  const hasLegacyVersionMismatch =
    runtimeVersion && documentVersion && runtimeVersion !== documentVersion;
  const durableSource = getCellSourceText(previousCell).trim();
  const hasFormulaExpressionSource = durableSource.charAt(0) === '=';
  return (
    Object.prototype.hasOwnProperty.call(cell, 'source') &&
    getCellSourceText(cell).trim() === '' &&
    String(cell.sourceType || '').trim().toLowerCase() === 'raw' &&
    state === 'stale' &&
    isEmptyRuntimeResult &&
    (hasLegacyVersionMismatch || hasFormulaExpressionSource)
  );
}

export function mergeRuntimeWorkbookIntoDocumentWorkbook(
  documentWorkbookValue,
  runtimeWorkbookValue,
) {
  const documentWorkbook = decodeWorkbookDocument(documentWorkbookValue || {});
  const runtimeWorkbook = decodeWorkbookDocument(runtimeWorkbookValue || {});
  const mergedWorkbook = decodeWorkbookDocument(documentWorkbook);

  listWorkbookSheetIds(runtimeWorkbook).forEach((sheetId) => {
    listWorkbookSheetCellEntries(runtimeWorkbook, sheetId).forEach(
      ({ cellId, cell: runtimeCell }) => {
        const runtimeCellMeta =
          runtimeCell && typeof runtimeCell === 'object' ? runtimeCell.meta : null;
        const runtimeCellWithoutSource = {
          ...(runtimeCell && typeof runtimeCell === 'object' ? runtimeCell : {}),
        };
        if (!String(runtimeCellWithoutSource.generatedBy || '').toUpperCase()) {
          delete runtimeCellWithoutSource.source;
          delete runtimeCellWithoutSource.sourceType;
          delete runtimeCellWithoutSource.meta;
          delete runtimeCellWithoutSource.channelBinding;
          delete runtimeCellWithoutSource.version;
        }
        const previousCell =
          getWorkbookCellRecord(mergedWorkbook, sheetId, cellId) || {};
        const generatedBy = String(
          runtimeCellWithoutSource.generatedBy || '',
        ).toUpperCase();
        if (
          !generatedBy &&
          isFormulaLikeDocumentCell(previousCell) &&
          isExplicitEmptyRawRuntimeCell(runtimeCell, previousCell)
        ) {
          return;
        }
        const runtimeSourceVersion =
          Number(runtimeCellWithoutSource.sourceVersion) || 0;
        const documentSourceVersion =
          Number(previousCell.sourceVersion) ||
          Number(previousCell.version) ||
          0;
        if (
          !generatedBy &&
          runtimeSourceVersion &&
          documentSourceVersion &&
          runtimeSourceVersion !== documentSourceVersion
        ) {
          return;
        }
        if (
          !generatedBy &&
          isRuntimeDependencyTokenRegression(runtimeCell, previousCell)
        ) {
          return;
        }
        const mergedCell = {
          ...omitRuntimeTopLevelFields(previousCell),
          ...runtimeCellWithoutSource,
          meta: mergeRuntimeCellMeta(previousCell.meta, runtimeCellMeta),
          runtime: {
            ...runtimeCellWithoutSource,
            ...(isPlainObject(runtimeCellMeta)
              ? {
                  meta: runtimeCellMeta,
                }
              : {}),
          },
        };
        const effectiveState = getCellStateText(mergedCell);
        if (effectiveState) {
          mergedCell.state = effectiveState;
          if (mergedCell.runtime && typeof mergedCell.runtime === 'object') {
            mergedCell.runtime.state = effectiveState;
          }
        }
        setWorkbookCellRecord(mergedWorkbook, sheetId, cellId, mergedCell);
      },
    );
  });

  if (
    runtimeWorkbook.dependencyGraph &&
    typeof runtimeWorkbook.dependencyGraph === 'object'
  ) {
    mergedWorkbook.dependencyGraph = runtimeWorkbook.dependencyGraph;
  }
  mergedWorkbook.caches = {
    ...(documentWorkbook.caches || {}),
    ...(runtimeWorkbook.caches || {}),
  };
  mergedWorkbook.globals = {
    ...(documentWorkbook.globals || {}),
    ...(runtimeWorkbook.globals || {}),
  };
  return mergedWorkbook;
}
