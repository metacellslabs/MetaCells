import { rpc } from '../../../../lib/rpc-client.js';
import { getVisibleAIFormulaPrompt } from './cell-render-model.js';
import { getAIResultMode } from '../../../lib/ai-formula.js';
import { writeClipboardText } from './browser-runtime.js';
import {
  getAttachmentLifecycle,
} from './cell-ui-projection-runtime.js';
import {
  CELL_STATUSES,
  getCellStatusName,
  normalizeCellStatusCode,
} from '../../../lib/cell-state.js';

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function getDocumentRevisionForDebug(app) {
  if (
    !app ||
    !app.storage ||
    !app.storage.storage ||
    typeof app.storage.storage.getDocumentRevision !== 'function'
  ) {
    return '';
  }
  try {
    return String(app.storage.storage.getDocumentRevision() || '');
  } catch (_error) {
    return '';
  }
}

function getActiveCellIdForDebug(app) {
  if (app && typeof app.getSelectionActiveCellId === 'function') {
    return String(app.getSelectionActiveCellId() || '').toUpperCase();
  }
  return String((app && app.activeCellId) || '').toUpperCase();
}

function getAnchorCellIdForDebug(app) {
  if (app && typeof app.getSelectionAnchorCellId === 'function') {
    return String(app.getSelectionAnchorCellId() || '').toUpperCase();
  }
  return String((app && app.selectionAnchorId) || '').toUpperCase();
}

function formatSelectionRangeForDebug(app) {
  if (!app || typeof app.getSelectionRange !== 'function') return '';
  var range = app.getSelectionRange();
  if (
    !range ||
    !Number.isFinite(range.startCol) ||
    !Number.isFinite(range.endCol) ||
    !Number.isFinite(range.startRow) ||
    !Number.isFinite(range.endRow)
  ) {
    return '';
  }
  if (typeof app.formatCellId !== 'function') return '';
  return (
    String(app.formatCellId(range.startCol, range.startRow) || '') +
    ':' +
    String(app.formatCellId(range.endCol, range.endRow) || '')
  );
}

function buildDebugSummaryLine(app, entries, syncState) {
  var selectedCellIds =
    app && typeof app.getSelectedCellIds === 'function'
      ? app.getSelectedCellIds()
      : [];
  var sourceKeys = Array.isArray(entries)
    ? entries.map(function (entry) {
        return String((entry && entry.sourceKey) || '');
      }).filter(Boolean)
    : [];
  return [
    'visibleSheetId=' + JSON.stringify(getVisibleSheetId(app)),
    'activeCellId=' + JSON.stringify(getActiveCellIdForDebug(app)),
    'anchorCellId=' + JSON.stringify(getAnchorCellIdForDebug(app)),
    'selectionRange=' + JSON.stringify(formatSelectionRangeForDebug(app)),
    'selectedCellIds=' + JSON.stringify(Array.isArray(selectedCellIds) ? selectedCellIds : []),
    'debugEntryCount=' + JSON.stringify(Number(Array.isArray(entries) ? entries.length : 0)),
    'entrySourceKeys=' + JSON.stringify(sourceKeys),
    'documentRevision=' + JSON.stringify(
      String(
        (syncState && syncState.documentRevision) || getDocumentRevisionForDebug(app) || '',
      ),
    ),
    'runtimeRevision=' + JSON.stringify(
      String((syncState && syncState.runtimeRevision) || (app && app.serverWorkbookRevision) || ''),
    ),
    'serverPushEnabled=' + JSON.stringify(!!(app && app.serverPushEventsEnabled)),
    'serverPushState=' + JSON.stringify(String((app && app.serverPushConnectionState) || '')),
  ].join('\t');
}

function getRenderedCellOutput(input) {
  if (!input || !input.parentElement) return null;
  var cell = input.parentElement;
  var directMatches = [];
  if (cell.children) {
    for (var i = 0; i < cell.children.length; i++) {
      var child = cell.children[i];
      if (
        child &&
        child.classList &&
        typeof child.classList.contains === 'function' &&
        child.classList.contains('cell-output')
      ) {
        directMatches.push(child);
      }
    }
  }
  for (var directIndex = 0; directIndex < directMatches.length; directIndex++) {
    var direct = directMatches[directIndex];
    if (String(direct.textContent || '').trim()) return direct;
  }
  if (directMatches.length) return directMatches[0];
  var shellOutputs =
    cell.querySelectorAll &&
    typeof cell.querySelectorAll === 'function'
      ? cell.querySelectorAll(':scope > .cell-react-shell .cell-output')
      : null;
  if (shellOutputs && typeof shellOutputs.length === 'number') {
    for (var shellIndex = 0; shellIndex < shellOutputs.length; shellIndex++) {
      var shellOutput = shellOutputs[shellIndex];
      if (String(shellOutput && shellOutput.textContent ? shellOutput.textContent : '').trim()) {
        return shellOutput;
      }
    }
    if (shellOutputs.length) return shellOutputs[0];
  }
  return null;
}

function countRenderedCellOutputs(input) {
  if (!input || !input.parentElement || !input.parentElement.querySelectorAll) return 0;
  try {
    return Number(input.parentElement.querySelectorAll('.cell-output').length || 0);
  } catch (_error) {
    return 0;
  }
}

