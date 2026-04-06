import { parseChannelSendCommand } from '../../../api/channels/commands.js';
import { describeCellSchedule } from '../../../lib/cell-schedule.js';
import { rpc } from '../../../../lib/rpc-client.js';

function parseCellId(cellId) {
  var match = /^([A-Za-z]+)([0-9]+)$/.exec(String(cellId || '').toUpperCase());
  if (!match) return null;
  var col = 0;
  for (var i = 0; i < match[1].length; i += 1) {
    col = col * 26 + (match[1].charCodeAt(i) - 64);
  }
  return {
    col: col,
    row: parseInt(match[2], 10) || 0,
  };
}

function getSheetName(app, sheetId) {
  var tabs = Array.isArray(app.tabs) ? app.tabs : [];
  for (var i = 0; i < tabs.length; i += 1) {
    if (tabs[i] && String(tabs[i].id || '') === String(sheetId || '')) {
      return String(tabs[i].name || sheetId || '');
    }
  }
  return String(sheetId || '');
}

function normalizeRawForCommand(rawValue) {
  var raw = String(rawValue == null ? '' : rawValue).trim();
  if (raw.charAt(0) === '>') raw = raw.substring(1).trim();
  return raw;
}

function getChannelSpec(app, rawValue) {
  var raw = String(rawValue == null ? '' : rawValue);
  var normalized = normalizeRawForCommand(raw);
  var bareLogMatch = /^\s*\/([A-Za-z][A-Za-z0-9_-]*)\s*$/.exec(raw);
  if (bareLogMatch && bareLogMatch[1]) {
    return {
      kind: 'feed',
      label: String(bareLogMatch[1] || '').trim().toLowerCase(),
      labels: [String(bareLogMatch[1] || '').trim().toLowerCase()],
    };
  }
  var sendCommand = parseChannelSendCommand(normalized);
  if (sendCommand && sendCommand.label) {
    return {
      kind: 'command',
      label: String(sendCommand.label || '').trim().toLowerCase(),
    };
  }
  if (
    app.formulaEngine &&
    typeof app.formulaEngine.parseChannelFeedPromptSpec === 'function'
  ) {
    var feed = app.formulaEngine.parseChannelFeedPromptSpec(raw);
    if (feed && Array.isArray(feed.labels) && feed.labels.length) {
      return {
        kind: 'feed',
        label: String(feed.labels[0] || '').trim().toLowerCase(),
        labels: feed.labels.slice(),
      };
    }
  }
  return null;
}

