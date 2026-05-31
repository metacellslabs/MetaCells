import {
  buildSelectiveTargetCellIds,
  collectTargetCellIdsFromSourceKeys,
  requestRecompute,
} from './command-recompute-facade.js';
import {
  CELL_ARTIFACT_LIFECYCLES,
  getAttachmentLifecycle,
} from './cell-ui-projection-runtime.js';
import { parseAttachmentSourceValue } from '../../../engine/attachment-source.js';

function readPendingAttachmentMeta(rawValue) {
  return parseAttachmentSourceValue(rawValue);
}

function isPendingAttachmentRawValue(rawValue) {
  var attachment = readPendingAttachmentMeta(rawValue);
  var lifecycle = getAttachmentLifecycle(attachment);
  return (
    lifecycle === CELL_ARTIFACT_LIFECYCLES.PENDING ||
    lifecycle === CELL_ARTIFACT_LIFECYCLES.INTENT
  );
}

export function shouldForceServerRecomputeForRawEdit(
  app,
  sheetId,
  cellId,
  rawValue,
) {
  if (!app) return false;
  var raw = String(rawValue == null ? '' : rawValue);
  if (isPendingAttachmentRawValue(raw)) {
    return false;
  }
  if (typeof app.isFormulaLikeRawValue === 'function' && app.isFormulaLikeRawValue(raw)) {
    return true;
  }
  if (
    typeof app.hasDownstreamDependentsForCell === 'function' &&
    app.hasDownstreamDependentsForCell(sheetId, cellId)
  ) {
    return true;
  }
  return false;
}

export function isExplicitAsyncServerTarget(app, sourceKey) {
  if (!app || typeof app.parseDependencySourceKey !== 'function') return false;
  var parsed = app.parseDependencySourceKey(sourceKey);
  if (!parsed) return false;
  var raw = String(app.storage.getCellValue(parsed.sheetId, parsed.cellId) || '');
  return !!(
    raw &&
    typeof app.isExplicitAsyncFormulaRaw === 'function' &&
    app.isExplicitAsyncFormulaRaw(raw)
  );
}

export function recomputeFromRawEdit(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return { localTargets: [], serverTargets: [], needsServer: false };
  var sheetId = String(opts.sheetId || app.activeSheetId || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  var raw = String(opts.rawValue == null ? '' : opts.rawValue);
  var recomputePlan =
    typeof app.collectLocalSyncRecomputePlanForCell === 'function'
      ? app.collectLocalSyncRecomputePlanForCell(sheetId, cellId, raw)
      : { localTargets: [], serverTargets: [], needsServer: false };
  var localTargets = Array.isArray(recomputePlan.localTargets)
    ? recomputePlan.localTargets
    : [];
  var serverTargets = Array.isArray(recomputePlan.serverTargets)
    ? recomputePlan.serverTargets
    : [];
  var needsServer = !!recomputePlan.needsServer;
  if (isPendingAttachmentRawValue(raw)) {
    return {
      localTargets: [],
      serverTargets: [],
      needsServer: false,
      deferred: true,
    };
  }

  var allTargets = localTargets.concat(serverTargets);
  if (
    allTargets.length &&
    typeof app.markClientRecomputeTargetsPending === 'function'
  ) {
    app.markClientRecomputeTargetsPending(allTargets);
    if (typeof app.renderCurrentSheetFromStorage === 'function') {
      app.renderCurrentSheetFromStorage();
    }
  }

  if (localTargets.length && typeof app.recomputeLocalSyncTargets === 'function') {
    app.recomputeLocalSyncTargets(localTargets);
  }

  var shouldDeferManualAsyncRecompute =
    !!serverTargets.length &&
    !(typeof app.isFormulaLikeRawValue === 'function' && app.isFormulaLikeRawValue(raw)) &&
    app.aiService &&
    typeof app.aiService.getMode === 'function' &&
    String(app.aiService.getMode() || '') === 'manual' &&
    serverTargets.every(function (sourceKey) {
      return isExplicitAsyncServerTarget(app, sourceKey);
    });

  if (shouldDeferManualAsyncRecompute) {
    if (opts.renderOnDefer && typeof app.renderCurrentSheetFromStorage === 'function') {
      app.renderCurrentSheetFromStorage();
    }
    return {
      localTargets: localTargets,
      serverTargets: serverTargets,
      needsServer: needsServer,
      deferred: true,
    };
  }

  if (
    (needsServer ||
      shouldForceServerRecomputeForRawEdit(app, sheetId, cellId, raw))
  ) {
    var targetCellIds = buildSelectiveTargetCellIds(app, [cellId], {
      sheetId: sheetId,
    });
    var serverTargetCellIds = collectTargetCellIdsFromSourceKeys(
      app,
      serverTargets,
      { sheetId: sheetId },
    );
    for (var st = 0; st < serverTargetCellIds.length; st++) {
      if (targetCellIds.indexOf(serverTargetCellIds[st]) === -1) {
        targetCellIds.push(serverTargetCellIds[st]);
      }
    }
    requestRecompute(app, {
      reason: 'raw-edit',
      localMutation: true,
      computeOptions: {
        bypassPendingEdit: true,
        skipExpectedRevision: true,
        targetCellIds: targetCellIds,
      },
    });
  }

  return {
    localTargets: localTargets,
    serverTargets: serverTargets,
    needsServer: needsServer,
    deferred: false,
  };
}
