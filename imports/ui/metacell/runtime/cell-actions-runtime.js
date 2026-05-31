import { buildAttachmentHref } from './attachment-render-runtime.js';
import { getAIResultMode } from '../../../lib/ai-formula.js';
import {
  canPreviewAttachmentFile,
  openAttachmentContentPreview,
  openAttachmentFilePreview,
} from './attachment-preview-runtime.js';
import {
  CELL_ARTIFACT_LIFECYCLES,
  getAttachmentLifecycle,
  resolveCellUiProjection,
} from './cell-ui-projection-runtime.js';
import { clearAttachmentToPlaceholder } from './attachment-selection-facade.js';
import { resolveGridCellInputFromPoint } from './grid-pointer-hit-test-runtime.js';
import { resolveSelectionSourceCellId } from './selection-source-runtime.js';

var FLOATING_CELL_ACTIONS_DESKTOP_SHOW_DELAY_MS = 500;
var FLOATING_CELL_ACTIONS_WIDTH_PX = 22;
var FLOATING_CELL_ACTIONS_HEIGHT_PX = 22;
var FLOATING_CELL_ACTIONS_HORIZONTAL_INSET_PX = 2;
var FLOATING_CELL_ACTIONS_VERTICAL_INSET_PX = 2;

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function getAIResultModeToken(rawValue, metaValue) {
  return getAIResultMode(rawValue, metaValue) || 'none';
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

function isWebsiteFormulaSource(rawValue) {
  return /^=\s*WEBSITE\s*\(/i.test(String(rawValue == null ? '' : rawValue).trim());
}

function isWebsiteAttachment(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta) return false;
  var generatedAs = String(meta.generatedAs || '').trim().toUpperCase();
  var type = String(meta.type || '').trim().toLowerCase();
  return generatedAs === 'WEBSITE' || type.indexOf('text/html') === 0;
}

function isGeneratedMediaAttachment(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : null;
  if (!meta || meta.generated !== true) return false;
  var type = String(meta.type || '').trim().toLowerCase();
  return type.indexOf('image/') === 0 || type.indexOf('video/') === 0;
}

function canRunFormula(app, raw) {
  var text = String(raw || '');
  var activeCellId =
    app && app.activeInput && app.activeInput.id
      ? String(app.activeInput.id || '').toUpperCase()
      : '';
  var meta =
    app && typeof app.getCellMeta === 'function' && activeCellId
      ? app.getCellMeta(activeCellId)
      : null;
  if (!text || (!getAIResultMode(text, meta) && text.charAt(0) !== '=')) return false;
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
  return getAIResultModeToken(rawValue, meta);
}

function canConfigureAIResult(rawValue) {
  return String(rawValue == null ? '' : rawValue).trim().charAt(0) !== '=';
}

export function isBrainstormFormulaSource(rawValue) {
  return /^=\s*BRAINSTORM\s*\(/i.test(String(rawValue == null ? '' : rawValue).trim());
}

function readCellContextSnapshot(app, sheetId, cellId) {
  var normalizedCellId = String(cellId || '').toUpperCase();
  var raw = String(app.getRawCellValue(normalizedCellId) || '');
  var display = String(app.storage.getCellDisplayValue(sheetId, normalizedCellId) || '');
  var computed = String(app.storage.getCellComputedValue(sheetId, normalizedCellId) || '');
  var projection = resolveCellUiProjection(app, sheetId, normalizedCellId, {
    rawValue: raw,
    displayValue: display,
    computedValue: computed,
  });
  var attachment = projection.materializedAttachment;
  var canShowFileActions = projection.canShowFileActions;
  if (
    !attachment &&
    raw &&
    typeof app.readCellComputedValue === 'function' &&
    typeof app.parseAttachmentSource === 'function'
  ) {
    var evaluatedComputed = String(
      app.readCellComputedValue(sheetId, normalizedCellId) || '',
    );
    var evaluatedAttachment = app.parseAttachmentSource(evaluatedComputed);
    if (evaluatedAttachment) {
      attachment = evaluatedAttachment;
      canShowFileActions =
        getAttachmentLifecycle(evaluatedAttachment) ===
        CELL_ARTIFACT_LIFECYCLES.MATERIALIZED;
      if (!computed) computed = evaluatedComputed;
      if (!display) {
        display = String(
          evaluatedAttachment.name ||
            evaluatedAttachment.generatedAs ||
            evaluatedAttachment.type ||
            '',
        );
      }
    }
  }
  return {
    cellId: normalizedCellId,
    raw: raw,
    display: display,
    computed: computed,
    attachment: attachment,
    canShowFileActions: canShowFileActions,
  };
}

function getCellContext(app, input) {
  if (!app || !input) return null;
  var selectedCellId = String(input.id || '').toUpperCase();
  var cellId = resolveSelectionSourceCellId(app, selectedCellId) || selectedCellId;
  var sheetId = getVisibleSheetId(app);
  var snapshot = readCellContextSnapshot(app, sheetId, cellId);
  var raw = snapshot.raw;
  var display = snapshot.display;
  var computed = snapshot.computed;
  var attachment = snapshot.attachment;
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
    canShowFileActions: snapshot.canShowFileActions,
    downloadHref: String(downloadHref || '').trim(),
  };
}

export function buildCellActionMenuItems(app, input) {
  var context = getCellContext(app, input);
  if (!context) return [];
  if (context.attachment) {
    var attachmentItems = [];
    if (isWebsiteFormulaSource(context.raw) && isWebsiteAttachment(context.attachment)) {
      attachmentItems.push({ id: 'website-public-link', label: 'Copy Public Link' });
    }
    if (hasAttachmentFilePreview(context.attachment, context.downloadHref)) {
      attachmentItems.push({ id: 'attachment-file-preview', label: 'Preview File' });
    } else if (context.downloadHref) {
      attachmentItems.push({ id: 'attachment-open', label: 'Open File' });
    }
    if (hasAttachmentContentPreview(context.attachment)) {
      attachmentItems.push({ id: 'attachment-preview', label: 'Show Content' });
    }
    if (context.downloadHref) {
      attachmentItems.push({ id: 'attachment-download', label: 'Download' });
    }
    if (context.canShowFileActions) {
      attachmentItems.push({ id: 'attachment-remove', label: 'Remove File' });
    }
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
  if (isBrainstormFormulaSource(context.raw)) {
    items.push({ id: 'view-brainstorm-session', label: 'View session' });
  }
  return items;
}

function hasFloatingCellActionMenuItems(app, input) {
  try {
    var context = getCellContext(app, input);
    if (!context) return false;
    if (isGeneratedMediaAttachment(context.attachment)) return false;
    return buildCellActionMenuItems(app, input).length > 0;
  } catch (_error) {
    return true;
  }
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
  if (actions.classList && actions.classList.contains('floating-cell-actions')) {
    var floatingSide = String(actions.dataset && actions.dataset.side ? actions.dataset.side : '');
    if (floatingSide === 'right') {
      menu.style.left = '0';
      menu.style.right = 'auto';
      menu.dataset.align = 'right';
      return;
    }
    menu.style.right = '0';
    menu.style.left = 'auto';
    menu.dataset.align = 'left';
    return;
  }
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

function buildFloatingCellActionsRoot() {
  var actions = document.createElement('div');
  actions.className = 'cell-actions floating-cell-actions';
  actions.innerHTML =
    "<button type='button' class='cell-action cell-action-trigger' data-action='menu' title='More actions' aria-label='More actions'>...</button>" +
    "<div class='cell-action-menu' hidden></div>";
  return actions;
}

function getFloatingCellActionsRoot(app) {
  return app && app.floatingCellActionsRoot ? app.floatingCellActionsRoot : null;
}

function resolveCellInputFromPoint(app, clientX, clientY) {
  if (
    !app ||
    typeof clientX !== 'number' ||
    typeof clientY !== 'number' ||
    !document ||
    typeof document.elementFromPoint !== 'function'
  ) {
    return null;
  }
  var actions = getFloatingCellActionsRoot(app);
  var previousPointerEvents = actions ? actions.style.pointerEvents : '';
  if (actions) actions.style.pointerEvents = 'none';
  var target = null;
  try {
    var surfaceInput = resolveGridCellInputFromPoint(app, clientX, clientY);
    if (surfaceInput) return surfaceInput;
    target = document.elementFromPoint(clientX, clientY);
  } finally {
    if (actions) actions.style.pointerEvents = previousPointerEvents;
  }
  var cell = target && target.closest ? target.closest('td') : null;
  if (!cell) return null;
  return cell.querySelector('.cell-anchor-input');
}

export function resolveFloatingCellActionsEventInput(app, event) {
  if (!app) return null;
  var target = event && event.target && event.target.closest ? event.target : null;
  var isFloatingMenuInteraction = !!(
    target &&
    target.closest('.floating-cell-actions') &&
    (
      target.closest('.cell-action-menu-item') ||
      target.closest('.cell-action-trigger') ||
      target.closest('.cell-action-menu')
    )
  );
  if (isFloatingMenuInteraction && app.floatingCellActionsInput) {
    return app.floatingCellActionsInput;
  }
  return (
    resolveCellInputFromPoint(
      app,
      event && typeof event.clientX === 'number' ? event.clientX : NaN,
      event && typeof event.clientY === 'number' ? event.clientY : NaN,
    ) || app.floatingCellActionsInput
  );
}

function shouldDelayFloatingCellActionsHover() {
  if (
    typeof window === 'undefined' ||
    !window ||
    typeof window.matchMedia !== 'function'
  ) {
    return false;
  }
  return !!window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function clearFloatingCellActionsShowTimer(app) {
  if (!app || !app.floatingCellActionsShowTimer) return;
  clearTimeout(app.floatingCellActionsShowTimer);
  app.floatingCellActionsShowTimer = null;
  app.floatingCellActionsPendingInput = null;
}

function clearFloatingCellActionsHideTimer(app) {
  if (!app || !app.floatingCellActionsHideTimer) return;
  clearTimeout(app.floatingCellActionsHideTimer);
  app.floatingCellActionsHideTimer = null;
}

function resolveFloatingCellActionsPosition(app, input) {
  if (!app || !input || !input.parentElement) return null;
  var cell = input.parentElement;
  if (!cell.getBoundingClientRect) return null;
  var cellRect = cell.getBoundingClientRect();
  var width = FLOATING_CELL_ACTIONS_WIDTH_PX;
  var height = FLOATING_CELL_ACTIONS_HEIGHT_PX;
  var horizontalInset = FLOATING_CELL_ACTIONS_HORIZONTAL_INSET_PX;
  var verticalInset = FLOATING_CELL_ACTIONS_VERTICAL_INSET_PX;
  if (Number(cellRect.width || 0) < width + horizontalInset * 2) {
    return null;
  }

  var left = Number(cellRect.right || 0) - width - horizontalInset;
  var wrapRect =
    app && app.tableWrap && app.tableWrap.getBoundingClientRect
      ? app.tableWrap.getBoundingClientRect()
      : null;
  var rightBoundary = wrapRect ? Number(wrapRect.right || 0) - 8 : window.innerWidth - 8;
  var menuWidth = 156;
  var side = left + width + menuWidth <= rightBoundary ? 'right' : 'left';
  return {
    top: Number(cellRect.top || 0) + verticalInset,
    left: left,
    width: width,
    height: height,
    side: side,
  };
}

function closeFloatingCellActionMenu(app) {
  var actions = getFloatingCellActionsRoot(app);
  if (!actions) return;
  actions.classList.remove('is-open');
  var menu = actions.querySelector('.cell-action-menu');
  if (menu) {
    menu.hidden = true;
    menu.innerHTML = '';
  }
}

function closeCellActionMenuInternal(app, input) {
  var floatingActions = getFloatingCellActionsRoot(app);
  if (
    floatingActions &&
    app &&
    app.floatingCellActionsInput === input
  ) {
    closeFloatingCellActionMenu(app);
    return;
  }
  var actions = getCellActionsRoot(input);
  if (!actions) return;
  actions.classList.remove('is-open');
  var menu = actions.querySelector('.cell-action-menu');
  if (menu) {
    menu.hidden = true;
    menu.innerHTML = '';
  }
}

function getCellActionsRoot(input) {
  return input && input.parentElement
    ? input.parentElement.querySelector(':scope > .cell-actions')
    : null;
}

export function ensureFloatingCellActions(app) {
  if (!app || !app.tableWrap) return null;
  if (app.floatingCellActionsRoot && app.floatingCellActionsRoot.parentNode) {
    return app.floatingCellActionsRoot;
  }
  var actions = buildFloatingCellActionsRoot();
  actions.addEventListener('mousemove', function (e) {
    if (actions.classList.contains('is-open')) return;
    var input = resolveCellInputFromPoint(app, e.clientX, e.clientY);
    if (!input || input === app.floatingCellActionsInput) return;
    requestFloatingCellActionsHover(app, input);
  });
  actions.addEventListener('mouseenter', function () {
    clearFloatingCellActionsHideTimer(app);
  });
  actions.addEventListener('mouseover', function () {
    clearFloatingCellActionsHideTimer(app);
  });
  actions.addEventListener('mouseleave', function () {
    scheduleFloatingCellActionsHide(app, 240);
  });
  actions.addEventListener('mousedown', function (e) {
    e.stopPropagation();
  });
  actions.addEventListener('click', function (e) {
    var input = resolveFloatingCellActionsEventInput(app, e);
    if (!input) return;
    if (input !== app.floatingCellActionsInput) {
      showFloatingCellActions(app, input);
    }
    var menuItem = e.target.closest && e.target.closest('.cell-action-menu-item');
    if (menuItem && menuItem.dataset && menuItem.dataset.menuAction) {
      e.preventDefault();
      e.stopPropagation();
      performCellActionMenuItem(app, input, menuItem.dataset.menuAction);
      return;
    }
    var trigger = e.target.closest && e.target.closest('.cell-action-trigger');
    if (!trigger) return;
    e.preventDefault();
    e.stopPropagation();
    toggleCellActionMenu(app, input, trigger);
  });
  document.body.appendChild(actions);
  app.floatingCellActionsRoot = actions;
  return actions;
}

export function requestFloatingCellActionsHover(app, input) {
  if (!app || !input || !input.parentElement) return;
  if (!hasFloatingCellActionMenuItems(app, input)) {
    hideFloatingCellActions(app, { force: true });
    return;
  }
  if (!shouldDelayFloatingCellActionsHover()) {
    showFloatingCellActions(app, input, { skipHoverDelay: true });
    return;
  }
  var actions = ensureFloatingCellActions(app);
  if (
    actions &&
    actions.classList.contains('is-visible') &&
    app.floatingCellActionsInput === input
  ) {
    return;
  }
  if (app.floatingCellActionsPendingInput === input) return;
  clearFloatingCellActionsHideTimer(app);
  clearFloatingCellActionsShowTimer(app);
  app.floatingCellActionsPendingInput = input;
  app.floatingCellActionsShowTimer = setTimeout(function () {
    app.floatingCellActionsShowTimer = null;
    var pendingInput = app.floatingCellActionsPendingInput;
    app.floatingCellActionsPendingInput = null;
    if (!pendingInput) return;
    showFloatingCellActions(app, pendingInput, { skipHoverDelay: true });
  }, FLOATING_CELL_ACTIONS_DESKTOP_SHOW_DELAY_MS);
}

export function showFloatingCellActions(app, input, options) {
  var opts = options && typeof options === 'object' ? options : {};
  if (!app || !input || !input.parentElement) return;
  var cell = input.parentElement;
  if (
    cell.classList.contains('spill-covered') ||
    cell.classList.contains('ai-spill-service-cell') ||
    (typeof app.isEditingCell === 'function' && app.isEditingCell(input))
  ) {
    hideFloatingCellActions(app, { force: true });
    return;
  }
  if (!hasFloatingCellActionMenuItems(app, input)) {
    hideFloatingCellActions(app, { force: true });
    return;
  }
  if (!opts.skipHoverDelay && shouldDelayFloatingCellActionsHover()) {
    requestFloatingCellActionsHover(app, input);
    return;
  }
  clearFloatingCellActionsHideTimer(app);
  clearFloatingCellActionsShowTimer(app);
  var actions = ensureFloatingCellActions(app);
  if (!actions) return;
  var position = resolveFloatingCellActionsPosition(app, input);
  if (!position) return;
  app.floatingCellActionsInput = input;
  actions.style.top = position.top + 'px';
  actions.style.left = position.left + 'px';
  actions.style.width = position.width + 'px';
  actions.style.height = position.height + 'px';
  actions.dataset.side = String(position.side || 'right');
  actions.classList.add('is-visible');
}

export function syncFloatingCellActionsPosition(app) {
  if (!app || !app.floatingCellActionsInput) return;
  var input = app.floatingCellActionsInput;
  if (!input.isConnected || !input.parentElement) {
    hideFloatingCellActions(app, { force: true });
    return;
  }
  if (
    typeof app.isEditingCell === 'function' &&
    app.isEditingCell(input)
  ) {
    hideFloatingCellActions(app, { force: true });
    return;
  }
  if (!hasFloatingCellActionMenuItems(app, input)) {
    hideFloatingCellActions(app, { force: true });
    return;
  }
  var position = resolveFloatingCellActionsPosition(app, input);
  var actions = ensureFloatingCellActions(app);
  if (!position || !actions) {
    hideFloatingCellActions(app, { force: true });
    return;
  }
  actions.style.top = position.top + 'px';
  actions.style.left = position.left + 'px';
  actions.style.width = position.width + 'px';
  actions.style.height = position.height + 'px';
  actions.dataset.side = String(position.side || 'right');
}

export function scheduleFloatingCellActionsHide(app, delay) {
  if (!app) return;
  clearFloatingCellActionsShowTimer(app);
  clearFloatingCellActionsHideTimer(app);
  app.floatingCellActionsHideTimer = setTimeout(function () {
    app.floatingCellActionsHideTimer = null;
    hideFloatingCellActions(app);
  }, Math.max(0, Number(delay || 0)));
}

export function hideFloatingCellActions(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var actions = getFloatingCellActionsRoot(app);
  if (!actions) return;
  if (opts.force) {
    clearFloatingCellActionsShowTimer(app);
    clearFloatingCellActionsHideTimer(app);
  }
  if (!opts.force && actions.classList.contains('is-open')) return;
  actions.classList.remove('is-visible');
  if (actions.dataset) {
    delete actions.dataset.side;
  }
  closeFloatingCellActionMenu(app);
  if (opts.force) {
    app.floatingCellActionsInput = null;
  }
}

export function closeCellActionMenu(input, app) {
  closeCellActionMenuInternal(app, input);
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
  var floatingActions = document.querySelectorAll('.floating-cell-actions.is-open');
  for (var j = 0; j < floatingActions.length; j++) {
    floatingActions[j].classList.remove('is-open');
    var floatingMenu = floatingActions[j].querySelector('.cell-action-menu');
    if (floatingMenu) {
      floatingMenu.hidden = true;
      floatingMenu.innerHTML = '';
    }
  }
}

export function toggleCellActionMenu(app, input, anchorElement) {
  if (!app || !input) return;
  var floatingActions = getFloatingCellActionsRoot(app);
  var actions =
    floatingActions && app.floatingCellActionsInput === input
      ? floatingActions
      : getCellActionsRoot(input);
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
  actions.classList.add('is-visible');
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
  clearAttachmentToPlaceholder(app, {
    sheetId: sheetId,
    cellId: cellId,
    withHistory: true,
    clearComputed: true,
    renderMode: 'sheet',
  });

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
  if (
    action === 'website-public-link' &&
    typeof app.copyPublicWebsiteCellLink === 'function'
  ) {
    app.copyPublicWebsiteCellLink(input);
  }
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
  closeCellActionMenuInternal(app, input);
}
