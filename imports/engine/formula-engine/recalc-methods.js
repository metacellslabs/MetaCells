import { getAIResultMode } from '../../lib/ai-formula.js';
import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../lib/cell-reference.js';

var SHEET_CELL_REFERENCE_PATTERN = new RegExp(
  `^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})$`,
);
var LOCAL_CELL_REFERENCE_PATTERN = new RegExp(`^(${CELL_REFERENCE_SOURCE})$`);

// Description: recalc methods extracted from FormulaEngine for smaller logical modules.
export const recalcMethods = {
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
    if (prevRaw === nextRaw) return true;
    this.storageService.setCellValue(target.sheetId, target.cellId, nextRaw);
    return true;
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