function getNamedCellNamesForCell(app, sheetId, cellId) {
  if (!app || !app.storage || typeof app.storage.readNamedCells !== 'function') {
    return [];
  }
  var namedCells = app.storage.readNamedCells();
  var targetSheetId = String(sheetId || '');
  var targetCellId = String(cellId || '').toUpperCase();
  var names = [];
  for (var name in namedCells) {
    if (!Object.prototype.hasOwnProperty.call(namedCells, name)) continue;
    var ref = namedCells[name];
    if (!ref) continue;
    if (String(ref.sheetId || '') !== targetSheetId) continue;
    if (String(ref.cellId || '').toUpperCase() !== targetCellId) continue;
    names.push(String(name));
  }
  names.sort();
  return names;
}

function getMentionRefsForRaw(app, raw) {
  var text = String(raw == null ? '' : raw);
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.collectExplicitMentionTokens !== 'function'
  ) {
    return [];
  }
  try {
    var tokens = app.formulaEngine.collectExplicitMentionTokens(text);
    return (Array.isArray(tokens) ? tokens : [])
      .map(function (item) {
        return String(
          (item && (item.displayToken || item.token || item.cellId || item.sheetName)) ||
            '',
        ).trim();
      })
      .filter(Boolean);
  } catch (error) {
    return [];
  }
}

function getMentionTokensForRaw(app, raw) {
  var text = String(raw == null ? '' : raw);
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.collectExplicitMentionTokens !== 'function'
  ) {
    return [];
  }
  try {
    var tokens = app.formulaEngine.collectExplicitMentionTokens(text);
    return Array.isArray(tokens) ? tokens : [];
  } catch (error) {
    return [];
  }
}

function enumerateRegionCellIds(app, startCellId, endCellId) {
  if (
    !app ||
    !app.formulaEngine ||
    typeof app.formulaEngine.enumerateRegionCellIds !== 'function'
  ) {
    return [];
  }
  try {
    var ids = app.formulaEngine.enumerateRegionCellIds(startCellId, endCellId);
    return Array.isArray(ids) ? ids : [];
  } catch (error) {
    return [];
  }
}

function findSheetIdByMentionName(app, sheetName) {
  if (app && typeof app.findSheetIdByName === 'function') {
    return String(app.findSheetIdByName(sheetName) || '');
  }
  if (
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.findSheetIdByName === 'function'
  ) {
    return String(app.formulaEngine.findSheetIdByName(sheetName) || '');
  }
  return '';
}

function resolveNamedRefForDebug(app, token) {
  if (
    !app ||
    !app.storage ||
    typeof app.storage.resolveNamedCell !== 'function' ||
    !token
  ) {
    return null;
  }
  try {
    return app.storage.resolveNamedCell(token) || null;
  } catch (error) {
    return null;
  }
}

function resolveMentionTokenSourceKeys(app, currentSheetId, mention) {
  var token = mention && typeof mention === 'object' ? mention : null;
  var sheetId = String(currentSheetId || '');
  if (!token) return [];

  if (token.kind === 'sheet-cell') {
    var refSheetId = findSheetIdByMentionName(app, token.sheetName);
    return refSheetId && token.cellId
      ? [refSheetId + ':' + String(token.cellId || '').toUpperCase()]
      : [];
  }

  if (token.kind === 'cell') {
    return token.cellId ? [sheetId + ':' + String(token.cellId || '').toUpperCase()] : [];
  }

  if (token.kind === 'sheet-region') {
    var rangeSheetId = findSheetIdByMentionName(app, token.sheetName);
    var rangeIds =
      rangeSheetId && token.startCellId && token.endCellId
        ? enumerateRegionCellIds(app, token.startCellId, token.endCellId)
        : [];
    return rangeIds.map(function (cellId) {
      return rangeSheetId + ':' + String(cellId || '').toUpperCase();
    });
  }

  if (token.kind === 'region') {
    var regionIds =
      token.startCellId && token.endCellId
        ? enumerateRegionCellIds(app, token.startCellId, token.endCellId)
        : [];
    return regionIds.map(function (cellId) {
      return sheetId + ':' + String(cellId || '').toUpperCase();
    });
  }

  if (token.kind === 'plain') {
    if (
      app &&
      app.formulaEngine &&
      typeof app.formulaEngine.isExistingCellId === 'function' &&
      app.formulaEngine.isExistingCellId(token.token)
    ) {
      return [sheetId + ':' + String(token.token || '').toUpperCase()];
    }
    var named = resolveNamedRefForDebug(app, token.token);
    if (!named || !named.sheetId) return [];
    if (named.startCellId && named.endCellId) {
      return enumerateRegionCellIds(app, named.startCellId, named.endCellId).map(
        function (cellId) {
          return String(named.sheetId || '') + ':' + String(cellId || '').toUpperCase();
        },
      );
    }
    return named.cellId
      ? [String(named.sheetId || '') + ':' + String(named.cellId || '').toUpperCase()]
      : [];
  }

  return [];
}

