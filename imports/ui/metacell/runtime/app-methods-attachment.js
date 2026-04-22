import { setAvailableChannels as setAvailableChannelsRuntime } from './mention-runtime.js';

let attachmentRuntimePromise = null;
let attachmentRuntimeLoaded = null;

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

function loadAttachmentRuntime() {
  if (!attachmentRuntimePromise) {
    attachmentRuntimePromise = Promise.all([
      import('./attachment-upload-runtime.js'),
      import('./attachment-channel-binding-runtime.js'),
    ]).then(([uploadModule, channelBindingModule]) => ({
      upload: uploadModule,
      channelBinding: channelBindingModule,
    }));
  }
  return attachmentRuntimePromise.then((runtime) => {
    attachmentRuntimeLoaded = runtime;
    return runtime;
  });
}

export function installAttachmentMethods(SpreadsheetApp) {
  SpreadsheetApp.prototype.setupAttachmentControls = function () {
    if (this._attachmentControlsSetupRequested) return;
    this._attachmentControlsSetupRequested = true;
    loadAttachmentRuntime().then(({ upload, channelBinding }) => {
      upload.setupAttachmentUploadControls(this);
      channelBinding.setupChannelBindingControls(this);
      if (typeof this.publishUiState === 'function') this.publishUiState();
    });
  };

  SpreadsheetApp.prototype.syncChannelBindingControl = function () {
    if (!attachmentRuntimeLoaded) return;
    attachmentRuntimeLoaded.channelBinding.syncChannelBindingControl(this);
  };

  SpreadsheetApp.prototype.applyChannelBindingSelection = function (
    channelLabel,
    mode,
  ) {
    return loadAttachmentRuntime().then(({ channelBinding }) =>
      channelBinding.applyChannelBindingSelection(this, channelLabel, mode),
    );
  };

  SpreadsheetApp.prototype.clearChannelBindingSelection = function () {
    return loadAttachmentRuntime().then(({ channelBinding }) =>
      channelBinding.clearChannelBindingSelection(this),
    );
  };

  SpreadsheetApp.prototype.readAttachedFileContent = function (file, preparedBase64) {
    return loadAttachmentRuntime().then(({ upload }) =>
      upload.readAttachedFileContent(this, file, preparedBase64),
    );
  };

  SpreadsheetApp.prototype.handleAttachmentPaste = function (input, clipboardData) {
    if (
      attachmentRuntimeLoaded &&
      attachmentRuntimeLoaded.upload &&
      typeof attachmentRuntimeLoaded.upload.handleAttachmentPaste === 'function'
    ) {
      return attachmentRuntimeLoaded.upload.handleAttachmentPaste(
        this,
        input,
        clipboardData,
      );
    }
    if (!hasAttachmentClipboardSignal(clipboardData)) {
      return false;
    }
    void loadAttachmentRuntime().then(({ upload }) =>
      upload.handleAttachmentPaste(this, input, clipboardData),
    );
    return true;
  };

  SpreadsheetApp.prototype.prepareActiveCellAttachmentSelection = function () {
    return loadAttachmentRuntime().then(({ upload }) =>
      upload.prepareActiveCellAttachmentSelection(this),
    );
  };

  SpreadsheetApp.prototype.commitPendingAttachmentSelection = function (file) {
    return loadAttachmentRuntime().then(({ upload }) =>
      upload.commitPendingAttachmentSelection(this, file),
    );
  };

  SpreadsheetApp.prototype.pasteAttachmentFromSystemClipboard = function (input) {
    return loadAttachmentRuntime().then(({ upload }) =>
      upload.pasteAttachmentFromSystemClipboard(this, input),
    );
  };

  SpreadsheetApp.prototype.arrayBufferToBase64 = function (buffer) {
    return loadAttachmentRuntime().then(({ upload }) =>
      upload.arrayBufferToBase64(this, buffer),
    );
  };

  SpreadsheetApp.prototype.setAvailableChannels = function (channels) {
    setAvailableChannelsRuntime(this, channels);
  };
}
