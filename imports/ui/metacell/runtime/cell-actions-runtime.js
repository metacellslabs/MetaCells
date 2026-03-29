import { buildAttachmentHref } from './attachment-render-runtime.js';
import {
  canPreviewAttachmentFile,
  openAttachmentContentPreview,
  openAttachmentFilePreview,
} from './attachment-preview-runtime.js';
import {
  resolveCellAttachment,
} from './attachment-cell-facade.js';

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function getAIResultModeToken(rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (!raw) return 'none';
  if (raw.charAt(0) === '#') return 'table';
  if (raw.charAt(0) === '>') return 'list';
  if (raw.charAt(0) === "'") return 'value';
  return 'none';
}

function getAIResultModeLabel(mode) {
  return mode === 'table'
    ? 'Table'
    : mode === 'list'
      ? 'List'
      : mode === 'value'
        ? 'Value'
        : 'None';
}

function getChannelActionId(channelId, mode) {
  return (
    'channel-binding:' +
    encodeURIComponent(String(channelId || '')) +
    ':' +
    encodeURIComponent(String(mode || 'incoming'))
  );
}

function parseChannelActionId(actionId) {
  var text = String(actionId || '');
  if (text.indexOf('channel-binding:') !== 0) return null;
  var parts = text.split(':');
  if (parts.length < 3) return null;
  return {
    channelId: decodeURIComponent(String(parts[1] || '')),
    mode: decodeURIComponent(String(parts[2] || 'incoming')),
  };
}

function hasAttachmentContentPreview(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return false;
  return !!(
    String(meta.content || '').trim() || String(meta.contentArtifactId || '').trim()
  );
}

function hasAttachmentFilePreview(attachment, href) {
  return !!String(href || '').trim() && canPreviewAttachmentFile(attachment);
}

function canRunFormula(app, raw) {
  var text = String(raw || '');
  if (!text || (text.charAt(0) !== '=' && text.charAt(0) !== '>')) return false;
  return !!(
    app &&
    app.aiService &&
    typeof app.aiService.getMode === 'function' &&
    app.aiService.getMode() === 'manual'
  );
}

function getCurrentAIResultMode(app, cellId, rawValue) {
  var meta =
    app && typeof app.getCellMeta === 'function'
      ? app.getCellMeta(String(cellId || '').toUpperCase())
      : null;
  var metaMode =
    meta && meta.ai && meta.ai.resultMode ? String(meta.ai.resultMode || '') : '';
  if (
    metaMode === 'table' ||
    metaMode === 'list' ||
    metaMode === 'value' ||
    metaMode === 'none'
  ) {
    return metaMode;
  }
  return getAIResultModeToken(rawValue);
}

function canConfigureAIResult(rawValue) {
  return String(rawValue == null ? '' : rawValue).trim().charAt(0) !== '=';
}

function getCellContext(app, input) {
  if (!app || !input) return null;
  var cellId = String(input.id || '').toUpperCase();
  var sheetId = getVisibleSheetId(app);
  var raw = String(app.getRawCellValue(cellId) || '');
  var display = String(app.storage.getCellDisplayValue(sheetId, cellId) || '');
  var computed = String(app.storage.getCellComputedValue(sheetId, cellId) || '');
  var attachment = resolveCellAttachment(app, sheetId, cellId);
  var downloadHref = attachment ? buildAttachmentHref(app.grid, attachment) : '';
  var channelBinding =
    typeof app.getCellChannelBinding === 'function'
      ? app.getCellChannelBinding(cellId)
      : null;
  return {
    sheetId: sheetId,
    cellId: cellId,
    raw: raw,
    display: display,
    computed: computed,
    aiResultMode: getCurrentAIResultMode(app, cellId, raw),
    canConfigureAIResult: canConfigureAIResult(raw),
    channelBinding: channelBinding,
    attachment: attachment,
    downloadHref: String(downloadHref || '').trim(),
  };
}