function addDebugSourceKey(results, seen, sourceKey) {
  var normalized = String(sourceKey || '');
  if (!normalized || seen[normalized]) return;
  seen[normalized] = true;
  results.push(normalized);
}

function collectStandardRefSourceKeys(app, currentSheetId, raw) {
  var text = String(raw == null ? '' : raw);
  var sheetId = String(currentSheetId || '');
  var results = [];
  var seen = Object.create(null);
  if (!text || text.charAt(0) !== '=') return results;

  text.replace(
    /(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+):([A-Za-z]+[0-9]+)/g,
    function (_, quoted, plain, startCellId, endCellId) {
      var refSheetId = findSheetIdByMentionName(app, quoted || plain || '');
      var ids = refSheetId
        ? enumerateRegionCellIds(app, startCellId, endCellId)
        : [];
      for (var i = 0; i < ids.length; i++) {
        addDebugSourceKey(
          results,
          seen,
          refSheetId + ':' + String(ids[i] || '').toUpperCase(),
        );
      }
      return _;
    },
  );

  text.replace(/([A-Za-z]+[0-9]+):([A-Za-z]+[0-9]+)/g, function (_, startCellId, endCellId) {
    var ids = enumerateRegionCellIds(app, startCellId, endCellId);
    for (var i = 0; i < ids.length; i++) {
      addDebugSourceKey(
        results,
        seen,
        sheetId + ':' + String(ids[i] || '').toUpperCase(),
      );
    }
    return _;
  });

  text.replace(
    /(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)/g,
    function (_, quoted, plain, cellId) {
      var refSheetId = findSheetIdByMentionName(app, quoted || plain || '');
      if (refSheetId) {
        addDebugSourceKey(
          results,
          seen,
          refSheetId + ':' + String(cellId || '').toUpperCase(),
        );
      }
      return _;
    },
  );

  text.replace(/\b([A-Za-z]+[0-9]+)\b/g, function (_, cellId) {
    addDebugSourceKey(
      results,
      seen,
      sheetId + ':' + String(cellId || '').toUpperCase(),
    );
    return _;
  });

  return results;
}

function parseDependencySourceKeyForDebug(sourceKey) {
  var normalized = String(sourceKey || '');
  var separatorIndex = normalized.indexOf(':');
  if (separatorIndex === -1) return null;
  return {
    sheetId: normalized.slice(0, separatorIndex),
    cellId: normalized.slice(separatorIndex + 1).toUpperCase(),
  };
}

export function collectCellDebugSourceKeysForReport(app, sheetId, cellId, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var targetSheetId = String(sheetId || getVisibleSheetId(app) || '');
  var targetCellId = String(cellId || '').toUpperCase();
  var limit = Math.max(1, Math.min(Number(opts.limit || 80) || 80, 200));
  var results = [];
  var seen = Object.create(null);
  var add = function (sourceKey, role) {
    if (results.length >= limit) return;
    var parsed = parseDependencySourceKeyForDebug(sourceKey);
    if (!parsed || !parsed.sheetId || !parsed.cellId) return;
    var normalized = parsed.sheetId + ':' + parsed.cellId;
    if (seen[normalized]) {
      if (role && seen[normalized].roles.indexOf(role) === -1) {
        seen[normalized].roles.push(role);
      }
      return;
    }
    var entry = {
      sourceKey: normalized,
      sheetId: parsed.sheetId,
      cellId: parsed.cellId,
      roles: role ? [role] : [],
    };
    seen[normalized] = entry;
    results.push(entry);
  };
  var activeSourceKey = targetSheetId + ':' + targetCellId;
  add(activeSourceKey, 'active');

  var raw =
    app && app.storage && typeof app.storage.getCellValue === 'function'
      ? String(app.storage.getCellValue(targetSheetId, targetCellId) || '')
      : '';
  var mentionTokens = getMentionTokensForRaw(app, raw);
  for (var i = 0; i < mentionTokens.length; i++) {
    var mentionKeys = resolveMentionTokenSourceKeys(
      app,
      targetSheetId,
      mentionTokens[i],
    );
    for (var j = 0; j < mentionKeys.length; j++) add(mentionKeys[j], 'mentioned');
  }
  var standardKeys = collectStandardRefSourceKeys(app, targetSheetId, raw);
  for (var k = 0; k < standardKeys.length; k++) add(standardKeys[k], 'mentioned');

  if (
    app &&
    app.formulaEngine &&
    typeof app.formulaEngine.collectCellDependencies === 'function'
  ) {
    try {
      var deps = app.formulaEngine.collectCellDependencies(targetSheetId, targetCellId);
      deps = Array.isArray(deps) ? deps : [];
      for (var d = 0; d < deps.length; d++) {
        var dep = deps[d] && typeof deps[d] === 'object' ? deps[d] : null;
        if (!dep || dep.kind !== 'cell') continue;
        add(
          String(dep.sheetId || targetSheetId) +
            ':' +
            String(dep.cellId || '').toUpperCase(),
          'mentioned',
        );
      }
    } catch (_error) {}
  }

  if (
    app &&
    typeof app.getTransitiveDependentSourceKeysForCell === 'function' &&
    opts.includeDependents !== false
  ) {
    var dependents = app.getTransitiveDependentSourceKeysForCell(
      targetSheetId,
      targetCellId,
    );
    dependents = Array.isArray(dependents) ? dependents : [];
    for (var out = 0; out < dependents.length; out++) {
      add(dependents[out], 'dependent');
    }
  }

  return results;
}

