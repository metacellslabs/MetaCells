import {
  subscribeWorkbookDocument,
  subscribeWorkbookEvents,
  subscribeWorkbookSocketStatus,
} from '../../../../lib/transport/ws-client.js';
import { rpc } from '../../../../lib/rpc-client.js';
import { renderChangedCellIds } from './compute-runtime.js';
import { getRequestRuntimeCache } from './runtime-cache-facade.js';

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

function applyWorkbookEventRuntimePatch(app, visibleSheetId, sheetPatch) {
  if (!app || !visibleSheetId || !sheetPatch || typeof sheetPatch !== 'object') {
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
        requiresSnapshotFallback = true;
      }
      return;
    }

    var patchSourceProvided = Object.prototype.hasOwnProperty.call(patch, 'source');
    var patchSource = patchSourceProvided ? String(patch.source || '') : '';
    var currentSource = getStoredCellSource(app, visibleSheetId, normalizedCellId);

    if (patchSourceProvided && currentSource && patchSource !== currentSource) {
      requiresSnapshotFallback = true;
      return;
    }

    if (
      app.storage &&
      typeof app.storage.applyServerCellPatch === 'function' &&
      app.storage.applyServerCellPatch(visibleSheetId, normalizedCellId, {
        source: patchSourceProvided ? patchSource : currentSource,
        generatedBy: String(patch.generatedBy || '').toUpperCase(),
        value: String(patch.value == null ? '' : patch.value),
        displayValue: String(
          patch.displayValue == null ? patch.value || '' : patch.displayValue,
        ),
        state: String(patch.state || ''),
        error: String(patch.error || ''),
        sourceVersion: Number(patch.sourceVersion || 0),
        computedVersion: Number(patch.computedVersion || 0),
        dependencyVersion: Number(patch.dependencyVersion || 0),
        dependencySignature: String(patch.dependencySignature || ''),
      })
    ) {
      didApply = true;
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
  if (!patchBySheet) return false;
  var sheetPatch =
    patchBySheet[visibleSheetId] && typeof patchBySheet[visibleSheetId] === 'object'
      ? patchBySheet[visibleSheetId]
      : null;
  if (!sheetPatch) return false;
  var runtimePatchResult = applyWorkbookEventRuntimePatch(
    app,
    visibleSheetId,
    sheetPatch,
  );
  if (!runtimePatchResult.applied) return false;
  if (runtimePatchResult.requiresSnapshotFallback) return false;
  renderChangedCellIds(app, changedCellIds);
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
      return;
    }
    if (app.hasActiveEditSession && app.hasActiveEditSession()) return;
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
      return;
    }
    if (refreshTimer || typeof window === 'undefined') return;
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      if (app.hasActiveEditSession && app.hasActiveEditSession()) return;
      const knownRevision = String(
        opts.knownRevisionOverride || app.serverWorkbookRevision || lastSeenRevision || '',
      );
      const hintedRevision = String(eventRevision || '');
      const reloadSnapshot = function () {
        return app.refreshVisibleSheetFromServer({
          bypassPendingEdit: true,
          fullSnapshot: true,
          forceRefreshAI: forceRefreshAI,
          targetCellIds: changedCellIds,
        });
      };
      if (hintedRevision && hintedRevision === knownRevision && !forceFetchIfRevisionSeen) {
        lastSeenRevision = hintedRevision;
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
            reloadSnapshot();
            return;
          }
          lastSeenRevision = nextRevision;
          if (nextRevision === knownRevision) {
            return;
          }
          if (
            nextRevision !== knownRevision ||
            forceFetchIfRevisionSeen ||
            preferFullSnapshot
          ) {
            reloadSnapshot();
            return;
          }
          app.refreshVisibleSheetFromServer({
            bypassPendingEdit: true,
            forceRefreshAI: forceRefreshAI,
            targetCellIds: changedCellIds,
          });
        })
        .catch(() => {
          if (revisionCheckToken !== refreshRevisionCheckToken) return;
          if (preferFullSnapshot) {
            reloadSnapshot();
            return;
          }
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
    const didReconnect = nextConnected && !lastSocketConnected;
    lastSocketConnected = nextConnected;
    app.serverPushEventsEnabled = nextConnected;
    app.serverPushConnectionState = status && status.state ? String(status.state) : 'disconnected';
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
    const visibleSheetId =
      typeof app.getVisibleSheetId === 'function'
        ? String(app.getVisibleSheetId() || '')
        : String(app.activeSheetId || '');
    const previousKnownRevision = String(
      app.serverWorkbookRevision || lastSeenRevision || '',
    );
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
      if (eventSequence <= lastSeenSequence) return;
      lastSeenSequence = eventSequence;
    }
    if (eventRevision && eventRevision === String(lastSeenRevision || '')) {
      const patchBySheet =
        event.cellPatchBySheet && typeof event.cellPatchBySheet === 'object'
          ? event.cellPatchBySheet
          : null;
      const visibleSheetPatch =
        patchBySheet &&
        patchBySheet[visibleSheetId] &&
        typeof patchBySheet[visibleSheetId] === 'object'
          ? patchBySheet[visibleSheetId]
          : null;
      if (!visibleSheetPatch) {
        return;
      }
    }
    const appliedPatch = applyWorkbookEventCellPatch(
      app,
      event,
      visibleSheetId,
      changedCellIds,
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
        return;
      }
      if (
        eventSheetId &&
        visibleSheetId &&
        eventSheetId !== visibleSheetId
      ) {
        return;
      }
      if (
        appliedPatch &&
        eventType === 'workbook.runtime.updated' &&
        (!eventRevision || eventRevision === previousKnownRevision)
      ) {
        return;
      }
      scheduleRefresh(eventRevision, changedCellIds, {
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