function getTrackerEntries(app) {
  var refs =
    app.storage && typeof app.storage.listAllCellIds === 'function'
      ? app.storage.listAllCellIds()
      : [];
  var entries = [];

  for (var i = 0; i < refs.length; i += 1) {
    var ref = refs[i];
    if (!ref || typeof ref !== 'object') continue;
    var sheetId = String(ref.sheetId || '');
    var cellId = String(ref.cellId || '').toUpperCase();
    if (!sheetId || !cellId) continue;
    var raw = String(app.storage.getCellValue(sheetId, cellId) || '');
    var schedule = app.storage.getCellSchedule(sheetId, cellId);
    var channelSpec = getChannelSpec(app, raw);
    var virtualFormulaDefinition =
      app.formulaEngine &&
      typeof app.formulaEngine.parseNewFormulaDefinitionSource === 'function'
        ? app.formulaEngine.parseNewFormulaDefinitionSource(sheetId, cellId, raw)
        : null;
    if (!schedule && !channelSpec && !virtualFormulaDefinition) continue;
    var parsed = parseCellId(cellId) || { row: 0, col: 0 };
    var tags = [];
    if (channelSpec) {
      tags.push(
        channelSpec.kind === 'feed'
          ? `channel /${channelSpec.label}`
          : `command /${channelSpec.label}`,
      );
    }
    if (schedule) {
      tags.push(describeCellSchedule(schedule));
    }
    if (virtualFormulaDefinition) {
      tags.push('virtual formula');
      if (virtualFormulaDefinition.output && virtualFormulaDefinition.output.kind) {
        tags.push(String(virtualFormulaDefinition.output.kind));
      }
    }
    entries.push({
      sheetId: sheetId,
      sheetName: getSheetName(app, sheetId),
      cellId: cellId,
      raw: raw,
      schedule: schedule,
      channelSpec: channelSpec,
      virtualFormulaDefinition: virtualFormulaDefinition,
      tags: tags,
      row: parsed.row,
      col: parsed.col,
    });
  }

  var tabOrder = {};
  var tabs = Array.isArray(app.tabs) ? app.tabs : [];
  for (var t = 0; t < tabs.length; t += 1) {
    if (!tabs[t]) continue;
    tabOrder[String(tabs[t].id || '')] = t;
  }

  entries.sort(function (a, b) {
    var tabA = Object.prototype.hasOwnProperty.call(tabOrder, a.sheetId)
      ? tabOrder[a.sheetId]
      : 9999;
    var tabB = Object.prototype.hasOwnProperty.call(tabOrder, b.sheetId)
      ? tabOrder[b.sheetId]
      : 9999;
    if (tabA !== tabB) return tabA - tabB;
    if (a.row !== b.row) return a.row - b.row;
    return a.col - b.col;
  });

  return entries;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildTrackerItemMarkup(entry, isActive) {
  var title = entry.virtualFormulaDefinition
    ? String(entry.virtualFormulaDefinition.name || entry.cellId || '')
    : String(entry.cellId || '');
  var subtitle = entry.virtualFormulaDefinition
    ? String(entry.virtualFormulaDefinition.description || '').trim() ||
      (entry.sheetName + '!' + entry.cellId)
    : String(entry.raw || '').trim() || entry.sheetName + '!' + entry.cellId;
  var tagMarkup = (Array.isArray(entry.tags) ? entry.tags : [])
    .map(function (tag) {
      return "<span class='formula-tracker-tag'>" + escapeHtml(tag) + '</span>';
    })
    .join('');
  var actionsMarkup = entry.virtualFormulaDefinition
    ? "<div class='formula-tracker-actions'>" +
      "<button type='button' class='formula-tracker-action' data-action='export-package'>Export package</button>" +
      "<button type='button' class='formula-tracker-action' data-action='publish-hub'>Publish to Hub</button>" +
      '</div>'
    : '';
  return (
    "<button type='button' class='formula-tracker-item" +
    (isActive ? ' active' : '') +
    "' data-sheet-id='" +
    escapeHtml(entry.sheetId) +
    "' data-cell-id='" +
    escapeHtml(entry.cellId) +
    "'>" +
    "<span class='formula-tracker-item-title'>" +
    escapeHtml(title) +
    '</span>' +
    "<span class='formula-tracker-item-subtitle'>" +
    escapeHtml(subtitle) +
    '</span>' +
    (tagMarkup
      ? "<span class='formula-tracker-item-tags'>" + tagMarkup + '</span>'
      : '') +
    actionsMarkup +
    '</button>'
  );
}

function buildTrackerImportMarkup() {
  return (
    "<button type='button' class='formula-tracker-import' data-action='import-hub'>" +
    "<span class='formula-tracker-import-title'>Import formula from Hub</span>" +
    "<span class='formula-tracker-import-subtitle'>Search published formula packages and install simple ones directly.</span>" +
    '</button>'
  );
}

function buildTrackerNoticeMarkup(app) {
  var notice =
    app && app.formulaTrackerNotice && typeof app.formulaTrackerNotice === 'object'
      ? app.formulaTrackerNotice
      : null;
  if (!notice || !String(notice.message || '').trim()) return '';
  return (
    "<div class='formula-tracker-notice is-" +
    escapeHtml(String(notice.kind || 'info').toLowerCase()) +
    "'>" +
    escapeHtml(String(notice.message || '').trim()) +
    '</div>'
  );
}

function renderTrackerEntries(app) {
  var entries = getTrackerEntries(app);
  app.formulaTrackerEntries = entries;
  if (
    !app.useReactShellControls &&
    app.formulaTrackerPanelList
  ) {
    if (!entries.length) {
      app.formulaTrackerPanelList.innerHTML =
        buildTrackerImportMarkup() +
        buildTrackerNoticeMarkup(app) +
        "<div class='formula-tracker-empty'>No tracked formulas, channels, or schedules.</div>";
    } else {
      var activeSheetId =
        typeof app.getVisibleSheetId === 'function'
          ? String(app.getVisibleSheetId() || '')
          : String(app.activeSheetId || '');
      var activeCellId =
        typeof app.getSelectionActiveCellId === 'function'
          ? String(app.getSelectionActiveCellId() || '')
          : String(app.activeCellId || '');
      app.formulaTrackerPanelList.innerHTML =
        buildTrackerImportMarkup() +
        buildTrackerNoticeMarkup(app) +
        entries
          .map(function (entry) {
            return buildTrackerItemMarkup(
              entry,
              String(entry.sheetId || '') === activeSheetId &&
                String(entry.cellId || '') === activeCellId,
            );
          })
          .join('');
    }
  }
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

function navigateToTrackerEntry(app, sheetId, cellId) {
  if (!app) return;
  var normalizedSheetId = String(sheetId || '');
  var normalizedCellId = String(cellId || '').toUpperCase();
  if (!normalizedSheetId || !normalizedCellId) return;
  if (typeof app.switchToSheet === 'function') {
    app.switchToSheet(normalizedSheetId);
  }
  var targetInput =
    typeof app.getCellInput === 'function'
      ? app.getCellInput(normalizedCellId)
      : app.inputById && app.inputById[normalizedCellId];
  if (targetInput && typeof app.setActiveInput === 'function') {
    app.setActiveInput(targetInput);
    if (typeof targetInput.focus === 'function') targetInput.focus();
  }
}

function setTrackerNotice(app, kind, message) {
  if (!app) return;
  app.formulaTrackerNotice = {
    kind: String(kind || 'info'),
    message: String(message || '').trim(),
    updatedAt: Date.now(),
  };
  if (typeof app.publishUiState === 'function') app.publishUiState();
}

async function exportRuntimeVirtualFormulaEntry(app, sheetId, cellId) {
  var pkg = await rpc(
    'sheets.exportRuntimeVirtualFormulaPackage',
    String(app.sheetDocumentId || ''),
    String(sheetId || ''),
    String(cellId || '').toUpperCase(),
  );
  app.formulaTrackerLastExportedPackage = pkg;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(JSON.stringify(pkg, null, 2));
      setTrackerNotice(app, 'success', 'Formula package copied to clipboard');
    } else {
      setTrackerNotice(app, 'success', 'Formula package exported in memory');
    }
  } catch (_error) {
    setTrackerNotice(app, 'success', 'Formula package exported in memory');
  }
  return pkg;
}