function formatDebugAddress(currentSheetId, sheetId, cellId) {
  var normalizedSheetId = String(sheetId || '');
  var normalizedCellId = String(cellId || '').toUpperCase();
  if (!normalizedSheetId || normalizedSheetId === String(currentSheetId || '')) {
    return normalizedCellId;
  }
  return normalizedSheetId + '!' + normalizedCellId;
}

function getCellVersionInfoForDebug(app, sheetId, cellId) {
  if (!app || !app.storage || typeof app.storage.getCellVersionInfo !== 'function') {
    return {
      sourceVersion: 0,
      computedVersion: 0,
      dependencyVersion: 0,
      dependencySignature: '',
    };
  }
  try {
    return (
      app.storage.getCellVersionInfo(sheetId, cellId) || {
        sourceVersion: 0,
        computedVersion: 0,
        dependencyVersion: 0,
        dependencySignature: '',
      }
    );
  } catch (_error) {
    return {
      sourceVersion: 0,
      computedVersion: 0,
      dependencyVersion: 0,
      dependencySignature: '',
    };
  }
}

function getGeneratedCountForDebug(app, sheetId, cellId) {
  if (
    !app ||
    !app.storage ||
    typeof app.storage.listGeneratedCellsBySource !== 'function'
  ) {
    return 0;
  }
  try {
    var ids = app.storage.listGeneratedCellsBySource(sheetId, cellId);
    return Array.isArray(ids) ? ids.length : 0;
  } catch (_error) {
    return 0;
  }
}

function getAttachmentMetaForDebug(app, raw) {
  if (!app || typeof app.parseAttachmentSource !== 'function') return null;
  try {
    var attachment = app.parseAttachmentSource(raw);
    if (!attachment || typeof attachment !== 'object') return null;
    return {
      name: String(attachment.name || ''),
      type: String(attachment.type || ''),
      lifecycle: getAttachmentLifecycle(attachment),
      binaryArtifactId: String(attachment.binaryArtifactId || ''),
      contentArtifactId: String(attachment.contentArtifactId || ''),
      downloadUrl: String(attachment.downloadUrl || ''),
      previewUrl: String(attachment.previewUrl || ''),
    };
  } catch (_error) {
    return null;
  }
}

function getCellMetaForDebug(app, sheetId, cellId) {
  if (!app || !app.storage || typeof app.storage.getCellMeta !== 'function') {
    return null;
  }
  try {
    return app.storage.getCellMeta(String(sheetId || ''), String(cellId || '').toUpperCase());
  } catch (_error) {
    return null;
  }
}

function getCellDependenciesForDebug(app, sheetId, cellId) {
  if (!app || !app.storage || typeof app.storage.getCellDependencies !== 'function') {
    return [];
  }
  try {
    var deps = app.storage.getCellDependencies(
      String(sheetId || ''),
      String(cellId || '').toUpperCase(),
    );
    var cells = Array.isArray(deps && deps.cells) ? deps.cells : [];
    return cells
      .map(function (item) {
        var dep = item && typeof item === 'object' ? item : null;
        if (!dep) return '';
        return formatDebugAddress(
          sheetId,
          String(dep.sheetId || ''),
          String(dep.cellId || '').toUpperCase(),
        );
      })
      .filter(Boolean);
  } catch (_error) {
    return [];
  }
}

function getCellDependentsForDebug(app, sheetId, cellId) {
  if (!app || typeof app.getTransitiveDependentSourceKeysForCell !== 'function') {
    return [];
  }
  try {
    var keys = app.getTransitiveDependentSourceKeysForCell(
      String(sheetId || ''),
      String(cellId || '').toUpperCase(),
    );
    return (Array.isArray(keys) ? keys : [])
      .map(function (sourceKey) {
        var parsed = parseDependencySourceKeyForDebug(sourceKey);
        if (!parsed) return '';
        return formatDebugAddress(
          sheetId,
          parsed.sheetId,
          parsed.cellId,
        );
      })
      .filter(Boolean);
  } catch (_error) {
    return [];
  }
}

