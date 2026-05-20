import { decodeWorkbookDocument } from './workbook-codec.js';
import {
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
