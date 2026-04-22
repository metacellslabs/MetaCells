import { getAIResultMode } from '../../lib/ai-formula.js';
import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
} from '../../lib/cell-reference.js';

var SHEET_REGION_REFERENCE_PATTERN = new RegExp(
  `(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var LOCAL_REGION_REFERENCE_PATTERN = new RegExp(
  `(^|[^A-Za-z0-9_])(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})(?=$|[^A-Za-z0-9_])`,
  'g',
);
var SHEET_CELL_REFERENCE_PATTERN = new RegExp(
  `(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})`,
  'g',
);
var LOCAL_CELL_REFERENCE_PATTERN = new RegExp(
  `(^|[^A-Za-z0-9_])(${CELL_REFERENCE_SOURCE})(?=$|[^A-Za-z0-9_])`,
  'g',
);

export const schedulerMethods = {
  getSheetEvaluationCellIds(sheetId) {
    var targetSheetId = String(sheetId || '');
    var ids =
      this.storageService &&
      this.storageService.storage &&
      typeof this.storageService.storage.listCellIds === 'function'
        ? this.storageService.storage.listCellIds(targetSheetId)
        : this.storageService &&
            typeof this.storageService.listAllCellIds === 'function'
          ? this.storageService
              .listAllCellIds()
              .filter((entry) => String((entry && entry.sheetId) || '') === targetSheetId)
              .map((entry) => String((entry && entry.cellId) || '').toUpperCase())
          : [];
    ids = Array.isArray(ids)
      ? ids.map((id) => String(id || '').toUpperCase()).filter(Boolean)
      : [];
    if (!ids.length) {
      ids = Array.isArray(this.cellIds)
        ? this.cellIds
            .map((id) => String(id || '').toUpperCase())
            .filter(Boolean)
        : [];
    }
    ids.sort((left, right) => {
      var a = this.parseCellId(left);
      var b = this.parseCellId(right);
      if (!a && !b) return String(left).localeCompare(String(right));
      if (!a) return 1;
      if (!b) return -1;
      if (a.row !== b.row) return a.row - b.row;
      if (a.col !== b.col) return a.col - b.col;
      return 0;
    });
    return ids;
  },

  expandDependencyToCells(dependency) {
    if (!dependency || !dependency.kind) return [];
    if (dependency.kind === 'cell' && dependency.sheetId && dependency.cellId) {
      return [
        {
          sheetId: String(dependency.sheetId),
          cellId: String(dependency.cellId).toUpperCase(),
        },
      ];
    }
    if (
      dependency.kind !== 'region' ||
      !dependency.sheetId ||
      !dependency.startCellId ||
      !dependency.endCellId
    ) {
      return [];
    }

    var start = this.parseCellId(dependency.startCellId);
    var end = this.parseCellId(dependency.endCellId);
    if (!start || !end) return [];

    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);
    var cells = [];

    for (var r = rowStart; r <= rowEnd; r++) {
      for (var c = colStart; c <= colEnd; c++) {
        cells.push({
          sheetId: String(dependency.sheetId),
          cellId: this.columnIndexToLabel(c) + r,
        });
      }
    }

    return cells;
  },

  collectFormulaReferenceDependencies(sheetId, formulaText) {
    var source = String(formulaText == null ? '' : formulaText);
    if (!source) return [];

    var results = [];
    var seen = {};
    var pushDependency = (dependency) => {
      var expanded = this.expandDependencyToCells(dependency);
      for (var i = 0; i < expanded.length; i++) {
        var ref = expanded[i];
        var key = String(ref.sheetId) + ':' + String(ref.cellId).toUpperCase();
        if (seen[key]) continue;
        seen[key] = true;
        results.push({
          kind: 'cell',
          sheetId: String(ref.sheetId),
          cellId: String(ref.cellId).toUpperCase(),
        });
      }
    };

    var promptDeps = this.collectAIPromptDependencies(sheetId, source);
    for (var p = 0; p < promptDeps.length; p++) {
      pushDependency(promptDeps[p]);
    }

    source.replace(
      SHEET_REGION_REFERENCE_PATTERN,
      (_, quoted, plain, startCellId, endCellId) => {
        var refSheetId = this.findSheetIdByName(quoted || plain || '');
        if (!refSheetId) return _;
        pushDependency({
          kind: 'region',
          sheetId: refSheetId,
          startCellId: normalizeCellReference(startCellId),
          endCellId: normalizeCellReference(endCellId),
        });
        return _;
      },
    );

    source.replace(
      LOCAL_REGION_REFERENCE_PATTERN,
      (_, prefix, startCellId, endCellId) => {
        pushDependency({
          kind: 'region',
          sheetId: sheetId,
          startCellId: normalizeCellReference(startCellId),
          endCellId: normalizeCellReference(endCellId),
        });
        return String(prefix || '') + startCellId + ':' + endCellId;
      },
    );

    source.replace(
      SHEET_CELL_REFERENCE_PATTERN,
      (_, quoted, plain, cellId) => {
        var refSheetId = this.findSheetIdByName(quoted || plain || '');
        if (!refSheetId) return _;
        pushDependency({
          kind: 'cell',
          sheetId: refSheetId,
          cellId: normalizeCellReference(cellId),
        });
        return _;
      },
    );

    source.replace(LOCAL_CELL_REFERENCE_PATTERN, (_, prefix, cellId) => {
      pushDependency({
        kind: 'cell',
        sheetId: sheetId,
        cellId: normalizeCellReference(cellId),
      });
      return String(prefix || '') + cellId;
    });

    return results;
  },

  collectCellDependencies(sheetId, cellId) {
    var generatedBy = String(
      this.storageService &&
        typeof this.storageService.getGeneratedCellSource === 'function'
        ? this.storageService.getGeneratedCellSource(sheetId, cellId) || ''
        : '',
    );
    if (generatedBy) return [];
    var raw = String(this.storageService.getCellValue(sheetId, cellId) || '');
    if (!raw) return [];
    var meta =
      this.storageService &&
      typeof this.storageService.getCellMeta === 'function'
        ? this.storageService.getCellMeta(sheetId, cellId)
        : null;
    var aiResultMode = getAIResultMode(raw, meta);

    if (aiResultMode === 'value') {
      return this.collectAIPromptDependencies(
        sheetId,
        this.stripOptionalFormulaQuestionMarker(raw),
      );
    }

    if (aiResultMode === 'list') {
      return this.collectAIPromptDependencies(
        sheetId,
        this.parseListShortcutPrompt(raw) || raw,
      );
    }

    if (aiResultMode === 'table') {
      var spec =
        typeof this.parseTablePromptSpec === 'function'
          ? this.parseTablePromptSpec(raw)
          : null;
      return this.collectAIPromptDependencies(
        sheetId,
        spec && spec.prompt
          ? spec.prompt
          : this.stripOptionalFormulaQuestionMarker(raw),
      );
    }

    if (raw.charAt(0) === '=') {
      return this.collectFormulaReferenceDependencies(
        sheetId,
        this.stripOptionalFormulaQuestionMarker(raw.substring(1)),
      );
    }

    return [];
  },

  buildEvaluationPlan(sheetId) {
    var targetSheetId = String(sheetId || '');
    var order = this.getSheetEvaluationCellIds(targetSheetId);
    var indegree = {};
    var outgoing = {};
    var known = {};

    for (var i = 0; i < order.length; i++) {
      known[order[i]] = true;
      indegree[order[i]] = 0;
      outgoing[order[i]] = [];
    }

    for (var j = 0; j < order.length; j++) {
      var cellId = order[j];
      var dependencies = this.collectCellDependencies(targetSheetId, cellId);
      for (var d = 0; d < dependencies.length; d++) {
        var dependency = dependencies[d];
        if (!dependency || String(dependency.sheetId || '') !== targetSheetId)
          continue;
        var depCellId = String(dependency.cellId || '').toUpperCase();
        if (!known[depCellId]) continue;
        if (depCellId === cellId) continue;
        outgoing[depCellId].push(cellId);
        indegree[cellId] += 1;
      }
    }

    var queue = [];
    for (var q = 0; q < order.length; q++) {
      if (!indegree[order[q]]) queue.push(order[q]);
    }

    var scheduled = [];
    var queued = {};
    for (var qi = 0; qi < queue.length; qi++) queued[queue[qi]] = true;

    while (queue.length) {
      var next = queue.shift();
      scheduled.push(next);
      var dependents = outgoing[next] || [];
      for (var k = 0; k < dependents.length; k++) {
        indegree[dependents[k]] -= 1;
        if (indegree[dependents[k]] <= 0 && !queued[dependents[k]]) {
          queue.push(dependents[k]);
          queued[dependents[k]] = true;
        }
      }
    }

    if (scheduled.length < order.length) {
      for (var r = 0; r < order.length; r++) {
        if (scheduled.indexOf(order[r]) === -1) {
          scheduled.push(order[r]);
        }
      }
    }

    return scheduled;
  },
};
