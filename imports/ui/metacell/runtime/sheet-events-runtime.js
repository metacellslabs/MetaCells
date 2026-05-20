import {
  subscribeWorkbookDocument,
  subscribeWorkbookEvents,
  subscribeWorkbookSocketStatus,
} from '../../../../lib/transport/ws-client.js';
import { rpc } from '../../../../lib/rpc-client.js';
import { renderChangedCellIds } from './compute-runtime.js';
import { getRequestRuntimeCache } from './runtime-cache-facade.js';
import { debugLog } from '../../../lib/debug-log.js';

export function shouldLogWorkbookEventDiagnostics() {
  return !!(
    typeof window !== 'undefined' &&
    window &&
    window.__METACELLS_DEBUG_WS__ === true
  );
}

function logWorkbookEventDiagnostics(payload) {
  if (!shouldLogWorkbookEventDiagnostics()) return;
  try {
    console.log(JSON.stringify(payload));
  } catch (_error) {}
}

function logPatchDecision(payload) {
  logWorkbookEventDiagnostics({
    scope: 'ws-client',
    event: 'patch.decision',
    ...payload,
  });
}

function recordAIClientProfileEvent(event, step, extra) {
  const traceId = String(event && event.debugTraceId ? event.debugTraceId : '');
  if (!traceId || !step) return;
  const payload = extra && typeof extra === 'object' ? extra : {};
  rpc('ai.recordClientProfileEvent', {
    traceId,
    step: String(step || ''),
    sheetDocumentId: String(event && event.sheetDocumentId ? event.sheetDocumentId : ''),
    activeSheetId: String(event && event.activeSheetId ? event.activeSheetId : ''),
    sourceCellId: String(event && event.sourceCellId ? event.sourceCellId : ''),
    formulaKind: String(event && event.formulaKind ? event.formulaKind : ''),
    eventType: String(event && event.type ? event.type : ''),
    sequence: Number(event && event.sequence ? event.sequence : 0),
    receiveLagMs:
      Number.isFinite(Number(event && event.timestamp)) && Number(event.timestamp) > 0
        ? Date.now() - Number(event.timestamp)
        : null,
    clientTimestamp: Date.now(),
    ...payload,
  }).catch(() => {});
}

