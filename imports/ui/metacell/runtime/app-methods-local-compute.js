import { traceCellUpdateClient } from '../../../lib/cell-update-profile.js';
import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../../lib/cell-reference.js';
import { applyComputedCellRender } from './compute-render-runtime.js';
import { applyActiveSourceCellEdit } from './source-edit-facade.js';
import {
  applyErrorRuntimeState,
  applyPendingRuntimeState,
  applyResolvedRuntimeState,
} from './runtime-cell-state-facade.js';
import {
  isExplicitAsyncServerTarget,
  recomputeFromRawEdit,
  shouldForceServerRecomputeForRawEdit,
} from './recompute-from-edit-facade.js';
import {
  buildSelectiveTargetCellIds,
  collectTargetCellIdsFromSourceKeys,
  requestRecompute,
} from './command-recompute-facade.js';
import { getRequestRuntimeCache } from './runtime-cache-facade.js';
import { debugLog } from '../../../lib/debug-log.js';
import { RUNTIME_VALUE_MARKERS } from '../../../lib/runtime-results.js';
import {
  CELL_STATUSES,
  RUNTIME_STATUS_CODES,
  getCellStatusName,
  isRuntimeInvocationPending,
  isRuntimePendingPlaceholder,
  normalizeCellStatusCode,
  runtimeStatusText,
} from '../../../lib/cell-state.js';