async function publishRuntimeVirtualFormulaEntry(app, sheetId, cellId) {
  var pkg = await exportRuntimeVirtualFormulaEntry(app, sheetId, cellId);
  var manifest = pkg && typeof pkg === 'object' ? pkg.manifest || {} : {};
  var defaultTitle = String(manifest.title || manifest.id || cellId || '').trim();
  var title = window.prompt('Hub title', defaultTitle);
  if (title == null) return null;
  title = String(title || '').trim();
  if (!title) return null;
  var description = window.prompt(
    'Hub description',
    'Virtual formula package exported from the current workbook.',
  );
  if (description == null) return null;
  description = String(description || '').trim();
  if (!description) return null;
  var tagsText = window.prompt(
    'Hub tags (comma separated)',
    Array.isArray(manifest.tags) ? manifest.tags.join(', ') : 'virtual-formula',
  );
  if (tagsText == null) return null;
  var tags = String(tagsText || '')
    .split(',')
    .map(function (item) {
      return String(item || '').trim();
    })
    .filter(Boolean);
  var result = await rpc('hub.publishVirtualFormulaPackage', {
    package: pkg,
    title: title,
    description: description,
    tags: tags,
    images: [],
  });
  setTrackerNotice(
    app,
    'success',
    'Published to Hub: ' + String(result && result.slug ? result.slug : title),
  );
  return result;
}