export function buildCellActionMenuItems(app, input) {
  var context = getCellContext(app, input);
  if (!context) return [];
  if (context.attachment) {
    var attachmentItems = [];
    if (hasAttachmentFilePreview(context.attachment, context.downloadHref)) {
      attachmentItems.push({ id: 'attachment-file-preview', label: 'Preview File' });
    } else if (context.downloadHref) {
      attachmentItems.push({ id: 'attachment-open', label: 'Open File' });
    }
    if (hasAttachmentContentPreview(context.attachment)) {
      attachmentItems.push({ id: 'attachment-preview', label: 'Show Content' });
    }
    if (!hasAttachmentFilePreview(context.attachment, context.downloadHref) && context.downloadHref) {
      attachmentItems.push({ id: 'attachment-download', label: 'Download File' });
    }
    attachmentItems.push({ id: 'attachment-remove', label: 'Remove File' });
    return attachmentItems;
  }

  var items = [
    { id: 'copy', label: 'Copy Value' },
    { id: 'fullscreen', label: 'Fullscreen' },
  ];
  if (context.canConfigureAIResult) {
    items.push({
      id: 'result',
      label: 'Result',
      children: ['none', 'table', 'list', 'value'].map(function (mode) {
        return {
          id: 'ai-result:' + mode,
          label:
            getAIResultModeLabel(mode) +
            (context.aiResultMode === mode ? ' (Current)' : ''),
        };
      }),
    });
  }
  if (context.canConfigureAIResult) {
    var currentChannelId = String(
      context.channelBinding && context.channelBinding.id
        ? context.channelBinding.id
        : '',
    );
    var currentChannelLabel = String(
      context.channelBinding && context.channelBinding.label
        ? context.channelBinding.label
        : '',
    )
      .trim()
      .toLowerCase();
    var currentChannelMode = String(
      context.channelBinding && context.channelBinding.mode
        ? context.channelBinding.mode
        : '',
    )
      .trim()
      .toLowerCase();
    var availableChannels = Array.isArray(app && app.availableChannels)
      ? app.availableChannels.slice()
      : [];
    if (
      (currentChannelId || currentChannelLabel) &&
      !availableChannels.some(function (channel) {
        return (
          channel &&
          (String(channel.id || '') === currentChannelId ||
            String(channel.label || '').trim().toLowerCase() === currentChannelLabel)
        );
      })
    ) {
      availableChannels.push({
        id: currentChannelId,
        label: currentChannelLabel,
      });
    }
    var channelChildren = [];
    availableChannels.forEach(function (channel) {
      var channelId = String(channel && channel.id ? channel.id : '');
      var label = String(channel && channel.label ? channel.label : '').trim();
      if (!channelId || !label) return;
      channelChildren.push({
        id: 'channel:' + channelId,
        label: label,
        children: ['incoming', 'send'].map(function (mode) {
          var isCurrent =
            (currentChannelId === channelId ||
              currentChannelLabel === label.toLowerCase()) &&
            currentChannelMode === mode;
          return {
            id: getChannelActionId(channelId, mode),
            label:
              (mode === 'incoming' ? 'Incoming' : 'Send') +
              (isCurrent ? ' (Current)' : ''),
          };
        }),
      });
    });
    if (channelChildren.length) {
      items.push({
        id: 'channel',
        label: 'Channel',
        children: channelChildren,
      });
    }
  }
  if (canRunFormula(app, context.raw)) {
    items.push({ id: 'run', label: 'Run Formula' });
  }
  return items;
}

function buildMenuMarkup(items, level) {
  var list = Array.isArray(items) ? items : [];
  var depth = Number(level || 0);
  return list
    .map(function (item) {
      var children = Array.isArray(item.children) ? item.children : [];
      if (children.length) {
        return (
          "<div class='cell-action-menu-group'>" +
          "<button type='button' class='cell-action-menu-item cell-action-menu-group-trigger' data-menu-group='" +
          String(item.id || '') +
          "' aria-haspopup='menu'>" +
          "<span class='cell-action-menu-label'>" +
          String(item.label || '') +
          '</span>' +
          "<span class='cell-action-menu-caret' aria-hidden='true'>" +
          (depth > 0 ? '›' : '›') +
          '</span>' +
          '</button>' +
          "<div class='cell-action-submenu' role='menu'>" +
          buildMenuMarkup(children, depth + 1) +
          '</div>' +
          '</div>'
        );
      }
      return (
        "<button type='button' class='cell-action-menu-item' data-menu-action='" +
        String(item.id || '') +
        "'>" +
        "<span class='cell-action-menu-label'>" +
        String(item.label || '') +
        '</span>' +
        '</button>'
      );
    })
    .join('');
}

function positionCellActionMenu(app, input, actions, menu, anchorElement) {
  if (!actions || !menu) return;
  menu.style.left = '';
  menu.style.right = '';
  menu.dataset.align = 'left';
  var wrap =
    app && app.tableWrap && app.tableWrap.getBoundingClientRect
      ? app.tableWrap
      : null;
  var anchor =
    anchorElement && anchorElement.getBoundingClientRect
      ? anchorElement
      : actions;
  var actionsRect =
    anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
  var menuRect =
    menu && menu.getBoundingClientRect ? menu.getBoundingClientRect() : null;
  if (!actionsRect || !menuRect) {
    menu.style.right = '0';
    return;
  }
  var menuWidth = Math.max(156, Number(menuRect.width || 0));
  var wrapRect = wrap ? wrap.getBoundingClientRect() : null;
  var leftBoundary = wrapRect ? wrapRect.left + 8 : 8;
  var rightBoundary = wrapRect ? wrapRect.right - 8 : window.innerWidth - 8;
  var fitsLeft = actionsRect.right - menuWidth >= leftBoundary;
  var fitsRight = actionsRect.left + menuWidth <= rightBoundary;

  if (!fitsLeft && fitsRight) {
    menu.style.left = '0';
    menu.style.right = 'auto';
    menu.dataset.align = 'right';
    return;
  }

  menu.style.right = '0';
  menu.style.left = 'auto';
  menu.dataset.align = 'left';
}

