import { Jobs } from '../store.js';
import { JOB_STATUS } from '../constants.js';
import { RUNTIME_STALE_JOB_STATUSES } from '../../../lib/cell-state.js';

const latestCellJobTokenByKey = new Map();
const RUNTIME_CELL_JOB_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
const RUNTIME_CELL_JOB_TOKEN_MAX_ENTRIES = 20000;

function nowMs() {
  return Date.now();
}

function normalizeDateMs(value) {
  if (value instanceof Date) return value.getTime();
  if (!value) return 0;
  const date = new Date(value);
  const time = date.getTime();
  return Number.isNaN(time) ? 0 : time;
}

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

function buildCellJobTokenKey(queueMeta) {
  const meta = queueMeta && typeof queueMeta === 'object' ? queueMeta : null;
  if (!meta || !meta.sheetDocumentId || !meta.activeSheetId || !meta.sourceCellId) {
    return '';
  }
  return [
    meta.sheetDocumentId,
    meta.activeSheetId,
    String(meta.sourceCellId || '').trim().toUpperCase(),
  ].join(':');
}

function buildRuntimeCellJobToken(job) {
  const normalizedPolicy = String(job && job.stalePolicy ? job.stalePolicy : '').trim();
  if (normalizedPolicy !== 'cell-latest') return null;
  const queueMeta = getJobQueueMeta(job);
  const key = buildCellJobTokenKey(queueMeta);
  if (!key) return null;
  const jobId = String(job && job._id ? job._id : '').trim();
  const dedupeKey = String(job && job.dedupeKey ? job.dedupeKey : '').trim();
  const createdAtMs = normalizeDateMs(job && job.createdAt);
  const sourceVersion = Number(queueMeta.sourceVersion) || 0;
  const token = [
    sourceVersion,
    dedupeKey || jobId,
    createdAtMs,
  ].join(':');
  return {
    key,
    token,
    jobId,
    dedupeKey,
    sourceVersion,
    createdAtMs,
    queueMeta,
    registeredAtMs: nowMs(),
  };
}

function pruneRuntimeCellJobTokens() {
  const cutoffMs = nowMs() - RUNTIME_CELL_JOB_TOKEN_TTL_MS;
  for (const [key, value] of latestCellJobTokenByKey.entries()) {
    if (!value || Number(value.registeredAtMs || 0) < cutoffMs) {
      latestCellJobTokenByKey.delete(key);
    }
  }
  if (latestCellJobTokenByKey.size <= RUNTIME_CELL_JOB_TOKEN_MAX_ENTRIES) {
    return;
  }
  const overflow =
    latestCellJobTokenByKey.size - RUNTIME_CELL_JOB_TOKEN_MAX_ENTRIES;
  let removed = 0;
  for (const key of latestCellJobTokenByKey.keys()) {
    latestCellJobTokenByKey.delete(key);
    removed += 1;
    if (removed >= overflow) break;
  }
}

function shouldReplaceRuntimeCellJobToken(previous, next) {
  if (!previous) return true;
  if (Number(next.sourceVersion || 0) > Number(previous.sourceVersion || 0)) {
    return true;
  }
  if (Number(next.createdAtMs || 0) > Number(previous.createdAtMs || 0)) {
    return true;
  }
  if (
    Number(next.createdAtMs || 0) === Number(previous.createdAtMs || 0) &&
    String(next.jobId || '') >= String(previous.jobId || '')
  ) {
    return true;
  }
  return false;
}

export function registerLatestCellJobToken(job) {
  const next = buildRuntimeCellJobToken(job);
  if (!next) return null;
  pruneRuntimeCellJobTokens();
  const previous = latestCellJobTokenByKey.get(next.key) || null;
  if (shouldReplaceRuntimeCellJobToken(previous, next)) {
    latestCellJobTokenByKey.set(next.key, next);
    return next;
  }
  return previous;
}

export function findStaleCellJobByRuntimeToken(job) {
  const current = buildRuntimeCellJobToken(job);
  if (!current) return null;
  const latest = latestCellJobTokenByKey.get(current.key) || null;
  if (!latest) return null;
  if (String(latest.jobId || '') === String(current.jobId || '')) return null;
  const latestSourceVersion = Number(latest.sourceVersion || 0);
  const currentSourceVersion = Number(current.sourceVersion || 0);
  const latestCreatedAtMs = Number(latest.createdAtMs || 0);
  const currentCreatedAtMs = Number(current.createdAtMs || 0);
  if (
    latestSourceVersion > currentSourceVersion ||
    latestCreatedAtMs > currentCreatedAtMs
  ) {
    return {
      _id: String(latest.jobId || ''),
      dedupeKey: String(latest.dedupeKey || ''),
      status: RUNTIME_STALE_JOB_STATUSES.RUNTIME_LATEST,
      sourceVersion: latestSourceVersion,
      createdAt: latest.createdAtMs ? new Date(latest.createdAtMs) : null,
      runtimeToken: String(latest.token || ''),
      reason: 'runtime-cell-token-superseded',
    };
  }
  return null;
}

export function clearRuntimeCellJobTokensForTest() {
  latestCellJobTokenByKey.clear();
}

export async function findNewerCellJob(job) {
  const runtimeStaleJob = findStaleCellJobByRuntimeToken(job);
  if (runtimeStaleJob) return runtimeStaleJob;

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
