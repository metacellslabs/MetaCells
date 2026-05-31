import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../artifacts/index.js';
import { JOB_STATUS } from '../jobs/index.js';
import { enqueueImageAttachmentThumbnailRepair } from '../files/image-thumbnail-repair-queue.js';
import { normalizeAttachmentThumbnails } from '../../lib/attachment-thumbnails.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function isImageAttachment(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : null;
  if (!source) return false;
  const type = normalizeText(source.type).toLowerCase();
  const name = normalizeText(source.name).toLowerCase();
  return type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
}

function buildThumbnailRepairQueueMeta(context) {
  const sourceContext =
    context && typeof context === 'object' ? context : null;
  const sheetDocumentId = normalizeText(sourceContext && sourceContext.sheetDocumentId);
  const activeSheetId = normalizeText(sourceContext && sourceContext.sheetId);
  const sourceCellId = normalizeText(sourceContext && sourceContext.cellId).toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !sourceCellId) return null;
  return {
    sheetDocumentId,
    activeSheetId,
    sourceCellId,
    sourceVersion: Math.max(0, Number(sourceContext && sourceContext.sourceVersion) || 0),
  };
}

function getCompletedJobThumbnails(job, binaryArtifactId) {
  const sourceJob = job && typeof job === 'object' ? job : null;
  const status = normalizeText(sourceJob && sourceJob.status).toLowerCase();
  if (status !== JOB_STATUS.COMPLETED) return null;
  const result =
    sourceJob && sourceJob.result && typeof sourceJob.result === 'object'
      ? sourceJob.result
      : null;
  if (!result) return null;
  const resultBinaryArtifactId = normalizeText(result.binaryArtifactId);
  if (
    resultBinaryArtifactId &&
    resultBinaryArtifactId !== normalizeText(binaryArtifactId)
  ) {
    return null;
  }
  return normalizeAttachmentThumbnails(result.thumbnails);
}

async function defaultEnqueueThumbnailRepair({ binaryArtifactId, context }) {
  return enqueueImageAttachmentThumbnailRepair({
    binaryArtifactId,
    queueMeta: buildThumbnailRepairQueueMeta(context),
  });
}

export async function backfillImageAttachmentThumbnails(
  rawValue,
  context = {},
  options = {},
) {
  const attachment = parseAttachmentSourceValue(rawValue);
  if (!attachment || !isImageAttachment(attachment)) {
    return String(rawValue == null ? '' : rawValue);
  }

  const thumbnails = normalizeAttachmentThumbnails(attachment.thumbnails);
  if (thumbnails) {
    return String(rawValue == null ? '' : rawValue);
  }

  const binaryArtifactId = normalizeText(attachment.binaryArtifactId);
  if (!binaryArtifactId) {
    return String(rawValue == null ? '' : rawValue);
  }

  const enqueueThumbnailRepair =
    typeof options.enqueueThumbnailRepair === 'function'
      ? options.enqueueThumbnailRepair
      : defaultEnqueueThumbnailRepair;

  try {
    const job = await enqueueThumbnailRepair({
      binaryArtifactId,
      attachment,
      context,
    });
    const nextThumbnails = getCompletedJobThumbnails(job, binaryArtifactId);
    if (!nextThumbnails) {
      return String(rawValue == null ? '' : rawValue);
    }
    return buildAttachmentSourceValue({
      ...attachment,
      thumbnails: nextThumbnails,
    });
  } catch (_error) {
    return String(rawValue == null ? '' : rawValue);
  }
}

async function backfillCellRecordImageAttachmentThumbnails(
  cellValue,
  context = {},
  options = {},
) {
  const cell =
    cellValue && typeof cellValue === 'object' && !Array.isArray(cellValue)
      ? cellValue
      : null;
  if (!cell) return cellValue;

  const nextCell = { ...cell };

  const backfillField = async (value) =>
    backfillImageAttachmentThumbnails(value, context, options);

  if (Object.prototype.hasOwnProperty.call(nextCell, 'source')) {
    nextCell.source = await backfillField(nextCell.source);
  }
  if (Object.prototype.hasOwnProperty.call(nextCell, 'value')) {
    nextCell.value = await backfillField(nextCell.value);
  }
  if (Object.prototype.hasOwnProperty.call(nextCell, 'displayValue')) {
    nextCell.displayValue = await backfillField(nextCell.displayValue);
  }
  if (nextCell.runtime && typeof nextCell.runtime === 'object') {
    nextCell.runtime = { ...nextCell.runtime };
    if (Object.prototype.hasOwnProperty.call(nextCell.runtime, 'source')) {
      nextCell.runtime.source = await backfillField(nextCell.runtime.source);
    }
    if (Object.prototype.hasOwnProperty.call(nextCell.runtime, 'value')) {
      nextCell.runtime.value = await backfillField(nextCell.runtime.value);
    }
    if (
      Object.prototype.hasOwnProperty.call(nextCell.runtime, 'displayValue')
    ) {
      nextCell.runtime.displayValue = await backfillField(
        nextCell.runtime.displayValue,
      );
    }
  }

  return nextCell;
}

export async function backfillWorkbookImageAttachmentThumbnails(
  workbookValue,
  options = {},
) {
  const workbook =
    workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const nextWorkbook = {
    ...workbook,
    sheets: {},
  };
  const sheets =
    workbook.sheets && typeof workbook.sheets === 'object'
      ? workbook.sheets
      : {};
  const sheetDocumentId = normalizeText(options.sheetDocumentId);

  for (const sheetId of Object.keys(sheets)) {
    const sourceSheet =
      sheets[sheetId] && typeof sheets[sheetId] === 'object'
        ? sheets[sheetId]
        : {};
    const sourceCells =
      sourceSheet.cells && typeof sourceSheet.cells === 'object'
        ? sourceSheet.cells
        : {};
    const nextCells = {};

    for (const cellId of Object.keys(sourceCells)) {
      const cell =
        sourceCells[cellId] && typeof sourceCells[cellId] === 'object'
          ? sourceCells[cellId]
          : sourceCells[cellId];
      if (!cell || typeof cell !== 'object') {
        nextCells[cellId] = cell;
        continue;
      }
      nextCells[cellId] = await backfillCellRecordImageAttachmentThumbnails(
        cell,
        {
          sheetDocumentId,
          sheetId,
          cellId,
          sourceVersion: Number(cell.sourceVersion || cell.version || 0),
        },
        options,
      );
    }

    nextWorkbook.sheets[sheetId] = {
      ...sourceSheet,
      cells: nextCells,
    };
  }

  return nextWorkbook;
}
