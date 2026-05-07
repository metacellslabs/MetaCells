import { rpc } from '../../../../lib/rpc-client.js';
import {
  collectCellDebugSourceKeysForReport,
  getClientCellDebugSnapshot,
} from './drag-debug-runtime.js';
import {
  notifyRuntimeError,
  notifyRuntimeMessage,
} from './app-notification-runtime.js';
import { getActiveSourceCellId } from './selection-source-runtime.js';

function getPromptWindow() {
  return typeof window !== 'undefined' && window ? window : null;
}

function getCurrentPageUrl() {
  var sourceWindow = getPromptWindow();
  return sourceWindow && sourceWindow.location
    ? String(sourceWindow.location.href || '')
    : '';
}

function getCurrentUserAgent() {
  if (typeof navigator === 'undefined' || !navigator) return '';
  return String(navigator.userAgent || '');
}

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function groupTargetsBySheet(targets) {
  var groups = Object.create(null);
  var items = Array.isArray(targets) ? targets : [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i] && typeof items[i] === 'object' ? items[i] : null;
    if (!item || !item.sheetId || !item.cellId) continue;
    var sheetId = String(item.sheetId || '');
    if (!groups[sheetId]) groups[sheetId] = [];
    groups[sheetId].push(String(item.cellId || '').toUpperCase());
  }
  return groups;
}

function indexTargets(targets) {
  var index = Object.create(null);
  var items = Array.isArray(targets) ? targets : [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i] && typeof items[i] === 'object' ? items[i] : null;
    if (!item || !item.sourceKey) continue;
    index[String(item.sourceKey || '')] = item;
  }
  return index;
}

function collectSnapshotCells(app, targets) {
  var groups = groupTargetsBySheet(targets);
  var targetIndex = indexTargets(targets);
  var visibleSheetId = getVisibleSheetId(app);
  var cells = [];
  Object.keys(groups).forEach(function (sheetId) {
    var snapshot = getClientCellDebugSnapshot(app, groups[sheetId], {
      sheetId: sheetId,
    });
    var snapshotCells = Array.isArray(snapshot && snapshot.cells)
      ? snapshot.cells
      : [];
    snapshotCells.forEach(function (cell) {
      var normalizedCellId = String((cell && cell.address) || '').toUpperCase();
      if (normalizedCellId.indexOf('!') !== -1) {
        normalizedCellId = normalizedCellId.slice(normalizedCellId.lastIndexOf('!') + 1);
      }
      var sourceKey = String(sheetId || '') + ':' + normalizedCellId;
      var target = targetIndex[sourceKey] || {};
      cells.push({
        sourceKey: sourceKey,
        sheetId: sheetId,
        cellId: normalizedCellId,
        roles: Array.isArray(target.roles) ? target.roles.slice() : [],
        state: cell || {},
      });
    });
  });
  return cells.map(function (cell) {
    if (cell.sheetId === visibleSheetId) return cell;
    return {
      ...cell,
      address: cell.sheetId + '!' + cell.cellId,
    };
  });
}

function splitCellsByRole(cells, role) {
  var items = Array.isArray(cells) ? cells : [];
  return items.filter(function (cell) {
    return (
      cell &&
      Array.isArray(cell.roles) &&
      cell.roles.indexOf(role) !== -1
    );
  });
}

export function buildActiveCellDebugTicketPayload(app, problemText) {
  var visibleSheetId = getVisibleSheetId(app);
  var activeCellId = getActiveSourceCellId(app);
  if (!app || !visibleSheetId || !activeCellId) return null;
  var targets = collectCellDebugSourceKeysForReport(app, visibleSheetId, activeCellId, {
    includeDependents: true,
    limit: 80,
  });
  var cells = collectSnapshotCells(app, targets);
  return {
    problemText: String(problemText || '').trim(),
    sheetDocumentId: String((app && app.sheetDocumentId) || ''),
    activeSheetId: String((app && app.activeSheetId) || ''),
    visibleSheetId: visibleSheetId,
    activeCell: {
      sheetId: visibleSheetId,
      cellId: activeCellId,
      sourceKey: visibleSheetId + ':' + activeCellId,
    },
    client: {
      url: getCurrentPageUrl(),
      userAgent: getCurrentUserAgent(),
      runtimeRevision: String((app && app.serverWorkbookRevision) || ''),
      serverPushEnabled: !!(app && app.serverPushEventsEnabled),
      serverPushState: String((app && app.serverPushConnectionState) || ''),
      targets: targets,
      state: {
        activeCell: splitCellsByRole(cells, 'active')[0] || null,
        mentionedCells: splitCellsByRole(cells, 'mentioned'),
        dependentCells: splitCellsByRole(cells, 'dependent'),
        allCells: cells,
      },
    },
  };
}

export async function openActiveCellDebugTicketPrompt(app) {
  var activeCellId = getActiveSourceCellId(app);
  if (!activeCellId) {
    notifyRuntimeMessage({
      tone: 'info',
      title: 'Select a cell',
      body: 'Select a cell first.',
    });
    return false;
  }
  var sourceWindow = getPromptWindow();
  var text = sourceWindow
    ? sourceWindow.prompt('Опишите проблему', '')
    : '';
  if (text == null) return true;
  var normalized = String(text || '').trim();
  if (!normalized) return true;
  var payload = buildActiveCellDebugTicketPayload(app, normalized);
  if (!payload) {
    notifyRuntimeMessage({
      tone: 'info',
      title: 'Select a cell',
      body: 'Select a cell first.',
    });
    return false;
  }
  try {
    var result = await rpc('tickets.createCellDebugTicket', payload);
    var ticketId = String((result && result.ticketId) || '').trim();
    notifyRuntimeMessage({
      tone: 'success',
      title: 'Ticket saved',
      body: ticketId ? 'Ticket saved: ' + ticketId : 'Ticket saved.',
    });
  } catch (error) {
    notifyRuntimeError(error, 'Failed to save ticket');
  }
  return true;
}
