import {
  applyDocumentCellSource,
  buildCellHistoryKey,
} from './document-cell-facade.js';
import { recomputeFromRawEdit } from './recompute-from-edit-facade.js';
import {
  buildSelectDisplayValue,
  isSelectFormulaRaw,
  parseSelectDisplayValue,
} from '../../../engine/formulas/select-runtime.js';
import { CELL_STATUSES, getCellStatusName } from '../../../lib/cell-state.js';

function evaluateLinkedReportSelectControl(app, sheetId, cellId) {
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.evaluateCell !== 'function' ||
    !app.storage ||
    typeof app.storage.getCellValue !== 'function'
  ) {
    return null;
  }
  var raw = String(app.storage.getCellValue(sheetId, cellId) || '');
  if (!isSelectFormulaRaw(raw)) return null;
  var runtimeMeta = {};
  try {
    var selected = app.formulaEngine.evaluateCell(
      sheetId,
      cellId,
      {},
      { forceRefreshAI: false, runtimeMeta: runtimeMeta },
    );
    var parsed = parseSelectDisplayValue(runtimeMeta.displayValue);
    if (!parsed) return null;
    var selectedValue = String(selected || parsed.selectedValue || '');
    var selectedItem =
      parsed.optionItems.find(function (option) {
        return option.value === selectedValue;
      }) ||
      parsed.optionItems[0] ||
      null;
    return {
      options: parsed.options,
      optionItems: parsed.optionItems,
      selected: selectedItem ? selectedItem.label : parsed.selected,
      selectedValue: selectedItem ? selectedItem.value : selectedValue,
    };
  } catch (_error) {
    return null;
  }
}

export function readLinkedReportSelectControl(app, sheetId, cellId) {
  if (!app || !app.storage || typeof app.storage.getCellDisplayValue !== 'function') {
    return null;
  }
  var targetCellId = String(cellId || '').toUpperCase();
  var parsed = parseSelectDisplayValue(
    app.storage.getCellDisplayValue(sheetId, targetCellId),
  );
  if (!parsed) return evaluateLinkedReportSelectControl(app, sheetId, targetCellId);
  var selectedValue = String(
    (typeof app.readCellComputedValue === 'function'
      ? app.readCellComputedValue(sheetId, targetCellId)
      : '') ||
      parsed.selectedValue ||
      '',
  );
  var selectedItem =
    parsed.optionItems.find(function (option) {
      return option.value === selectedValue;
    }) ||
    parsed.optionItems.find(function (option) {
      return option.label === parsed.selected;
    }) ||
    parsed.optionItems[0] ||
    null;
  return {
    options: parsed.options,
    optionItems: parsed.optionItems,
    selected: selectedItem ? selectedItem.label : parsed.selected,
    selectedValue: selectedItem ? selectedItem.value : selectedValue,
  };
}

export function readLinkedReportInputValue(app, sheetId, cellId) {
  if (!app) return '';
  var targetCellId = String(cellId || '').toUpperCase();
  var raw = app.storage.getCellValue(sheetId, targetCellId);
  var meta =
    app.storage && typeof app.storage.getCellMeta === 'function'
      ? app.storage.getCellMeta(sheetId, targetCellId)
      : null;
  if (raw && raw.charAt(0) !== '=' && !(meta && meta.ai && meta.ai.resultMode)) {
    return String(raw);
  }
  return String(app.readCellComputedValue(sheetId, targetCellId) || '');
}

export function applyLinkedReportInputValue(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app) return false;
  var sheetId = String(opts.sheetId || '');
  var cellId = String(opts.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var selectControl = readLinkedReportSelectControl(app, sheetId, cellId);
  if (selectControl) {
    var selected = String(opts.value == null ? '' : opts.value);
    var selectedItem =
      (selectControl.optionItems || []).find(function (option) {
        return option.value === selected;
      }) ||
      (selectControl.optionItems || [])[0] ||
      null;
    selected = selectedItem ? selectedItem.value : selected;
    app.storage.setCellRuntimeState(sheetId, cellId, {
      value: selected,
      displayValue: buildSelectDisplayValue(selectControl.optionItems || selectControl.options, selected),
      state: getCellStatusName(CELL_STATUSES.RESOLVED),
      error: '',
    });
    recomputeFromRawEdit(app, {
      sheetId: sheetId,
      cellId: cellId,
      rawValue: '',
      renderOnDefer: true,
    });
    if (typeof app.renderReportLiveValues === 'function') {
      app.renderReportLiveValues(true);
    }
    return true;
  }
  applyDocumentCellSource(app, {
    sheetId: sheetId,
    cellId: cellId,
    rawValue: String(opts.value == null ? '' : opts.value),
    historyKey: buildCellHistoryKey('report-input', sheetId, cellId),
    clearComputed: true,
    renderMode: 'report',
  });
  return true;
}

export function refreshLinkedReportInputElementValue(app, input) {
  if (!input) return false;
  var sheetId = String(input.dataset.sheetId || '');
  var cellId = String(input.dataset.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return false;
  var selectControl = readLinkedReportSelectControl(app, sheetId, cellId);
  input.value = selectControl
    ? selectControl.selectedValue || selectControl.selected
    : readLinkedReportInputValue(app, sheetId, cellId);
  return true;
}
