import { debugLog } from '../../../lib/debug-log.js';
import { normalizeComputePolicy } from '../../../lib/compute-policy.js';

function hasPendingPersistence(app) {
  return !!(app && typeof app.hasPendingPersistence === 'function' && app.hasPendingPersistence());
}

function hasExplicitAsyncTargetCells(app, options) {
  if (!app || typeof app.getRawCellValue !== 'function') return false;
  if (typeof app.isExplicitAsyncFormulaRaw !== 'function') return false;
  var opts = options && typeof options === 'object' ? options : {};
  var computeOptions =
    opts.computeOptions && typeof opts.computeOptions === 'object'
      ? opts.computeOptions
      : {};
  var targetCellIds = Array.isArray(computeOptions.targetCellIds)
    ? computeOptions.targetCellIds
    : [];
  if (!targetCellIds.length) return false;
  var sheetId = String(app.activeSheetId || '');
  for (var i = 0; i < targetCellIds.length; i++) {
    var cellId = String(targetCellIds[i] || '').toUpperCase();
    if (!cellId) continue;
    var raw = String(app.getRawCellValue(cellId) || '');
    if (raw && app.isExplicitAsyncFormulaRaw(raw)) {
      return true;
    }
  }
  return false;
}

function shouldDeferUntilPersistenceSettles(app, reason, localMutation, options) {
  if (!localMutation) return false;
  if (hasExplicitAsyncTargetCells(app, options)) return false;
  return reason === 'edit-commit' || reason === 'raw-edit';
}

function scheduleDeferredRecompute(app, reason, options) {
  if (!app) return false;
  if (!app.deferredRecomputeTimers) {
    app.deferredRecomputeTimers = {};
  }
  var key = String(reason || 'unknown');
  if (app.deferredRecomputeTimers[key]) return true;
  app.deferredRecomputeTimers[key] = setTimeout(function () {
    if (app && app.deferredRecomputeTimers) {
      delete app.deferredRecomputeTimers[key];
    }
    debugLog('aiRecomputeDispatch', '[recompute-dispatch][client]', {
      step: 'deferred.timer.fired',
      reason: key,
      ts: Date.now(),
    });
    requestRecompute(app, options);
  }, 80);
  debugLog('aiRecomputeDispatch', '[recompute-dispatch][client]', {
    step: 'deferred.timer.scheduled',
    reason: key,
    ts: Date.now(),
  });
  return true;
}

function shouldLogRecomputeDiagnostics() {
  if (typeof window === 'undefined') return false;
  return !!window.__METACELLS_DEBUG_RECOMPUTE__;
}

function recordRecomputeDiagnostics(app, payload) {
  if (!app) return;
  if (!app.recomputeDiagnostics) {
    app.recomputeDiagnostics = {
      total: 0,
      byReason: {},
      recent: [],
    };
  }
  var store = app.recomputeDiagnostics;
  store.total += 1;
  var reason = String((payload && payload.reason) || 'unknown');
  store.byReason[reason] = (Number(store.byReason[reason]) || 0) + 1;
  store.recent.push({
    ts: Date.now(),
    ...payload,
  });
  if (store.recent.length > 50) {
    store.recent.splice(0, store.recent.length - 50);
  }
  if (shouldLogRecomputeDiagnostics()) {
    console.debug('[recompute]', payload);
  }
}

export function collectTargetCellIdsFromSourceKeys(app, sourceKeys, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var targetSheetId = String(
    opts.sheetId || (app && app.activeSheetId) || '',
  );
  var keys = Array.isArray(sourceKeys) ? sourceKeys : [];
  var result = {};
  for (var i = 0; i < keys.length; i++) {
    var sourceKey = String(keys[i] || '');
    var separatorIndex = sourceKey.indexOf(':');
    if (separatorIndex === -1) continue;
    var sheetId = sourceKey.slice(0, separatorIndex);
    if (targetSheetId && String(sheetId || '') !== targetSheetId) continue;
    var cellId = sourceKey.slice(separatorIndex + 1).toUpperCase();
    if (cellId) result[cellId] = true;
  }
  return Object.keys(result);
}

export function buildSelectiveTargetCellIds(app, changedCellIds, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var includeDownstream = opts.includeDownstream !== false;
  var targetSheetId = String(
    opts.sheetId || (app && app.activeSheetId) || '',
  );
  var result = {};
  var ids = Array.isArray(changedCellIds) ? changedCellIds : [];
  for (var i = 0; i < ids.length; i++) {
    var cellId = String(ids[i] || '').toUpperCase();
    if (!cellId) continue;
    result[cellId] = true;
    if (
      includeDownstream &&
      app &&
      typeof app.getTransitiveDependentSourceKeysForCell === 'function'
    ) {
      var downstream = app.getTransitiveDependentSourceKeysForCell(
        targetSheetId,
        cellId,
      );
      var downstreamCellIds = collectTargetCellIdsFromSourceKeys(app, downstream, {
        sheetId: targetSheetId,
      });
      for (var d = 0; d < downstreamCellIds.length; d++) {
        result[downstreamCellIds[d]] = true;
      }
    }
  }
  return Object.keys(result);
}

