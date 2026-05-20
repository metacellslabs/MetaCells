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
    receiveLagMs: normalizeNumber(source.receiveLagMs),
    applyMs: normalizeNumber(source.applyMs),
    totalClientMs: normalizeNumber(source.totalClientMs),
    clientTimestamp: normalizeNumber(source.clientTimestamp),
    eventType: normalizeText(source.eventType, 80),
    sequence: Math.max(0, Number(source.sequence) || 0),
    changedCellCount: normalizeNumber(source.changedCellCount),
    visibleSheetId: normalizeText(source.visibleSheetId, 80),
    appliedPatch: source.appliedPatch === true,
    eventRevision: normalizeText(source.eventRevision, 80),
    previousKnownRevision: normalizeText(source.previousKnownRevision, 80),
    reason: normalizeText(source.reason, 120),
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
  const preflightStartTs = pickStepTime(traceRows, 'preflight.start');
  const preflightDoneTs = pickStepTime(traceRows, 'preflight.done', 'last');
  const preflightDependencyCheckStartTs = pickStepTime(
    traceRows,
    'preflight.dependency_check.start',
  );
  const preflightDependencyCheckDoneTs = pickStepTime(
    traceRows,
    'preflight.dependency_check.done',
    'last',
  );
  const preflightBuildPayloadStartTs = pickStepTime(
    traceRows,
    'preflight.build_payload.start',
  );
  const preflightBuildPayloadDoneTs = pickStepTime(
    traceRows,
    'preflight.build_payload.done',
    'last',
  );
  const preflightSkipResolvedStartTs = pickStepTime(
    traceRows,
    'preflight.skip_resolved.start',
  );
  const preflightSkipResolvedDoneTs = pickStepTime(
    traceRows,
    'preflight.skip_resolved.done',
    'last',
  );
  const jobStartTs = pickStepTime(traceRows, 'job.start');
  const fetchStartTs = pickStepTime(traceRows, 'provider.fetch.start');
  const fetchSuccessTs = pickStepTime(traceRows, 'provider.fetch.success', 'last');
  const applyStartTs = pickStepTime(traceRows, 'applyTaskResult.start');
  const applyDoneTs = pickStepTime(traceRows, 'applyTaskResult.done', 'last');
  const clientEventReceivedTs = pickStepTime(traceRows, 'event.received');
  const clientPatchAppliedTs = pickStepTime(traceRows, 'event.patch.applied', 'last');
  const clientRenderDoneTs = pickStepTime(traceRows, 'event.render.done', 'last');
  const clientRefreshScheduledTs = pickStepTime(
    traceRows,
    'event.refresh.scheduled',
    'last',
  );
  const continuationStartTs = pickStepTime(traceRows, 'continueAsyncCellRun.start');
  const continuationComputeDoneTs = pickStepTime(
    traceRows,
    'continueAsyncCellRun.compute.done',
    'last',
  );
  const continuationDoneTs = pickStepTime(
    traceRows,
    'continueAsyncCellRun.done',
    'last',
  );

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
      receiveLagMs: normalizeNumber(row.receiveLagMs),
      applyMs: normalizeNumber(row.applyMs),
      totalClientMs: normalizeNumber(row.totalClientMs),
      attempts: Math.max(0, Number(row.attempts) || 0),
      provider: String(row.provider || ''),
      eventType: String(row.eventType || ''),
    })),
    durationsMs: {
      queueToClaim: computeDuration(enqueueTs, claimedTs),
      queueToRunning: computeDuration(enqueueTs, runningTs),
      queueToHandlerEnter: computeDuration(enqueueTs, handlerEnterTs),
      queueToJobStart: computeDuration(enqueueTs, jobStartTs),
      queueToFetchStart: computeDuration(enqueueTs, fetchStartTs),
      handlerEnterToJobStart: computeDuration(handlerEnterTs, jobStartTs),
      handlerEnterToFetchStart: computeDuration(handlerEnterTs, fetchStartTs),
      preflightTotal: computeDuration(preflightStartTs, preflightDoneTs),
      preflightToFetchStart: computeDuration(preflightStartTs, fetchStartTs),
      preflightDependencyCheck: computeDuration(
        preflightDependencyCheckStartTs,
        preflightDependencyCheckDoneTs,
      ),
      preflightBuildPayload: computeDuration(
        preflightBuildPayloadStartTs,
        preflightBuildPayloadDoneTs,
      ),
      preflightSkipResolved: computeDuration(
        preflightSkipResolvedStartTs,
        preflightSkipResolvedDoneTs,
      ),
      jobStartToFetchStart: computeDuration(jobStartTs, fetchStartTs),
      providerFetch:
        normalizeNumber(providerFetchRow && providerFetchRow.fetchMs) ??
        computeDuration(fetchStartTs, fetchSuccessTs),
      continuationToComputeDone: computeDuration(
        continuationStartTs,
        continuationComputeDoneTs,
      ),
      continuationTotal: computeDuration(continuationStartTs, continuationDoneTs),
      apply:
        normalizeNumber(applyDoneRow && applyDoneRow.elapsedMs) ??
        computeDuration(applyStartTs, applyDoneTs),
      totalJobToApplyDone: computeDuration(enqueueTs, applyDoneTs),
      totalJobToClientEventReceived: computeDuration(enqueueTs, clientEventReceivedTs),
      totalJobToClientRenderDone: computeDuration(enqueueTs, clientRenderDoneTs),
      totalJobToFetchSuccess: computeDuration(enqueueTs, fetchSuccessTs),
      serverOverheadAfterProvider: computeDuration(fetchSuccessTs, applyDoneTs),
      eventPublishToClientReceived: computeDuration(applyDoneTs, clientEventReceivedTs),
      clientEventToPatchApplied: computeDuration(
        clientEventReceivedTs,
        clientPatchAppliedTs,
      ),
      clientPatchToRenderDone: computeDuration(clientPatchAppliedTs, clientRenderDoneTs),
      clientEventToRenderDone: computeDuration(clientEventReceivedTs, clientRenderDoneTs),
      clientRefreshScheduledAfterApply: computeDuration(
        applyDoneTs,
        clientRefreshScheduledTs,
      ),
      serverOverheadExcludingProvider:
        computeDuration(enqueueTs, applyDoneTs) != null &&
        (normalizeNumber(providerFetchRow && providerFetchRow.fetchMs) ??
          computeDuration(fetchStartTs, fetchSuccessTs)) != null
          ? Math.max(
              0,
              computeDuration(enqueueTs, applyDoneTs) -
                (normalizeNumber(providerFetchRow && providerFetchRow.fetchMs) ??
                  computeDuration(fetchStartTs, fetchSuccessTs)),
            )
          : null,
    },
  };
}
