import {
  getNamedCellJumpUiState as getNamedCellJumpUiStateRuntime,
  navigateToNamedCell as navigateToNamedCellRuntime,
  refreshNamedCellJumpOptions as refreshNamedCellJumpOptionsRuntime,
  setNamedCellJumpActiveIndex as setNamedCellJumpActiveIndexRuntime,
  setupCellNameControls as setupCellNameControlsRuntime,
  syncCellNameInput as syncCellNameInputRuntime,
  toggleNamedCellJumpPicker as toggleNamedCellJumpPickerRuntime,
} from './named-cell-jump-runtime.js';
import { applyActiveCellName as applyActiveCellNameToolbarRuntime } from './toolbar-actions-runtime.js';
import {
  collectFormulaBarUiState as collectFormulaBarUiStateRuntime,
  collectToolbarUiState as collectToolbarUiStateRuntime,
  getAIModeUiState as getAIModeUiStateRuntime,
  syncAIModeUI as syncAIModeUIRuntime,
  syncCellFormatControl as syncCellFormatControlRuntime,
  syncCellPresentationControls as syncCellPresentationControlsRuntime,
} from './toolbar-sync-runtime.js';
import {
  adjustDecimalPlaces as adjustDecimalPlacesRuntime,
  applyLockStateToSelection as applyLockStateToSelectionRuntime,
  adjustFontSize as adjustFontSizeRuntime,
  getSelectionLockState as getSelectionLockStateRuntime,
  applyBordersPresetToSelection as applyBordersPresetToSelectionRuntime,
  paintActiveCellFormatToSelection as paintActiveCellFormatToSelectionRuntime,
} from './toolbar-actions-runtime.js';
import { printWindow as printWindowRuntime } from './browser-runtime.js';
import {
  applyAttachmentModelSelection as applyAttachmentModelSelectionRuntime,
  applyAttachmentProviderSelection as applyAttachmentProviderSelectionRuntime,
  setAvailableAIProviders as setAvailableAIProvidersRuntime,
} from './attachment-provider-runtime.js';
import {
  cancelCellRecording as cancelCellRecordingRuntime,
  captureCellRecordingImage as captureCellRecordingImageRuntime,
  startCellRecording as startCellRecordingRuntime,
  stopCellRecording as stopCellRecordingRuntime,
} from './cell-recording-runtime.js';

let toolbarModeRuntimePromise = null;
let toolbarPickerRuntimePromise = null;

function loadToolbarModeRuntime() {
  if (!toolbarModeRuntimePromise) {
    toolbarModeRuntimePromise = import('./toolbar-mode-runtime.js');
  }
  return toolbarModeRuntimePromise;
}

function loadToolbarPickerRuntime() {
  if (!toolbarPickerRuntimePromise) {
    toolbarPickerRuntimePromise = import('./toolbar-picker-runtime.js');
  }
  return toolbarPickerRuntimePromise;
}