function serializeDebugEntryData(data) {
  var entry = data && typeof data === 'object' ? data : {};
  return [
    'address=' + String(entry.address || ''),
    'name=' + String(entry.name || ''),
    'aiResultMode=' + JSON.stringify(String(entry.aiResultMode || '')),
    'userPrompt=' + JSON.stringify(String(entry.userPrompt || '')),
    'serializedShortcut=' + JSON.stringify(entry.serializedShortcut === true),
    'formula=' + JSON.stringify(String(entry.formula || '')),
    'cellState=' + JSON.stringify(String(entry.cellState || '')),
    'errorHint=' + JSON.stringify(String(entry.errorHint || '')),
    'generatedBy=' + JSON.stringify(String(entry.generatedBy || '')),
    'displayValue=' + JSON.stringify(String(entry.displayValue || '')),
    'value=' + JSON.stringify(String(entry.value || '')),
    'computedValue=' + JSON.stringify(String(entry.computedValue || '')),
    'shownOutput=' + JSON.stringify(String(entry.shownOutput || '')),
    'shownHtml=' + JSON.stringify(String(entry.shownHtml || '')),
    'outputNodes=' + JSON.stringify(Number(entry.outputNodes || 0)),
    'mentionRefs=' + JSON.stringify(Array.isArray(entry.mentionRefs) ? entry.mentionRefs : []),
    'depsIn=' + JSON.stringify(Array.isArray(entry.depsIn) ? entry.depsIn : []),
    'depsOut=' + JSON.stringify(Array.isArray(entry.depsOut) ? entry.depsOut : []),
    'runtimeRevision=' + JSON.stringify(String(entry.runtimeRevision || '')),
    'serverPushEnabled=' + JSON.stringify(entry.serverPushEnabled === true),
    'serverPushState=' + JSON.stringify(String(entry.serverPushState || '')),
    'sourceVersion=' + JSON.stringify(Number(entry.sourceVersion || 0)),
    'computedVersion=' + JSON.stringify(Number(entry.computedVersion || 0)),
    'dependencyVersion=' + JSON.stringify(Number(entry.dependencyVersion || 0)),
    'dependencySignature=' + JSON.stringify(String(entry.dependencySignature || '')),
    'generatedCount=' + JSON.stringify(Number(entry.generatedCount || 0)),
    'attachmentMeta=' + JSON.stringify(entry.attachmentMeta || null),
  ].join('\t');
}

function normalizeVisibleDebugDisplay(app, raw, storedDisplay, meta) {
  var visiblePrompt = getVisibleAIFormulaPrompt(app, raw, meta);
  return visiblePrompt &&
    String(storedDisplay || '').trim() === String(raw || '').trim()
    ? visiblePrompt
    : String(storedDisplay || '');
}

function normalizeVisibleDebugOutput(display, computed, output) {
  var node = output && typeof output === 'object' ? output : null;
  var rawText = String(node && node.textContent != null ? node.textContent : '');
  var rawHtml = String(node && node.innerHTML != null ? node.innerHTML : '');
  var shownOutput = rawText;
  var shownHtml = rawHtml;
  var fallback = String(display || computed || '');
  if (!shownOutput.trim() && fallback) shownOutput = fallback;
  if (!shownHtml.trim() && fallback) shownHtml = fallback;
  return {
    shownOutput: shownOutput,
    shownHtml: shownHtml,
  };
}

function buildClientDebugEntryData(app, currentSheetId, sheetId, cellId) {
  var normalizedCellId = String(cellId || '').toUpperCase();
  var raw = String(app.storage.getCellValue(sheetId, normalizedCellId) || '');
  var cellMeta = getCellMetaForDebug(app, sheetId, normalizedCellId);
  var aiResultMode = String(getAIResultMode(raw, cellMeta) || '');
  var userPrompt = String(getVisibleAIFormulaPrompt(app, raw, cellMeta) || '');
  var storedDisplay = String(
    app.storage.getCellDisplayValue(sheetId, normalizedCellId) || '',
  );
  var display = normalizeVisibleDebugDisplay(app, raw, storedDisplay, cellMeta);
  var computed = String(app.storage.getCellComputedValue(sheetId, normalizedCellId) || '');
  var state = getCellStatusName(
    normalizeCellStatusCode(
      app.storage.getCellState(sheetId, normalizedCellId),
      CELL_STATUSES.EMPTY,
    ),
  );
  var errorHint = String(app.storage.getCellError(sheetId, normalizedCellId) || '');
  var generatedBy = String(app.storage.getGeneratedCellSource(sheetId, normalizedCellId) || '');
  var mountedInput =
    app &&
    typeof app.getCellInput === 'function' &&
    String(currentSheetId || '') === String(sheetId || '')
      ? app.getCellInput(normalizedCellId)
      : null;
  var output =
    mountedInput && mountedInput.parentElement
      ? getRenderedCellOutput(mountedInput)
      : null;
  var visibleOutput = normalizeVisibleDebugOutput(display, computed, output);
  var shownOutput = visibleOutput.shownOutput;
  var shownHtml = visibleOutput.shownHtml;
  var outputNodes = mountedInput ? countRenderedCellOutputs(mountedInput) : 0;
  var names = getNamedCellNamesForCell(app, sheetId, normalizedCellId);
  var mentionRefs = getMentionRefsForRaw(app, raw);
  var depsIn = getCellDependenciesForDebug(app, sheetId, normalizedCellId);
  var depsOut = getCellDependentsForDebug(app, sheetId, normalizedCellId);
  var versionInfo = getCellVersionInfoForDebug(app, sheetId, normalizedCellId);
  var generatedCount = getGeneratedCountForDebug(app, sheetId, normalizedCellId);
  var attachmentMeta = getAttachmentMetaForDebug(app, raw);
  return {
    address: formatDebugAddress(currentSheetId, sheetId, normalizedCellId),
    name: names.length ? names.join(',') : '',
    aiResultMode: aiResultMode,
    userPrompt: userPrompt,
    serializedShortcut: !!(aiResultMode && userPrompt && raw.trim() !== userPrompt.trim()),
    formula: raw,
    cellState: state,
    errorHint: errorHint,
    generatedBy: generatedBy,
    displayValue: display,
    value: display || computed,
    computedValue: computed,
    shownOutput: shownOutput,
    shownHtml: shownHtml,
    outputNodes: outputNodes,
    mentionRefs: mentionRefs,
    depsIn: depsIn,
    depsOut: depsOut,
    runtimeRevision: String(app.serverWorkbookRevision || ''),
    serverPushEnabled: app.serverPushEventsEnabled === true,
    serverPushState: String(app.serverPushConnectionState || ''),
    sourceVersion: Number(versionInfo.sourceVersion || 0),
    computedVersion: Number(versionInfo.computedVersion || 0),
    dependencyVersion: Number(versionInfo.dependencyVersion || 0),
    dependencySignature: String(versionInfo.dependencySignature || ''),
    generatedCount: generatedCount,
    attachmentMeta: attachmentMeta,
  };
}

