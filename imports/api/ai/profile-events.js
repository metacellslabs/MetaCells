import { defineModel } from '../../../lib/orm.js';

export const AIProfileEvents = defineModel('ai_profile_events');

const MAX_RECENT_EVENTS = 64;

function normalizeText(value, maxLength = 160) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

function normalizeCellId(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeDate(value) {
  return value instanceof Date ? value : new Date();
}

function normalizeNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function pickStepTime(rows, step, preference = 'first') {
  const matches = (Array.isArray(rows) ? rows : []).filter(
    (row) => String(row && row.step ? row.step : '') === step,
  );
  if (!matches.length) return null;
  const target = preference === 'last' ? matches[matches.length - 1] : matches[0];
  return target && target.createdAt instanceof Date ? target.createdAt.getTime() : null;
}

function computeDuration(startTs, endTs) {
  if (!Number.isFinite(startTs) || !Number.isFinite(endTs)) return null;
  return Math.max(0, endTs - startTs);
}

export async function recordAIProfileEvent(entry) {
  const source = entry && typeof entry === 'object' ? entry : {};
  const traceId = normalizeText(source.traceId, 120);
  const step = normalizeText(source.step, 80);
  if (!step) return false;

  await AIProfileEvents.insertAsync({
    traceId,
    step,
    source: normalizeText(source.source, 40),
    sheetDocumentId: normalizeText(source.sheetDocumentId, 80),
    activeSheetId: normalizeText(source.activeSheetId, 80),
    sourceCellId: normalizeCellId(source.sourceCellId),
    formulaKind: normalizeText(source.formulaKind, 40),
    triggeredBy: normalizeText(source.triggeredBy, 40),
    provider: normalizeText(source.provider, 40),
    attempts: Math.max(0, Number(source.attempts) || 0),
    elapsedMs: normalizeNumber(source.elapsedMs),
    fetchMs: normalizeNumber(source.fetchMs),
    contentLength: Math.max(0, Number(source.contentLength) || 0),
    createdAt: normalizeDate(source.createdAt),
  });
  return true;
}

export async function clearAIProfileEvents(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const selector = {};
  if (String(opts.sheetDocumentId || '').trim()) {
    selector.sheetDocumentId = String(opts.sheetDocumentId || '').trim();
  }
  if (String(opts.activeSheetId || '').trim()) {
    selector.activeSheetId = String(opts.activeSheetId || '').trim();
  }
  if (String(opts.sourceCellId || '').trim()) {
    selector.sourceCellId = normalizeCellId(opts.sourceCellId);
  }
  await AIProfileEvents.removeAsync(selector);
  return { ok: true };
}

export async function summarizeLatestAIProfile(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxAgeMinutes = Math.max(1, Number(opts.maxAgeMinutes) || 20);
  const limit = Math.max(20, Math.min(1000, Number(opts.limit) || 300));
  const since = new Date(Date.now() - maxAgeMinutes * 60 * 1000);
  const selector = {
    createdAt: { $gte: since },
  };
  if (String(opts.sheetDocumentId || '').trim()) {
    selector.sheetDocumentId = String(opts.sheetDocumentId || '').trim();
  }
  if (String(opts.activeSheetId || '').trim()) {
    selector.activeSheetId = String(opts.activeSheetId || '').trim();
  }
  if (String(opts.sourceCellId || '').trim()) {
    selector.sourceCellId = normalizeCellId(opts.sourceCellId);
  }

  const rows = await AIProfileEvents.find(selector, {
    sort: { createdAt: -1 },
    limit,
  }).fetchAsync();

  const latestAiTraceRow = (Array.isArray(rows) ? rows : []).find((row) =>
    String(row && row.traceId ? row.traceId : '').startsWith('ai:'),
  );
  const traceId = String(latestAiTraceRow && latestAiTraceRow.traceId ? latestAiTraceRow.traceId : '');
  const traceRows = (Array.isArray(rows) ? rows : [])
    .filter((row) => String(row && row.traceId ? row.traceId : '') === traceId)
    .sort(
      (left, right) =>
        new Date(left && left.createdAt ? left.createdAt : 0).getTime() -
        new Date(right && right.createdAt ? right.createdAt : 0).getTime(),
    );

  const enqueueTs = pickStepTime(traceRows, 'enqueue.done');
  const claimedTs = pickStepTime(traceRows, 'job.claimed');
  const runningTs = pickStepTime(traceRows, 'job.running');
  const handlerEnterTs = pickStepTime(traceRows, 'job.handler.enter');
  const jobStartTs = pickStepTime(traceRows, 'job.start');
  const fetchStartTs = pickStepTime(traceRows, 'provider.fetch.start');
  const fetchSuccessTs = pickStepTime(traceRows, 'provider.fetch.success', 'last');
  const applyStartTs = pickStepTime(traceRows, 'applyTaskResult.start');
  const applyDoneTs = pickStepTime(traceRows, 'applyTaskResult.done', 'last');

  const providerFetchRow = traceRows.find(
    (row) => String(row && row.step ? row.step : '') === 'provider.fetch.success',
  );
  const providerFetchStartRow = traceRows.find(
    (row) => String(row && row.step ? row.step : '') === 'provider.fetch.start',
  );
  const applyDoneRow = [...traceRows]
    .reverse()
    .find((row) => String(row && row.step ? row.step : '') === 'applyTaskResult.done');

  return {
    found: !!traceRows.length,
    traceId,
    sourceCellId:
      String(
        (latestAiTraceRow && latestAiTraceRow.sourceCellId) ||
          opts.sourceCellId ||
          '',
      ) || '',
    sheetDocumentId:
      String(
        (latestAiTraceRow && latestAiTraceRow.sheetDocumentId) ||
          opts.sheetDocumentId ||
          '',
      ) || '',
    activeSheetId:
      String(
        (latestAiTraceRow && latestAiTraceRow.activeSheetId) ||
          opts.activeSheetId ||
          '',
      ) || '',
    formulaKind: String((latestAiTraceRow && latestAiTraceRow.formulaKind) || ''),
    provider: String((providerFetchRow && providerFetchRow.provider) || ''),
    triggeredBy: String((latestAiTraceRow && latestAiTraceRow.triggeredBy) || ''),
    aiProvider: {
      startedAt:
        providerFetchStartRow && providerFetchStartRow.createdAt
          ? providerFetchStartRow.createdAt
          : null,
      finishedAt:
        providerFetchRow && providerFetchRow.createdAt ? providerFetchRow.createdAt : null,
      durationMs:
        normalizeNumber(providerFetchRow && providerFetchRow.fetchMs) ??
        computeDuration(fetchStartTs, fetchSuccessTs),
    },
    recentEvents: traceRows.slice(-MAX_RECENT_EVENTS).map((row) => ({
      ts: row.createdAt || null,
      step: String(row.step || ''),
      elapsedMs: normalizeNumber(row.elapsedMs),
      fetchMs: normalizeNumber(row.fetchMs),
      attempts: Math.max(0, Number(row.attempts) || 0),
      provider: String(row.provider || ''),
    })),
    durationsMs: {
      queueToClaim: computeDuration(enqueueTs, claimedTs),
      queueToRunning: computeDuration(enqueueTs, runningTs),
      queueToHandlerEnter: computeDuration(enqueueTs, handlerEnterTs),
      queueToJobStart: computeDuration(enqueueTs, jobStartTs),
      queueToFetchStart: computeDuration(enqueueTs, fetchStartTs),
      providerFetch:
        normalizeNumber(providerFetchRow && providerFetchRow.fetchMs) ??
        computeDuration(fetchStartTs, fetchSuccessTs),
      apply:
        normalizeNumber(applyDoneRow && applyDoneRow.elapsedMs) ??
        computeDuration(applyStartTs, applyDoneTs),
      totalJobToApplyDone: computeDuration(enqueueTs, applyDoneTs),
      totalJobToFetchSuccess: computeDuration(enqueueTs, fetchSuccessTs),
    },
  };
}
