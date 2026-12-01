import { setupViewportRendering as setupViewportRenderingRuntime } from './viewport-render-runtime.js';
import { attachSheetEventSubscription } from './sheet-events-runtime.js';
import { setupCellPrefixMenus } from './cell-prefix-menu-runtime.js';
import { setupCellRunStatusPopover } from './cell-run-status-popover-runtime.js';
import { setupManualRunControls } from './manual-run-controls-runtime.js';
import {
  hasSavedSheetActiveCell,
  hasSavedSheetScrollPosition,
  restoreSheetActiveCell,
  restoreSheetScrollPosition,
  restoreSheetScrollPositionSoon,
  setupSheetScrollPositionPersistence,
} from './sheet-scroll-position-runtime.js';
import { requestRecompute } from './command-recompute-facade.js';

function shouldRunStartupRecompute(app) {
  if (!app || (typeof app.isReportActive === 'function' && app.isReportActive())) {
    return false;
  }
  if (typeof app.hasUncomputedCells !== 'function' || !app.hasUncomputedCells()) {
    return false;
  }
  if (
    typeof app.hasActiveEditSession === 'function' &&
    app.hasActiveEditSession()
  ) {
    return false;
  }
  return true;
}

function runStartupRecompute(app) {
  if (!shouldRunStartupRecompute(app)) return false;
  requestRecompute(app, {
    reason: 'startup',
    preferServerRefresh: true,
    computeOptions: {
      bypassPendingEdit: true,
      forceRefreshAI: false,
      skipExpectedRevision: true,
    },
  });
  return true;
}

export function scheduleStartupRecompute(app) {
  if (!app) return false;
  if (
    app.startupRecomputeTimerId &&
    typeof window !== 'undefined' &&
    typeof window.clearTimeout === 'function'
  ) {
    window.clearTimeout(app.startupRecomputeTimerId);
    app.startupRecomputeTimerId = null;
  }
  if (!shouldRunStartupRecompute(app)) return false;
  if (
    typeof window === 'undefined' ||
    typeof window.setTimeout !== 'function'
  ) {
    return runStartupRecompute(app);
  }
  var baseDelayMs =
    app.serverPushEventsEnabled === true ||
    String(app.serverPushConnectionState || '').toLowerCase() === 'connected'
      ? Number(app.startupRecomputeConnectedDelayMs) || 2000
      : Number(app.startupRecomputeDelayMs) || 800;
  var delayMs = Math.max(120, baseDelayMs);
  app.startupRecomputeTimerId = window.setTimeout(function () {
    app.startupRecomputeTimerId = null;
    runStartupRecompute(app);
  }, delayMs);
  return true;
}

export function setupSpreadsheetAppBootstrap(app) {
  app.setupAIModeControls();
  app.setupDisplayModeControls();
  app.setupCellFormatControls();
  app.setupCellPresentationControls();
  app.applyViewMode();
  if (app.isReportActive()) {
    app.setupReportControls();
  }
  app.applyActiveSheetLayout();
  restoreSheetScrollPosition(app, app.activeSheetId);
  setupViewportRenderingRuntime(app);
  app.renderCurrentSheetFromStorage();
  restoreSheetActiveCell(app, app.activeSheetId);
  if (typeof app.publishUiState === 'function') {
    app.publishUiState({ immediate: true });
  }
}

export function setupSpreadsheetAppInteractive(app) {
  if (!app) return;
  app.scheduleStartupRecompute = function () {
    return scheduleStartupRecompute(app);
  };
  app.setupColumnSort();
  app.setupGridResizing();
  app.setupButtons();
  app.setupRegionRecordingControls();
  app.setupCellNameControls();
  app.setupAttachmentControls();
  app.setupAssistantPanel();
  app.setupFormulaTrackerPanel();
  app.setupScheduleRunsDialog();
  app.setupBrainstormSessionDialog();
  app.setupEditorOverlay();
  app.bindGridInputEvents();
  app.bindHeaderSelectionEvents();
  app.bindFormulaBarEvents();
  app.setupMentionAutocomplete();
  app.setupFormulaAutocomplete();
  app.setupContextMenu();
  app.setupAttachmentLinkPreview();
  setupCellPrefixMenus(app);
  setupCellRunStatusPopover(app);
  setupManualRunControls(app);
  setupSheetScrollPositionPersistence(app);
  if (typeof app.detachSheetEventSubscription === 'function') {
    app.detachSheetEventSubscription();
  }
  app.detachSheetEventSubscription = attachSheetEventSubscription(app);
  app.startUncomputedMonitor();
  app.renderTabs();
  if (app.isReportActive()) {
    app.setupReportControls();
  }
  var hasInitialScrollPosition = hasSavedSheetScrollPosition(
    app,
    app.activeSheetId,
  );
  var hasInitialActiveCell = hasSavedSheetActiveCell(app, app.activeSheetId);
  if (hasInitialActiveCell && !app.activeInput) {
    restoreSheetActiveCell(app, app.activeSheetId);
  }
  if (
    !hasInitialScrollPosition &&
    !hasInitialActiveCell &&
    typeof app.ensureActiveCell === 'function'
  ) {
    app.ensureActiveCell();
  }
  restoreSheetScrollPositionSoon(app, app.activeSheetId);
  if (typeof app.publishUiState === 'function') {
    app.publishUiState({ immediate: true });
  }
  scheduleStartupRecompute(app);
}

export function setupSpreadsheetAppBehavior(app) {
  setupSpreadsheetAppBootstrap(app);
  setupSpreadsheetAppInteractive(app);
}
