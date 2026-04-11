function getActiveCellId(app, explicitCellId) {
  if (explicitCellId) return String(explicitCellId || '').toUpperCase();
  return String((app && app.activeCellId) || '').toUpperCase();
}

function getBaseRawValue(app, cellId) {
  var normalizedCellId = getActiveCellId(app, cellId);
  if (!normalizedCellId) return '';
  if (app && typeof app.getEditingSessionDraft === 'function') {
    var draft = app.getEditingSessionDraft(normalizedCellId);
    if (draft != null) return String(draft);
  }
  if (app && typeof app.getRawCellValue === 'function') {
    return String(app.getRawCellValue(normalizedCellId) || '');
  }
  return '';
}

export function getFormulaBarRawValue(app, cellId) {
  return getBaseRawValue(app, cellId);
}

export function getFormulaBarDisplayValue(app, rawValue, cellId) {
  void app;
  void cellId;
  return rawValue == null ? getBaseRawValue(app, cellId) : String(rawValue);
}

export function buildFormulaBarRawValue(app, displayValue, options) {
  void app;
  void options;
  return String(displayValue == null ? '' : displayValue);
}
