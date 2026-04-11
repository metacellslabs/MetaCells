import { Jobs } from '../store.js';
import { JOB_STATUS } from '../constants.js';

export function getJobQueueMeta(sourceJob) {
  const job = sourceJob && typeof sourceJob === 'object' ? sourceJob : {};
  const payload = job.payload && typeof job.payload === 'object' ? job.payload : {};
  const queueMeta =
    payload.queueMeta && typeof payload.queueMeta === 'object'
      ? payload.queueMeta
      : null;
  if (!queueMeta) return null;
  const sheetDocumentId = String(queueMeta.sheetDocumentId || '').trim();
  const activeSheetId = String(queueMeta.activeSheetId || '').trim();
  const sourceCellId = String(queueMeta.sourceCellId || '')
    .trim()
    .toUpperCase();
  if (!sheetDocumentId || !activeSheetId || !sourceCellId) return null;
  return {
    ...queueMeta,
    sheetDocumentId,
    activeSheetId,
    sourceCellId,
  };
}

export async function findNewerCellJob(job) {
  const normalizedPolicy = String(job && job.stalePolicy ? job.stalePolicy : '').trim();
  if (normalizedPolicy !== 'cell-latest') return null;
  const queueMeta = getJobQueueMeta(job);
  if (!queueMeta || !job || !job.createdAt) return null;
  const rows = await Jobs.find(
    {
      _id: { $ne: String(job._id || '') },
      stalePolicy: 'cell-latest',
      'payload.queueMeta.sheetDocumentId': queueMeta.sheetDocumentId,
      'payload.queueMeta.activeSheetId': queueMeta.activeSheetId,
      'payload.queueMeta.sourceCellId': queueMeta.sourceCellId,
      createdAt: { $gt: job.createdAt },
      status: {
        $in: [
          JOB_STATUS.QUEUED,
          JOB_STATUS.LEASED,
          JOB_STATUS.RUNNING,
          JOB_STATUS.RETRYING,
          JOB_STATUS.COMPLETED,
          JOB_STATUS.FAILED,
        ],
      },
    },
    {
      sort: { createdAt: -1, updatedAt: -1 },
      limit: 1,
      fields: {
        _id: 1,
        type: 1,
        status: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    },
  ).fetchAsync();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}