function buildClientDebugEntryLine(app, currentSheetId, sheetId, cellId) {
  return serializeDebugEntryData(
    buildClientDebugEntryData(app, currentSheetId, sheetId, cellId),
  );
}

function normalizeDebugCellTargets(app, cellIds, sheetId) {
  var visibleSheetId = getVisibleSheetId(app);
  var targetSheetId = String(sheetId || visibleSheetId || '');
  var normalizedCellIds = Array.isArray(cellIds)
    ? cellIds
        .map(function (cellId) {
          return String(cellId || '').trim().toUpperCase();
        })
        .filter(Boolean)
    : [];
  return {
    visibleSheetId: visibleSheetId,
    targetSheetId: targetSheetId,
    cellIds: normalizedCellIds,
  };
}

function collectSelectedDebugEntries(app) {
  var ids = typeof app.getSelectedCellIds === 'function' ? app.getSelectedCellIds() : [];
  if (!ids.length) return [];
  var sheetId = getVisibleSheetId(app);
  var queue = ids.map(function (cellId) {
    return String(sheetId || '') + ':' + String(cellId || '').toUpperCase();
  });
  var seen = Object.create(null);
  var entries = [];

  while (queue.length) {
    var sourceKey = String(queue.shift() || '');
    if (!sourceKey || seen[sourceKey]) continue;
    seen[sourceKey] = true;
    var parsed = parseDependencySourceKeyForDebug(sourceKey);
    if (!parsed || !parsed.sheetId || !parsed.cellId) continue;
    entries.push({
      sourceKey: sourceKey,
      sheetId: parsed.sheetId,
      cellId: parsed.cellId,
      currentSheetId: sheetId,
    });
    var raw = String(app.storage.getCellValue(parsed.sheetId, parsed.cellId) || '');
    var tokens = getMentionTokensForRaw(app, raw);
    for (var i = 0; i < tokens.length; i++) {
      var sourceKeys = resolveMentionTokenSourceKeys(
        app,
        parsed.sheetId,
        tokens[i],
      );
      for (var j = 0; j < sourceKeys.length; j++) {
        var nextKey = String(sourceKeys[j] || '');
        if (!nextKey || seen[nextKey]) continue;
        queue.push(nextKey);
      }
    }
    var standardRefs = collectStandardRefSourceKeys(app, parsed.sheetId, raw);
    for (var k = 0; k < standardRefs.length; k++) {
      var refKey = String(standardRefs[k] || '');
      if (!refKey || seen[refKey]) continue;
      queue.push(refKey);
    }
  }
  return entries;
}

function getWorkbookCellRecordForDebug(workbook, sheetId, cellId) {
  var sourceWorkbook = workbook && typeof workbook === 'object' ? workbook : null;
  var sheets = sourceWorkbook && sourceWorkbook.sheets && typeof sourceWorkbook.sheets === 'object'
    ? sourceWorkbook.sheets
    : null;
  var sheet = sheets && sheets[sheetId] && typeof sheets[sheetId] === 'object'
    ? sheets[sheetId]
    : null;
  var cells = sheet && sheet.cells && typeof sheet.cells === 'object' ? sheet.cells : null;
  var cell = cells && cells[cellId] && typeof cells[cellId] === 'object' ? cells[cellId] : null;
  return cell || null;
}

function indexServerCellDebugStates(serverCells) {
  var items = Array.isArray(serverCells) ? serverCells : [];
  var map = Object.create(null);
  for (var i = 0; i < items.length; i++) {
    var item = items[i] && typeof items[i] === 'object' ? items[i] : null;
    if (!item) continue;
    var sheetId = String(item.sheetId || '').trim();
    var cellId = String(item.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) continue;
    map[sheetId + ':' + cellId] = item;
  }
  return map;
}

