import {
  readLinkedInputValue,
  resolveReportInputMention,
} from './report-mention-runtime.js';
import {
  applyLinkedReportInputValue,
  readLinkedReportSelectControl,
  refreshLinkedReportInputElementValue,
} from './report-input-facade.js';
import {
  clearAttachmentToPlaceholder,
  startAttachmentSelectionFromSource,
} from './attachment-selection-facade.js';
import { resolveCellUiProjection } from './cell-ui-projection-runtime.js';
import {
  buildAttachmentHref,
  buildAttachmentPreviewHref,
} from './attachment-render-runtime.js';
import {
  canPreviewAttachmentFile,
  openAttachmentContentPreview,
  openAttachmentFilePreview,
} from './attachment-preview-runtime.js';
import { loadHydratedCellText } from './cell-text-payload-runtime.js';

function triggerAttachmentDownload(name, href) {
  var link = document.createElement('a');
  link.href = String(href || '');
  link.download = String(name || 'Attached file');
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    if (link.parentNode) link.parentNode.removeChild(link);
  }
}

function loadLinkedReportInputValue(app, sheetId, cellId, fallbackValue) {
  return loadHydratedCellText(app, sheetId, cellId, fallbackValue);
}

function resolveReportFileProjection(app, sheetId, cellId) {
  return resolveCellUiProjection(app, sheetId, cellId);
}

export function injectLinkedInputsFromPlaceholders(app, root) {
  if (!root) return;
  var placeholders = root.querySelectorAll('.report-input-placeholder');
  placeholders.forEach((node) => {
    var payload = node.dataset.reportInputToken || '';
    var item = resolveReportInputMention(app, payload);
    if (!item) {
      node.classList.remove('report-input-placeholder');
      return;
    }
    item.placeholder = String(node.dataset.reportInputHint || '');
    var fragment = document.createDocumentFragment();
    fragment.appendChild(createLinkedReportInputElement(app, item));
    node.parentNode.replaceChild(fragment, node);
  });
  var filePlaceholders = root.querySelectorAll('.report-file-placeholder');
  filePlaceholders.forEach((node) => {
    var payload = node.dataset.reportFileToken || '';
    var item = resolveReportInputMention(app, payload);
    if (!item) {
      node.classList.remove('report-file-placeholder');
      return;
    }
    item.placeholder = String(node.dataset.reportFileHint || '');
    var fragment = document.createDocumentFragment();
    fragment.appendChild(createLinkedReportFileElement(app, item));
    node.parentNode.replaceChild(fragment, node);
  });
}

export function createLinkedReportInputElement(app, inputResolved) {
  var selectControl = readLinkedReportSelectControl(
    app,
    inputResolved.sheetId,
    inputResolved.cellId,
  );
  if (selectControl) {
    var select = document.createElement('select');
    select.className = 'report-linked-input report-linked-select';
    select.disabled = false;
    select.dataset.sheetId = inputResolved.sheetId;
    select.dataset.cellId = inputResolved.cellId;
    select.dataset.key = inputResolved.sheetId + ':' + inputResolved.cellId;
    select.dataset.control = 'select';
    select.value = selectControl.selectedValue || selectControl.selected;
    var optionItems =
      Array.isArray(selectControl.optionItems) && selectControl.optionItems.length
        ? selectControl.optionItems
        : selectControl.options.map(function (optionValue) {
            return { label: optionValue, value: optionValue };
          });
    for (var i = 0; i < optionItems.length; i++) {
      var optionItem = optionItems[i];
      var option = document.createElement('option');
      option.value = optionItem.value;
      option.textContent = optionItem.label;
      option.selected = optionItem.value === (selectControl.selectedValue || selectControl.selected);
      select.appendChild(option);
    }
    return select;
  }

  var linked = document.createElement('textarea');
  linked.className = 'report-linked-input';
  linked.disabled = false;
  linked.readOnly = false;
  linked.rows = 3;
  linked.spellcheck = true;
  linked.dataset.sheetId = inputResolved.sheetId;
  linked.dataset.cellId = inputResolved.cellId;
  linked.dataset.key = inputResolved.sheetId + ':' + inputResolved.cellId;
  linked.value = readLinkedInputValue(
    app,
    inputResolved.sheetId,
    inputResolved.cellId,
  );
  if (inputResolved.placeholder)
    linked.placeholder = String(inputResolved.placeholder);
  return linked;
}