var SHEET_MENTION_REFERENCE_PATTERN = new RegExp(
  `@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var LOCAL_MENTION_REFERENCE_PATTERN = new RegExp(
  `@(${CELL_REFERENCE_SOURCE})`,
  'g',
);

export function installLocalComputeMethods(SpreadsheetApp) {
  if (!SpreadsheetApp || !SpreadsheetApp.prototype) return;

  function invalidatePendingComputeResponses(app) {
    if (!app) return;
    var requestCache = getRequestRuntimeCache(app);
    requestCache.computeToken = (Number(requestCache.computeToken) || 0) + 1;
    if (app.isManualAIUpdating) {
      app.isManualAIUpdating = false;
      requestCache.manualUpdateToken = 0;
      app.syncAIModeUI();
    }
  }

  function getAsyncFormulaPlaceholder(app) {
    var mode =
      app &&
      app.aiService &&
      typeof app.aiService.getMode === 'function'
        ? String(app.aiService.getMode() || '')
        : '';
    return mode === 'manual'
      ? runtimeStatusText(RUNTIME_STATUS_CODES.MANUAL_RUN_REQUIRED)
      : runtimeStatusText(RUNTIME_STATUS_CODES.PENDING_GENERIC);
  }

  function primeAsyncFormulaPendingUi(app, cellId, rawValue) {
    if (!app || !app.isExplicitAsyncFormulaRaw(rawValue)) return false;
    var normalizedCellId = String(cellId || '').toUpperCase();
    var placeholder = getAsyncFormulaPlaceholder(app);
    applyPendingRuntimeState(app, {
      sheetId: app.activeSheetId,
      cellId: normalizedCellId,
      placeholder: placeholder,
    });
    var input =
      typeof app.getCellInput === 'function'
        ? app.getCellInput(normalizedCellId)
        : app.inputById
          ? app.inputById[normalizedCellId]
          : null;
    if (input) {
      applyComputedCellRender(app, input, {
        showFormulas: app.displayMode === 'formulas',
        raw: rawValue,
        storedDisplay: placeholder,
        storedComputed: placeholder,
        cellState: getCellStatusName(CELL_STATUSES.PENDING),
        errorHint: '',
        generatedBy: app.storage.getGeneratedCellSource(
          app.activeSheetId,
          normalizedCellId,
        ),
      });
    }
    return true;
  }

  function collectFormulaDependencyCellRefs(app, sheetId, rawValue) {
    var normalizedSheetId = String(sheetId || '');
    var raw = String(rawValue || '');
    var result = [];
    var seen = Object.create(null);
    var addCell = function (targetSheetId, cellId) {
      var normalizedTargetSheetId = String(targetSheetId || '');
      var normalizedCellId = normalizeCellReference(cellId);
      if (!normalizedTargetSheetId || !normalizedCellId) return;
      var key = normalizedTargetSheetId + ':' + normalizedCellId;
      if (seen[key]) return;
      seen[key] = true;
      result.push({
        sheetId: normalizedTargetSheetId,
        cellId: normalizedCellId,
      });
    };
    raw.replace(
      SHEET_MENTION_REFERENCE_PATTERN,
      function (_, quoted, plain, cellId) {
        var targetSheetId =
          app && typeof app.findSheetIdByName === 'function'
            ? app.findSheetIdByName(quoted || plain || '')
            : '';
        addCell(targetSheetId, cellId);
        return _;
      },
    );
    raw.replace(LOCAL_MENTION_REFERENCE_PATTERN, function (_, cellId) {
      addCell(normalizedSheetId, cellId);
      return _;
    });
    return result;
  }

  function collectWaitingDependencyRefs(app, sheetId, rawValue) {
    if (
      !app ||
      !app.storage ||
      typeof app.storage.getCellValue !== 'function' ||
      typeof app.storage.getCellState !== 'function'
    ) {
      return [];
    }
    var refs = collectFormulaDependencyCellRefs(app, sheetId, rawValue);
    if (!refs.length) return [];
    var waitingRefs = [];
    for (var i = 0; i < refs.length; i++) {
      var ref = refs[i];
      var dependencyRaw = String(
        app.storage.getCellValue(ref.sheetId, ref.cellId) || '',
      );
      if (!dependencyRaw) continue;
      var dependencyIsFormula =
        typeof app.isFormulaLikeRawValue === 'function'
          ? app.isFormulaLikeRawValue(dependencyRaw)
          : !!dependencyRaw && dependencyRaw.charAt(0) === '=';
      if (!dependencyIsFormula) continue;
      var dependencyState = normalizeCellStatusCode(
        app.storage.getCellState(ref.sheetId, ref.cellId),
        CELL_STATUSES.EMPTY,
      );
      if (
        dependencyState !== CELL_STATUSES.PENDING &&
        dependencyState !== CELL_STATUSES.STALE
      ) continue;
      waitingRefs.push('@' + normalizeCellReference(ref.cellId));
    }
    return waitingRefs;
  }

  function getWaitingDependencyMessage(app, sheetId, rawValue) {
    var raw = String(rawValue || '').trim();
    if (!raw) return '';
    var isFormulaLike =
      typeof app.isFormulaLikeRawValue === 'function'
        ? app.isFormulaLikeRawValue(raw)
        : !!raw && raw.charAt(0) === '=';
    if (!isFormulaLike) return '';
    var waitingRefs = collectWaitingDependencyRefs(app, sheetId, raw);
    if (!waitingRefs.length) return '';
    return runtimeStatusText(RUNTIME_STATUS_CODES.WAITING);
  }

  function applyLocalSyncTarget(app, sourceKey) {
    var parsed = app.parseDependencySourceKey(sourceKey);
    if (!parsed) return;
    try {
      var raw = String(
        app.storage.getCellValue(parsed.sheetId, parsed.cellId) || '',
      );
      var waitingMessage = getWaitingDependencyMessage(
        app,
        parsed.sheetId,
        raw,
      );
      if (waitingMessage) {
        applyPendingRuntimeState(app, {
          sheetId: parsed.sheetId,
          cellId: parsed.cellId,
          placeholder: waitingMessage,
        });
        return;
      }
      var runtimeMeta = {};
      var value = app.runWithAISuppressed(function () {
        return app.formulaEngine.evaluateCell(
          parsed.sheetId,
          parsed.cellId,
          {},
          { forceRefreshAI: false, runtimeMeta: runtimeMeta },
        );
      });
      var nextValue = String(value == null ? '' : value);
      var spillBlocked = null;
      if (Object.prototype.hasOwnProperty.call(runtimeMeta, 'spillMatrix')) {
        app.storage.clearGeneratedCellsBySource(parsed.sheetId, parsed.cellId);
        if (
          Array.isArray(runtimeMeta.spillMatrix) &&
          runtimeMeta.spillMatrix.length
        ) {
          var spillResult = app.formulaEngine.spillMatrixToSheet(
            parsed.sheetId,
            parsed.cellId,
            runtimeMeta.spillMatrix,
            { preserveSourceCell: true },
          );
          if (spillResult && spillResult.blockedAtCellId) {
            spillBlocked = {
              cellId: String(spillResult.blockedAtCellId || '').toUpperCase(),
              rowIndex: Number(spillResult.blockedRowIndex),
              colIndex: Number(spillResult.blockedColIndex),
            };
          }
        }
      }
      var nextState =
        isRuntimePendingPlaceholder(nextValue) ||
        isRuntimeInvocationPending(runtimeMeta.actionFormulaInvocation)
          ? CELL_STATUSES.PENDING
          : CELL_STATUSES.RESOLVED;
      if (nextState === CELL_STATUSES.PENDING) {
        applyPendingRuntimeState(app, {
          sheetId: parsed.sheetId,
          cellId: parsed.cellId,
          placeholder: String(runtimeMeta.displayValue || nextValue),
          spillBlocked: spillBlocked,
        });
      } else {
        applyResolvedRuntimeState(app, {
          sheetId: parsed.sheetId,
          cellId: parsed.cellId,
          value: nextValue,
          displayValue: String(runtimeMeta.displayValue || nextValue),
          spillBlocked: spillBlocked,
        });
      }
    } catch (error) {
      var message = String(error && error.message ? error.message : error || '');
      if (message === RUNTIME_VALUE_MARKERS.SELECT_FILE) {
        applyResolvedRuntimeState(app, {
          sheetId: parsed.sheetId,
          cellId: parsed.cellId,
          value: '',
          displayValue: '',
        });
        return;
      }
      var displayValue =
        message.indexOf(RUNTIME_VALUE_MARKERS.REF) === 0
          ? RUNTIME_VALUE_MARKERS.REF
          : '';
      applyErrorRuntimeState(app, {
        sheetId: parsed.sheetId,
        cellId: parsed.cellId,
        ...(displayValue ? { value: displayValue } : {}),
        error: message || displayValue || 'Formula evaluation failed',
      });
    }
  }

  SpreadsheetApp.prototype.collectLocalSyncRecomputePlan =
    function collectLocalSyncRecomputePlan(cellId, rawValue) {
      return this.collectLocalSyncRecomputePlanForCell(
        this.activeSheetId,
        cellId,
        rawValue,
      );
    };

  SpreadsheetApp.prototype.collectLocalSyncRecomputePlanForCell =
    function collectLocalSyncRecomputePlanForCell(sheetId, cellId, rawValue) {
      var normalizedCellId = String(cellId || '').toUpperCase();
      var raw = String(rawValue == null ? '' : rawValue);
      var targets = [];
      var seen = Object.create(null);
      var needsServer = false;
      var serverTargets = [];
      var add = function (key) {
        var normalized = String(key || '');
        if (!normalized || seen[normalized]) return;
        seen[normalized] = true;
        targets.push(normalized);
      };

      if (raw && raw.charAt(0) === '=') {
        add(String(sheetId || '') + ':' + normalizedCellId);
      }

      var downstream = this.getTransitiveDependentSourceKeysForCell(
        sheetId,
        normalizedCellId,
      );
      for (var i = 0; i < downstream.length; i++) add(downstream[i]);

      if (!targets.length) {
        return {
          localTargets: [],
          serverTargets: [],
          needsServer: false,
        };
      }
      for (var t = 0; t < targets.length; t++) {
        if (!this.canLocallyResolveSyncSourceKey(targets[t], Object.create(null))) {
          needsServer = true;
          serverTargets.push(targets[t]);
          targets.splice(t, 1);
          t -= 1;
        }
      }
      return {
        localTargets: targets,
        serverTargets: serverTargets,
        needsServer: needsServer,
      };
    };

  SpreadsheetApp.prototype.markServerRecomputeTargetsStale =
    function markServerRecomputeTargetsStale(sourceKeys) {
      var targets = Array.isArray(sourceKeys) ? sourceKeys : [];
      for (var i = 0; i < targets.length; i++) {
        var parsed = this.parseDependencySourceKey(targets[i]);
        if (!parsed) continue;
        var raw = String(this.storage.getCellValue(parsed.sheetId, parsed.cellId) || '');
        if (!this.isFormulaLikeRawValue(raw)) continue;
        if (this.isGeneratedAIResultSourceRaw(raw)) {
          if (typeof this.clearGeneratedResultCellsForSource === 'function') {
            this.clearGeneratedResultCellsForSource(
              parsed.sheetId,
              parsed.cellId,
              raw,
            );
          } else {
            this.storage.clearGeneratedCellsBySource(parsed.sheetId, parsed.cellId);
          }
        }
        var nextState = { state: getCellStatusName(CELL_STATUSES.STALE), error: '' };
        if (this.isExplicitAsyncFormulaRaw(raw)) {
          var placeholder = getAsyncFormulaPlaceholder(this);
          nextState = {
            value: placeholder,
            displayValue: placeholder,
            state: getCellStatusName(CELL_STATUSES.PENDING),
            error: '',
          };
        }
        this.storage.setCellRuntimeState(parsed.sheetId, parsed.cellId, nextState);
      }
    };

  SpreadsheetApp.prototype.markClientRecomputeTargetsPending =
    function markClientRecomputeTargetsPending(sourceKeys) {
      var targets = Array.isArray(sourceKeys) ? sourceKeys : [];
      if (!targets.length) return false;
      if (!this.transientComputeOverlayByCell) {
        this.transientComputeOverlayByCell = {};
      }
      var requestId = 'client-recompute:' + Date.now() + ':' + Math.random();
      var expiresAt = Date.now() + 30000;
      for (var i = 0; i < targets.length; i++) {
        var parsed = this.parseDependencySourceKey(targets[i]);
        if (!parsed) continue;
        var raw = String(this.storage.getCellValue(parsed.sheetId, parsed.cellId) || '');
        if (!this.isFormulaLikeRawValue(raw)) continue;
        var key =
          String(parsed.sheetId || '') +
          ':' +
          String(parsed.cellId || '').toUpperCase();
        var placeholder = this.isExplicitAsyncFormulaRaw(raw)
          ? getAsyncFormulaPlaceholder(this)
          : '...';
        this.transientComputeOverlayByCell[key] = {
          requestId: requestId,
          sheetId: parsed.sheetId,
          cellId: parsed.cellId,
          value: placeholder,
          displayValue: placeholder,
          state: getCellStatusName(
            this.isExplicitAsyncFormulaRaw(raw)
              ? CELL_STATUSES.PENDING
              : CELL_STATUSES.STALE,
          ),
          error: '',
          createdAt: Date.now(),
          expiresAt: expiresAt,
        };
      }
      return true;
    };

  SpreadsheetApp.prototype.getTransientComputeOverlayForCell =
    function getTransientComputeOverlayForCell(sheetId, cellId) {
      var overlays =
        this.transientComputeOverlayByCell &&
        typeof this.transientComputeOverlayByCell === 'object'
          ? this.transientComputeOverlayByCell
          : null;
      if (!overlays) return null;
      var key = String(sheetId || '') + ':' + String(cellId || '').toUpperCase();
      var overlay =
        overlays[key] && typeof overlays[key] === 'object' ? overlays[key] : null;
      if (!overlay) return null;
      if (Number(overlay.expiresAt || 0) && Number(overlay.expiresAt || 0) < Date.now()) {
        delete overlays[key];
        if (!this.transientComputeOverlayDiagnostics) {
          this.transientComputeOverlayDiagnostics = [];
        }
        this.transientComputeOverlayDiagnostics.push({
          sheetId: String(sheetId || ''),
          cellId: String(cellId || '').toUpperCase(),
          requestId: String(overlay.requestId || ''),
          expiredAt: Date.now(),
        });
        if (this.transientComputeOverlayDiagnostics.length > 50) {
          this.transientComputeOverlayDiagnostics.splice(
            0,
            this.transientComputeOverlayDiagnostics.length - 50,
          );
        }
        return null;
      }
      return overlay;
    };

  SpreadsheetApp.prototype.clearTransientComputeOverlayForCell =
    function clearTransientComputeOverlayForCell(sheetId, cellId) {
      var overlays =
        this.transientComputeOverlayByCell &&
        typeof this.transientComputeOverlayByCell === 'object'
          ? this.transientComputeOverlayByCell
          : null;
      if (!overlays) return false;
      var key = String(sheetId || '') + ':' + String(cellId || '').toUpperCase();
      if (!overlays[key]) return false;
      delete overlays[key];
      return true;
    };

  SpreadsheetApp.prototype.recomputeLocalSyncTargets =
    function recomputeLocalSyncTargets(sourceKeys) {
      var targets = Array.isArray(sourceKeys) ? sourceKeys : [];
      if (!targets.length) return false;

      for (var i = 0; i < targets.length; i++) {
        applyLocalSyncTarget(this, targets[i]);
      }
      return true;
    };

  SpreadsheetApp.prototype.recomputeVisibleSheetFromCache =
    function recomputeVisibleSheetFromCache() {
      if (this.isReportActive()) return false;
      var mountedInputs =
        typeof this.getMountedInputs === 'function'
          ? this.getMountedInputs()
          : this.inputs || [];
      var sheetId =
        typeof this.getVisibleSheetId === 'function'
          ? this.getVisibleSheetId()
          : this.activeSheetId;
      var recomputed = false;

      for (var i = 0; i < mountedInputs.length; i++) {
        var input = mountedInputs[i];
        if (!input || !input.id) continue;
        var raw = String(this.getRawCellValue(input.id) || '');
        if (!this.isFormulaLikeRawValue(raw)) continue;
        applyLocalSyncTarget(
          this,
          String(sheetId || '') + ':' + String(input.id || '').toUpperCase(),
        );
        recomputed = true;
      }

      if (recomputed && typeof this.renderCurrentSheetFromStorage === 'function') {
        this.renderCurrentSheetFromStorage();
      }
      return recomputed;
    };

  SpreadsheetApp.prototype.recomputeLocalSyncTargetsBatched =
    function recomputeLocalSyncTargetsBatched(sourceKeys, options) {
      var app = this;
      var targets = Array.isArray(sourceKeys) ? sourceKeys.slice() : [];
      var opts = options && typeof options === 'object' ? options : {};
      var batchSize = Math.max(1, Math.min(100, Number(opts.batchSize) || 24));
      var onComplete =
        typeof opts.onComplete === 'function' ? opts.onComplete : function () {};
      if (!targets.length) {
        onComplete();
        return;
      }

      var index = 0;
      var runBatch = function () {
        var end = Math.min(index + batchSize, targets.length);
        for (; index < end; index += 1) {
          applyLocalSyncTarget(app, targets[index]);
        }
        if (index >= targets.length) {
          onComplete();
          return;
        }
        requestAnimationFrame(runBatch);
      };

      requestAnimationFrame(runBatch);
    };

  SpreadsheetApp.prototype.applyRawCellUpdate = function applyRawCellUpdate(
    sheetId,
    cellId,
    rawValue,
    meta,
  ) {
    var targetSheetId = String(sheetId || '');
    var normalizedCellId = String(cellId || '').toUpperCase();
    var raw = String(rawValue == null ? '' : rawValue);
    invalidatePendingComputeResponses(this);
    this.storage.setCellValue(targetSheetId, normalizedCellId, raw, meta);
    this.aiService.notifyActiveCellChanged();
    recomputeFromRawEdit(this, {
      sheetId: targetSheetId,
      cellId: normalizedCellId,
      rawValue: raw,
      renderOnDefer: true,
    });
  };

  SpreadsheetApp.prototype.commitRawCellEdit = function commitRawCellEdit(
    cellId,
    rawValue,
    trace,
    options,
  ) {
    var opts = options && typeof options === 'object' ? options : {};
    var normalizedCellId = String(cellId || '').toUpperCase();
    var raw = String(rawValue == null ? '' : rawValue);
    debugLog('aiEditCommit', '[ai-edit][client]', {
      step: 'commitRawCellEdit.start',
      cellId: normalizedCellId,
      rawLength: raw.length,
      deferRender: opts.deferRender === true,
      ts: Date.now(),
    });
    var shouldDeferRender =
      opts.deferRender === true &&
      !!(
        this.isExplicitAsyncFormulaRaw &&
        this.isExplicitAsyncFormulaRaw(raw)
      );
    this.captureHistorySnapshot('cell:' + this.activeSheetId + ':' + normalizedCellId);
    if (this.runChannelSendCommandForCell(normalizedCellId, raw)) {
      traceCellUpdateClient(trace, 'channel_send.dispatched', {
        cellId: normalizedCellId,
      });
      return;
    }
    invalidatePendingComputeResponses(this);
    applyActiveSourceCellEdit(this, {
      cellId: normalizedCellId,
      rawValue: raw,
      meta: opts.meta,
    });
    this.aiService.notifyActiveCellChanged();
    primeAsyncFormulaPendingUi(this, normalizedCellId, raw);
    var self = this;
    var finalizeEditRender = function () {
      var recomputePlan = self.collectLocalSyncRecomputePlan(
        normalizedCellId,
        raw,
      );
      var localTargets =
        recomputePlan && Array.isArray(recomputePlan.localTargets)
          ? recomputePlan.localTargets
          : [];
      var serverTargets =
        recomputePlan && Array.isArray(recomputePlan.serverTargets)
          ? recomputePlan.serverTargets
          : [];
      var needsServer = !!(recomputePlan && recomputePlan.needsServer);
      var allTargets = localTargets.concat(serverTargets);
      if (allTargets.length) {
        self.markClientRecomputeTargetsPending(allTargets);
        self.renderCurrentSheetFromStorage();
      }
      var finishAfterLocalSync = function () {
        self.renderCurrentSheetFromStorage();
        traceCellUpdateClient(trace, 'edit.local_render.done', {
          hasDownstreamDependents: self.hasDownstreamDependents(normalizedCellId),
          localTargets: localTargets.length,
          serverTargets: serverTargets.length,
          needsServer: needsServer,
        });
        var shouldDeferManualAsyncRecompute =
          !!serverTargets.length &&
          !self.isFormulaLikeRawValue(raw) &&
          self.aiService &&
          typeof self.aiService.getMode === 'function' &&
          String(self.aiService.getMode() || '') === 'manual' &&
          serverTargets.every(function (sourceKey) {
            return isExplicitAsyncServerTarget(self, sourceKey);
          });
        if (shouldDeferManualAsyncRecompute) {
          traceCellUpdateClient(trace, 'edit.complete.defer_manual_async');
          return;
        }
        if (
          needsServer ||
          shouldForceServerRecomputeForRawEdit(
            self,
            self.activeSheetId,
            normalizedCellId,
            raw,
          )
        ) {
          var targetCellIds = buildSelectiveTargetCellIds(
            self,
            [normalizedCellId],
            { sheetId: self.activeSheetId },
          );
          var localTargetCellIds = collectTargetCellIdsFromSourceKeys(
            self,
            localTargets,
            { sheetId: self.activeSheetId },
          );
          var serverTargetCellIds = collectTargetCellIdsFromSourceKeys(
            self,
            serverTargets,
            { sheetId: self.activeSheetId },
          );
          var mergedTargetCellIds = targetCellIds
            .concat(localTargetCellIds)
            .concat(serverTargetCellIds)
            .filter(function (cellId, index, list) {
              return list.indexOf(cellId) === index;
            });
          requestRecompute(self, {
            reason: 'edit-commit',
            localMutation: true,
            computeOptions: {
              trace: trace,
              bypassPendingEdit: true,
              skipExpectedRevision: true,
              targetCellIds: mergedTargetCellIds,
            },
          });
          debugLog('aiEditCommit', '[ai-edit][client]', {
            step: 'commitRawCellEdit.requestRecompute',
            cellId: normalizedCellId,
            targetCellIds: mergedTargetCellIds,
            needsServer: needsServer,
            ts: Date.now(),
          });
          return;
        }
        traceCellUpdateClient(trace, 'edit.complete.no_server');
      };

      if (localTargets.length) {
        if (shouldDeferRender) {
          self.recomputeLocalSyncTargetsBatched(localTargets, {
            batchSize: 20,
            onComplete: function () {
              traceCellUpdateClient(trace, 'local_sync_recompute.done', {
                targets: localTargets.length,
                batched: true,
              });
              finishAfterLocalSync();
            },
          });
          return;
        }
        self.recomputeLocalSyncTargets(localTargets);
        traceCellUpdateClient(trace, 'local_sync_recompute.done', {
          targets: localTargets.length,
        });
      }
      finishAfterLocalSync();
    };

    if (shouldDeferRender) {
      setTimeout(function () {
        finalizeEditRender();
      }, 0);
      return;
    }

    finalizeEditRender();
  };
}