function getGeneratedCountForWorkbookDebug(workbook, sheetId, cellId) {
  var sourceWorkbook = workbook && typeof workbook === 'object' ? workbook : null;
  var sheets = sourceWorkbook && sourceWorkbook.sheets && typeof sourceWorkbook.sheets === 'object'
    ? sourceWorkbook.sheets
    : null;
  var sheet = sheets && sheets[sheetId] && typeof sheets[sheetId] === 'object'
    ? sheets[sheetId]
    : null;
  var cells = sheet && sheet.cells && typeof sheet.cells === 'object' ? sheet.cells : null;
  if (!cells) return 0;
  var normalizedCellId = String(cellId || '').toUpperCase();
  var count = 0;
  var ids = Object.keys(cells);
  for (var i = 0; i < ids.length; i++) {
    var record = cells[ids[i]];
    if (!record || typeof record !== 'object') continue;
    if (String(record.generatedBy || '').toUpperCase() === normalizedCellId) count += 1;
  }
  return count;
}

function buildServerDebugEntryData(
  app,
  currentSheetId,
  workbook,
  sheetId,
  cellId,
  syncState,
  serverCellState,
) {
  var normalizedCellId = String(cellId || '').toUpperCase();
  var serverState =
    serverCellState && typeof serverCellState === 'object' ? serverCellState : null;
  var rawRecord =
    serverState && serverState.rawRecord && typeof serverState.rawRecord === 'object'
      ? serverState.rawRecord
      : getWorkbookCellRecordForDebug(workbook, sheetId, normalizedCellId) || {};
  var effective =
    serverState && serverState.effective && typeof serverState.effective === 'object'
      ? serverState.effective
      : rawRecord;
  var raw = String(rawRecord.source || '');
  var aiResultMode = String(getAIResultMode(raw, rawRecord.meta || null) || '');
  var userPrompt = String(getVisibleAIFormulaPrompt(app, raw, rawRecord.meta || null) || '');
  var storedDisplay = String(effective.displayValue || rawRecord.displayValue || '');
  var computed = String(effective.value || rawRecord.value || '');
  var state = String(effective.state || rawRecord.state || '');
  var errorHint = String(effective.error || rawRecord.error || '');
  var generatedBy = String(effective.generatedBy || rawRecord.generatedBy || '');
  var mentionRefs = getMentionRefsForRaw(app, raw);
  var depsIn = getCellDependenciesForDebug(app, sheetId, normalizedCellId);
  var depsOut = getCellDependentsForDebug(app, sheetId, normalizedCellId);
  var attachmentMeta = getAttachmentMetaForDebug(app, raw);
  var display = normalizeVisibleDebugDisplay(app, raw, storedDisplay, rawRecord.meta || null);
  var shownOutput = String(display || computed || '');
  return {
    address: formatDebugAddress(currentSheetId, sheetId, normalizedCellId),
    name: '',
    aiResultMode: aiResultMode,
    userPrompt: userPrompt,
    serializedShortcut: !!(aiResultMode && userPrompt && raw.trim() !== userPrompt.trim()),
    formula: raw,
    cellState: state,
    errorHint: errorHint,
    generatedBy: generatedBy,
    displayValue: display,
    value: display || computed,
    computedValue: computed,
    shownOutput: shownOutput,
    shownHtml: shownOutput,
    outputNodes: shownOutput ? 1 : 0,
    mentionRefs: mentionRefs,
    depsIn: depsIn,
    depsOut: depsOut,
    runtimeRevision: String((syncState && syncState.runtimeRevision) || ''),
    serverPushEnabled: false,
    serverPushState: 'server-snapshot',
    sourceVersion: Number(rawRecord.sourceVersion || rawRecord.version || 0),
    computedVersion: Number(rawRecord.computedVersion || 0),
    dependencyVersion: Number(rawRecord.dependencyVersion || 0),
    dependencySignature: String(rawRecord.dependencySignature || ''),
    generatedCount:
      serverState && rawRecord && typeof rawRecord === 'object'
        ? Number(
            rawRecord.generatedCount ||
              getGeneratedCountForWorkbookDebug(workbook, sheetId, normalizedCellId),
          )
        : getGeneratedCountForWorkbookDebug(workbook, sheetId, normalizedCellId),
    attachmentMeta: attachmentMeta,
  };
}

function buildDebugDiffLine(entry, clientData, serverData) {
  var client = clientData && typeof clientData === 'object' ? clientData : {};
  var server = serverData && typeof serverData === 'object' ? serverData : {};
  var fields = [
    'formula',
    'cellState',
    'errorHint',
    'generatedBy',
    'displayValue',
    'value',
    'computedValue',
    'mentionRefs',
    'depsIn',
    'depsOut',
    'sourceVersion',
    'computedVersion',
    'dependencyVersion',
    'dependencySignature',
    'generatedCount',
    'attachmentMeta',
  ];
  var changes = [];
  for (var i = 0; i < fields.length; i++) {
    var field = fields[i];
    var clientValue = JSON.stringify(client[field] == null ? null : client[field]);
    var serverValue = JSON.stringify(server[field] == null ? null : server[field]);
    if (clientValue === serverValue) continue;
    changes.push(field + ': client=' + clientValue + ' server=' + serverValue);
  }
  if (!changes.length) {
    return 'address=' + String((entry && entry.sourceKey) || '') + '\tdiff="no differences"';
  }
  return (
    'address=' +
    String((entry && entry.sourceKey) || '') +
    '\tdiff=' +
    JSON.stringify(changes.join(' | '))
  );
}

