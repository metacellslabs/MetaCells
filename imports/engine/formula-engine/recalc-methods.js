import { getAIResultMode } from '../../lib/ai-formula.js';
import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../lib/cell-reference.js';
import {
  ARTIFACT_LIFECYCLES,
  getAttachmentLifecycle,
  isRuntimePendingPlaceholder,
  isRuntimeWaitingText,
} from '../../lib/cell-state.js';

var SHEET_CELL_REFERENCE_PATTERN = new RegExp(
  `^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})$`,
);
var LOCAL_CELL_REFERENCE_PATTERN = new RegExp(`^(${CELL_REFERENCE_SOURCE})$`);

function hashFormulaEffectKey(parts) {
  var input = parts.map((part) => String(part == null ? '' : part)).join('\u001f');
  var hash = 2166136261;
  for (var i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function createFormulaEffectKey(parts) {
  return '__formulaEffect:' + hashFormulaEffectKey(parts);
}

function buildEffectfulFormulaOperationDescriptor(input) {
  var source = input && typeof input === 'object' ? input : {};
  var effectKey = String(source.effectKey || '');
  var operationName = String(source.operationName || '');
  var sourceSheetId = String(source.sourceSheetId || '');
  var sourceCellId = normalizeCellReference(source.sourceCellId);
  var target = source.target && typeof source.target === 'object' ? source.target : {};
  var payloadHash = String(source.payloadHash || '');
  var versionToken = String(source.versionToken || '');
  return {
    operationId: 'cellop:' + hashFormulaEffectKey([effectKey]),
    operationName,
    sourceSheetId,
    sourceCellId,
    targetSheetId: String(target.sheetId || source.targetSheetId || ''),
    targetCellId: normalizeCellReference(target.cellId || source.targetCellId),
    effectKey,
    payloadHash,
    idempotencyKey: hashFormulaEffectKey([
      sourceSheetId,
      sourceCellId,
      operationName,
      target.sheetId,
      target.cellId,
      payloadHash,
      versionToken,
    ]),
    idempotencyStrategy: 'source-version-payload',
    versionToken,
    status: String(source.status || 'claimed'),
  };
}

// Description: recalc methods extracted from FormulaEngine for smaller logical modules.
export const recalcMethods = {
  recordEffectfulFormulaOperation(operation) {
    var descriptor = buildEffectfulFormulaOperationDescriptor(operation);
    if (!descriptor.effectKey) return null;
    if (!Array.isArray(this.effectfulFormulaOperations)) {
      this.effectfulFormulaOperations = [];
    }
    this.effectfulFormulaOperations.push(descriptor);
    return descriptor;
  },

  consumeEffectfulFormulaOperations() {
    var operations = Array.isArray(this.effectfulFormulaOperations)
      ? this.effectfulFormulaOperations
      : [];
    this.effectfulFormulaOperations = [];
    return operations.map((operation) => ({ ...operation }));
  },

  recalc(sheetId, sourceCellId, condition, targetCellRef, stack) {
    var shouldRecalc = !!condition;
    var targetCellId = this.normalizeRecalcTarget(sourceCellId, targetCellRef);
    if (!targetCellId) return false;
    var stateKey =
      sheetId + ':' + String(sourceCellId).toUpperCase() + '->' + targetCellId;
    if (!shouldRecalc) {
      console.info('[recalc] condition=false', {
        sheetId: sheetId,
        sourceCellId: sourceCellId,
        targetCellId: targetCellId,
      });
      this.recalcState[stateKey] = false;
      return false;
    }
    var wasTriggered = !!this.recalcState[stateKey];
    this.recalcState[stateKey] = true;
    if (wasTriggered) {
      console.info('[recalc] condition=true already triggered', {
        sheetId: sheetId,
        sourceCellId: sourceCellId,
        targetCellId: targetCellId,
      });
      return true;
    }

    console.info('[recalc] condition changed false->true, forcing refresh', {
      sheetId: sheetId,
      sourceCellId: sourceCellId,
      targetCellId: targetCellId,
    });
    this.deferRecalc(sheetId, targetCellId);

    return true;
  },

  updateCellFormula(
    sourceSheetId,
    sourceCellId,
    targetCellRef,
    newFormulaValue,
  ) {
    var target = this.normalizeUpdateTarget(
      sourceSheetId,
      sourceCellId,
      targetCellRef,
    );
    if (!target) return false;
    var nextRaw = String(newFormulaValue == null ? '' : newFormulaValue);
    var operation = this.claimEffectfulFormulaOperation(
      sourceSheetId,
      sourceCellId,
      'update',
      target,
      nextRaw,
    );
    if (!operation.claimed) return true;
    var prevRaw = this.storageService.getCellValue(
      target.sheetId,
      target.cellId,
    );
    if (prevRaw === nextRaw) return true;
    this.storageService.setCellValue(target.sheetId, target.cellId, nextRaw);
    return true;
  },

  appendCellText(sourceSheetId, sourceCellId, targetCellRef, appendedText) {
    var target = this.normalizeUpdateTarget(
      sourceSheetId,
      sourceCellId,
      targetCellRef,
    );
    if (!target) return false;

    var prevRaw = String(
      this.storageService.getCellValue(target.sheetId, target.cellId) || '',
    );
    var targetMeta =
      this.storageService &&
      typeof this.storageService.getCellMeta === 'function'
        ? this.storageService.getCellMeta(target.sheetId, target.cellId)
        : null;

    if (
      this.parseAttachmentSource(prevRaw) ||
      (String(prevRaw).trim().charAt(0) === '=' &&
        !getAIResultMode(prevRaw, targetMeta))
    ) {
      throw new Error('APPEND target must be a text or AI cell');
    }

    var nextRaw = prevRaw + String(appendedText == null ? '' : appendedText);
    var operation = this.claimEffectfulFormulaOperation(
      sourceSheetId,
      sourceCellId,
      'append',
      target,
      String(appendedText == null ? '' : appendedText),
    );
    if (!operation.claimed) return true;
    if (prevRaw === nextRaw) return true;
    this.storageService.setCellValue(target.sheetId, target.cellId, nextRaw);
    return true;
  },

  claimEffectfulFormulaOperation(
    sourceSheetId,
    sourceCellId,
    operationName,
    target,
    payload,
  ) {
    var normalizedSourceSheetId = String(sourceSheetId || '');
    var normalizedSourceCellId = normalizeCellReference(sourceCellId);
    var sourceRaw =
      this.storageService && typeof this.storageService.getCellValue === 'function'
        ? this.storageService.getCellValue(
            normalizedSourceSheetId,
            normalizedSourceCellId,
          )
        : '';
    var versionToken =
      this.storageService &&
      typeof this.storageService.getCellEffectVersionToken === 'function'
        ? this.storageService.getCellEffectVersionToken(
            normalizedSourceSheetId,
            normalizedSourceCellId,
            hashFormulaEffectKey([sourceRaw]),
          )
        : 'raw:' + hashFormulaEffectKey([sourceRaw]);
    var payloadHash = hashFormulaEffectKey([payload]);
    var effectKey = createFormulaEffectKey([
      normalizedSourceSheetId,
      normalizedSourceCellId,
      versionToken,
      operationName,
      target && target.sheetId,
      target && target.cellId,
      payloadHash,
    ]);
    var operationDescriptor = buildEffectfulFormulaOperationDescriptor({
      sourceSheetId: normalizedSourceSheetId,
      sourceCellId: normalizedSourceCellId,
      operationName: operationName,
      target: target,
      payloadHash: payloadHash,
      versionToken: versionToken,
      effectKey: effectKey,
      status: 'claimed',
    });
    var processed =
      this.storageService &&
      typeof this.storageService.getCellProcessedChannelEventIds === 'function'
        ? this.storageService.getCellProcessedChannelEventIds(
            normalizedSourceSheetId,
            normalizedSourceCellId,
          )
        : {};
    var previousToken = String(
      processed && Object.prototype.hasOwnProperty.call(processed, effectKey)
        ? processed[effectKey]
        : '',
    );
    if (previousToken === versionToken) {
      var cachedResult =
        typeof this.getEffectfulFormulaCachedResult === 'function'
          ? this.getEffectfulFormulaCachedResult(
              normalizedSourceSheetId,
              normalizedSourceCellId,
            )
          : '';
      if (
        typeof this.shouldRetryEffectfulFormulaCachedResult !== 'function' ||
        !this.shouldRetryEffectfulFormulaCachedResult(
          normalizedSourceSheetId,
          normalizedSourceCellId,
          cachedResult,
        )
      ) {
      var cachedOperation = {
        ...operationDescriptor,
        status: 'cached',
      };
      this.recordEffectfulFormulaOperation(cachedOperation);
      return {
        claimed: false,
        key: effectKey,
        token: versionToken,
        operationId: operationDescriptor.operationId,
        operation: cachedOperation,
      };
      }
    }
    var nextProcessed =
      processed && typeof processed === 'object' && !Array.isArray(processed)
        ? { ...processed }
        : {};
    nextProcessed[effectKey] = versionToken;
    if (
      this.storageService &&
      typeof this.storageService.setCellRuntimeState === 'function'
    ) {
      this.storageService.setCellRuntimeState(
        normalizedSourceSheetId,
        normalizedSourceCellId,
        {
          lastProcessedChannelEventIds: nextProcessed,
          lastEffectfulFormulaOperation: operationDescriptor,
        },
      );
    }
    this.recordEffectfulFormulaOperation(operationDescriptor);
    return {
      claimed: true,
      key: effectKey,
      token: versionToken,
      operationId: operationDescriptor.operationId,
      operation: operationDescriptor,
    };
  },

  releaseEffectfulFormulaOperation(sourceSheetId, sourceCellId, effectKey, token) {
    var normalizedSourceSheetId = String(sourceSheetId || '');
    var normalizedSourceCellId = normalizeCellReference(sourceCellId);
    var normalizedEffectKey = String(effectKey || '');
    if (!normalizedEffectKey) return false;
    var processed =
      this.storageService &&
      typeof this.storageService.getCellProcessedChannelEventIds === 'function'
        ? this.storageService.getCellProcessedChannelEventIds(
            normalizedSourceSheetId,
            normalizedSourceCellId,
          )
        : {};
    if (
      !processed ||
      typeof processed !== 'object' ||
      Array.isArray(processed) ||
      !Object.prototype.hasOwnProperty.call(processed, normalizedEffectKey)
    ) {
      return false;
    }
    if (String(processed[normalizedEffectKey]) !== String(token || '')) {
      return false;
    }
    var nextProcessed = { ...processed };
    delete nextProcessed[normalizedEffectKey];
    var releasedOperation = buildEffectfulFormulaOperationDescriptor({
      sourceSheetId: normalizedSourceSheetId,
      sourceCellId: normalizedSourceCellId,
      operationName: '',
      target: {},
      payloadHash: '',
      versionToken: token,
      effectKey: normalizedEffectKey,
      status: 'released',
    });
    if (
      this.storageService &&
      typeof this.storageService.setCellRuntimeState === 'function'
    ) {
      this.storageService.setCellRuntimeState(
        normalizedSourceSheetId,
        normalizedSourceCellId,
        {
          lastProcessedChannelEventIds: nextProcessed,
          lastEffectfulFormulaOperation: releasedOperation,
        },
      );
    }
    this.recordEffectfulFormulaOperation(releasedOperation);
    return true;
  },

  getEffectfulFormulaCachedResult(sheetId, cellId) {
    var computed =
      this.storageService &&
      typeof this.storageService.getCellComputedValue === 'function'
        ? this.storageService.getCellComputedValue(sheetId, cellId)
        : '';
    if (computed !== undefined && computed !== null && String(computed) !== '') {
      return computed;
    }
    var display =
      this.storageService &&
      typeof this.storageService.getCellDisplayValue === 'function'
        ? this.storageService.getCellDisplayValue(sheetId, cellId)
        : '';
    if (display !== undefined && display !== null && String(display) !== '') {
      return display;
    }
    return '...';
  },

  shouldRetryEffectfulFormulaCachedResult(sheetId, cellId, cachedResult) {
    void sheetId;
    void cellId;
    var cachedText = String(cachedResult == null ? '' : cachedResult).trim();
    if (
      isRuntimePendingPlaceholder(cachedText) ||
      isRuntimeWaitingText(cachedText) ||
      /^Waiting for .+ to recompute$/i.test(cachedText)
    ) {
      return true;
    }
    if (!this.parseAttachmentSource) return false;
    var attachment = this.parseAttachmentSource(cachedResult);
    if (!attachment) return false;
    if (getAttachmentLifecycle(attachment) !== ARTIFACT_LIFECYCLES.PENDING) {
      return false;
    }
    if (String(attachment.error || '').trim()) return false;
    if (String(attachment.startedAt || '').trim()) return false;
    if (String(attachment.attachmentRequestId || '').trim()) return false;
    if (String(attachment.contentArtifactId || '').trim()) return false;
    if (String(attachment.binaryArtifactId || '').trim()) return false;
    if (String(attachment.downloadUrl || '').trim()) return false;
    if (String(attachment.previewUrl || '').trim()) return false;
    return attachment.generated === true;
  },

  triggerRecalc(sheetId, targetCellId, stack) {
    try {
      console.info('[recalc] triggerRecalc now', {
        sheetId: sheetId,
        targetCellId: targetCellId,
      });
      var value = this.aiService.withManualTrigger(() =>
        this.evaluateCell(sheetId, targetCellId, stack || {}, {
          forceRefreshAI: true,
        }),
      );
      console.info('[recalc] triggerRecalc done', {
        sheetId: sheetId,
        targetCellId: targetCellId,
        value: value,
      });
    } catch (e) {
      console.error('[recalc] triggerRecalc error', {
        sheetId: sheetId,
        targetCellId: targetCellId,
        message: e && e.message ? e.message : String(e),
      });
    }
  },

  deferRecalc(sheetId, targetCellId) {
    var queueKey = sheetId + ':' + targetCellId;
    if (this.recalcQueued[queueKey]) {
      console.info('[recalc] deferRecalc skipped (already queued)', {
        sheetId: sheetId,
        targetCellId: targetCellId,
      });
      return;
    }
    this.recalcQueued[queueKey] = true;
    console.info('[recalc] deferRecalc scheduled', {
      sheetId: sheetId,
      targetCellId: targetCellId,
    });
    setTimeout(() => {
      console.info('[recalc] deferRecalc executing', {
        sheetId: sheetId,
        targetCellId: targetCellId,
      });
      delete this.recalcQueued[queueKey];
      this.triggerRecalc(sheetId, targetCellId, {});
    }, 0);
  },

  normalizeRecalcTarget(sourceCellId, targetCellRef) {
    if (targetCellRef == null) return normalizeCellReference(sourceCellId);

    var normalized = String(targetCellRef).trim();
    if (!normalized) return normalizeCellReference(sourceCellId);
    if (/^cell$/i.test(normalized)) return normalizeCellReference(sourceCellId);

    var match = LOCAL_CELL_REFERENCE_PATTERN.exec(normalized);
    if (!match) return null;
    return normalizeCellReference(match[1]);
  },

  normalizeUpdateTarget(sourceSheetId, sourceCellId, targetCellRef) {
    var sourceCell = normalizeCellReference(sourceCellId);
    if (targetCellRef == null)
      return { sheetId: sourceSheetId, cellId: sourceCell };

    var token = String(targetCellRef).trim();
    if (!token || /^cell$/i.test(token))
      return { sheetId: sourceSheetId, cellId: sourceCell };
    if (token.charAt(0) === '@') token = token.substring(1).trim();

    var sheetCell = SHEET_CELL_REFERENCE_PATTERN.exec(token);
    if (sheetCell) {
      var sheetName = sheetCell[1] || sheetCell[2] || '';
      var refSheetId = this.findSheetIdByName(sheetName);
      if (!refSheetId) return null;
      return { sheetId: refSheetId, cellId: normalizeCellReference(sheetCell[3]) };
    }

    var localCell = LOCAL_CELL_REFERENCE_PATTERN.exec(token);
    if (localCell)
      return { sheetId: sourceSheetId, cellId: normalizeCellReference(localCell[1]) };

    var named = this.storageService.resolveNamedCell(token);
    if (named && named.sheetId && named.cellId) {
      return {
        sheetId: named.sheetId,
        cellId: String(named.cellId).toUpperCase(),
      };
    }

    return null;
  },
};