async function importVirtualFormulaFromHub(app) {
  var query = window.prompt('Search Hub formulas', '');
  if (query == null) return null;
  query = String(query || '').trim();
  var matches = await rpc('hub.listMarketplaceVirtualFormulas', query);
  if (!Array.isArray(matches) || !matches.length) {
    setTrackerNotice(app, 'info', 'No matching Hub formulas found');
    return null;
  }

  var selected = null;
  if (matches.length === 1) {
    selected = matches[0];
  } else {
    var choice = window.prompt(
      'Choose formula number:\n' +
        matches
          .slice(0, 9)
          .map(function (item, index) {
            return String(index + 1) + '. ' + String(item.title || item.slug || item.id || '');
          })
          .join('\n'),
      '1',
    );
    if (choice == null) return null;
    var index = parseInt(choice, 10);
    if (isNaN(index) || index < 1 || index > Math.min(matches.length, 9)) {
      setTrackerNotice(app, 'error', 'Invalid formula selection');
      return null;
    }
    selected = matches[index - 1];
  }
  if (!selected) return null;

  var preview = await rpc('hub.importMarketplaceVirtualFormula', {
    solution: {
      id: String(selected.id || ''),
      slug: String(selected.slug || ''),
      title: String(selected.title || ''),
    },
  });
  var requirements =
    preview && preview.requirements && typeof preview.requirements === 'object'
      ? preview.requirements
      : {};
  var bindingRequirements = Array.isArray(requirements.bindingRequirements)
    ? requirements.bindingRequirements
    : [];
  var configurableCells = Array.isArray(requirements.configurableCells)
    ? requirements.configurableCells
    : [];
  var requiredConfigCount = configurableCells.filter(function (item) {
    return item && item.required === true && !Object.prototype.hasOwnProperty.call(item, 'defaultValue');
  }).length;

  if (!bindingRequirements.length && requiredConfigCount === 0) {
    var installed = await rpc('hub.importMarketplaceVirtualFormula', {
      solution: {
        id: String(selected.id || ''),
        slug: String(selected.slug || ''),
        title: String(selected.title || ''),
      },
      ownerId: 'local-runtime',
      bindingEntries: [],
      configurableCellOverrides: [],
    });
    setTrackerNotice(
      app,
      'success',
      'Installed Hub formula: ' +
        String(
          installed &&
            installed.definition &&
            installed.definition.definition &&
            installed.definition.definition.name
            ? installed.definition.definition.name
            : selected.title || selected.slug || selected.id || 'formula',
        ),
    );
    if (typeof app.refreshInstalledFormulaAutocompleteItems === 'function') {
      app.refreshInstalledFormulaAutocompleteItems();
    }
    return installed;
  }

  setTrackerNotice(
    app,
    'info',
    'Imported formula definition. Installation still needs ' +
      String(bindingRequirements.length) +
      ' binding(s) and ' +
      String(requiredConfigCount) +
      ' required configurable value(s).',
  );
  return preview;
}