export function getSelectedRangeDebugText(app) {
  var entries = collectSelectedDebugEntries(app);
  if (!entries.length) return '';
  return entries
    .map(function (entry) {
      return buildClientDebugEntryLine(
        app,
        entry.currentSheetId,
        entry.sheetId,
        entry.cellId,
      );
    })
    .join('\n');
}

export function getClientCellDebugSnapshot(app, cellIds, options) {
  var opts = options && typeof options === 'object' ? options : {};
  var target = normalizeDebugCellTargets(app, cellIds, opts.sheetId);
  return {
    sheetDocumentId: String((app && app.sheetDocumentId) || ''),
    activeSheetId: String((app && app.activeSheetId) || ''),
    visibleSheetId: String(target.visibleSheetId || ''),
    targetSheetId: String(target.targetSheetId || ''),
    runtimeRevision: String((app && app.serverWorkbookRevision) || ''),
    serverPushEnabled: !!(app && app.serverPushEventsEnabled),
    serverPushState: String((app && app.serverPushConnectionState) || ''),
    cells: target.cellIds.map(function (cellId) {
      return buildClientDebugEntryData(
        app,
        target.visibleSheetId,
        target.targetSheetId,
        cellId,
      );
    }),
  };
}

async function getSelectedRangeDebugBundleText(app) {
  var entries = collectSelectedDebugEntries(app);
  if (!entries.length) return '';
  var clientLines = [];
  var serverLines = [];
  var diffLines = [];
  var currentSheetId = getVisibleSheetId(app);
  var serverWorkbook = null;
  var serverCellStateMap = null;
  var syncState = null;
  var summaryLine = '';

  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    var clientData = buildClientDebugEntryData(
      app,
      entry.currentSheetId,
      entry.sheetId,
      entry.cellId,
    );
    clientLines.push(serializeDebugEntryData(clientData));
  }

  if (app && app.sheetDocumentId) {
    try {
      var debugResult = await rpc(
        'sheets.debugCellState',
        app.sheetDocumentId,
        currentSheetId,
        entries.map(function (entry) {
          return String((entry && entry.cellId) || '').toUpperCase();
        }),
      );
      serverCellStateMap = indexServerCellDebugStates(
        debugResult && debugResult.cells,
      );
      syncState = debugResult && typeof debugResult === 'object'
        ? {
            documentRevision: String(debugResult.documentRevision || ''),
            runtimeRevision: String(debugResult.runtimeRevision || ''),
          }
        : null;
    } catch (_error) {
      serverCellStateMap = null;
      try {
        var serverResult = await rpc('sheets.one', app.sheetDocumentId, {
          hydrateCaches: true,
        });
        serverWorkbook =
          serverResult && serverResult.workbook && typeof serverResult.workbook === 'object'
            ? serverResult.workbook
            : null;
        syncState = serverResult && typeof serverResult === 'object'
          ? {
              documentRevision: String(serverResult.documentRevision || ''),
              runtimeRevision: String(serverResult.runtimeRevision || ''),
            }
          : null;
      } catch (_nestedError) {
        serverWorkbook = null;
        syncState = null;
      }
    }
  }

  if (!serverWorkbook && !serverCellStateMap) {
    summaryLine = buildDebugSummaryLine(app, entries, syncState);
    return [
      'SUMMARY',
      summaryLine,
      'CLIENT',
      clientLines.join('\n'),
      'SERVER',
      'unavailable',
      'DIFF',
      'unavailable',
    ].join('\n');
  }

  for (var j = 0; j < entries.length; j++) {
    var serverEntry = entries[j];
    var clientEntryData = buildClientDebugEntryData(
      app,
      serverEntry.currentSheetId,
      serverEntry.sheetId,
      serverEntry.cellId,
    );
    var serverEntryData = buildServerDebugEntryData(
      app,
      currentSheetId,
      serverWorkbook,
      serverEntry.sheetId,
      serverEntry.cellId,
      syncState,
      serverCellStateMap
        ? serverCellStateMap[String(serverEntry.sheetId || '') + ':' + String(serverEntry.cellId || '').toUpperCase()]
        : null,
    );
    serverLines.push(serializeDebugEntryData(serverEntryData));
    diffLines.push(buildDebugDiffLine(serverEntry, clientEntryData, serverEntryData));
  }

  summaryLine = buildDebugSummaryLine(app, entries, syncState);

  return [
    'SUMMARY',
    summaryLine,
    'CLIENT',
    clientLines.join('\n'),
    'SERVER',
    serverLines.join('\n'),
    'DIFF',
    diffLines.join('\n'),
  ].join('\n');
}

export async function copySelectedRangeDebugToClipboard(app, copyTextFallback) {
  var text = await getSelectedRangeDebugBundleText(app);
  if (!text) return;
  var focusedElement = document.activeElement;
  writeClipboardText(text).then(function (copied) {
    if (!copied) {
      copyTextFallback(app, text, focusedElement);
    }
  });
}
