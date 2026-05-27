function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getStatusDataset(target) {
  var statusNode =
    target && target.closest ? target.closest('.cell-status[data-run-title]') : null;
  return getStatusDatasetFromNode(statusNode);
}

function getStatusDatasetFromNode(statusNode) {
  if (!statusNode || !statusNode.dataset || !String(statusNode.dataset.runTitle || '')) {
    return null;
  }
  var cell = statusNode.closest ? statusNode.closest('td') : null;
  var cellDataset = cell && cell.dataset ? cell.dataset : {};
  return {
    statusNode: statusNode,
    cell: cell,
    cellId: String(cellDataset.cellId || ''),
    sheetId: String(cellDataset.sheetId || ''),
    state: String(statusNode.dataset.runState || cellDataset.runState || ''),
    reason: String(statusNode.dataset.runReason || cellDataset.runReason || ''),
    ownership: String(statusNode.dataset.runOwnership || cellDataset.runOwnership || ''),
    title: String(statusNode.dataset.runTitle || cellDataset.runTitle || ''),
    detail: String(statusNode.dataset.runDetail || cellDataset.runDetail || ''),
    affectedCells: String(
      statusNode.dataset.runAffectedCells || cellDataset.runAffectedCells || '',
    )
      .split(',')
      .map(function (entry) {
        return String(entry || '').trim().toUpperCase();
      })
      .filter(Boolean),
    recoverable:
      String(statusNode.dataset.runRecoverable || cellDataset.runRecoverable || '') === 'true',
    primaryAction: String(
      statusNode.dataset.runPrimaryAction || cellDataset.runPrimaryAction || '',
    ),
    primaryLabel: String(
      statusNode.dataset.runPrimaryLabel || cellDataset.runPrimaryLabel || '',
    ),
  };
}

function getActionLabel(action) {
  if (!action) return '';
  if (action === 'retry') return 'Retry';
  if (action === 'open_dependency') return 'Open dependency';
  if (action === 'edit_formula') return 'Edit formula';
  if (action === 'setup_ai_provider') return 'Setup AI provider';
  if (action === 'top_up') return 'Top up';
  return '';
}

function buildActionButtons(status) {
  var actions = [];
  var primaryAction = status.primaryAction || '';
  var primaryLabel = status.primaryLabel || getActionLabel(primaryAction);
  if (primaryAction && primaryLabel) {
    actions.push({ action: primaryAction, label: primaryLabel, primary: true });
  }
  if (status.affectedCells.length && primaryAction !== 'open_dependency') {
    actions.push({ action: 'open_dependency', label: 'Open dependency', primary: false });
  }
  if (status.recoverable && primaryAction !== 'retry') {
    actions.push({ action: 'retry', label: 'Retry', primary: false });
  }
  if (status.ownership === 'system' || status.ownership === 'unknown') {
    actions.push({ action: 'copy_debug', label: 'Copy debug', primary: false });
  }
  return actions;
}

function positionPopover(popover, anchor) {
  if (!popover || !anchor || typeof anchor.getBoundingClientRect !== 'function') return;
  var rect = anchor.getBoundingClientRect();
  var width = Math.min(320, Math.max(260, popover.offsetWidth || 280));
  var left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left));
  var top = rect.bottom + 8;
  if (top + (popover.offsetHeight || 160) > window.innerHeight - 8) {
    top = Math.max(8, rect.top - (popover.offsetHeight || 160) - 8);
  }
  popover.style.left = left + 'px';
  popover.style.top = top + 'px';
}

function getOrCreatePopover(app) {
  if (app.cellRunStatusPopover && app.cellRunStatusPopover.parentNode) {
    return app.cellRunStatusPopover;
  }
  var popover = document.createElement('div');
  popover.className = 'cell-run-status-popover';
  popover.hidden = true;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-live', 'polite');
  document.body.appendChild(popover);
  app.cellRunStatusPopover = popover;
  return popover;
}

function renderPopover(app, status) {
  var popover = getOrCreatePopover(app);
  var affectedMarkup = status.affectedCells.length
    ? "<div class='cell-run-status-popover__refs'>" +
      status.affectedCells
        .map(function (cellId) {
          return (
            "<button type='button' data-cell-run-action='open_dependency' data-cell-id='" +
            escapeHtml(cellId) +
            "'>" +
            escapeHtml(cellId) +
            '</button>'
          );
        })
        .join('') +
      '</div>'
    : '';
  var actionMarkup = buildActionButtons(status)
    .map(function (entry) {
      return (
        "<button type='button' class='" +
        (entry.primary ? 'is-primary' : '') +
        "' data-cell-run-action='" +
        escapeHtml(entry.action) +
        "'>" +
        escapeHtml(entry.label) +
        '</button>'
      );
    })
    .join('');
  popover.innerHTML =
    "<div class='cell-run-status-popover__title'>" +
    escapeHtml(status.title || 'Calculation status') +
    '</div>' +
    (status.detail
      ? "<div class='cell-run-status-popover__detail'>" + escapeHtml(status.detail) + '</div>'
      : '') +
    (status.ownership === 'system' || status.ownership === 'provider'
      ? "<div class='cell-run-status-popover__note'>Your input is saved.</div>"
      : '') +
    affectedMarkup +
    (actionMarkup
      ? "<div class='cell-run-status-popover__actions'>" + actionMarkup + '</div>'
      : '');
  popover.hidden = false;
  popover.dataset.cellId = status.cellId;
  popover.dataset.sheetId = status.sheetId;
  popover.dataset.affectedCells = status.affectedCells.join(',');
  positionPopover(popover, status.statusNode);
  return popover;
}

