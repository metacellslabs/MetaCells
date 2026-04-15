import { setupViewportRendering as setupViewportRenderingRuntime } from './viewport-render-runtime.js';
import { attachSheetEventSubscription } from './sheet-events-runtime.js';
import { setupCellPrefixMenus } from './cell-prefix-menu-runtime.js';
import { requestRecompute } from './command-recompute-facade.js';

export function setupSpreadsheetAppBehavior(app) {
  app.setupColumnSort();
  app.setupGridResizing();
  app.setupButtons();
  app.setupAIModeControls();
  app.setupDisplayModeControls();
  app.setupCellFormatControls();
  app.setupCellPresentationControls();
  app.setupRegionRecordingControls();
  app.setupCellNameControls();
  app.setupAttachmentControls();
  app.setupAssistantPanel();
  app.setupFormulaTrackerPanel();
  app.setupScheduleRunsDialog();
  app.setupEditorOverlay();
  app.bindGridInputEvents();
  app.bindHeaderSelectionEvents();
  app.bindFormulaBarEvents();
  app.setupMentionAutocomplete();
  app.setupFormulaAutocomplete();
  app.setupContextMenu();
  app.setupAttachmentLinkPreview();
  setupCellPrefixMenus(app);
  if (typeof app.detachSheetEventSubscription === 'function') {
    app.detachSheetEventSubscription();
  }
  app.detachSheetEventSubscription = attachSheetEventSubscription(app);
  setupViewportRenderingRuntime(app);
  app.startUncomputedMonitor();
  app.renderTabs();
  app.applyViewMode();
  if (app.isReportActive()) {
    app.setupReportControls();
  }
  app.applyActiveSheetLayout();
  app.renderCurrentSheetFromStorage();
  app.ensureActiveCell();
  if (typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
  if (
    !app.isReportActive() &&
    typeof app.hasUncomputedCells === 'function' &&
    app.hasUncomputedCells()
  ) {
    if (!app) return;
    if (
      typeof app.hasActiveEditSession === 'function' &&
      app.hasActiveEditSession()
    ) {
      return;
    }
    requestRecompute(app, {
      reason: 'startup',
      preferServerRefresh: true,
      computeOptions: {
        bypassPendingEdit: true,
        forceRefreshAI: false,
        skipExpectedRevision: true,
      },
    });
  }
}
