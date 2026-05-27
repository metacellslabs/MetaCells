import { enqueueDurableJob, Jobs, JOB_STATUS } from '../jobs/index.js';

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
  const dedupeKey = buildImageThumbnailRepairDedupeKey(
    normalizedBinaryArtifactId,
    normalizedMeta,
  );
  const existing = await Jobs.findOneAsync(
    {
      type: IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
      dedupeKey,
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
          JOB_STATUS.COMPLETED,
        ],
      },
    },
    {
      sort: { completedAt: -1, updatedAt: -1, createdAt: -1 },
    },
  );
  if (existing && existing._id) return existing;
  return enqueueDurableJob({
    type: IMAGE_THUMBNAIL_REPAIR_JOB_TYPE,
    payload: {
      binaryArtifactId: normalizedBinaryArtifactId,
      queueMeta: normalizedMeta,
    },
    dedupeKey,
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
