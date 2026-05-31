import { REPORT_RUN_STATES } from '../../../lib/cell-state.js';

function setReportRunState(button, state, message) {
  if (!button) return;
  var control = button.closest('.report-run-control');
  if (control) {
    control.dataset.state = state || '';
    var status = control.querySelector('.report-run-control-status');
    if (status) status.textContent = message || '';
  }
  if (state === REPORT_RUN_STATES.UPDATING) {
    button.disabled = true;
    button.textContent = 'Running...';
  } else {
    button.disabled = false;
    button.textContent = 'Run';
  }
}

function parseReportRunTargets(button) {
  var control = button ? button.closest('.report-run-control') : null;
  if (!control) return [];
  try {
    var parsed = JSON.parse(control.dataset.reportRunTargets || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(function (target) {
        return {
          sheetId: String((target && target.sheetId) || '').trim(),
          cellId: String((target && target.cellId) || '')
            .trim()
            .toUpperCase(),
        };
      })
      .filter(function (target) {
        return target.sheetId && target.cellId;
      });
  } catch (err) {
    return [];
  }
}

function groupReportRunTargetsBySheet(targets) {
  var groups = [];
  var bySheet = Object.create(null);
  for (var i = 0; i < targets.length; i++) {
    var target = targets[i];
    if (!bySheet[target.sheetId]) {
      bySheet[target.sheetId] = { sheetId: target.sheetId, cellIds: [] };
      groups.push(bySheet[target.sheetId]);
    }
    if (bySheet[target.sheetId].cellIds.indexOf(target.cellId) === -1) {
      bySheet[target.sheetId].cellIds.push(target.cellId);
    }
  }
  return groups;
}

function handleReportRun(app, button) {
  var targets = parseReportRunTargets(button);
  if (!targets.length || typeof app.runManualAIUpdate !== 'function') {
    setReportRunState(button, REPORT_RUN_STATES.ERROR, 'Open the sheet to run');
    return;
  }
  setReportRunState(
    button,
    REPORT_RUN_STATES.UPDATING,
    targets.length === 1
      ? 'Running 1 section'
      : 'Running ' + String(targets.length) + ' sections',
  );
  try {
    var groups = groupReportRunTargetsBySheet(targets);
    groups.forEach(function (group) {
      app.runManualAIUpdate({
        sheetId: group.sheetId,
        cellIds: group.cellIds,
        forceRefreshAI: true,
      });
    });
    setReportRunState(button, REPORT_RUN_STATES.DONE, 'Running. Results will update below.');
  } catch (err) {
    setReportRunState(button, REPORT_RUN_STATES.ERROR, 'Run failed');
  }
}

export function setupReportLiveInteractions(app) {
  if (!app || !app.reportLive) return;
  if (app.reportLive.dataset.reportLiveInteractionsBound === 'true') return;
  app.reportLive.dataset.reportLiveInteractionsBound = 'true';

  app.reportLive.addEventListener('change', function (e) {
    var input =
      e.target && e.target.closest
        ? e.target.closest('.report-linked-input')
        : null;
    if (!input) return;
    app.applyLinkedReportInput(input);
  });

  app.reportLive.addEventListener('click', function (e) {
    var emptyStateEdit =
      e.target && e.target.closest
        ? e.target.closest('.report-empty-state-edit')
        : null;
    if (emptyStateEdit) {
      e.preventDefault();
      if (typeof app.setReportMode === 'function') {
        app.setReportMode('edit');
      }
      return;
    }
    var reportTabButton =
      e.target && e.target.closest
        ? e.target.closest('.report-tab-nav-button')
        : null;
    if (reportTabButton) {
      e.preventDefault();
      app.activateReportTab(reportTabButton.dataset.reportTabKey || '');
      return;
    }
    var runButton =
      e.target && e.target.closest
        ? e.target.closest('.report-run-button')
        : null;
    if (runButton) {
      e.preventDefault();
      e.stopPropagation();
      handleReportRun(app, runButton);
      return;
    }
    var fileButton =
      e.target && e.target.closest
        ? e.target.closest('.report-file-button')
        : null;
    var removeButton =
      e.target && e.target.closest
        ? e.target.closest('.report-file-remove')
        : null;
    if (fileButton || removeButton) {
      var shell = (fileButton || removeButton).closest('.report-file-shell');
      if (!shell) return;
      e.preventDefault();
      e.stopPropagation();
      app.handleReportFileShellAction(shell, !!removeButton);
      return;
    }
  });

  app.reportLive.addEventListener('focusin', function (e) {
    var input =
      e.target && e.target.closest
        ? e.target.closest('.report-linked-input')
        : null;
    if (!input) return;
    app.refreshLinkedReportInputValue(input);
  });

  app.reportLive.addEventListener('keydown', function (e) {
    var input =
      e.target && e.target.closest
        ? e.target.closest('.report-linked-input')
        : null;
    if (!input) return;
    if (
      e.key === 'Enter' &&
      (input.tagName !== 'TEXTAREA' || e.metaKey || e.ctrlKey)
    ) {
      e.preventDefault();
      app.applyLinkedReportInput(input);
      input.blur();
    }
  });

  app.reportLive.addEventListener('click', function (e) {
    var link =
      e.target && e.target.closest
        ? e.target.closest('.report-internal-link')
        : null;
    if (!link) return;
    e.preventDefault();
    app.followReportInternalLink(link);
  });
}