export function collectVisibleFormulaTargetCellIds(app) {
  if (!app) return [];
  var mountedInputs =
    typeof app.getMountedInputs === 'function' ? app.getMountedInputs() : app.inputs || [];
  var result = {};
  for (var i = 0; i < mountedInputs.length; i++) {
    var input = mountedInputs[i];
    if (!input || !input.id) continue;
    var raw =
      typeof app.getRawCellValue === 'function'
        ? String(app.getRawCellValue(input.id) || '')
        : '';
    if (
      raw &&
      typeof app.isFormulaLikeRawValue === 'function' &&
      app.isFormulaLikeRawValue(raw)
    ) {
      result[String(input.id || '').toUpperCase()] = true;
    }
  }
  return Object.keys(result);
}

function shouldPreferServerRefresh(reason, localMutation, explicitValue) {
  if (explicitValue === true) return true;
  if (explicitValue === false) return false;
  if (localMutation) return false;
  return (
    reason === 'startup' ||
    reason === 'channel-event' ||
    reason === 'ai-invalidate' ||
    reason === 'monitor' ||
    reason === 'remote-sync'
  );
}

export function requestRecompute(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  var reason = String(opts.reason || '').trim().toLowerCase();
  var localMutation = opts.localMutation === true;
  if (
    shouldDeferUntilPersistenceSettles(app, reason, localMutation, opts) &&
    hasPendingPersistence(app)
  ) {
    debugLog('aiRecomputeDispatch', '[recompute-dispatch][client]', {
      step: 'requestRecompute.deferredUntilPersisted',
      reason: reason || 'unknown',
      localMutation: localMutation,
      hasExplicitAsyncTargets: hasExplicitAsyncTargetCells(app, opts),
      ts: Date.now(),
      targetCellIds:
        opts.computeOptions &&
        typeof opts.computeOptions === 'object' &&
        Array.isArray(opts.computeOptions.targetCellIds)
          ? opts.computeOptions.targetCellIds
          : [],
    });
    recordRecomputeDiagnostics(app, {
      reason: reason || 'unknown',
      strategy: 'deferred-until-persisted',
      localMutation,
      preferServerRefresh: false,
      forceRefreshAI: !!(
        opts.computeOptions &&
        typeof opts.computeOptions === 'object' &&
        opts.computeOptions.forceRefreshAI
      ),
      manualTriggerAI: !!(
        opts.computeOptions &&
        typeof opts.computeOptions === 'object' &&
        opts.computeOptions.manualTriggerAI
      ),
      bypassPendingEdit: !!(
        opts.computeOptions &&
        typeof opts.computeOptions === 'object' &&
        opts.computeOptions.bypassPendingEdit
      ),
      skipExpectedRevision: !!(
        opts.computeOptions &&
        typeof opts.computeOptions === 'object' &&
        opts.computeOptions.skipExpectedRevision
      ),
      computeAuthorityMode:
        opts.computeOptions && typeof opts.computeOptions === 'object'
          ? String(opts.computeOptions.computeAuthorityMode || '')
          : '',
      targetCellIds:
        opts.computeOptions &&
        typeof opts.computeOptions === 'object' &&
        Array.isArray(opts.computeOptions.targetCellIds)
          ? opts.computeOptions.targetCellIds.length
          : 0,
    });
    return scheduleDeferredRecompute(app, reason, opts);
  }
  var computeOptionsSource =
    opts.computeOptions && typeof opts.computeOptions === 'object'
      ? opts.computeOptions
      : {};
  var computeOptions = {
    ...computeOptionsSource,
    computeReason:
      computeOptionsSource.computeReason !== undefined
        ? computeOptionsSource.computeReason
        : reason,
    computeReasonAI:
      computeOptionsSource.computeReasonAI !== undefined
        ? computeOptionsSource.computeReasonAI
        : reason,
  };
  var initialTargetCellIds = Array.isArray(computeOptions.targetCellIds)
    ? computeOptions.targetCellIds
    : [];
  var computePolicy = normalizeComputePolicy({
    ...(computeOptions.computePolicy && typeof computeOptions.computePolicy === 'object'
      ? computeOptions.computePolicy
      : {}),
    reason: computeOptions.computeReason || computeOptions.computeReasonAI || reason,
    localMutation,
    forceRefreshAI: !!computeOptions.forceRefreshAI,
    manualTriggerAI: !!computeOptions.manualTriggerAI,
    hasExplicitTargets: initialTargetCellIds.length > 0,
    computeAuthorityMode: computeOptions.computeAuthorityMode,
  });
  computeOptions.computePolicy = computePolicy;
  if (!String(computeOptions.computeAuthorityMode || '').trim()) {
    computeOptions.computeAuthorityMode = computePolicy.authorityMode;
  }
  var preferServerRefresh =
    shouldPreferServerRefresh(
      reason,
      localMutation,
      opts.preferServerRefresh,
    );
  var targetCellIds = Array.isArray(computeOptions.targetCellIds)
    ? computeOptions.targetCellIds
    : [];
  var strategy =
    preferServerRefresh &&
    !hasPendingPersistence(app) &&
    typeof app.refreshVisibleSheetFromServer === 'function'
      ? 'refreshVisibleSheetFromServer'
      : 'computeAll';
  computeOptions.computeDispatchStrategy =
    computeOptionsSource.computeDispatchStrategy !== undefined
      ? computeOptionsSource.computeDispatchStrategy
      : strategy;
  computeOptions.computeLocalMutation =
    computeOptionsSource.computeLocalMutation !== undefined
      ? computeOptionsSource.computeLocalMutation
      : localMutation;
  computeOptions.computePreferServerRefresh =
    computeOptionsSource.computePreferServerRefresh !== undefined
      ? computeOptionsSource.computePreferServerRefresh
      : preferServerRefresh;
  recordRecomputeDiagnostics(app, {
    reason: reason || 'unknown',
    strategy,
    localMutation,
    preferServerRefresh,
    forceRefreshAI: !!computeOptions.forceRefreshAI,
    manualTriggerAI: !!computeOptions.manualTriggerAI,
    bypassPendingEdit: !!computeOptions.bypassPendingEdit,
    skipExpectedRevision: !!computeOptions.skipExpectedRevision,
    computeAuthorityMode: String(computeOptions.computeAuthorityMode || ''),
    targetPolicy: String(computePolicy.targetPolicy || ''),
    targetCellIds: targetCellIds.length,
  });
  if (
    preferServerRefresh &&
    !hasPendingPersistence(app) &&
    typeof app.refreshVisibleSheetFromServer === 'function'
  ) {
    debugLog('aiRecomputeDispatch', '[recompute-dispatch][client]', {
      step: 'requestRecompute.dispatch',
      strategy: 'refreshVisibleSheetFromServer',
      reason: reason || 'unknown',
      localMutation: localMutation,
      hasPendingPersistence: hasPendingPersistence(app),
      targetCellIds: targetCellIds,
      forceRefreshAI: !!computeOptions.forceRefreshAI,
      manualTriggerAI: !!computeOptions.manualTriggerAI,
      computeAuthorityMode: String(computeOptions.computeAuthorityMode || ''),
      targetPolicy: String(computePolicy.targetPolicy || ''),
      ts: Date.now(),
    });
    var refreshResult = app.refreshVisibleSheetFromServer(computeOptions);
    return refreshResult === undefined ? true : refreshResult;
  }
  if (typeof app.computeAll !== 'function') return false;
  debugLog('aiRecomputeDispatch', '[recompute-dispatch][client]', {
    step: 'requestRecompute.dispatch',
    strategy: 'computeAll',
    reason: reason || 'unknown',
    localMutation: localMutation,
    hasPendingPersistence: hasPendingPersistence(app),
    targetCellIds: targetCellIds,
    forceRefreshAI: !!computeOptions.forceRefreshAI,
    manualTriggerAI: !!computeOptions.manualTriggerAI,
    computeAuthorityMode: String(computeOptions.computeAuthorityMode || ''),
    targetPolicy: String(computePolicy.targetPolicy || ''),
    ts: Date.now(),
  });
  var computeResult = app.computeAll(computeOptions);
  return computeResult === undefined ? true : computeResult;
}

export function runCommandRecompute(app, options) {
  var opts = options && typeof options === 'object' ? options : {};

  var execute = function () {
    var computeOptions =
      opts.computeOptions && typeof opts.computeOptions === 'object'
        ? opts.computeOptions
        : undefined;
    requestRecompute(app, {
      reason: String(opts.reason || '').trim().toLowerCase(),
      computeOptions: computeOptions,
      localMutation: opts.localMutation === true,
      preferServerRefresh: opts.preferServerRefresh,
    });
  };

  if (opts.defer === true && typeof setTimeout === 'function') {
    setTimeout(execute, Number(opts.delayMs) || 0);
    return true;
  }

  execute();
  return true;
}
