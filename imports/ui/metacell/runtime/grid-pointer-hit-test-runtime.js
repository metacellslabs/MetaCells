export function getDirectCellAnchorInput(cell) {
  if (!cell || !cell.children) return null;
  for (var index = 0; index < cell.children.length; index += 1) {
    var child = cell.children[index];
    if (
      child &&
      child.classList &&
      typeof child.classList.contains === 'function' &&
      child.classList.contains('cell-anchor-input')
    ) {
      return child;
    }
  }
  return null;
}

export function isAppGridCell(app, cell) {
  if (!cell) return false;
  if (!app || !app.table) return true;
  return !!(
    cell.closest &&
    typeof cell.closest === 'function' &&
    cell.closest('table') === app.table
  );
}

export function resolveGridCellInputFromTarget(app, target) {
  var cell = target && target.closest ? target.closest('td') : null;
  while (cell) {
    if (isAppGridCell(app, cell)) {
      return getDirectCellAnchorInput(cell);
    }
    cell =
      cell.parentElement && cell.parentElement.closest
        ? cell.parentElement.closest('td')
        : null;
  }
  return null;
}

export function resolveGridCellInputFromPoint(app, clientX, clientY) {
  if (
    !app ||
    !app.table ||
    !app.table.rows ||
    typeof clientX !== 'number' ||
    typeof clientY !== 'number' ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY)
  ) {
    return null;
  }

  var tolerance = 0.5;
  for (var rowIndex = 1; rowIndex < app.table.rows.length; rowIndex += 1) {
    var row = app.table.rows[rowIndex];
    if (!row || !row.cells || typeof row.getBoundingClientRect !== 'function') {
      continue;
    }
    var rowRect = row.getBoundingClientRect();
    if (clientY < rowRect.top - tolerance || clientY > rowRect.bottom + tolerance) {
      continue;
    }

    for (var colIndex = 1; colIndex < row.cells.length; colIndex += 1) {
      var cell = row.cells[colIndex];
      if (!cell || typeof cell.getBoundingClientRect !== 'function') continue;
      var cellRect = cell.getBoundingClientRect();
      if (
        clientX < cellRect.left - tolerance ||
        clientX > cellRect.right + tolerance ||
        clientY < cellRect.top - tolerance ||
        clientY > cellRect.bottom + tolerance
      ) {
        continue;
      }
      return getDirectCellAnchorInput(cell);
    }
  }

  return null;
}

export function resolveGridCellInputFromEvent(app, event) {
  var pointInput = event
    ? resolveGridCellInputFromPoint(app, event.clientX, event.clientY)
    : null;
  if (pointInput) return pointInput;
  return resolveGridCellInputFromTarget(app, event && event.target);
}
