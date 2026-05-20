import { loadHydratedCellText, getPreferredCellPayloadField } from './cell-text-payload-runtime.js';
import { REPORT_MENTION_TOKEN_PATTERN } from './report-transform-runtime.js';

function isReportLiveContentEmpty(root) {
  if (!root) return true;
  var text = String(root.textContent || '').replace(/\u00a0/g, ' ').trim();
  if (text) return false;
  var hasMeaningfulNode = Array.from(root.querySelectorAll('*')).some((node) => {
    if (!node || !(node instanceof HTMLElement)) return false;
    if (node.classList.contains('report-empty-state')) return false;
    if (node.classList.contains('report-linked-input')) return true;
    if (node.classList.contains('attachment-chip')) return true;
    if (node.classList.contains('embedded-attachment')) return true;
    if (node.tagName === 'IMG' || node.tagName === 'IFRAME') return true;
    return false;
  });
  return !hasMeaningfulNode;
}

function getEmptyReportStateHtml() {
  return (
    "<div class='report-empty-state'>" +
    "<span class='report-empty-state-copy'>Fill this report with data, linked cells, and file inputs.</span>" +
    "<button type='button' class='report-empty-state-edit'>Edit</button>" +
    '</div>'
  );
}

function collectReportManualTargets(root) {
  var targets = [];
  var seen = Object.create(null);
  var nodes = root ? root.querySelectorAll('.report-manual-update-target') : [];
  for (var i = 0; i < nodes.length; i++) {
    var node = nodes[i];
    var sheetId = String(node.dataset.sheetId || '').trim();
    var cellId = String(node.dataset.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId) continue;
    var key = sheetId + ':' + cellId;
    if (seen[key]) continue;
    seen[key] = true;
    targets.push({ sheetId: sheetId, cellId: cellId });
  }
  return targets;
}

function injectReportRunControl(app, root) {
  if (!root) return;
  var targets = collectReportManualTargets(root);
  var control = document.createElement('div');
  control.className = 'report-run-control';
  control.dataset.reportRunTargets = JSON.stringify(targets);
  if (!targets.length) {
    control.dataset.state = 'inactive';
  }

  var label = document.createElement('span');
  label.className = 'report-run-control-status';
  label.textContent =
    !targets.length
      ? 'No manual sections ready'
      : targets.length === 1
      ? '1 section ready'
      : String(targets.length) + ' sections ready';
  control.appendChild(label);

  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'report-run-button';
  button.disabled = !targets.length;
  button.textContent = 'Run';
  control.appendChild(button);

  root.insertBefore(control, root.firstChild);
}

function buildReportMentionTokenPattern() {
  return new RegExp(REPORT_MENTION_TOKEN_PATTERN.source, 'g');
}

function isHydratableReportMentionToken(token) {
  var value = String(token || '');
  if (!value) return false;
  if (value.indexOf('Tab:[') === 0) return false;
  if (value.indexOf('Input:') === 0) return false;
  if (value.indexOf('File:') === 0) return false;
  if (value.indexOf('!@') === 0) return false;
  return true;
}

function collectReportMentionTokens(text) {
  var source = String(text || '');
  if (!source) return [];
  var pattern = buildReportMentionTokenPattern();
  var tokens = [];
  var match;
  while ((match = pattern.exec(source))) {
    var token = String(match[0] || '');
    if (!isHydratableReportMentionToken(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

function enumerateRangeCellIds(app, startCellId, endCellId) {
  if (!app || typeof app.parseCellId !== 'function') return [];
  var start = app.parseCellId(startCellId);
  var end = app.parseCellId(endCellId);
  if (!start || !end || typeof app.formatCellId !== 'function') return [];
  var rowStart = Math.min(start.row, end.row);
  var rowEnd = Math.max(start.row, end.row);
  var colStart = Math.min(start.col, end.col);
  var colEnd = Math.max(start.col, end.col);
  var cellIds = [];
  for (var row = rowStart; row <= rowEnd; row++) {
    for (var col = colStart; col <= colEnd; col++) {
      cellIds.push(String(app.formatCellId(col, row) || '').toUpperCase());
    }
  }
  return cellIds;
}

export function hydrateReportMentionTargets(app, text) {
  if (
    !app ||
    !app.sheetDocumentId ||
    typeof app.resolveReportReference !== 'function'
  ) {
    return Promise.resolve(false);
  }

  var tokens = collectReportMentionTokens(text);
  if (!tokens.length) return Promise.resolve(false);

  var requestKeys = Object.create(null);
  var requests = [];
  for (var i = 0; i < tokens.length; i++) {
    var token = tokens[i];
    var resolved = app.resolveReportReference(token);
    if (!resolved || !resolved.sheetId) continue;
    var targetCellIds = [];
    if (resolved.cellId) {
      targetCellIds = [String(resolved.cellId || '').toUpperCase()];
    } else if (resolved.startCellId && resolved.endCellId) {
      targetCellIds = enumerateRangeCellIds(
        app,
        resolved.startCellId,
        resolved.endCellId,
      );
    }
    for (var c = 0; c < targetCellIds.length; c++) {
      var cellId = targetCellIds[c];
      var payloadField = getPreferredCellPayloadField(app, resolved.sheetId, cellId);
      if (!payloadField) continue;
      var requestKey = [resolved.sheetId, cellId, payloadField].join(':');
      if (requestKeys[requestKey]) continue;
      requestKeys[requestKey] = true;
      requests.push(
        loadHydratedCellText(app, resolved.sheetId, cellId, '', payloadField).then(
          function () {
            return true;
          },
          function () {
            return false;
          },
        ),
      );
    }
  }

  if (!requests.length) return Promise.resolve(false);
  return Promise.all(requests).then(function (results) {
    var hydrated = results.some(Boolean);
    if (
      hydrated &&
      app.reportMode === 'view' &&
      typeof app.renderReportLiveValues === 'function'
    ) {
      app.renderReportLiveValues(true);
    }
    return hydrated;
  });
}

export function renderReportLiveValues(app, forceRender) {
  if (!app.reportEditor || !app.reportLive) return;
  if (app.reportMode !== 'view' && !forceRender) return;
  var sourceText = String(app.reportEditor.textContent || '');
  var root = document.createElement('div');
  root.innerHTML = app.reportEditor.innerHTML || '';
  app.renderReportMarkdownNodes(root);
  app.replaceMentionNodes(root);
  var html = root.innerHTML.trim();
  var isEmpty = isReportLiveContentEmpty(root);
  var nextHtml = html
    ? isEmpty
      ? getEmptyReportStateHtml()
      : html
    : getEmptyReportStateHtml();
  if (!forceRender && app.lastReportLiveHtml === nextHtml) return;
  app.lastReportLiveHtml = nextHtml;
  app.reportLive.innerHTML = nextHtml;
  app.injectLinkedInputsFromPlaceholders(app.reportLive);
  app.decorateReportTabs(app.reportLive);
  injectReportRunControl(app, app.reportLive);
  if (isReportLiveContentEmpty(app.reportLive)) {
    app.reportLive.innerHTML = getEmptyReportStateHtml();
  }
  hydrateReportMentionTargets(app, sourceText).catch(function () {});
}