function getCellActionsRoot(input) {
  return input && input.parentElement
    ? input.parentElement.querySelector(':scope > .cell-actions')
    : null;
}

export function closeCellActionMenu(input) {
  var actions = getCellActionsRoot(input);
  if (!actions) return;
  actions.classList.remove('is-open');
  var menu = actions.querySelector('.cell-action-menu');
  if (menu) {
    menu.hidden = true;
    menu.innerHTML = '';
  }
}

export function closeAllCellActionMenus(root) {
  var scope = root && root.querySelectorAll ? root : document;
  if (!scope || !scope.querySelectorAll) return;
  var actions = scope.querySelectorAll('.cell-actions.is-open');
  for (var i = 0; i < actions.length; i++) {
    actions[i].classList.remove('is-open');
    var menu = actions[i].querySelector('.cell-action-menu');
    if (menu) {
      menu.hidden = true;
      menu.innerHTML = '';
    }
  }
}

export function toggleCellActionMenu(app, input, anchorElement) {
  if (!app || !input) return;
  var actions = getCellActionsRoot(input);
  if (!actions) return;
  var menu = actions.querySelector('.cell-action-menu');
  if (!menu) return;
  var isOpen = actions.classList.contains('is-open');
  closeAllCellActionMenus(app.table || document);
  if (isOpen) return;
  var items = buildCellActionMenuItems(app, input);
  if (!items.length) return;
  menu.innerHTML = buildMenuMarkup(items, 0);
  menu.hidden = false;
  actions.classList.add('is-open');
  positionCellActionMenu(app, input, actions, menu, anchorElement);
}

function triggerAttachmentDownload(name, href) {
  var link = document.createElement('a');
  link.href = href;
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

function removeCellAttachment(app, context) {
  var cellId = String(context.cellId || '').toUpperCase();
  var sheetId = String(context.sheetId || getVisibleSheetId(app) || '');
  if (!cellId || !sheetId) return;

  // First clear the cell to empty string. This triggers normal dependency
  // propagation via applyRawCellUpdate → recomputeFromRawEdit, which properly
  // invalidates and recomputes downstream cells. Using clearAttachmentToPlaceholder
  // alone would set pending:true, causing recomputeFromRawEdit to skip dependents
  // and leaving them with stale data or stuck skeleton loaders.
  if (typeof app.captureHistorySnapshot === 'function') {
    app.captureHistorySnapshot('attachment:' + sheetId + ':' + cellId);
  }
  if (typeof app.applyRawCellUpdate === 'function') {
    app.applyRawCellUpdate(sheetId, cellId, '');
  }
  if (app.computedValuesBySheet && app.computedValuesBySheet[sheetId]) {
    delete app.computedValuesBySheet[sheetId][cellId];
  }

  if (typeof app.renderCurrentSheetFromStorage === 'function') {
    app.renderCurrentSheetFromStorage();
  }
}

export function performCellActionMenuItem(app, input, actionId) {
  if (!app || !input) return;
  var action = String(actionId || '');
  var context = getCellContext(app, input);
  if (!context) return;
  if (action === 'copy') app.copyCellValue(input);
  if (action === 'fullscreen') app.openFullscreenCell(input);
  if (
    action.indexOf('ai-result:') === 0 &&
    typeof app.applyAIResultMode === 'function'
  ) {
    app.applyAIResultMode(String(action.slice('ai-result:'.length) || 'value'));
  }
  if (action === 'run') app.runFormulaForCell(input);
  var channelAction = parseChannelActionId(action);
  if (
    channelAction &&
    typeof app.applyChannelBindingSelection === 'function'
  ) {
    app.applyChannelBindingSelection(channelAction.channelId, channelAction.mode);
  }
  if (action === 'attachment-preview') {
    openAttachmentContentPreview(app, context.sheetId, context.cellId);
  }
  if (action === 'attachment-file-preview') {
    openAttachmentFilePreview(app, context.sheetId, context.cellId, input);
  }
  if (action === 'attachment-open' && context.downloadHref) {
    window.open(context.downloadHref, '_blank', 'noopener,noreferrer');
  }
  if (action === 'attachment-download' && context.downloadHref) {
    triggerAttachmentDownload(
      context.attachment && context.attachment.name,
      context.downloadHref,
    );
  }
  if (action === 'attachment-remove') {
    removeCellAttachment(app, context);
  }
  closeCellActionMenu(input);
}