function updatePanelOffset(app) {
  var assistantVisible = !!(app && app.assistantPanelOpen === true);
  app.formulaTrackerWithAssistantOffset = assistantVisible;
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

function ensureFormulaTrackerPanel(app) {
  if (app.formulaTrackerPanel) return app.formulaTrackerPanel;
  var panel = document.querySelector('.formula-tracker-panel');
  if (!panel) return null;
  app.formulaTrackerPanel = panel;
  app.formulaTrackerPanelList = panel.querySelector('.formula-tracker-list');
  return panel;
}

export function getFormulaTrackerUiState(app) {
  var entries = Array.isArray(app && app.formulaTrackerEntries)
    ? app.formulaTrackerEntries.slice()
    : [];
  var activeSheetId =
    app && typeof app.getVisibleSheetId === 'function'
      ? String(app.getVisibleSheetId() || '')
      : String((app && app.activeSheetId) || '');
  var activeCellId =
    app && typeof app.getSelectionActiveCellId === 'function'
      ? String(app.getSelectionActiveCellId() || '')
      : String((app && app.activeCellId) || '');
  return {
    open: !!(app && app.formulaTrackerOpen),
    withAssistantOffset: !!(app && app.formulaTrackerWithAssistantOffset),
    entries: entries,
    notice:
      app && app.formulaTrackerNotice && typeof app.formulaTrackerNotice === 'object'
        ? { ...app.formulaTrackerNotice }
        : null,
    activeSheetId: activeSheetId,
    activeCellId: activeCellId,
  };
}

export function setupFormulaTrackerPanel(app) {
  ensureFormulaTrackerPanel(app);
  app.formulaTrackerOpen = false;
  app.formulaTrackerEntries = Array.isArray(app.formulaTrackerEntries)
    ? app.formulaTrackerEntries
    : [];
  app.formulaTrackerWithAssistantOffset = false;
  app.formulaTrackerNotice =
    app.formulaTrackerNotice && typeof app.formulaTrackerNotice === 'object'
      ? app.formulaTrackerNotice
      : null;
  if (!app.useReactShellControls && app.formulaTrackerPanelList) {
    app.formulaTrackerPanelList.addEventListener('click', function (event) {
      var importButton =
        event.target && event.target.closest
          ? event.target.closest('.formula-tracker-import')
          : null;
      if (importButton) {
        event.preventDefault();
        importVirtualFormulaFromHub(app).catch(function (error) {
          setTrackerNotice(
            app,
            'error',
            error && error.message ? error.message : String(error),
          );
        });
        return;
      }
      var actionButton =
        event.target && event.target.closest
          ? event.target.closest('.formula-tracker-action')
          : null;
      var item =
        event.target && event.target.closest
          ? event.target.closest('.formula-tracker-item')
          : null;
      if (!item) return;
      var sheetId = String(item.getAttribute('data-sheet-id') || '');
      var cellId = String(item.getAttribute('data-cell-id') || '').toUpperCase();
      if (actionButton) {
        event.preventDefault();
        event.stopPropagation();
        var action = String(actionButton.getAttribute('data-action') || '');
        if (action === 'export-package') {
          exportRuntimeVirtualFormulaEntry(app, sheetId, cellId).catch(function (error) {
            setTrackerNotice(
              app,
              'error',
              error && error.message ? error.message : String(error),
            );
          });
          return;
        }
        if (action === 'publish-hub') {
          publishRuntimeVirtualFormulaEntry(app, sheetId, cellId).catch(function (error) {
            setTrackerNotice(
              app,
              'error',
              error && error.message ? error.message : String(error),
            );
          });
        }
        return;
      }
      event.preventDefault();
      navigateToTrackerEntry(app, sheetId, cellId);
    });
  }
  document.addEventListener('click', function (event) {
    if (!app.formulaTrackerOpen) return;
    if (
      app.formulaTrackerButton &&
      (event.target === app.formulaTrackerButton ||
        (app.formulaTrackerButton.contains &&
          app.formulaTrackerButton.contains(event.target)))
    ) {
      return;
    }
    if (
      app.formulaTrackerPanel &&
      app.formulaTrackerPanel.contains &&
      app.formulaTrackerPanel.contains(event.target)
    ) {
      return;
    }
    hideFormulaTrackerPanel(app);
  });
}

export function toggleFormulaTrackerPanel(app) {
  var panel = ensureFormulaTrackerPanel(app);
  if (!panel) return;
  if (app.formulaTrackerOpen) {
    hideFormulaTrackerPanel(app);
    return;
  }
  updatePanelOffset(app);
  renderTrackerEntries(app);
  app.formulaTrackerOpen = true;
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

export function hideFormulaTrackerPanel(app) {
  app.formulaTrackerOpen = false;
  if (app && typeof app.publishUiState === 'function') app.publishUiState();
}

export function refreshFormulaTrackerPanel(app) {
  if (!app.formulaTrackerOpen) return;
  updatePanelOffset(app);
  renderTrackerEntries(app);
}
