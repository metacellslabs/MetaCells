function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getCellPrefixAiMode(cell) {
  var token =
    cell && cell.querySelector ? cell.querySelector('.cell-prefix-token-ai') : null;
  return token ? String(token.getAttribute('data-prefix-mode') || '') : '';
}

function refreshPrefixMenuMarkupForCell(app, cell) {
  if (!app || !cell || !cell.querySelector) return;
  var prefixStrip = cell.querySelector('.cell-prefix-strip');
  if (!prefixStrip) return;
  var aiResultMode = getCellPrefixAiMode(cell);
  if (!aiResultMode) return;
  var cellId =
    cell.dataset && cell.dataset.cellId ? String(cell.dataset.cellId || '').toUpperCase() : '';
  var channelBinding =
    cellId && typeof app.getCellChannelBinding === 'function'
      ? app.getCellChannelBinding(cellId)
      : null;
  var wrapper = document.createElement('div');
  wrapper.innerHTML = buildCellPrefixMenuMarkup(app, {
    aiResultMode: aiResultMode,
    channelId:
      channelBinding && channelBinding.id ? String(channelBinding.id || '') : '',
    channelLabel:
      channelBinding && channelBinding.label
        ? String(channelBinding.label || '')
        : '',
    channelBindingMode:
      channelBinding && channelBinding.mode
        ? String(channelBinding.mode || '')
        : '',
  });
  var nextMenu = wrapper.firstElementChild;
  if (!nextMenu) return;
  var currentMenu = prefixStrip.querySelector('.cell-prefix-menu');
  if (currentMenu && currentMenu.parentNode === prefixStrip) {
    prefixStrip.replaceChild(nextMenu, currentMenu);
    return;
  }
  prefixStrip.appendChild(nextMenu);
}

export function buildCellPrefixMenuMarkup(app, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var currentMode = String(opts.aiResultMode || 'value');
  var currentChannelId = String(opts.channelId || '').trim();
  var currentChannelLabel = String(opts.channelLabel || '').trim().toLowerCase();
  var currentChannelBindingMode = String(opts.channelBindingMode || '').trim().toLowerCase();
  var availableChannels = Array.isArray(app && app.availableChannels)
    ? app.availableChannels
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
    availableChannels = availableChannels.concat([
      {
        id: currentChannelId,
        label: currentChannelLabel,
      },
    ]);
  }

  var resultSection =
    "<div class='cell-prefix-menu-section'>" +
    "<div class='cell-prefix-menu-title'>Result type</div>" +
    "<div class='cell-prefix-menu-options'>" +
    ['table', 'list', 'value']
      .map(function (mode) {
        var label = mode === 'table' ? 'Table' : mode === 'list' ? 'List' : 'Value';
        return (
          "<button type='button' class='cell-prefix-menu-chip" +
          (currentMode === mode ? ' is-active' : '') +
          "' data-prefix-menu-action='ai-result' data-ai-result-mode='" +
          mode +
          "'>" +
          label +
          '</button>'
        );
      })
      .join('') +
    '</div>' +
    '</div>';

  var channelRows = availableChannels.length
    ? availableChannels
        .map(function (channel) {
          var label = String(channel && channel.label ? channel.label : '').trim();
          if (!label) return '';
          var normalized = label.toLowerCase();
          return (
            "<div class='cell-prefix-menu-channel-row'>" +
            "<div class='cell-prefix-menu-channel-label'>" +
            escapeHtml(label) +
            '</div>' +
            "<div class='cell-prefix-menu-channel-actions'>" +
            "<button type='button' class='cell-prefix-menu-subchip" +
            (((currentChannelId && String(channel.id || '') === currentChannelId) ||
              currentChannelLabel === normalized) &&
            currentChannelBindingMode === 'incoming'
              ? ' is-active'
              : '') +
            "' data-prefix-menu-action='channel' data-channel-id='" +
            escapeHtml(String(channel && channel.id ? channel.id : '')) +
            "' data-channel-mode='incoming'>Incoming</button>" +
            "<button type='button' class='cell-prefix-menu-subchip" +
            (((currentChannelId && String(channel.id || '') === currentChannelId) ||
              currentChannelLabel === normalized) &&
            currentChannelBindingMode === 'send'
              ? ' is-active'
              : '') +
            "' data-prefix-menu-action='channel' data-channel-id='" +
            escapeHtml(String(channel && channel.id ? channel.id : '')) +
            "' data-channel-mode='send'>Send</button>" +
            '</div>' +
            '</div>'
          );
        })
        .join('')
    : "<div class='cell-prefix-menu-empty'>No channels configured</div>";

  var channelSection =
    "<div class='cell-prefix-menu-section'>" +
    "<div class='cell-prefix-menu-title'>Channel</div>" +
    "<div class='cell-prefix-menu-channel-list'>" +
    channelRows +
    '</div>' +
    '</div>';

  return "<div class='cell-prefix-menu'>" + resultSection + channelSection + '</div>';
}