function hideCellRunStatusPopover(app) {
  if (!app || !app.cellRunStatusPopover) return;
  app.cellRunStatusPopover.hidden = true;
}

function focusCell(app, cellId) {
  var normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedCellId) return false;
  var input =
    typeof app.getCellInput === 'function'
      ? app.getCellInput(normalizedCellId)
      : app.inputById
        ? app.inputById[normalizedCellId]
        : null;
  if (!input) return false;
  if (typeof app.focusCellProxy === 'function') app.focusCellProxy(input);
  else if (typeof input.focus === 'function') input.focus();
  return true;
}

export function openCellRunStatusPopoverForCell(app, cellId) {
  if (!app) return false;
  var normalizedCellId = String(cellId || '').trim().toUpperCase();
  if (!normalizedCellId) return false;
  var input =
    typeof app.getCellInput === 'function'
      ? app.getCellInput(normalizedCellId)
      : app.inputById
        ? app.inputById[normalizedCellId]
        : null;
  var cell = input && input.parentElement ? input.parentElement : null;
  var statusNode =
    cell && typeof cell.querySelector === 'function'
      ? cell.querySelector('.cell-status[data-run-title]')
      : null;
  var status = getStatusDatasetFromNode(statusNode);
  if (!status) return false;
  focusCell(app, normalizedCellId);
  renderPopover(app, status);
  return true;
}

function handlePopoverAction(app, action, source) {
  var popover = app.cellRunStatusPopover;
  var cellId = String((popover && popover.dataset && popover.dataset.cellId) || '');
  var affectedCells = String(
    (popover && popover.dataset && popover.dataset.affectedCells) || '',
  )
    .split(',')
    .map(function (entry) {
      return String(entry || '').trim().toUpperCase();
    })
    .filter(Boolean);
  var sourceCellId =
    source && source.dataset && source.dataset.cellId
      ? String(source.dataset.cellId || '')
      : '';
  if (action === 'open_dependency') {
    focusCell(app, sourceCellId || affectedCells[0] || '');
    hideCellRunStatusPopover(app);
    return;
  }
  if (action === 'edit_formula') {
    focusCell(app, cellId);
    if (app.formulaInput && typeof app.formulaInput.focus === 'function') {
      app.formulaInput.focus();
      if (typeof app.formulaInput.select === 'function') app.formulaInput.select();
    }
    hideCellRunStatusPopover(app);
    return;
  }
  if (action === 'retry') {
    if (typeof app.retryStuckCells === 'function') {
      app.retryStuckCells({ forceRefreshAI: true });
    } else if (typeof app.runManualAIUpdate === 'function') {
      app.runManualAIUpdate({ forceRefreshAI: true });
    }
    hideCellRunStatusPopover(app);
    return;
  }
  if (action === 'setup_ai_provider') {
    window.location.href = '/settings?tab=ai';
    return;
  }
  if (action === 'top_up') {
    window.location.href = '/billing/top-up';
    return;
  }
  if (action === 'copy_debug') {
    var debugText = JSON.stringify(
      {
        cellId: cellId,
        affectedCells: affectedCells,
        state: popover ? popover.querySelector('.cell-run-status-popover__title')?.textContent : '',
      },
      null,
      2,
    );
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(debugText).catch(function () {});
    }
  }
}

export function setupCellRunStatusPopover(app) {
  if (!app || !app.table || app.cellRunStatusPopoverInstalled) return;
  app.cellRunStatusPopoverInstalled = true;
  app.openCellRunStatusForCell = function openCellRunStatusForCell(cellId) {
    return openCellRunStatusPopoverForCell(app, cellId);
  };
  app.handleCellRunStatusClick = function handleCellRunStatusClick(event) {
    var actionTarget =
      event.target && event.target.closest
        ? event.target.closest('[data-cell-run-action]')
        : null;
    if (
      actionTarget &&
      app.cellRunStatusPopover &&
      app.cellRunStatusPopover.contains(actionTarget)
    ) {
      event.preventDefault();
      event.stopPropagation();
      handlePopoverAction(app, String(actionTarget.dataset.cellRunAction || ''), actionTarget);
      return;
    }
    var status = getStatusDataset(event.target);
    if (!status) {
      if (
        app.cellRunStatusPopover &&
        !app.cellRunStatusPopover.hidden &&
        !app.cellRunStatusPopover.contains(event.target)
      ) {
        hideCellRunStatusPopover(app);
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    renderPopover(app, status);
  };
  app.handleCellRunStatusKeydown = function handleCellRunStatusKeydown(event) {
    if (event.key === 'Escape') {
      hideCellRunStatusPopover(app);
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    var status = getStatusDataset(event.target);
    if (!status) return;
    event.preventDefault();
    event.stopPropagation();
    renderPopover(app, status);
  };
  document.addEventListener('click', app.handleCellRunStatusClick, true);
  document.addEventListener('keydown', app.handleCellRunStatusKeydown);
}

export function cleanupCellRunStatusPopover(app) {
  if (!app) return;
  if (app.handleCellRunStatusClick) {
    document.removeEventListener('click', app.handleCellRunStatusClick, true);
    app.handleCellRunStatusClick = null;
  }
  if (app.handleCellRunStatusKeydown) {
    document.removeEventListener('keydown', app.handleCellRunStatusKeydown);
    app.handleCellRunStatusKeydown = null;
  }
  if (app.cellRunStatusPopover && app.cellRunStatusPopover.parentNode) {
    app.cellRunStatusPopover.parentNode.removeChild(app.cellRunStatusPopover);
  }
  app.cellRunStatusPopover = null;
  app.openCellRunStatusForCell = null;
  app.cellRunStatusPopoverInstalled = false;
}
