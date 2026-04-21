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

function isPointWithinRect(rect, clientX, clientY) {
  if (
    !rect ||
    typeof clientX !== 'number' ||
    typeof clientY !== 'number' ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY)
  ) {
    return false;
  }
  var tolerance = 0.5;
  return !(
    clientX < rect.left - tolerance ||
    clientX > rect.right + tolerance ||
    clientY < rect.top - tolerance ||
    clientY > rect.bottom + tolerance
  );
}

function isInputCellAtPoint(input, clientX, clientY) {
  var cell = input && input.parentElement ? input.parentElement : null;
  if (!cell || typeof cell.getBoundingClientRect !== 'function') return true;
  return isPointWithinRect(cell.getBoundingClientRect(), clientX, clientY);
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

function resolveGridCellBodyInputFromCell(app, cell, clientX, clientY) {
  if (!isAppGridCell(app, cell)) return null;
  var input = getDirectCellAnchorInput(cell);
  if (!input) return null;
  if (
    typeof clientX === 'number' &&
    typeof clientY === 'number' &&
    !isInputCellAtPoint(input, clientX, clientY)
  ) {
    return null;
  }
  return input;
}

export function resolveGridCellBodyInputFromTarget(app, target, clientX, clientY) {
  if (!target || !target.closest) return null;

  var focusProxy = target.closest('.cell-focus-proxy');
  if (focusProxy && focusProxy.parentElement) {
    var proxyInput = resolveGridCellBodyInputFromCell(
      app,
      focusProxy.parentElement,
      clientX,
      clientY,
    );
    if (proxyInput) return proxyInput;
  }

  var cell = target.closest('td');
  while (cell) {
    var cellInput = resolveGridCellBodyInputFromCell(app, cell, clientX, clientY);
    if (cellInput) return cellInput;
    cell =
      cell.parentElement && cell.parentElement.closest
        ? cell.parentElement.closest('td')
        : null;
  }

  return null;
}

export function resolveGridCellInputFromElements(app, elements) {
  var items = Array.isArray(elements) ? elements : [];
  for (var index = 0; index < items.length; index += 1) {
    var element = items[index];
    var input = resolveGridCellInputFromTarget(app, element);
    if (input) return input;
  }
  return null;
}

export function resolveGridCellAtPoint(app, clientX, clientY, options) {
  if (
    !app ||
    !app.grid ||
    typeof app.grid.resolveCellCoordsFromClientPoint !== 'function'
  ) {
    return null;
  }
  var resolved = app.grid.resolveCellCoordsFromClientPoint(
    clientX,
    clientY,
    options,
  );
  if (!resolved) return null;
  var cell = resolved.cell;
  if (!cell && typeof app.grid.getTableCell === 'function') {
    cell = app.grid.getTableCell(resolved.rowIndex, resolved.colIndex);
  }
  return {
    rowIndex: resolved.rowIndex,
    colIndex: resolved.colIndex,
    region: String(resolved.region || ''),
    cell: cell || null,
  };
}

function resolveGridCellInputFromSurfacePoint(app, clientX, clientY) {
  var resolved = resolveGridCellAtPoint(app, clientX, clientY, {
    bodyOnly: true,
  });
  if (!resolved) return null;
  if (
    app &&
    app.grid &&
    typeof app.grid.getInputByCoords === 'function'
  ) {
    var gridInput = app.grid.getInputByCoords(
      resolved.rowIndex,
      resolved.colIndex,
    );
    if (gridInput) return gridInput;
  }
  return resolved.cell ? getDirectCellAnchorInput(resolved.cell) : null;
}

function resolveGridCellInputFromElementsAtPoint(app, elements, clientX, clientY) {
  var items = Array.isArray(elements) ? elements : [];
  for (var index = 0; index < items.length; index += 1) {
    var element = items[index];
    var input = resolveGridCellInputFromTarget(app, element);
    if (!input) continue;
    if (!isInputCellAtPoint(input, clientX, clientY)) continue;
    return input;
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

  var surfaceInput = resolveGridCellInputFromSurfacePoint(app, clientX, clientY);
  if (surfaceInput) return surfaceInput;

  if (
    typeof document !== 'undefined' &&
    document &&
    typeof document.elementsFromPoint === 'function'
  ) {
    var pointElements = document.elementsFromPoint(clientX, clientY) || [];
    var pointInput = resolveGridCellInputFromElementsAtPoint(
      app,
      pointElements,
      clientX,
      clientY,
    );
    if (pointInput) return pointInput;
  }

  if (
    typeof document !== 'undefined' &&
    document &&
    typeof document.elementFromPoint === 'function'
  ) {
    var pointTarget = document.elementFromPoint(clientX, clientY);
    var targetInput = resolveGridCellInputFromTarget(app, pointTarget);
    if (targetInput && !isInputCellAtPoint(targetInput, clientX, clientY)) {
      targetInput = null;
    }
    if (targetInput) return targetInput;
  }

  for (var rowIndex = 1; rowIndex < app.table.rows.length; rowIndex += 1) {
    var row = app.table.rows[rowIndex];
    if (!row || !row.cells || typeof row.getBoundingClientRect !== 'function') {
      continue;
    }
    var rowRect = row.getBoundingClientRect();
    if (!isPointWithinRect(rowRect, clientX, clientY)) {
      continue;
    }

    for (var colIndex = 1; colIndex < row.cells.length; colIndex += 1) {
      var cell = row.cells[colIndex];
      if (!cell || typeof cell.getBoundingClientRect !== 'function') continue;
      var cellRect = cell.getBoundingClientRect();
      if (!isPointWithinRect(cellRect, clientX, clientY)) continue;
      return getDirectCellAnchorInput(cell);
    }
  }

  return null;
}

export function resolveGridCellInputFromEvent(app, event) {
  var targetInput = resolveGridCellInputFromTarget(app, event && event.target);
  if (
    targetInput &&
    event &&
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number' &&
    !isInputCellAtPoint(targetInput, event.clientX, event.clientY)
  ) {
    targetInput = null;
  }
  if (targetInput) return targetInput;

  var pointInput =
    event &&
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number'
      ? resolveGridCellInputFromSurfacePoint(app, event.clientX, event.clientY)
      : null;
  if (pointInput) return pointInput;
  return event
    ? resolveGridCellInputFromPoint(app, event.clientX, event.clientY)
    : null;
}

export function resolveGridCellBodyInputFromEvent(app, event) {
  var targetInput = resolveGridCellBodyInputFromTarget(
    app,
    event && event.target,
    event && event.clientX,
    event && event.clientY,
  );
  if (targetInput) return targetInput;

  var pointInput =
    event &&
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number'
      ? resolveGridCellInputFromSurfacePoint(app, event.clientX, event.clientY)
      : null;
  if (pointInput) return pointInput;
  return event
    ? resolveGridCellInputFromPoint(app, event.clientX, event.clientY)
    : null;
}