export function setupCellPrefixMenus(app) {
  if (!app || !app.tableWrap || app.handleCellPrefixMenuClick) return;
  app.prefixMenuHoverTimer = null;
  app.prefixMenuOpenCell = null;

  function clearPrefixMenuHoverTimer() {
    if (!app.prefixMenuHoverTimer) return;
    clearTimeout(app.prefixMenuHoverTimer);
    app.prefixMenuHoverTimer = null;
  }

  function closeOpenPrefixMenu() {
    clearPrefixMenuHoverTimer();
    if (!app.prefixMenuOpenCell) return;
    app.prefixMenuOpenCell.classList.remove('prefix-menu-open');
    app.prefixMenuOpenCell = null;
  }

  function openPrefixMenu(cell) {
    if (!cell) return;
    clearPrefixMenuHoverTimer();
    refreshPrefixMenuMarkupForCell(app, cell);
    if (app.prefixMenuOpenCell && app.prefixMenuOpenCell !== cell) {
      app.prefixMenuOpenCell.classList.remove('prefix-menu-open');
    }
    app.prefixMenuOpenCell = cell;
    cell.classList.add('prefix-menu-open');
  }

  app.handleCellPrefixMenuMouseOver = function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var prefixScope = target.closest('.cell-prefix-strip, .cell-prefix-menu');
    if (!prefixScope) return;
    var cell = prefixScope.closest('td[data-cell-id]');
    if (!cell) return;
    clearPrefixMenuHoverTimer();
    app.prefixMenuHoverTimer = setTimeout(function () {
      openPrefixMenu(cell);
    }, 300);
  };

  app.handleCellPrefixMenuMouseOut = function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var prefixScope = target.closest('.cell-prefix-strip, .cell-prefix-menu');
    if (!prefixScope) return;
    var related = event.relatedTarget;
    if (
      related &&
      related.closest &&
      related.closest('.cell-prefix-strip, .cell-prefix-menu')
    ) {
      return;
    }
    clearPrefixMenuHoverTimer();
    app.prefixMenuHoverTimer = setTimeout(function () {
      closeOpenPrefixMenu();
    }, 120);
  };

  app.handleCellPrefixMenuClick = function (event) {
    var actionButton =
      event.target && event.target.closest
        ? event.target.closest('.cell-prefix-menu-chip, .cell-prefix-menu-subchip')
        : null;
    if (!actionButton) return;
    var cell = actionButton.closest ? actionButton.closest('td[data-cell-id]') : null;
    var cellId = String(cell && cell.dataset && cell.dataset.cellId ? cell.dataset.cellId : '').toUpperCase();
    if (!cellId) return;
    var input =
      typeof app.getCellInput === 'function' ? app.getCellInput(cellId) : app.inputById[cellId];
    if (input && typeof app.setActiveInput === 'function') {
      app.setActiveInput(input);
    }
    var action = String(actionButton.getAttribute('data-prefix-menu-action') || '');
    if (action === 'ai-result' && typeof app.applyAIResultMode === 'function') {
      app.applyAIResultMode(
        String(actionButton.getAttribute('data-ai-result-mode') || 'value'),
      );
      closeOpenPrefixMenu();
      return;
    }
    if (
      action === 'channel' &&
      typeof app.applyChannelBindingSelection === 'function'
    ) {
      app.applyChannelBindingSelection(
        String(actionButton.getAttribute('data-channel-id') || ''),
        String(actionButton.getAttribute('data-channel-mode') || 'incoming'),
      );
      closeOpenPrefixMenu();
    }
  };
  app.handleCellPrefixMenuDocumentPointerDown = function (event) {
    var target = event.target;
    if (
      target &&
      target.closest &&
      target.closest('.cell-prefix-strip, .cell-prefix-menu')
    ) {
      return;
    }
    closeOpenPrefixMenu();
  };
  app.tableWrap.addEventListener('mouseover', app.handleCellPrefixMenuMouseOver);
  app.tableWrap.addEventListener('mouseout', app.handleCellPrefixMenuMouseOut);
  app.tableWrap.addEventListener('click', app.handleCellPrefixMenuClick);
  document.addEventListener('pointerdown', app.handleCellPrefixMenuDocumentPointerDown);
}

export function cleanupCellPrefixMenus(app) {
  if (!app || !app.tableWrap) return;
  if (app.prefixMenuHoverTimer) {
    clearTimeout(app.prefixMenuHoverTimer);
    app.prefixMenuHoverTimer = null;
  }
  if (app.prefixMenuOpenCell) {
    app.prefixMenuOpenCell.classList.remove('prefix-menu-open');
    app.prefixMenuOpenCell = null;
  }
  if (app.handleCellPrefixMenuMouseOver) {
    app.tableWrap.removeEventListener('mouseover', app.handleCellPrefixMenuMouseOver);
    app.handleCellPrefixMenuMouseOver = null;
  }
  if (app.handleCellPrefixMenuMouseOut) {
    app.tableWrap.removeEventListener('mouseout', app.handleCellPrefixMenuMouseOut);
    app.handleCellPrefixMenuMouseOut = null;
  }
  if (app.handleCellPrefixMenuClick) {
    app.tableWrap.removeEventListener('click', app.handleCellPrefixMenuClick);
    app.handleCellPrefixMenuClick = null;
  }
  if (app.handleCellPrefixMenuDocumentPointerDown) {
    document.removeEventListener(
      'pointerdown',
      app.handleCellPrefixMenuDocumentPointerDown,
    );
    app.handleCellPrefixMenuDocumentPointerDown = null;
  }
}
