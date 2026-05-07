import test from 'node:test';
import assert from 'node:assert/strict';

import { switchToSheet } from '../imports/ui/metacell/runtime/sheet-shell-runtime.js';

test('switchToSheet clears attachment previews and pending hover timer', () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const clearedTimers = [];

  globalThis.setTimeout = function () {
    return 12345;
  };
  globalThis.clearTimeout = function (timerId) {
    clearedTimers.push(timerId);
  };

  try {
    let floatingPreviewHideCount = 0;
    let contentOverlayHideCount = 0;

    const app = {
      activeSheetId: 'sheet-1',
      tabs: [
        { id: 'sheet-1', type: 'sheet' },
        { id: 'sheet-2', type: 'sheet' },
      ],
      attachmentPreviewTimer: 99,
      attachmentPreviewHideTimer: 77,
      findTabById(tabId) {
        return this.tabs.find((tab) => String(tab.id || '') === String(tabId || ''));
      },
      isReportActive() {
        return false;
      },
      isReportTab() {
        return false;
      },
      clearActiveInput() {},
      hideFloatingAttachmentPreview() {
        floatingPreviewHideCount += 1;
      },
      hideAttachmentContentOverlay() {
        contentOverlayHideCount += 1;
      },
      storage: {
        readTabs() {
          return app.tabs;
        },
        setActiveSheetId(sheetId) {
          app.savedActiveSheetId = sheetId;
        },
      },
      renderTabs() {},
      applyViewMode() {},
      publishUiState() {},
      applyActiveSheetLayout() {},
      updateSortIcons() {},
      syncCellNameInput() {},
      renderCurrentSheetFromStorage() {},
      ensureActiveCell() {},
    };

    switchToSheet(app, 'sheet-2');

    assert.deepEqual(clearedTimers, [99, 77]);
    assert.equal(app.attachmentPreviewTimer, null);
    assert.equal(app.attachmentPreviewHideTimer, null);
    assert.equal(floatingPreviewHideCount, 1);
    assert.equal(contentOverlayHideCount, 1);
    assert.equal(app.activeSheetId, 'sheet-2');
    assert.equal(app.savedActiveSheetId, 'sheet-2');
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});
