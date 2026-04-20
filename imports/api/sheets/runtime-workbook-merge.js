import { decodeWorkbookDocument } from './workbook-codec.js';
import {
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
        const runtimeCellWithoutSource = {
          ...(runtimeCell && typeof runtimeCell === 'object' ? runtimeCell : {}),
        };
        if (!String(runtimeCellWithoutSource.generatedBy || '').toUpperCase()) {
          delete runtimeCellWithoutSource.source;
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
          runtime: {
            ...runtimeCellWithoutSource,
          },
        };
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
