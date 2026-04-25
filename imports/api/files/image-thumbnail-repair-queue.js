import { enqueueDurableJob } from '../jobs/index.js';

export const IMAGE_THUMBNAIL_REPAIR_JOB_TYPE = 'files.generate_image_thumbnails';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export function normalizeThumbnailRepairQueueMeta(input) {
  const source = input && typeof input === 'object' ? input : null;
  if (!source) return null;
  const sheetDocumentId = normalizeText(source.sheetDocumentId);
  const activeSheetId = normalizeText(source.activeSheetId || source.sheetId);
  const sourceCellId = normalizeText(source.sourceCellId || source.cellId).toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !sourceCellId) return null;
  return {
    sheetDocumentId,
    activeSheetId,
    sourceCellId,
    sourceVersion: Math.max(0, Number(source.sourceVersion) || 0),
  };
}

export function buildImageThumbnailRepairDedupeKey(binaryArtifactId, queueMeta) {
  const normalizedBinaryArtifactId = normalizeText(binaryArtifactId);
  const normalizedMeta = normalizeThumbnailRepairQueueMeta(queueMeta);
  if (
    normalizedMeta &&
    normalizedMeta.sheetDocumentId &&
    normalizedMeta.activeSheetId &&
    normalizedMeta.sourceCellId
  ) {
    return [
      IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
      normalizedMeta.sheetDocumentId,
      normalizedMeta.activeSheetId,
      normalizedMeta.sourceCellId,
      normalizedBinaryArtifactId,
    ].join(':');
  }
  return [IMAGE_THUMBNAIL_REPAIR_JOB_TYPE, normalizedBinaryArtifactId]
    .filter(Boolean)
    .join(':');
}

export async function enqueueImageAttachmentThumbnailRepair({
  binaryArtifactId,
  queueMeta = null,
}) {
  const normalizedBinaryArtifactId = normalizeText(binaryArtifactId);
  if (!normalizedBinaryArtifactId) return null;
  const normalizedMeta = normalizeThumbnailRepairQueueMeta(queueMeta);
  return enqueueDurableJob({
    type: IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
    payload: {
      binaryArtifactId: normalizedBinaryArtifactId,
      queueMeta: normalizedMeta,
    },
    dedupeKey: buildImageThumbnailRepairDedupeKey(
      normalizedBinaryArtifactId,
      normalizedMeta,
    ),
    stalePolicy:
      normalizedMeta &&
      normalizedMeta.sheetDocumentId &&
      normalizedMeta.activeSheetId &&
      normalizedMeta.sourceCellId
        ? 'cell-latest'
        : '',
    maxAttempts: 3,
    retryDelayMs: 1_000,
  });
}
