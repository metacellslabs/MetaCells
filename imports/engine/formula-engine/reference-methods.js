import {
  normalizeCellReference,
  parseCellReferenceParts,
} from '../../lib/cell-reference.js';
import {
  createFormulaMultiValue,
  createFormulaValueItem,
} from '../formula-value.js';

// Description: reference methods extracted from FormulaEngine for smaller logical modules.
export const referenceMethods = {
  regionToRawCsv(sheetId, startCellId, endCellId, options) {
    var start = this.parseCellId(startCellId);
    var end = this.parseCellId(endCellId);
    if (!start || !end) return '';

    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);
    var rows = [];

    for (var r = rowStart; r <= rowEnd; r++) {
      var rowValues = [];
      for (var c = colStart; c <= colEnd; c++) {
        var cellId = this.columnIndexToLabel(c) + r;
        var raw = this.getCellSourceValue(sheetId, cellId, options);
        rowValues.push(this.escapeCsv(raw == null ? '' : String(raw)));
      }
      rows.push(rowValues.join(','));
    }

    return rows.join('\n');
  },

  regionToCsv(sheetId, startCellId, endCellId, stack, options) {
    var start = this.parseCellId(startCellId);
    var end = this.parseCellId(endCellId);
    if (!start || !end) return '';

    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);
    var rows = [];

    for (var r = rowStart; r <= rowEnd; r++) {
      var rowValues = [];
      for (var c = colStart; c <= colEnd; c++) {
        var cellId = this.columnIndexToLabel(c) + r;
        var value = this.evaluateCell(sheetId, cellId, stack, options);
        rowValues.push(this.escapeCsv(value == null ? '' : String(value)));
      }
      rows.push(rowValues.join(','));
    }

    return rows.join('\n');
  },

  regionToMultiValue(sheetId, startCellId, endCellId, stack, options, extra) {
    var start = this.parseCellId(startCellId);
    var end = this.parseCellId(endCellId);
    if (!start || !end) {
      return createFormulaMultiValue({ source: '', items: [], rows: [] });
    }

    var opts = extra && typeof extra === 'object' ? extra : {};
    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);
    var items = [];
    var rows = [];
    var rawMode = !!opts.rawMode;

    for (var r = rowStart; r <= rowEnd; r++) {
      var rowItems = [];
      for (var c = colStart; c <= colEnd; c++) {
        var cellId = this.columnIndexToLabel(c) + r;
        var value = rawMode
          ? this.getCellSourceValue(sheetId, cellId, options)
          : this.evaluateCell(sheetId, cellId, stack, options);
        if (!rawMode && typeof this.wrapFormulaReferenceValue === 'function') {
          value = this.wrapFormulaReferenceValue(sheetId, cellId, value);
        }
        var sourceAttachment =
          !rawMode && typeof this.parseAttachmentSource === 'function'
            ? this.parseAttachmentSource(
                this.getCellSourceValue(sheetId, cellId, options),
              )
            : null;
        var item = createFormulaValueItem({
          itemKind: 'cell',
          sheetId,
          ref: cellId,
          source: cellId,
          rawMode,
          value: value == null ? '' : value,
        });
        if (sourceAttachment) item.attachment = sourceAttachment;
        items.push(item);
        rowItems.push(item);
      }
      rows.push(rowItems);
    }

    return createFormulaMultiValue({
      source: String(opts.source || ''),
      sheetId,
      startCellId: normalizeCellReference(startCellId),
      endCellId: normalizeCellReference(endCellId),
      rawMode,
      items,
      rows,
    });
  },

  parseCellId(cellId) {
    var parts = parseCellReferenceParts(cellId);
    if (!parts) return null;
    return {
      col: this.columnLabelToIndex(parts.colLabel),
      row: parseInt(parts.rowLabel, 10),
    };
  },

  columnLabelToIndex(label) {
    var result = 0;
    for (var i = 0; i < label.length; i++) {
      result = result * 26 + (label.charCodeAt(i) - 64);
    }
    return result;
  },

  columnIndexToLabel(index) {
    var n = index;
    var label = '';
    while (n > 0) {
      var rem = (n - 1) % 26;
      label = String.fromCharCode(65 + rem) + label;
      n = Math.floor((n - 1) / 26);
    }
    return label;
  },

  escapeCsv(value) {
    if (/[",\n]/.test(value)) {
      return '"' + value.replace(/"/g, '""') + '"';
    }
    return value;
  },

  fillUnderneathCells(sheetId, sourceCellId, options, startFromIndex) {
    var source = this.parseCellId(sourceCellId);
    if (!source) return;
    var sourceKey = normalizeCellReference(sourceCellId);

    var values = Array.isArray(options) ? options : [];
    var colLabel = this.columnIndexToLabel(source.col);
    var startIndex = startFromIndex || 0;

    for (var i = startIndex; i < values.length; i++) {
      var targetCellId = colLabel + (source.row + (i - startIndex) + 1);
      this.storageService.setCellValue(sheetId, targetCellId, values[i], {
        generatedBy: sourceKey,
      });
    }
  },

  escapeForDoubleQuotedString(text) {
    return String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  },

  enumerateRegionCellIds(startCellId, endCellId) {
    var start = this.parseCellId(startCellId);
    var end = this.parseCellId(endCellId);
    if (!start || !end) return [];
    var rowStart = Math.min(start.row, end.row);
    var rowEnd = Math.max(start.row, end.row);
    var colStart = Math.min(start.col, end.col);
    var colEnd = Math.max(start.col, end.col);
    var cellIds = [];
    for (var row = rowStart; row <= rowEnd; row += 1) {
      for (var col = colStart; col <= colEnd; col += 1) {
        cellIds.push(this.columnIndexToLabel(col) + row);
      }
    }
    return cellIds;
  },

  coerce(value) {
    if (typeof value === 'number') return value;
    var text = String(value == null ? '' : value).trim();
    if (!text) return value;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return parseFloat(text);
    return value;
  },
};
