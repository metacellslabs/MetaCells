import { setAvailableChannels as setAvailableChannelsRuntime } from './mention-runtime.js';

let attachmentUploadRuntimePromise = null;
let attachmentUploadRuntimeLoaded = null;
let attachmentChannelBindingRuntimePromise = null;
let attachmentChannelBindingRuntimeLoaded = null;

function hasAttachmentClipboardSignal(clipboardData) {
  if (!clipboardData) return false;
  var items = clipboardData.items;
  if (items && typeof items.length === 'number') {
    for (var itemIndex = 0; itemIndex < items.length; itemIndex++) {
      var item = items[itemIndex];
      if (item && item.kind === 'file') return true;
    }
  }
  if (
    clipboardData.files &&
    typeof clipboardData.files.length === 'number' &&
    clipboardData.files.length > 0
  ) {
    return true;
  }
  var types = clipboardData.types;
  if (!types || typeof types.length !== 'number') return false;
  for (var typeIndex = 0; typeIndex < types.length; typeIndex++) {
    var type = String(types[typeIndex] || '').toLowerCase();
    if (
      type === 'files' ||
      type === 'text/uri-list' ||
      type === 'public.file-url'
    ) {
      return true;
    }
  }
  return false;
}

function loadAttachmentUploadRuntime() {
  if (!attachmentUploadRuntimePromise) {
    attachmentUploadRuntimePromise = import('./attachment-upload-runtime.js').then((module) => {
      attachmentUploadRuntimeLoaded = module;
      return module;
    });
  }
  return attachmentUploadRuntimePromise;
}

function loadAttachmentChannelBindingRuntime() {
  if (!attachmentChannelBindingRuntimePromise) {
    attachmentChannelBindingRuntimePromise = import('./attachment-channel-binding-runtime.js').then(
      (module) => {
        attachmentChannelBindingRuntimeLoaded = module;
        return module;
      },
    );
  }
  return attachmentChannelBindingRuntimePromise;
}

export function installAttachmentMethods(SpreadsheetApp) {
  SpreadsheetApp.prototype.setupAttachmentControls = function () {
    if (this._attachmentControlsSetupRequested) return;
    this._attachmentControlsSetupRequested = true;
    loadAttachmentUploadRuntime().then((upload) => {
      upload.setupAttachmentUploadControls(this);
      if (typeof this.publishUiState === 'function') this.publishUiState();
    });
    loadAttachmentChannelBindingRuntime().then((channelBinding) => {
      channelBinding.setupChannelBindingControls(this);
      if (typeof this.publishUiState === 'function') this.publishUiState();
    });
  };

  SpreadsheetApp.prototype.syncChannelBindingControl = function () {
    if (!attachmentChannelBindingRuntimeLoaded) return;
    attachmentChannelBindingRuntimeLoaded.syncChannelBindingControl(this);
  };

  SpreadsheetApp.prototype.applyChannelBindingSelection = function (
    channelLabel,
    mode,
  ) {
    return loadAttachmentChannelBindingRuntime().then((channelBinding) =>
      channelBinding.applyChannelBindingSelection(this, channelLabel, mode),
    );
  };

  SpreadsheetApp.prototype.clearChannelBindingSelection = function () {
    return loadAttachmentChannelBindingRuntime().then((channelBinding) =>
      channelBinding.clearChannelBindingSelection(this),
    );
  };

  SpreadsheetApp.prototype.readAttachedFileContent = function (file, preparedBase64) {
    return loadAttachmentUploadRuntime().then((upload) =>
      upload.readAttachedFileContent(this, file, preparedBase64),
    );
  };

  SpreadsheetApp.prototype.handleAttachmentPaste = function (input, clipboardData) {
    if (
      attachmentUploadRuntimeLoaded &&
      typeof attachmentUploadRuntimeLoaded.handleAttachmentPaste === 'function'
    ) {
      return attachmentUploadRuntimeLoaded.handleAttachmentPaste(
        this,
        input,
        clipboardData,
      );
    }
    if (!hasAttachmentClipboardSignal(clipboardData)) {
      return false;
    }
    void loadAttachmentUploadRuntime().then((upload) =>
      upload.handleAttachmentPaste(this, input, clipboardData),
    );
    return true;
  };

  SpreadsheetApp.prototype.prepareActiveCellAttachmentSelection = function () {
    if (
      attachmentUploadRuntimeLoaded &&
      typeof attachmentUploadRuntimeLoaded.prepareActiveCellAttachmentSelection === 'function'
    ) {
      return attachmentUploadRuntimeLoaded.prepareActiveCellAttachmentSelection(this);
    }
    return loadAttachmentUploadRuntime().then((upload) =>
      upload.prepareActiveCellAttachmentSelection(this),
    );
  };

  SpreadsheetApp.prototype.commitPendingAttachmentSelection = function (file) {
    if (
      attachmentUploadRuntimeLoaded &&
      typeof attachmentUploadRuntimeLoaded.commitPendingAttachmentSelection === 'function'
    ) {
      return attachmentUploadRuntimeLoaded.commitPendingAttachmentSelection(this, file);
    }
    return loadAttachmentUploadRuntime().then((upload) =>
      upload.commitPendingAttachmentSelection(this, file),
    );
  };

  SpreadsheetApp.prototype.pasteAttachmentFromSystemClipboard = function (input) {
    return loadAttachmentUploadRuntime().then((upload) =>
      upload.pasteAttachmentFromSystemClipboard(this, input),
    );
  };

  SpreadsheetApp.prototype.arrayBufferToBase64 = function (buffer) {
    return loadAttachmentUploadRuntime().then((upload) =>
      upload.arrayBufferToBase64(this, buffer),
    );
  };

  SpreadsheetApp.prototype.setAvailableChannels = function (channels) {
    setAvailableChannelsRuntime(this, channels);
  };
}
