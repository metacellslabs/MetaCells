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
  void app;
}

export function cleanupCellPrefixMenus(app) {
  void app;
}
