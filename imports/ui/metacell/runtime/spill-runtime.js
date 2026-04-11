export function clearSpillVisualState(app, options) {
  if (!app || !app.table) return;
  var opts = options && typeof options === 'object' ? options : {};
  var rowIndexes = Array.isArray(opts.rowIndexes) ? opts.rowIndexes : null;
  var rowMap = null;
  if (rowIndexes && rowIndexes.length) {
    rowMap = {};
    for (var i = 0; i < rowIndexes.length; i++) {
      var rowIndex = Number(rowIndexes[i]);
      if (!Number.isFinite(rowIndex) || rowIndex < 1) continue;
      rowMap[rowIndex] = true;
    }
  }

  var rows = app.table.rows || [];
  for (var rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    var row = rows[rowIndex];
    if (!row || !row.cells) continue;
    if (rowMap && !rowMap[row.rowIndex]) continue;
    for (var cellIndex = 0; cellIndex < row.cells.length; cellIndex++) {
      var td = row.cells[cellIndex];
      if (!td) continue;
      var output = td.querySelector('.cell-output');
      if (output) {
        output.classList.remove('spill-overflow');
        output.style.width = '';
      }
      td.classList.remove('spill-covered');
      td.classList.remove('spill-source');
    }
  }
}

export function applySpillVisualStateFromModel(app, sheetId) {
  if (!app || typeof app.listSpillEntries !== 'function') return;
  var entries = app.listSpillEntries(sheetId || app.activeSheetId);
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (!entry || !entry.sourceCellId) continue;
    var sourceInput =
      typeof app.getCellInput === 'function'
        ? app.getCellInput(String(entry.sourceCellId || '').toUpperCase())
        : app.inputById
          ? app.inputById[String(entry.sourceCellId || '').toUpperCase()]
          : null;
    if (!sourceInput || !sourceInput.parentElement) continue;
    var sourceTd = sourceInput.parentElement;
    var output = sourceTd.querySelector('.cell-output');
    if (!output) continue;
    sourceTd.classList.add('spill-source');
    output.classList.add('spill-overflow');
    output.style.width =
      String(Math.max(0, Number(entry.appliedWidth || 0))) + 'px';
    var coveredCellIds = Array.isArray(entry.coveredCellIds)
      ? entry.coveredCellIds
      : [];
    for (var c = 0; c < coveredCellIds.length; c++) {
      var coveredInput =
        typeof app.getCellInput === 'function'
          ? app.getCellInput(String(coveredCellIds[c] || '').toUpperCase())
          : app.inputById
            ? app.inputById[String(coveredCellIds[c] || '').toUpperCase()]
            : null;
      if (!coveredInput || !coveredInput.parentElement) continue;
      coveredInput.parentElement.classList.add('spill-covered');
    }
  }
}
