let panelRuntimePromise = null;
let panelRuntimeLoaded = null;

function loadPanelRuntime() {
  if (!panelRuntimePromise) {
    panelRuntimePromise = Promise.all([
      import('./schedule-runs-runtime.js'),
      import('./brainstorm-session-runtime.js'),
      import('./assistant-runtime.js'),
      import('./formula-tracker-runtime.js'),
    ]).then(([scheduleRunsModule, brainstormSessionModule, assistantModule, trackerModule]) => ({
      scheduleRuns: scheduleRunsModule,
      brainstormSession: brainstormSessionModule,
      assistant: assistantModule,
      tracker: trackerModule,
    }));
  }
  return panelRuntimePromise.then((runtime) => {
    panelRuntimeLoaded = runtime;
    return runtime;
  });
}

function publishIfReady(app) {
  if (app && typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

function ensureScheduleRunsSetup(app, runtime) {
  if (!app || !runtime || !runtime.scheduleRuns) return;
  if (app._scheduleRunsDialogRuntimeReady) return;
  runtime.scheduleRuns.setupScheduleRunsDialog(app);
  app._scheduleRunsDialogRuntimeReady = true;
}

function ensureAssistantSetup(app, runtime) {
  if (!app || !runtime || !runtime.assistant) return;
  if (app._assistantPanelRuntimeReady) return;
  runtime.assistant.setupAssistantPanel(app);
  app._assistantPanelRuntimeReady = true;
}

function ensureBrainstormSessionSetup(app, runtime) {
  if (!app || !runtime || !runtime.brainstormSession) return;
  if (app._brainstormSessionDialogRuntimeReady) return;
  runtime.brainstormSession.setupBrainstormSessionDialog(app);
  app._brainstormSessionDialogRuntimeReady = true;
}

function ensureFormulaTrackerSetup(app, runtime) {
  if (!app || !runtime || !runtime.tracker) return;
  if (app._formulaTrackerRuntimeReady) return;
  runtime.tracker.setupFormulaTrackerPanel(app);
  app._formulaTrackerRuntimeReady = true;
}

function ensurePanelRuntime(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  return loadPanelRuntime().then((runtime) => {
    if (opts.scheduleRuns) ensureScheduleRunsSetup(app, runtime);
    if (opts.brainstormSession) ensureBrainstormSessionSetup(app, runtime);
    if (opts.assistant) ensureAssistantSetup(app, runtime);
    if (opts.tracker) ensureFormulaTrackerSetup(app, runtime);
    return runtime;
  });
}

export function installPanelMethods(SpreadsheetApp) {
  SpreadsheetApp.prototype.setupScheduleRunsDialog = function () {
    if (this._scheduleRunsDialogSetupRequested) return;
    this._scheduleRunsDialogSetupRequested = true;
  };

  SpreadsheetApp.prototype.setupBrainstormSessionDialog = function () {
    if (this._brainstormSessionDialogSetupRequested) return;
    this._brainstormSessionDialogSetupRequested = true;
  };

  SpreadsheetApp.prototype.setupAssistantPanel = function () {
    if (this._assistantPanelSetupRequested) return;
    this._assistantPanelSetupRequested = true;
  };

  SpreadsheetApp.prototype.setupFormulaTrackerPanel = function () {
    if (this._formulaTrackerSetupRequested) return;
    this._formulaTrackerSetupRequested = true;
  };

  SpreadsheetApp.prototype.toggleAssistantPanel = function () {
    return ensurePanelRuntime(this, {
      assistant: true,
      tracker: true,
    }).then(({ assistant, tracker }) => {
      assistant.toggleAssistantPanel(this);
      tracker.refreshFormulaTrackerPanel(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.hideAssistantPanel = function () {
    if (!this._assistantPanelRuntimeReady || !panelRuntimeLoaded) {
      return Promise.resolve();
    }
    return ensurePanelRuntime(this, {
      assistant: true,
      tracker: true,
    }).then(({ assistant, tracker }) => {
      assistant.hideAssistantPanel(this);
      tracker.refreshFormulaTrackerPanel(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.recordBrainstormProgress = function (event) {
    return ensurePanelRuntime(this, {
      assistant: true,
      tracker: true,
    }).then(({ assistant, tracker }) => {
      assistant.recordBrainstormProgress(this, event);
      tracker.refreshFormulaTrackerPanel(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.toggleFormulaTrackerPanel = function () {
    return ensurePanelRuntime(this, {
      tracker: true,
    }).then(({ tracker }) => {
      tracker.toggleFormulaTrackerPanel(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.hideFormulaTrackerPanel = function () {
    if (!this._formulaTrackerRuntimeReady || !panelRuntimeLoaded) {
      return Promise.resolve();
    }
    return ensurePanelRuntime(this, {
      tracker: true,
    }).then(({ tracker }) => {
      tracker.hideFormulaTrackerPanel(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.getFormulaTrackerUiState = function () {
    if (!this._formulaTrackerSetupRequested || !this._formulaTrackerRuntimeReady || !panelRuntimeLoaded) {
      return { open: false, groups: [], disabled: false };
    }
    return panelRuntimeLoaded.tracker.getFormulaTrackerUiState(this);
  };

  SpreadsheetApp.prototype.refreshFormulaTrackerPanel = function () {
    if (!this._formulaTrackerRuntimeReady || !panelRuntimeLoaded) {
      return Promise.resolve();
    }
    return ensurePanelRuntime(this, {
      tracker: true,
    }).then(({ tracker }) => {
      tracker.refreshFormulaTrackerPanel(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.showScheduleRunsForCell = function (cellId) {
    return ensurePanelRuntime(this, {
      scheduleRuns: true,
    }).then(({ scheduleRuns }) => {
      scheduleRuns.showScheduleRunsForCell(this, cellId);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.showScheduleRunsForContextCell = function () {
    return ensurePanelRuntime(this, {
      scheduleRuns: true,
    }).then(({ scheduleRuns }) => {
      scheduleRuns.showScheduleRunsForContextCell(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.showBrainstormSessionForCell = function (cellId) {
    return ensurePanelRuntime(this, {
      brainstormSession: true,
    }).then(({ brainstormSession }) => {
      const result = brainstormSession.showBrainstormSessionForCell(this, cellId);
      publishIfReady(this);
      return result;
    });
  };

  SpreadsheetApp.prototype.showBrainstormSessionForContextCell = function () {
    return ensurePanelRuntime(this, {
      brainstormSession: true,
    }).then(({ brainstormSession }) => {
      const result = brainstormSession.showBrainstormSessionForContextCell(this);
      publishIfReady(this);
      return result;
    });
  };

  SpreadsheetApp.prototype.hideBrainstormSessionDialog = function () {
    if (!this._brainstormSessionDialogRuntimeReady || !panelRuntimeLoaded) {
      return Promise.resolve();
    }
    return ensurePanelRuntime(this, {
      brainstormSession: true,
    }).then(({ brainstormSession }) => {
      brainstormSession.hideBrainstormSessionDialog(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.getBrainstormSessionUiState = function () {
    if (
      !this._brainstormSessionDialogSetupRequested ||
      !this._brainstormSessionDialogRuntimeReady ||
      !panelRuntimeLoaded
    ) {
      return {
        open: false,
        loading: false,
        sheetId: '',
        cellId: '',
        session: null,
        errorText: '',
      };
    }
    return panelRuntimeLoaded.brainstormSession.getBrainstormSessionUiState(this);
  };

  SpreadsheetApp.prototype.hideScheduleRunsDialog = function () {
    if (!this._scheduleRunsDialogRuntimeReady || !panelRuntimeLoaded) {
      return Promise.resolve();
    }
    return ensurePanelRuntime(this, {
      scheduleRuns: true,
    }).then(({ scheduleRuns }) => {
      scheduleRuns.hideScheduleRunsDialog(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.getScheduleRunsUiState = function () {
    if (
      !this._scheduleRunsDialogSetupRequested ||
      !this._scheduleRunsDialogRuntimeReady ||
      !panelRuntimeLoaded
    ) {
      return { open: false, sheetId: '', cellId: '' };
    }
    return panelRuntimeLoaded.scheduleRuns.getScheduleRunsUiState(this);
  };

  SpreadsheetApp.prototype.getAssistantUiState = function () {
    if (!this._assistantPanelSetupRequested || !this._assistantPanelRuntimeReady || !panelRuntimeLoaded) {
      return {
        open: false,
        draft: '',
        providerId: '',
        uploads: [],
        messages: [],
        isSubmitting: false,
      };
    }
    return panelRuntimeLoaded.assistant.getAssistantUiState(this);
  };

  SpreadsheetApp.prototype.updateAssistantDraft = function (value) {
    return ensurePanelRuntime(this, {
      assistant: true,
    }).then(({ assistant }) => {
      assistant.updateAssistantDraft(this, value);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.submitAssistantDraft = function (value) {
    return ensurePanelRuntime(this, {
      assistant: true,
    }).then(({ assistant }) =>
      assistant.submitAssistantDraft(this, value),
    );
  };

  SpreadsheetApp.prototype.clearAssistantConversation = function () {
    return ensurePanelRuntime(this, {
      assistant: true,
    }).then(({ assistant }) => {
      assistant.clearAssistantConversation(this);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.removeAssistantUpload = function (uploadId) {
    return ensurePanelRuntime(this, {
      assistant: true,
    }).then(({ assistant }) => {
      assistant.removeAssistantUpload(this, uploadId);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.setAssistantProvider = function (providerId) {
    return ensurePanelRuntime(this, {
      assistant: true,
    }).then(({ assistant }) => {
      assistant.setAssistantProvider(this, providerId);
      publishIfReady(this);
    });
  };

  SpreadsheetApp.prototype.uploadAssistantFile = function (file) {
    return ensurePanelRuntime(this, {
      assistant: true,
    }).then(({ assistant }) =>
      assistant.uploadAssistantFile(this, file),
    );
  };
}