export function installToolbarMethods(SpreadsheetApp) {
  SpreadsheetApp.prototype.setupDisplayModeControls = function () {
    if (this.useReactShellControls) {
      if (typeof this.publishUiState === 'function') this.publishUiState();
      return;
    }
    if (this._displayModeControlsSetupRequested) return;
    this._displayModeControlsSetupRequested = true;
    loadToolbarModeRuntime().then((runtime) => {
      runtime.setupDisplayModeControls(this);
    });
  };

  SpreadsheetApp.prototype.toggleDisplayModePicker = function () {
    return loadToolbarModeRuntime().then((runtime) => {
      runtime.toggleDisplayModePicker(this);
    });
  };

  SpreadsheetApp.prototype.applyDisplayMode = function (mode) {
    return loadToolbarModeRuntime().then((runtime) => {
      runtime.applyDisplayMode(this, mode);
    });
  };

  SpreadsheetApp.prototype.applyAIResultMode = function (mode) {
    return loadToolbarModeRuntime().then((runtime) => {
      runtime.applyAIResultMode(this, mode);
    });
  };

  SpreadsheetApp.prototype.setupCellFormatControls = function () {
    syncCellFormatControlRuntime(this);
    if (this.useReactShellControls) return;
    if (this._cellFormatControlsSetupRequested) return;
    this._cellFormatControlsSetupRequested = true;
    loadToolbarPickerRuntime().then((runtime) => {
      runtime.setupCellFormatControls(this);
    });
  };

  SpreadsheetApp.prototype.toggleCellFormatPicker = function () {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.toggleCellFormatPicker(this);
    });
  };

  SpreadsheetApp.prototype.applyCellFormat = function (format) {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.applyCellFormat(this, format);
    });
  };

  SpreadsheetApp.prototype.setupCellPresentationControls = function () {
    syncCellPresentationControlsRuntime(this);
    if (this.useReactShellControls) return;
    if (this._cellPresentationControlsSetupRequested) return;
    this._cellPresentationControlsSetupRequested = true;
    loadToolbarPickerRuntime().then((runtime) => {
      runtime.setupCellPresentationControls(this);
    });
  };

  SpreadsheetApp.prototype.applyCellAlign = function (align) {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.applyCellAlign(this, align);
    });
  };

  SpreadsheetApp.prototype.toggleCellBold = function () {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.toggleCellBold(this);
    });
  };

  SpreadsheetApp.prototype.toggleCellItalic = function () {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.toggleCellItalic(this);
    });
  };

  SpreadsheetApp.prototype.toggleCellWrap = function () {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.toggleCellWrap(this);
    });
  };

  SpreadsheetApp.prototype.toggleBgColorPicker = function () {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.toggleBgColorPicker(this);
    });
  };

  SpreadsheetApp.prototype.applyCellBgColor = function (color) {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.applyCellBgColor(this, color);
    });
  };

  SpreadsheetApp.prototype.toggleCellFontFamilyPicker = function () {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.toggleCellFontFamilyPicker(this);
    });
  };

  SpreadsheetApp.prototype.applyCellFontFamily = function (fontFamily) {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.applyCellFontFamily(this, fontFamily);
    });
  };

  SpreadsheetApp.prototype.toggleCellBordersPicker = function () {
    return loadToolbarPickerRuntime().then((runtime) => {
      runtime.toggleCellBordersPicker(this);
    });
  };

  SpreadsheetApp.prototype.applyCellBordersPreset = function (preset) {
    applyBordersPresetToSelectionRuntime(this, preset);
  };

  SpreadsheetApp.prototype.adjustDecimalPlaces = function (delta) {
    adjustDecimalPlacesRuntime(this, delta);
  };

  SpreadsheetApp.prototype.adjustFontSize = function (delta) {
    adjustFontSizeRuntime(this, delta);
  };

  SpreadsheetApp.prototype.getSelectionLockState = function () {
    return getSelectionLockStateRuntime(this);
  };

  SpreadsheetApp.prototype.toggleSelectionLock = function (locked) {
    return applyLockStateToSelectionRuntime(this, locked);
  };

  SpreadsheetApp.prototype.paintActiveCellFormatToSelection = function () {
    return paintActiveCellFormatToSelectionRuntime(this);
  };

  SpreadsheetApp.prototype.printWindow = function () {
    return printWindowRuntime();
  };

  SpreadsheetApp.prototype.setupAIModeControls = function () {
    if (
      this.aiService &&
      this.storage &&
      typeof this.storage.getAIMode === 'function' &&
      typeof this.aiService.setMode === 'function'
    ) {
      this.aiService.setMode(this.storage.getAIMode());
    }
    syncAIModeUIRuntime(this);
    if (this.useReactShellControls) return;
    if (this._aiModeControlsSetupRequested) return;
    this._aiModeControlsSetupRequested = true;
    loadToolbarModeRuntime().then((runtime) => {
      runtime.setupAIModeControls(this);
    });
  };

  SpreadsheetApp.prototype.toggleAIModePicker = function () {
    return loadToolbarModeRuntime().then((runtime) => {
      runtime.toggleAIModePicker(this);
    });
  };

  SpreadsheetApp.prototype.applyAIMode = function (mode) {
    return loadToolbarModeRuntime().then((runtime) => {
      runtime.applyAIMode(this, mode);
    });
  };

  SpreadsheetApp.prototype.syncAIModeUI = function () {
    syncAIModeUIRuntime(this);
  };

  SpreadsheetApp.prototype.getAIModeUiState = function () {
    return getAIModeUiStateRuntime(this);
  };

  SpreadsheetApp.prototype.collectFormulaBarUiState = function () {
    return collectFormulaBarUiStateRuntime(this);
  };

  SpreadsheetApp.prototype.collectToolbarUiState = function () {
    return collectToolbarUiStateRuntime(this);
  };

  SpreadsheetApp.prototype.setupCellNameControls = function () {
    setupCellNameControlsRuntime(this);
  };

  SpreadsheetApp.prototype.getNamedCellJumpUiState = function () {
    return getNamedCellJumpUiStateRuntime(this);
  };

  SpreadsheetApp.prototype.setNamedCellJumpActiveIndex = function (nextIndex) {
    return setNamedCellJumpActiveIndexRuntime(this, nextIndex);
  };

  SpreadsheetApp.prototype.toggleNamedCellJumpPicker = function () {
    return toggleNamedCellJumpPickerRuntime(this);
  };

  SpreadsheetApp.prototype.syncCellNameInput = function () {
    syncCellNameInputRuntime(this);
  };

  SpreadsheetApp.prototype.syncCellFormatControl = function () {
    syncCellFormatControlRuntime(this);
  };

  SpreadsheetApp.prototype.syncCellPresentationControls = function () {
    syncCellPresentationControlsRuntime(this);
  };

  SpreadsheetApp.prototype.applyActiveCellName = function () {
    applyActiveCellNameToolbarRuntime(this);
  };

  SpreadsheetApp.prototype.refreshNamedCellJumpOptions = function () {
    refreshNamedCellJumpOptionsRuntime(this);
  };

  SpreadsheetApp.prototype.navigateToNamedCell = function (name) {
    navigateToNamedCellRuntime(this, name);
  };

  SpreadsheetApp.prototype.setAvailableAIProviders = function (
    providers,
    activeProviderId,
    defaultAIProviders,
  ) {
    setAvailableAIProvidersRuntime(
      this,
      providers,
      activeProviderId,
      defaultAIProviders,
    );
  };

  SpreadsheetApp.prototype.applyAttachmentProviderSelection = function (providerId) {
    applyAttachmentProviderSelectionRuntime(this, providerId);
  };

  SpreadsheetApp.prototype.applyAttachmentModelSelection = function (modelId) {
    applyAttachmentModelSelectionRuntime(this, modelId);
  };

  SpreadsheetApp.prototype.startCellRecording = function (mode) {
    return startCellRecordingRuntime(this, mode);
  };

  SpreadsheetApp.prototype.stopCellRecording = function () {
    return stopCellRecordingRuntime(this);
  };

  SpreadsheetApp.prototype.captureCellRecordingImage = function () {
    return captureCellRecordingImageRuntime(this);
  };

  SpreadsheetApp.prototype.cancelCellRecording = function () {
    return cancelCellRecordingRuntime(this);
  };
}
