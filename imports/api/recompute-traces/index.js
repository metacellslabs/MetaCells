import { defineModel } from '../../../lib/orm.js';
import { isTransientDatabaseError, withDatabaseBusyRetry } from '../../../lib/db.js';
import { debugLog } from '../../lib/debug-log.js';

export const RecomputeTraces = defineModel('recompute_traces', {
  store: 'runtime',
});

const MAX_TEXT_PREVIEW = 200;
const MAX_CELL_IDS = 24;
const MAX_RECENT = 50;

function truncateText(value, maxLength = MAX_TEXT_PREVIEW) {
  const text = String(value == null ? '' : value);
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

function normalizeCellId(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeCellIds(values, limit = MAX_CELL_IDS) {
  const source = Array.isArray(values) ? values : [];
  const seen = {};
  const result = [];
  for (let index = 0; index < source.length; index += 1) {
    const cellId = normalizeCellId(source[index]);
    if (!cellId || seen[cellId]) continue;
    seen[cellId] = true;
    result.push(cellId);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeReason(value) {
  return String(value || '').trim().toLowerCase() || 'unknown';
}

function normalizeStrategy(value) {
  return String(value || '').trim() || 'unknown';
}

function incrementCounter(map, key, amount = 1) {
  const normalizedKey = String(key || '').trim() || 'unknown';
  map[normalizedKey] = (Number(map[normalizedKey]) || 0) + amount;
}

function sortCounters(counter) {
  return Object.entries(counter || {})
    .sort((left, right) => {
      if (right[1] !== left[1]) return right[1] - left[1];
      return String(left[0] || '').localeCompare(String(right[0] || ''));
    })
    .map(([key, count]) => ({ key, count }));
}

export async function recordRecomputeTrace(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const kind = String(source.kind || '').trim().toLowerCase();
  if (!kind) return false;
  const traceDoc = {
    kind,
    reason: normalizeReason(source.reason),
    strategy: normalizeStrategy(source.strategy),
    sheetDocumentId: String(source.sheetDocumentId || '').trim(),
    activeSheetId: String(source.activeSheetId || '').trim(),
    sourceCellId: normalizeCellId(source.sourceCellId),
    forceRefreshAI: source.forceRefreshAI === true,
    manualTriggerAI: source.manualTriggerAI === true,
    localMutation: source.localMutation === true,
    preferServerRefresh: source.preferServerRefresh === true,
    targetCellIds: normalizeCellIds(source.targetCellIds),
    targetCellCount: Math.max(0, Number(source.targetCellCount) || 0),
    changedSignalCount: Math.max(0, Number(source.changedSignalCount) || 0),
    changedSignalKinds:
      source.changedSignalKinds && typeof source.changedSignalKinds === 'object'
        ? { ...source.changedSignalKinds }
        : {},
    traceId: truncateText(source.traceId, 80),
    triggeredBy: truncateText(source.triggeredBy, 80),
    queueIdentity: truncateText(source.queueIdentity, 160),
    cacheKey: truncateText(source.cacheKey, 160),
    promptPreview: truncateText(source.promptPreview, 200),
    messagePreview: truncateText(source.messagePreview, 200),
    createdAt: source.createdAt instanceof Date ? source.createdAt : new Date(),
  };
  try {
    await withDatabaseBusyRetry(() => RecomputeTraces.insertAsync(traceDoc), {
      maxAttempts: 8,
      baseDelayMs: 50,
    });
    return true;
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      debugLog('recomputeTraces', '[recompute-traces] record skipped: database busy', {
        kind,
        reason: traceDoc.reason,
        strategy: traceDoc.strategy,
        sheetDocumentId: traceDoc.sheetDocumentId,
        activeSheetId: traceDoc.activeSheetId,
        sourceCellId: traceDoc.sourceCellId,
      });
      return false;
    }
    console.error('[recompute-traces] record failed', error);
    return false;
  }
}

export async function clearRecomputeTraces() {
  await RecomputeTraces.removeAsync({});
  return { ok: true };
}

export async function summarizeRecomputeTraces(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const hours = Math.max(1 / 60, Number(opts.hours) || 1);
  const limit = Math.max(1, Math.min(5000, Number(opts.limit) || 1000));
  const since = new Date(Date.now() - hours * 60 * 60 * 1000);
  const query = {
    createdAt: { $gte: since },
  };
  if (String(opts.sheetDocumentId || '').trim()) {
    query.sheetDocumentId = String(opts.sheetDocumentId || '').trim();
  }
  const rows = await RecomputeTraces.find(query, {
    sort: { createdAt: -1 },
    limit,
  }).fetchAsync();

  const totals = {
    all: rows.length,
    compute: 0,
    aiStart: 0,
  };
  const computeByReason = {};
  const computeByStrategy = {};
  const aiByReason = {};
  const aiByCell = {};
  const computeForceAIByReason = {};
  const recent = [];

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] && typeof rows[index] === 'object' ? rows[index] : {};
    const kind = String(row.kind || '').trim().toLowerCase();
    if (kind === 'compute') {
      totals.compute += 1;
      incrementCounter(computeByReason, row.reason);
      incrementCounter(computeByStrategy, row.strategy);
      if (row.forceRefreshAI) {
        incrementCounter(computeForceAIByReason, row.reason);
      }
    } else if (kind === 'ai-start') {
      totals.aiStart += 1;
      incrementCounter(aiByReason, row.reason);
      incrementCounter(
        aiByCell,
        `${String(row.sheetDocumentId || '').trim()}:${normalizeCellId(row.sourceCellId)}`,
      );
    }
    if (recent.length < MAX_RECENT) {
      recent.push({
        ts: row.createdAt || null,
        kind,
        reason: row.reason || 'unknown',
        strategy: row.strategy || 'unknown',
        sheetDocumentId: row.sheetDocumentId || '',
        activeSheetId: row.activeSheetId || '',
        sourceCellId: row.sourceCellId || '',
        forceRefreshAI: !!row.forceRefreshAI,
        targetCellCount: Math.max(0, Number(row.targetCellCount) || 0),
        changedSignalCount: Math.max(0, Number(row.changedSignalCount) || 0),
      });
    }
  }

  return {
    windowHours: hours,
    since,
    scanned: rows.length,
    totals,
    compute: {
      byReason: sortCounters(computeByReason),
      byStrategy: sortCounters(computeByStrategy),
      forceAIByReason: sortCounters(computeForceAIByReason),
    },
    ai: {
      byReason: sortCounters(aiByReason),
      byCell: sortCounters(aiByCell).slice(0, 20),
    },
    recent,
  };
}