function parseRevisionTime(value) {
  var text = String(value || '').trim();
  if (!text) return 0;
  var parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isRevisionOlderThan(nextRevision, currentRevision) {
  var next = String(nextRevision || '').trim();
  var current = String(currentRevision || '').trim();
  if (!next || !current || next === current) return false;
  var nextTime = parseRevisionTime(next);
  var currentTime = parseRevisionTime(current);
  if (nextTime && currentTime) return nextTime < currentTime;
  return next < current;
}

function pickNewerRevision(currentRevision, nextRevision) {
  var current = String(currentRevision || '').trim();
  var next = String(nextRevision || '').trim();
  if (!next) return current;
  if (!current || next === current) return next || current;
  var currentTime = parseRevisionTime(current);
  var nextTime = parseRevisionTime(next);
  if (currentTime && nextTime) return nextTime >= currentTime ? next : current;
  return next >= current ? next : current;
}

function getStoredCellSource(app, sheetId, cellId) {
  if (
    !app ||
    !app.storage ||
    !app.storage.storage ||
    typeof app.storage.storage.getCellSource !== 'function'
  ) {
    return '';
  }
  return String(app.storage.storage.getCellSource(sheetId, cellId) || '');
}

function getStoredCellSourceVersion(app, sheetId, cellId) {
  try {
    if (
      app &&
      app.storage &&
      typeof app.storage.getCellVersionInfo === 'function'
    ) {
      var info = app.storage.getCellVersionInfo(sheetId, cellId);
      return (
        Number(info && info.sourceVersion) ||
        Number(info && info.version) ||
        0
      );
    }
  } catch (_error) {}
  return 0;
}

function parseAttachmentSource(rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  var prefix = raw.indexOf('__ATTACHMENT__:') === 0
    ? '__ATTACHMENT__:'
    : (raw.indexOf('ATTACHMENT:') === 0 ? 'ATTACHMENT:' : '');
  if (!prefix) return null;
  try {
    var parsed = JSON.parse(raw.substring(prefix.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function buildAttachmentIdentity(rawValue) {
  var attachment = parseAttachmentSource(rawValue);
  if (!attachment) return '';
  return JSON.stringify({
    generated: attachment.generated === true,
    name: String(attachment.name || '').trim(),
    type: String(attachment.type || '').trim().toLowerCase(),
    startedAt: String(attachment.startedAt || '').trim(),
    sheetDocumentId: String(attachment.sheetDocumentId || '').trim(),
    sheetId: String(attachment.sheetId || '').trim(),
    cellId: String(attachment.cellId || '').trim().toUpperCase(),
  });
}

function isEquivalentAttachmentSourceTransition(currentSource, patchSource) {
  var currentIdentity = buildAttachmentIdentity(currentSource);
  if (!currentIdentity) return false;
  return currentIdentity === buildAttachmentIdentity(patchSource);
}

function pushUniqueCellId(target, cellId) {
  var normalized = String(cellId || '').trim().toUpperCase();
  if (!normalized) return;
  if (target.indexOf(normalized) === -1) target.push(normalized);
}

function collectVisiblePatchCellIds(event, visibleSheetId) {
  var patchBySheet =
    event && event.cellPatchBySheet && typeof event.cellPatchBySheet === 'object'
      ? event.cellPatchBySheet
      : null;
  var normalizedSheetId = String(visibleSheetId || '');
  var sheetPatch =
    patchBySheet &&
    patchBySheet[normalizedSheetId] &&
    typeof patchBySheet[normalizedSheetId] === 'object'
      ? patchBySheet[normalizedSheetId]
      : null;
  return sheetPatch
    ? Object.keys(sheetPatch)
        .map(function (cellId) {
          return String(cellId || '').trim().toUpperCase();
        })
        .filter(Boolean)
    : [];
}

export function mergeWorkbookEventRenderCellIds(event, visibleSheetId, changedCellIds) {
  var merged = [];
  if (Array.isArray(changedCellIds)) {
    changedCellIds.forEach(function (cellId) {
      pushUniqueCellId(merged, cellId);
    });
  }
  collectVisiblePatchCellIds(event, visibleSheetId).forEach(function (cellId) {
    pushUniqueCellId(merged, cellId);
  });
  if (
    event &&
    (
      String(event.type || '') === 'workbook.ai.completed' ||
      String(event.type || '') === 'workbook.ai.failed'
    )
  ) {
    pushUniqueCellId(merged, event.sourceCellId);
  }
  return merged;
}

function getKnownWorkbookRevision(app, fallbackRevision) {
  var knownRevision = String(fallbackRevision || '').trim();
  try {
    if (
      app &&
      app.storage &&
      app.storage.storage &&
      typeof app.storage.storage.getDocumentRevision === 'function'
    ) {
      knownRevision = pickNewerRevision(
        knownRevision,
        app.storage.storage.getDocumentRevision(),
      );
    }
  } catch (_error) {}
  try {
    if (
      app &&
      app.syncController &&
      typeof app.syncController.getState === 'function'
    ) {
      var syncState = app.syncController.getState();
      knownRevision = pickNewerRevision(
        knownRevision,
        syncState && syncState.runtimeRevision,
      );
      knownRevision = pickNewerRevision(
        knownRevision,
        syncState && syncState.documentRevision,
      );
    }
  } catch (_error) {}
  if (app) {
    knownRevision = pickNewerRevision(
      knownRevision,
      String(app.serverWorkbookRevision || '').trim(),
    );
  }
  return knownRevision;
}

export function shouldSkipWorkbookRuntimeEvent(
  eventType,
  eventPatchBySheet,
  changedCellIds,
  renderCellIds,
  options,
) {
  var patchSheetIds =
    eventPatchBySheet && typeof eventPatchBySheet === 'object'
      ? Object.keys(eventPatchBySheet)
      : [];
  if (
    String(eventType || '') !== 'workbook.runtime.updated' ||
    patchSheetIds.length !== 0 ||
    (Array.isArray(changedCellIds) && changedCellIds.length > 0) ||
    (Array.isArray(renderCellIds) && renderCellIds.length > 0)
  ) {
    return false;
  }
  var opts = options && typeof options === 'object' ? options : {};
  var eventRevision = String(opts.eventRevision || '').trim();
  if (!eventRevision) return true;
  var knownRevision = getKnownWorkbookRevision(opts.app, opts.knownRevision || '');
  if (!knownRevision) return false;
  return !isRevisionOlderThan(knownRevision, eventRevision);
}

export function shouldTreatSocketStatusAsReconnect(
  hasSeenSocketStatus,
  lastSocketConnected,
  nextConnected,
) {
  return !!hasSeenSocketStatus && !!nextConnected && !lastSocketConnected;
}

export function applyWorkbookEventRuntimePatch(
  app,
  visibleSheetId,
  sheetPatch,
  eventMeta,
) {
  if (!app || !visibleSheetId || !sheetPatch || typeof sheetPatch !== 'object') {
    logPatchDecision({
      step: 'runtime_patch.skipped',
      reason: 'missing_runtime_patch_inputs',
      visibleSheetId: String(visibleSheetId || ''),
      sequence: Number(eventMeta && eventMeta.sequence ? eventMeta.sequence : 0),
    });
    return { applied: false, requiresSnapshotFallback: false };
  }
  var didApply = false;
  var requiresSnapshotFallback = false;

  Object.keys(sheetPatch).forEach(function (cellId) {
    if (requiresSnapshotFallback) return;
    var normalizedCellId = String(cellId || '').toUpperCase();
    if (!normalizedCellId) return;
    var patch =
      sheetPatch[normalizedCellId] && typeof sheetPatch[normalizedCellId] === 'object'
        ? sheetPatch[normalizedCellId]
        : null;
    if (!patch) return;
    if (patch.clear === true) {
      if (
        app.storage &&
        typeof app.storage.applyServerCellPatch === 'function' &&
        app.storage.applyServerCellPatch(visibleSheetId, normalizedCellId, patch)
      ) {
        didApply = true;
      } else {
        logPatchDecision({
          step: 'runtime_patch.rejected',
          reason: 'clear_patch_apply_failed',
          visibleSheetId: String(visibleSheetId || ''),
          cellId: normalizedCellId,
          sequence: Number(eventMeta && eventMeta.sequence ? eventMeta.sequence : 0),
        });
        requiresSnapshotFallback = true;
      }
      return;
    }

    var patchSourceProvided = Object.prototype.hasOwnProperty.call(patch, 'source');
    var patchSource = patchSourceProvided ? String(patch.source || '') : '';
    var currentSource = getStoredCellSource(app, visibleSheetId, normalizedCellId);
    var patchSourceVersion = Number(patch.sourceVersion || 0);
    var currentSourceVersion = getStoredCellSourceVersion(
      app,
      visibleSheetId,
      normalizedCellId,
    );

    if (
      patchSourceProvided &&
      currentSource &&
      patchSource !== currentSource &&
      !isEquivalentAttachmentSourceTransition(currentSource, patchSource)
    ) {
      logPatchDecision({
        step: 'runtime_patch.rejected',
        reason: 'source_mismatch',
        visibleSheetId: String(visibleSheetId || ''),
        cellId: normalizedCellId,
        currentSource: currentSource,
        patchSource: patchSource,
        sequence: Number(eventMeta && eventMeta.sequence ? eventMeta.sequence : 0),
      });
      requiresSnapshotFallback = true;
      return;
    }

    if (
      patchSourceVersion > 0 &&
      currentSourceVersion > 0 &&
      patchSourceVersion < currentSourceVersion
    ) {
      logPatchDecision({
        step: 'runtime_patch.rejected',
        reason: 'source_version_older_than_local',
        visibleSheetId: String(visibleSheetId || ''),
        cellId: normalizedCellId,
        currentSourceVersion: currentSourceVersion,
        patchSourceVersion: patchSourceVersion,
        sequence: Number(eventMeta && eventMeta.sequence ? eventMeta.sequence : 0),
      });
      return;
    }

    var nextPatch = {
      generatedBy: String(patch.generatedBy || '').toUpperCase(),
      value: String(patch.value == null ? '' : patch.value),
      displayValue: String(
        patch.displayValue == null ? patch.value || '' : patch.displayValue,
      ),
      state: String(patch.state || ''),
      error: String(patch.error || ''),
      sourceVersion: patchSourceVersion,
      computedVersion: Number(patch.computedVersion || 0),
      dependencyVersion: Number(patch.dependencyVersion || 0),
      dependencySignature: String(patch.dependencySignature || ''),
    };
    if (patchSourceProvided) {
      nextPatch.source = patchSource;
    }
    if (patch.valuePayloadRef && typeof patch.valuePayloadRef === 'object') {
      nextPatch.valuePayloadRef = { ...patch.valuePayloadRef };
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'displayShort')) {
      nextPatch.displayShort = String(patch.displayShort || '');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'displayTruncated')) {
      nextPatch.displayTruncated = patch.displayTruncated === true;
    }
    if (
      patch.displayValuePayloadRef &&
      typeof patch.displayValuePayloadRef === 'object'
    ) {
      nextPatch.displayValuePayloadRef = { ...patch.displayValuePayloadRef };
    }

    if (
      app.storage &&
      typeof app.storage.applyServerCellPatch === 'function' &&
      app.storage.applyServerCellPatch(
        visibleSheetId,
        normalizedCellId,
        nextPatch,
      )
    ) {
      didApply = true;
      logPatchDecision({
        step: 'runtime_patch.applied',
        visibleSheetId: String(visibleSheetId || ''),
        cellId: normalizedCellId,
        state: String(patch.state || ''),
        displayValue: String(
          patch.displayValue == null ? patch.value || '' : patch.displayValue,
        ),
        sequence: Number(eventMeta && eventMeta.sequence ? eventMeta.sequence : 0),
      });
    } else {
      logPatchDecision({
        step: 'runtime_patch.rejected',
        reason: 'apply_server_cell_patch_failed',
        visibleSheetId: String(visibleSheetId || ''),
        cellId: normalizedCellId,
        sequence: Number(eventMeta && eventMeta.sequence ? eventMeta.sequence : 0),
      });
    }
  });

  return {
    applied: didApply,
    requiresSnapshotFallback: requiresSnapshotFallback,
  };
}

function applyWorkbookEventCellPatch(app, event, visibleSheetId, changedCellIds) {
  if (
    !app ||
    !event ||
    !app.storage ||
    !app.storage.storage ||
    typeof app.storage.storage.snapshot !== 'function' ||
    typeof app.storage.storage.replaceAll !== 'function'
  ) {
    return false;
  }
  var patchBySheet =
    event.cellPatchBySheet && typeof event.cellPatchBySheet === 'object'
      ? event.cellPatchBySheet
      : null;
  if (!patchBySheet) {
    logPatchDecision({
      step: 'event_patch.skipped',
      reason: 'missing_patch_by_sheet',
      eventType: String(event && event.type || ''),
      visibleSheetId: String(visibleSheetId || ''),
      sequence: Number(event && event.sequence ? event.sequence : 0),
    });
    return false;
  }
  var sheetPatch =
    patchBySheet[visibleSheetId] && typeof patchBySheet[visibleSheetId] === 'object'
      ? patchBySheet[visibleSheetId]
      : null;
  if (!sheetPatch) {
    logPatchDecision({
      step: 'event_patch.skipped',
      reason: 'missing_visible_sheet_patch',
      eventType: String(event && event.type || ''),
      visibleSheetId: String(visibleSheetId || ''),
      patchedSheetIds: Object.keys(patchBySheet),
      sequence: Number(event && event.sequence ? event.sequence : 0),
    });
    return false;
  }
  var debugTraceId = String(event.debugTraceId || '');
  var receiveLagMs =
    Number.isFinite(Number(event.timestamp)) && Number(event.timestamp) > 0
      ? Date.now() - Number(event.timestamp)
      : null;
  var patchApplyStartedAt = Date.now();
  var runtimePatchResult = applyWorkbookEventRuntimePatch(
    app,
    visibleSheetId,
    sheetPatch,
    {
      sequence: Number(event.sequence || 0),
      eventType: String(event.type || ''),
    },
  );
  if (!runtimePatchResult.applied || runtimePatchResult.requiresSnapshotFallback) {
    logPatchDecision({
      step: 'event_patch.rejected',
      eventType: String(event && event.type || ''),
      visibleSheetId: String(visibleSheetId || ''),
      changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
      applied: runtimePatchResult.applied === true,
      requiresSnapshotFallback: runtimePatchResult.requiresSnapshotFallback === true,
      sequence: Number(event && event.sequence ? event.sequence : 0),
    });
    return false;
  }
  logPatchDecision({
    step: 'event_patch.applied',
    eventType: String(event && event.type || ''),
    visibleSheetId: String(visibleSheetId || ''),
    changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
    sequence: Number(event && event.sequence ? event.sequence : 0),
  });
  if (debugTraceId) {
    debugLog('aiClientPatch', '[ai-latency][client]', {
      traceId: debugTraceId,
      step: 'event.patch.applied',
      eventType: String(event.type || ''),
      receiveLagMs: receiveLagMs,
      applyMs: Date.now() - patchApplyStartedAt,
      changedCellCount: Array.isArray(changedCellIds) ? changedCellIds.length : 0,
      visibleSheetId: String(visibleSheetId || ''),
    });
    recordAIClientProfileEvent(event, 'event.patch.applied', {
      applyMs: Date.now() - patchApplyStartedAt,
      changedCellCount: Array.isArray(changedCellIds) ? changedCellIds.length : 0,
      visibleSheetId: String(visibleSheetId || ''),
    });
  }
  renderChangedCellIds(
    app,
    mergeWorkbookEventRenderCellIds(event, visibleSheetId, changedCellIds),
  );
  if (debugTraceId) {
    debugLog('aiClientPatch', '[ai-latency][client]', {
      traceId: debugTraceId,
      step: 'event.render.done',
      eventType: String(event.type || ''),
      receiveLagMs: receiveLagMs,
      totalClientMs: Date.now() - patchApplyStartedAt,
      changedCellCount: Array.isArray(changedCellIds) ? changedCellIds.length : 0,
    });
    recordAIClientProfileEvent(event, 'event.render.done', {
      totalClientMs: Date.now() - patchApplyStartedAt,
      changedCellCount: Array.isArray(changedCellIds) ? changedCellIds.length : 0,
      visibleSheetId: String(visibleSheetId || ''),
    });
  }
  return true;
}

function hasMatchingRefreshRequest(app, visibleSheetId, changedCellIds, forceRefreshAI) {
  if (!app) return false;
  const request = getRequestRuntimeCache(app).refreshVisibleSheetRequest;
  if (!request) return false;
  const signature = JSON.stringify({
    sheetId: String(visibleSheetId || ''),
    forceRefreshAI: forceRefreshAI === true,
    targetCellIds: Array.isArray(changedCellIds)
      ? changedCellIds.map((cellId) => String(cellId || '').toUpperCase()).filter(Boolean)
      : [],
  });
  return request.signature === signature;
}

export function attachSheetEventSubscription(app) {
  if (!app || !app.sheetDocumentId) return function () {};
  app.serverPushEventsEnabled = false;

  let refreshTimer = null;
  let refreshRevisionCheckToken = 0;
  let lastSeenRevision = String(app.serverWorkbookRevision || '');
  let lastSeenSequence = 0;
  let lastSocketConnected = false;
  let hasSeenSocketStatus = false;
  const clearRefreshTimer = () => {
    if (refreshTimer && typeof window !== 'undefined') {
      window.clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  };

  const scheduleRefresh = (eventRevision, changedCellIds, options) => {
    const opts = options && typeof options === 'object' ? options : {};
    const forceRefreshAI = opts.forceRefreshAI === true;
    const forceFetchIfRevisionSeen = opts.forceFetchIfRevisionSeen === true;
    const preferFullSnapshot = opts.preferFullSnapshot === true;
    if (
      !app ||
      typeof app.computeAll !== 'function' ||
      typeof app.refreshVisibleSheetFromServer !== 'function'
    ) {
      logPatchDecision({
        step: 'refresh.skipped',
        reason: 'missing_refresh_handlers',
        eventRevision: String(eventRevision || ''),
      });
      return;
    }
    if (app.hasActiveEditSession && app.hasActiveEditSession()) {
      logPatchDecision({
        step: 'refresh.skipped',
        reason: 'active_edit_session',
        eventRevision: String(eventRevision || ''),
        changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
      });
      if (!refreshTimer && typeof window !== 'undefined') {
        refreshTimer = window.setTimeout(() => {
          refreshTimer = null;
          scheduleRefresh(eventRevision, changedCellIds, options);
        }, 250);
      }
      return;
    }
    const currentVisibleSheetId =
      typeof app.getVisibleSheetId === 'function'
        ? String(app.getVisibleSheetId() || '')
        : String(app.activeSheetId || '');
    if (
      !forceFetchIfRevisionSeen &&
      hasMatchingRefreshRequest(
        app,
        currentVisibleSheetId,
        changedCellIds,
        forceRefreshAI,
      )
    ) {
      logPatchDecision({
        step: 'refresh.skipped',
        reason: 'matching_refresh_request',
        visibleSheetId: currentVisibleSheetId,
        eventRevision: String(eventRevision || ''),
        changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
      });
      return;
    }
    if (refreshTimer || typeof window === 'undefined') {
      logPatchDecision({
        step: 'refresh.skipped',
        reason: refreshTimer ? 'refresh_timer_already_scheduled' : 'missing_window',
        visibleSheetId: currentVisibleSheetId,
        eventRevision: String(eventRevision || ''),
      });
      return;
    }
    logPatchDecision({
      step: 'refresh.scheduled',
      visibleSheetId: currentVisibleSheetId,
      eventRevision: String(eventRevision || ''),
      changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
      forceFetchIfRevisionSeen: forceFetchIfRevisionSeen,
      preferFullSnapshot: preferFullSnapshot,
    });
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      if (app.hasActiveEditSession && app.hasActiveEditSession()) {
        logPatchDecision({
          step: 'refresh.aborted',
          reason: 'active_edit_session_on_fire',
          eventRevision: String(eventRevision || ''),
        });
        scheduleRefresh(eventRevision, changedCellIds, options);
        return;
      }
      const knownRevision = String(
        opts.knownRevisionOverride || app.serverWorkbookRevision || lastSeenRevision || '',
      );
      const hintedRevision = String(eventRevision || '');
      const reloadSnapshot = function () {
        logPatchDecision({
          step: 'refresh.reload_selective',
          knownRevision: knownRevision,
          eventRevision: String(eventRevision || ''),
          changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
        });
        return app.refreshVisibleSheetFromServer({
          bypassPendingEdit: true,
          forceRefreshAI: forceRefreshAI,
          targetCellIds: changedCellIds,
        });
      };
      if (hintedRevision && hintedRevision === knownRevision && !forceFetchIfRevisionSeen) {
        lastSeenRevision = hintedRevision;
        logPatchDecision({
          step: 'refresh.skipped',
          reason: 'hinted_revision_matches_known',
          knownRevision: knownRevision,
          hintedRevision: hintedRevision,
        });
        return;
      }
      const revisionCheckToken = ++refreshRevisionCheckToken;
      rpc('sheets.getSyncState', app.sheetDocumentId)
        .then((result) => {
          if (revisionCheckToken !== refreshRevisionCheckToken) return;
          const nextRevision = String(
            result && result.runtimeRevision ? result.runtimeRevision : '',
          );
          if (!nextRevision) {
            logPatchDecision({
              step: 'refresh.sync_state_empty_revision',
              knownRevision: knownRevision,
              eventRevision: String(eventRevision || ''),
            });
            reloadSnapshot();
            return;
          }
          lastSeenRevision = nextRevision;
          if (nextRevision === knownRevision) {
            if (forceFetchIfRevisionSeen || preferFullSnapshot) {
              reloadSnapshot();
            }
            logPatchDecision({
              step: 'refresh.sync_state_same_revision',
              knownRevision: knownRevision,
              nextRevision: nextRevision,
              forceFetchIfRevisionSeen: forceFetchIfRevisionSeen,
              preferFullSnapshot: preferFullSnapshot,
            });
            return;
          }
          if (
            nextRevision !== knownRevision ||
            forceFetchIfRevisionSeen ||
            preferFullSnapshot
          ) {
            logPatchDecision({
              step: 'refresh.sync_state_reload',
              knownRevision: knownRevision,
              nextRevision: nextRevision,
              forceFetchIfRevisionSeen: forceFetchIfRevisionSeen,
              preferFullSnapshot: preferFullSnapshot,
            });
            reloadSnapshot();
            return;
          }
          logPatchDecision({
            step: 'refresh.selective_refresh',
            knownRevision: knownRevision,
            nextRevision: nextRevision,
            changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
          });
          app.refreshVisibleSheetFromServer({
            bypassPendingEdit: true,
            forceRefreshAI: forceRefreshAI,
            targetCellIds: changedCellIds,
          });
        })
        .catch(() => {
          if (revisionCheckToken !== refreshRevisionCheckToken) return;
          if (preferFullSnapshot) {
            logPatchDecision({
              step: 'refresh.sync_state_error_full_snapshot',
              knownRevision: knownRevision,
              eventRevision: String(eventRevision || ''),
            });
            reloadSnapshot();
            return;
          }
          logPatchDecision({
            step: 'refresh.sync_state_error_selective_refresh',
            knownRevision: knownRevision,
            eventRevision: String(eventRevision || ''),
            changedCellIds: Array.isArray(changedCellIds) ? changedCellIds : [],
          });
          app.refreshVisibleSheetFromServer({
            bypassPendingEdit: true,
            forceRefreshAI: forceRefreshAI,
            targetCellIds: changedCellIds,
          });
        });
    }, 40);
  };

  const unsubscribeStatus = subscribeWorkbookSocketStatus((status) => {
    const nextConnected = !!(status && status.connected);
    const didReconnect = shouldTreatSocketStatusAsReconnect(
      hasSeenSocketStatus,
      lastSocketConnected,
      nextConnected,
    );
    hasSeenSocketStatus = true;
    lastSocketConnected = nextConnected;
    app.serverPushEventsEnabled = nextConnected;
    app.serverPushConnectionState = status && status.state ? String(status.state) : 'disconnected';
    if (
      nextConnected &&
      app.startupRecomputeTimerId &&
      typeof app.scheduleStartupRecompute === 'function'
    ) {
      app.scheduleStartupRecompute();
    }
    if (app.syncController && typeof app.syncController.dispatch === 'function') {
      app.syncController.dispatch({
        type: nextConnected ? 'WS_CONNECTED' : 'WS_DISCONNECTED',
      });
    }
    if (typeof app.publishUiState === 'function') app.publishUiState();
    if (didReconnect) {
      scheduleRefresh('', [], {
        forceRefreshAI: false,
        forceFetchIfRevisionSeen: true,
        preferFullSnapshot: true,
        knownRevisionOverride: String(app.serverWorkbookRevision || lastSeenRevision || ''),
      });
    }
  });
  const unsubscribeEvents = subscribeWorkbookEvents((message) => {
    if (!message || message.type !== 'workbook.event') return;
    if (String(message.sheetDocumentId || '') !== String(app.sheetDocumentId || '')) {
      return;
    }
    const event = message.event && typeof message.event === 'object' ? message.event : {};
    const eventType = String(event.type || '');
    if (eventType === 'workbook.ai.progress') {
      if (typeof app.recordBrainstormProgress === 'function') {
        app.recordBrainstormProgress(event);
      }
      return;
    }
    const debugTraceId = String(event.debugTraceId || '');
    const eventPatchBySheet =
      event.cellPatchBySheet && typeof event.cellPatchBySheet === 'object'
        ? event.cellPatchBySheet
        : null;
    if (eventPatchBySheet) {
      logWorkbookEventDiagnostics({
        scope: 'ws-client',
        event: 'patch.received',
        eventType,
        sheetDocumentId: String(message.sheetDocumentId || ''),
        activeSheetId: String(event.activeSheetId || ''),
        sequence: Number(event.sequence || message.sequence || 0),
        changedCellIds: Array.isArray(event.changedCellIds)
          ? event.changedCellIds.map((cellId) => String(cellId || '').toUpperCase())
          : [],
        patchedSheetIds: Object.keys(eventPatchBySheet),
      });
    }
    if (eventType === 'workbook.recompute.started') {
      app.bulkRecomputeActive = true;
      if (typeof app.publishUiState === 'function') app.publishUiState();
      return;
    }
    const eventRevision = String(
      event.runtimeRevision ||
        (eventType === 'workbook.runtime.updated' ? event.revision || '' : ''),
    );
    const eventDocumentRevision = String(event.documentRevision || '');
    const eventSequence = Number(event.sequence || message.sequence || 0);
    const eventSheetId = String(event.activeSheetId || '');
    const changedCellIds = Array.isArray(event.changedCellIds)
      ? event.changedCellIds
      : [];
    if (debugTraceId) {
      debugLog('aiClientEvent', '[ai-latency][client]', {
        traceId: debugTraceId,
        step: 'event.received',
        eventType: eventType,
        receiveLagMs:
          Number.isFinite(Number(event.timestamp)) && Number(event.timestamp) > 0
            ? Date.now() - Number(event.timestamp)
            : null,
        changedCellCount: changedCellIds.length,
        sequence: eventSequence,
      });
      recordAIClientProfileEvent(event, 'event.received', {
        changedCellCount: changedCellIds.length,
      });
    }
    const visibleSheetId =
      typeof app.getVisibleSheetId === 'function'
        ? String(app.getVisibleSheetId() || '')
        : String(app.activeSheetId || '');
    const previousKnownRevision = String(
      app.serverWorkbookRevision || lastSeenRevision || '',
    );
    const eventRenderCellIds = mergeWorkbookEventRenderCellIds(
      event,
      visibleSheetId,
      changedCellIds,
    );
    if (
      app.startupRecomputeTimerId &&
      typeof app.scheduleStartupRecompute === 'function' &&
      (
        eventType === 'workbook.runtime.updated' ||
        eventType === 'workbook.ai.completed' ||
        eventType === 'workbook.ai.failed'
      ) &&
      (
        !eventSheetId ||
        !visibleSheetId ||
        eventSheetId === visibleSheetId
      )
    ) {
      app.scheduleStartupRecompute();
    }
    if (
      shouldSkipWorkbookRuntimeEvent(
        eventType,
        eventPatchBySheet,
        changedCellIds,
        eventRenderCellIds,
        {
          app: app,
          eventRevision: eventRevision,
          knownRevision: previousKnownRevision,
        },
      )
    ) {
      logPatchDecision({
        step: 'event.skipped',
        reason: 'empty_runtime_event',
        eventType: eventType,
        visibleSheetId: visibleSheetId,
        eventRevision: eventRevision,
        });
      return;
    }
    if (app.syncController && typeof app.syncController.dispatch === 'function') {
      app.syncController.dispatch({
        type: 'REMOTE_PATCH_RECEIVED',
        sequence: eventSequence,
        runtimeRevision: eventRevision,
        documentRevision: eventDocumentRevision,
        changedCellIds: changedCellIds,
      });
    }
    if (Number.isFinite(eventSequence) && eventSequence > 0) {
      if (eventSequence <= lastSeenSequence) {
        logPatchDecision({
          step: 'event.skipped',
          reason: 'sequence_not_new',
          sequence: eventSequence,
          lastSeenSequence: lastSeenSequence,
          eventType: eventType,
        });
        return;
      }
      lastSeenSequence = eventSequence;
    }
    if (
      eventRevision &&
      isRevisionOlderThan(
        eventRevision,
        app.serverWorkbookRevision || lastSeenRevision || '',
      )
    ) {
      logPatchDecision({
        step: 'event.skipped',
        reason: 'runtime_revision_older_than_known',
        eventType: eventType,
        eventRevision: eventRevision,
        knownRevision: String(app.serverWorkbookRevision || lastSeenRevision || ''),
      });
      return;
    }
    if (eventRevision && eventRevision === String(lastSeenRevision || '')) {
      const patchBySheet = eventPatchBySheet;
      const visibleSheetPatch =
        patchBySheet &&
        patchBySheet[visibleSheetId] &&
        typeof patchBySheet[visibleSheetId] === 'object'
          ? patchBySheet[visibleSheetId]
          : null;
      if (!visibleSheetPatch) {
        logPatchDecision({
          step: 'event.skipped',
          reason: 'same_revision_without_visible_patch',
          eventType: eventType,
          visibleSheetId: visibleSheetId,
          patchedSheetIds: eventPatchBySheet ? Object.keys(eventPatchBySheet) : [],
          eventRevision: eventRevision,
        });
        return;
      }
    }
    const appliedPatch = applyWorkbookEventCellPatch(
      app,
      event,
      visibleSheetId,
      eventRenderCellIds,
    );
    if (eventRevision) {
      lastSeenRevision = eventRevision;
    }
    if (
      eventType === 'workbook.recompute.completed' ||
      eventType === 'workbook.recompute.failed'
    ) {
      app.bulkRecomputeActive = false;
      if (typeof app.publishUiState === 'function') app.publishUiState();
      scheduleRefresh(eventRevision, changedCellIds, {
        forceRefreshAI: false,
        forceFetchIfRevisionSeen: true,
        preferFullSnapshot: true,
        knownRevisionOverride: previousKnownRevision,
      });
      if (debugTraceId) {
        debugLog('aiClientRefresh', '[ai-latency][client]', {
          traceId: debugTraceId,
          step: 'event.refresh.scheduled',
          eventType: eventType,
          appliedPatch: appliedPatch,
          changedCellCount: changedCellIds.length,
          reason: 'bulk-recompute-terminal',
        });
        recordAIClientProfileEvent(event, 'event.refresh.scheduled', {
          appliedPatch: appliedPatch,
          changedCellCount: changedCellIds.length,
          reason: 'bulk-recompute-terminal',
        });
      }
      return;
    }
    if (appliedPatch && eventRevision) {
      app.serverWorkbookRevision = eventRevision;
    }
    if (
      eventDocumentRevision &&
      app.storage &&
      app.storage.storage &&
      typeof app.storage.storage.setDocumentRevision === 'function'
    ) {
      app.storage.storage.setDocumentRevision(eventDocumentRevision);
    }
    if (
      eventType === 'workbook.runtime.updated' ||
      eventType === 'workbook.ai.completed' ||
      eventType === 'workbook.ai.failed'
    ) {
      if (app.bulkRecomputeActive) {
        logPatchDecision({
          step: 'event.skipped',
          reason: 'bulk_recompute_active',
          eventType: eventType,
          changedCellIds: changedCellIds,
          renderCellIds: eventRenderCellIds,
        });
        return;
      }
      if (
        eventSheetId &&
        visibleSheetId &&
        eventSheetId !== visibleSheetId
      ) {
        logPatchDecision({
          step: 'event.skipped',
          reason: 'event_sheet_mismatch',
          eventType: eventType,
          eventSheetId: eventSheetId,
          visibleSheetId: visibleSheetId,
          changedCellIds: eventRenderCellIds,
        });
        return;
      }
      if (
        appliedPatch &&
        (
          eventType === 'workbook.runtime.updated' ||
          eventType === 'workbook.ai.completed' ||
          eventType === 'workbook.ai.failed'
        )
      ) {
        logPatchDecision({
          step: 'event.skipped',
          reason: 'patch_already_applied',
          eventType: eventType,
          changedCellIds: eventRenderCellIds,
          eventRevision: eventRevision,
        });
        return;
      }
      scheduleRefresh(eventRevision, eventRenderCellIds, {
        forceRefreshAI: false,
        forceFetchIfRevisionSeen:
          eventType === 'workbook.ai.completed' ||
          eventType === 'workbook.ai.failed'
            ? true
            : !appliedPatch,
        preferFullSnapshot:
          !!eventRevision &&
          eventRevision !== previousKnownRevision,
        knownRevisionOverride: previousKnownRevision,
      });
      if (debugTraceId) {
        debugLog('aiClientRefresh', '[ai-latency][client]', {
          traceId: debugTraceId,
          step: 'event.refresh.scheduled',
          eventType: eventType,
          appliedPatch: appliedPatch,
          changedCellCount: changedCellIds.length,
          eventRevision: eventRevision,
          previousKnownRevision: previousKnownRevision,
        });
        recordAIClientProfileEvent(event, 'event.refresh.scheduled', {
          appliedPatch: appliedPatch,
          changedCellCount: changedCellIds.length,
          eventRevision: eventRevision,
          previousKnownRevision: previousKnownRevision,
        });
      }
    }
  });
  const unsubscribeDoc = subscribeWorkbookDocument(app.sheetDocumentId);

  return function detachSheetEventSubscription() {
    app.serverPushEventsEnabled = false;
    app.serverPushConnectionState = 'disconnected';
    if (typeof app.publishUiState === 'function') app.publishUiState();
    clearRefreshTimer();
    unsubscribeEvents();
    unsubscribeStatus();
    unsubscribeDoc();
  };
}