export function createLinkedReportInputValueElement(app, inputResolved) {
  var value = readLinkedInputValue(
    app,
    inputResolved.sheetId,
    inputResolved.cellId,
  );
  var text = document.createElement('span');
  text.className = 'report-linked-input-value';
  text.textContent = 'Input:' + String(value == null ? '' : value);
  return text;
}

export function createLinkedReportFileElement(app, inputResolved) {
  var shell = document.createElement('span');
  shell.className = 'report-file-shell';
  shell.dataset.sheetId = inputResolved.sheetId;
  shell.dataset.cellId = inputResolved.cellId;

  var projection = resolveReportFileProjection(
    app,
    inputResolved.sheetId,
    inputResolved.cellId,
  );
  var attachment = projection.materializedAttachment;
  var isImage =
    !!attachment &&
    !!attachment.previewUrl &&
    String(attachment.type || '')
      .toLowerCase()
      .indexOf('image/') === 0;

  if (isImage) {
    shell.classList.add('has-image-preview');
    var imageFrame = document.createElement('span');
    imageFrame.className = 'report-file-image-frame';
    imageFrame.title = String(
      attachment.name || inputResolved.placeholder || 'Attached image',
    );

    var preview = document.createElement('img');
    preview.className = 'report-file-image';
    preview.src = buildAttachmentPreviewHref(
      app && app.grid,
      attachment,
      'cell',
    );
    preview.alt = String(attachment.name || 'Attached image');
    imageFrame.appendChild(preview);
    shell.appendChild(imageFrame);
    var openImage = document.createElement('button');
    openImage.type = 'button';
    openImage.className = 'report-file-button report-file-open';
    openImage.textContent = String(
      attachment.name || inputResolved.placeholder || 'Open file',
    );
    shell.appendChild(openImage);
  } else {
    var choose = document.createElement('button');
    choose.type = 'button';
    choose.className = 'report-file-button';
    choose.textContent =
      attachment && attachment.name
        ? attachment.name
        : inputResolved.placeholder || 'Select file';
    shell.appendChild(choose);
  }

  return shell;
}

export function handleReportFileShellAction(app, shell, removeOnly) {
  if (!shell) return;
  var sheetId = String(shell.dataset.sheetId || '');
  var cellId = String(shell.dataset.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return;

  if (removeOnly) {
    clearAttachmentToPlaceholder(app, {
      sheetId: sheetId,
      cellId: cellId,
      withHistory: true,
      clearComputed: true,
      renderMode: 'report',
    });
    return;
  }

  var projection = resolveReportFileProjection(app, sheetId, cellId);
  var attachment = projection.materializedAttachment;
  if (attachment) {
    var downloadHref = buildAttachmentHref(app && app.grid, attachment);
    if (attachment.generated === true && String(downloadHref || '').trim()) {
      triggerAttachmentDownload(attachment.name, downloadHref);
      return;
    }
    if (canPreviewAttachmentFile(attachment)) {
      openAttachmentFilePreview(app, sheetId, cellId, shell);
      return;
    }
    if (
      String(attachment.content || '').trim() ||
      String(attachment.contentArtifactId || '').trim()
    ) {
      openAttachmentContentPreview(app, sheetId, cellId);
      return;
    }
  }

  startAttachmentSelectionFromSource(app, {
    sheetId: sheetId,
    cellId: cellId,
    previousValue: app.storage.getCellValue(sheetId, cellId) || '',
    showPendingPlaceholder: !projection.attachment,
    renderMode: 'report',
  });
}

export function applyLinkedReportInput(app, input) {
  var sheetId = input.dataset.sheetId;
  var cellId = String(input.dataset.cellId || '').toUpperCase();
  if (!sheetId || !cellId) return;
  applyLinkedReportInputValue(app, {
    sheetId: sheetId,
    cellId: cellId,
    value: input.value,
  });
}

export function refreshLinkedReportInputValue(app, input) {
  if (!input) return;
  var sheetId = String(input.dataset.sheetId || '');
  var cellId = String(input.dataset.cellId || '').toUpperCase();
  var fallbackValue = readLinkedInputValue(app, sheetId, cellId);
  refreshLinkedReportInputElementValue(app, input);
  if (String(input.dataset.control || '') === 'select') return;
  if (!sheetId || !cellId) return;
  loadLinkedReportInputValue(app, sheetId, cellId, fallbackValue)
    .then(function (value) {
      if (
        !input ||
        String(input.dataset.sheetId || '') !== sheetId ||
        String(input.dataset.cellId || '').toUpperCase() !== cellId
      ) {
        return;
      }
      input.value = String(value == null ? '' : value);
    })
    .catch(function () {});
}
