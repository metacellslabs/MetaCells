import { rpc } from '../../../../lib/rpc-client.js';
import { shouldPreferAttachmentArtifactContent } from '../../../lib/attachment-text-placeholder.js';
import {
  buildAttachmentHref,
  buildAttachmentPreviewHref,
} from './attachment-render-runtime.js';
import { resolveMaterializedCellAttachment } from './attachment-cell-facade.js';
import {
  ATTACHMENT_CONTENT_STATUSES,
  CONTENT_KINDS,
} from '../../../lib/cell-state.js';

const FLOATING_ATTACHMENT_PREVIEW_HIDE_DELAY_MS = 160;

function getVisibleSheetId(app) {
  return typeof app.getVisibleSheetId === 'function'
    ? String(app.getVisibleSheetId() || '')
    : String(app.activeSheetId || '');
}

function resolveAttachmentPreviewAnchor(target) {
  return target && target.closest
    ? target.closest(
        '.embedded-attachment-link.has-preview .embedded-attachment-open[data-preview-url], .attachment-select[data-preview-url]',
      )
    : null;
}

function resolveFloatingAttachmentPreviewRoot(target) {
  return target && target.closest
    ? target.closest('.floating-attachment-preview')
    : null;
}

function isCellInspectorSidebarOpen() {
  return !!(
    typeof document !== 'undefined' &&
    typeof document.querySelector === 'function' &&
    document.querySelector('.cell-inspector-sidebar.is-open')
  );
}

function isWithinPreviewHoverSurface(app, target, anchor) {
  if (!target) return false;
  if (anchor && anchor.contains && anchor.contains(target)) return true;
  var previewRoot = resolveFloatingAttachmentPreviewRoot(target);
  if (!previewRoot) return false;
  if (
    app &&
    app.floatingAttachmentPreviewUiState &&
    app.floatingAttachmentPreviewUiState.open
  ) {
    return true;
  }
  return false;
}

function publishAttachmentUiState(app) {
  if (app && typeof app.publishUiState === 'function') {
    app.publishUiState();
  }
}

function clearAttachmentPreviewHideTimer(app) {
  if (!app || !app.attachmentPreviewHideTimer) return;
  clearTimeout(app.attachmentPreviewHideTimer);
  app.attachmentPreviewHideTimer = null;
}

function scheduleFloatingAttachmentPreviewHide(app) {
  if (!app) return;
  clearAttachmentPreviewHideTimer(app);
  app.attachmentPreviewHideTimer = setTimeout(function () {
    app.attachmentPreviewHideTimer = null;
    hideFloatingAttachmentPreview(app);
  }, FLOATING_ATTACHMENT_PREVIEW_HIDE_DELAY_MS);
}

function bumpAttachmentContentBodyVersion(app) {
  if (!app) return 0;
  var current = Number(app.attachmentContentBodyVersion || 0);
  var next = current + 1;
  app.attachmentContentBodyVersion = next;
  return next;
}

function setAttachmentContentOverlayBody(app, body) {
  if (!app) return 0;
  app.attachmentContentBody = String(body == null ? '' : body);
  return bumpAttachmentContentBodyVersion(app);
}

function setAttachmentContentOverlayUiState(app, payload) {
  if (!app) return;
  var source = payload && typeof payload === 'object' ? payload : {};
  app.attachmentContentUiState = {
    open: source.open === true,
    title: String(source.title || ''),
    status: String(source.status || ATTACHMENT_CONTENT_STATUSES.READY),
    previewKind: String(source.previewKind || ''),
    sheetId: String(source.sheetId || ''),
    cellId: String(source.cellId || '').toUpperCase(),
    canShare: source.canShare === true,
    bodyVersion: Number(source.bodyVersion || 0),
  };
}

function resolveAttachmentAnchorCellContext(app, anchor) {
  var cell =
    anchor && anchor.closest ? anchor.closest('td[data-cell-id]') : null;
  return {
    sheetId:
      typeof getVisibleSheetId === 'function'
        ? getVisibleSheetId(app)
        : String(app && app.activeSheetId ? app.activeSheetId : ''),
    cellId:
      cell && cell.dataset
        ? String(cell.dataset.cellId || '').trim().toUpperCase()
        : '',
  };
}

function getAttachmentPreviewKind(attachment) {
  var source = attachment && typeof attachment === 'object' ? attachment : {};
  var type = String(source.type || '').toLowerCase();
  var name = String(source.name || '').toLowerCase();
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) {
    return CONTENT_KINDS.IMAGE;
  }
  if (
    type.indexOf('video/') === 0 ||
    /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(name)
  ) {
    return CONTENT_KINDS.VIDEO;
  }
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
    return CONTENT_KINDS.PDF;
  }
  return '';
}

export function canPreviewAttachmentFile(attachment) {
  var kind = getAttachmentPreviewKind(attachment);
  return (
    kind === CONTENT_KINDS.IMAGE ||
    kind === CONTENT_KINDS.VIDEO ||
    kind === CONTENT_KINDS.PDF
  );
}

export function hideAttachmentContentOverlay(app) {
  if (!app) return;
  setAttachmentContentOverlayBody(app, '');
  app.attachmentContentUiState = null;
  publishAttachmentUiState(app);
}

export function getAttachmentContentOverlayBody(app) {
  return app ? String(app.attachmentContentBody || '') : '';
}

function normalizePreviewCellValue(value) {
  var source =
    value && typeof value === 'object' && !Array.isArray(value)
      ? value.value
      : value;
  return String(source == null ? '' : source);
}

function formatDelimitedPreviewCell(value) {
  var text = normalizePreviewCellValue(value);
  if (/[",\n\t]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

export function formatGeneratedXlsxContentPreview(content) {
  var payload = null;
  try {
    payload = JSON.parse(String(content == null ? '' : content));
  } catch (_error) {
    return String(content == null ? '' : content);
  }
  var blocks =
    payload && typeof payload === 'object' && Array.isArray(payload.blocks)
      ? payload.blocks
      : [];
  if (!blocks.length) return 'No table content is available for this attachment.';
  var parts = [];
  for (var blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    var block =
      blocks[blockIndex] && typeof blocks[blockIndex] === 'object'
        ? blocks[blockIndex]
        : {};
    var rows = Array.isArray(block.rows) ? block.rows : [];
    var lines = [];
    for (var rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      var row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [rows[rowIndex]];
      lines.push(row.map(formatDelimitedPreviewCell).join('\t'));
    }
    if (lines.length) parts.push(lines.join('\n'));
  }
  return parts.join('\n\n') || 'No table content is available for this attachment.';
}

function isHtmlAttachmentContent(attachment) {
  var source = attachment && typeof attachment === 'object' ? attachment : {};
  var type = String(source.type || '').trim().toLowerCase();
  var generatedAs = String(source.generatedAs || '').trim().toUpperCase();
  var name = String(source.name || '').trim().toLowerCase();
  return (
    generatedAs === 'WEBSITE' ||
    type.indexOf('text/html') === 0 ||
    /\.html?$/.test(name)
  );
}

export async function loadAttachmentContentText(attachment) {
  var source = attachment && typeof attachment === 'object' ? attachment : {};
  var inlineContent = String(source.content || '');
  var artifactId = String(source.contentArtifactId || '').trim();
  var shouldPreferArtifactContent =
    !!artifactId && shouldPreferAttachmentArtifactContent(inlineContent);
  if (
    inlineContent &&
    String(source.encoding || 'utf8').toLowerCase() !== 'base64' &&
    !shouldPreferArtifactContent
  ) {
    return inlineContent;
  }
  if (!artifactId) return inlineContent;
  var artifact = await rpc('artifacts.get', artifactId);
  if (artifact && String(artifact.kind || '') === CONTENT_KINDS.TEXT) {
    return String(artifact.text || '');
  }
  return inlineContent;
}

export async function openAttachmentContentPreview(app, sheetId, cellId) {
  var attachment = resolveMaterializedCellAttachment(app, sheetId, cellId);
  if (!attachment) return;
  var name = String(attachment.name || 'Attached file');
  var isHtmlPreview = isHtmlAttachmentContent(attachment);
    setAttachmentContentOverlayUiState(app, {
      open: true,
      title: name,
      status: ATTACHMENT_CONTENT_STATUSES.LOADING,
      previewKind: isHtmlPreview ? CONTENT_KINDS.HTML : CONTENT_KINDS.TEXT,
      sheetId: sheetId,
      cellId: cellId,
      canShare: true,
      bodyVersion: setAttachmentContentOverlayBody(app, 'Loading...'),
    });
  publishAttachmentUiState(app);
  try {
    var text = await loadAttachmentContentText(attachment);
    if (String(attachment.generatedAs || '').toUpperCase() === 'XLSX') {
      text = formatGeneratedXlsxContentPreview(text);
    }
    setAttachmentContentOverlayUiState(app, {
      open: true,
      title: name,
      status: ATTACHMENT_CONTENT_STATUSES.READY,
      previewKind: isHtmlPreview ? CONTENT_KINDS.HTML : CONTENT_KINDS.TEXT,
      sheetId: sheetId,
      cellId: cellId,
      canShare: true,
      bodyVersion: setAttachmentContentOverlayBody(
        app,
        text || 'No extracted text content is available for this attachment.',
      ),
    });
    publishAttachmentUiState(app);
  } catch (error) {
    setAttachmentContentOverlayUiState(app, {
      open: true,
      title: name,
      status: ATTACHMENT_CONTENT_STATUSES.ERROR,
      previewKind: CONTENT_KINDS.TEXT,
      sheetId: sheetId,
      cellId: cellId,
      canShare: false,
      bodyVersion: setAttachmentContentOverlayBody(
        app,
        String(
          (error && (error.reason || error.message)) ||
            'Failed to load extracted content',
        ).trim(),
      ),
    });
    publishAttachmentUiState(app);
  }
}

export function openAttachmentFilePreview(app, sheetId, cellId, anchor) {
  var attachment = resolveMaterializedCellAttachment(app, sheetId, cellId);
  if (!attachment) return;
  var previewKind = getAttachmentPreviewKind(attachment);
  if (!previewKind) return;
  var previewUrl =
    previewKind === CONTENT_KINDS.IMAGE
      ? buildAttachmentPreviewHref(app && app.grid, attachment, 'preview')
      : buildAttachmentHref(app && app.grid, attachment);
  var sourceUrl = buildAttachmentHref(app && app.grid, attachment);
  if (!String(previewUrl || '').trim()) return;

  var left = 24;
  var top = 24;
  if (anchor && anchor.getBoundingClientRect) {
    var rect = anchor.getBoundingClientRect();
    var popupWidth = 320;
    var popupHeight = 280;
    left = rect.left + window.scrollX;
    top = rect.top + window.scrollY - popupHeight - 10;
    if (left + popupWidth > window.scrollX + window.innerWidth - 12) {
      left = window.scrollX + window.innerWidth - popupWidth - 12;
    }
    if (left < window.scrollX + 12) left = window.scrollX + 12;
    if (top < window.scrollY + 12) {
      top = rect.bottom + window.scrollY + 10;
    }
  } else {
    left = window.scrollX + Math.max(12, Math.round((window.innerWidth - 320) / 2));
    top = window.scrollY + Math.max(12, Math.round((window.innerHeight - 280) / 6));
  }

  app.floatingAttachmentPreviewUiState = {
    open: true,
    left: Math.round(left),
    top: Math.round(top),
    previewUrl: String(previewUrl || ''),
    sourceUrl: String(sourceUrl || previewUrl || ''),
    previewKind: previewKind,
    previewName: String(attachment.name || 'attachment'),
    sheetId: String(sheetId || ''),
    cellId: String(cellId || '').trim().toUpperCase(),
  };
  publishAttachmentUiState(app);
}

export function ensureFloatingAttachmentPreview(app) {
  if (!app.floatingAttachmentPreviewUiState) {
    app.floatingAttachmentPreviewUiState = null;
  }
  return app.floatingAttachmentPreviewUiState;
}

export function setupAttachmentLinkPreview(app) {
  if (!app.handleAttachmentContentOverlayKeydown) {
    app.handleAttachmentContentOverlayKeydown = function (event) {
      if (event.key !== 'Escape') return;
      if (app.attachmentContentUiState && app.attachmentContentUiState.open) {
        event.preventDefault();
        hideAttachmentContentOverlay(app);
        return;
      }
      if (app.floatingAttachmentPreviewUiState) {
        event.preventDefault();
        hideFloatingAttachmentPreview(app);
      }
    };
    document.addEventListener('keydown', app.handleAttachmentContentOverlayKeydown);
  }
  app.handleAttachmentPreviewMouseOver = function (event) {
    if (isCellInspectorSidebarOpen()) {
      if (app.attachmentPreviewTimer) {
        clearTimeout(app.attachmentPreviewTimer);
        app.attachmentPreviewTimer = null;
      }
      hideFloatingAttachmentPreview(app);
      return;
    }
    var target = resolveAttachmentPreviewAnchor(event && event.target);
    if (!target && resolveFloatingAttachmentPreviewRoot(event && event.target)) {
      clearAttachmentPreviewHideTimer(app);
      return;
    }
    if (!target) return;
    clearAttachmentPreviewHideTimer(app);
    if (app.attachmentPreviewTimer) clearTimeout(app.attachmentPreviewTimer);
    app.attachmentPreviewTimer = setTimeout(function () {
      app.attachmentPreviewTimer = null;
      showFloatingAttachmentPreview(app, target);
    }, 500);
  };

  app.handleAttachmentPreviewMouseOut = function (event) {
    var target = resolveAttachmentPreviewAnchor(event && event.target);
    var previewRoot = resolveFloatingAttachmentPreviewRoot(event && event.target);
    if (!target && !previewRoot) return;
    var related = event.relatedTarget;
    if (target) {
      if (isWithinPreviewHoverSurface(app, related, target)) return;
      if (app.attachmentPreviewTimer) {
        clearTimeout(app.attachmentPreviewTimer);
        app.attachmentPreviewTimer = null;
      }
      if (app.attachmentPreviewAnchor === target) {
        scheduleFloatingAttachmentPreviewHide(app);
      }
      return;
    }
    if (isWithinPreviewHoverSurface(app, related, app.attachmentPreviewAnchor)) return;
    if (app.floatingAttachmentPreviewUiState) {
      scheduleFloatingAttachmentPreviewHide(app);
    }
  };

  app.handleAttachmentPreviewScroll = function () {
    if (!app.attachmentPreviewAnchor) return;
    positionFloatingAttachmentPreview(app, app.attachmentPreviewAnchor);
  };

  document.addEventListener('mouseover', app.handleAttachmentPreviewMouseOver, true);
  document.addEventListener('mouseout', app.handleAttachmentPreviewMouseOut, true);
  window.addEventListener('scroll', app.handleAttachmentPreviewScroll, true);
  window.addEventListener('resize', app.handleAttachmentPreviewScroll, true);
}

export function showFloatingAttachmentPreview(app, anchor) {
  if (!anchor) return;
  if (isCellInspectorSidebarOpen()) return;
  clearAttachmentPreviewHideTimer(app);
  var previewUrl = String(anchor.getAttribute('data-preview-url') || '');
  var previewKind = String(anchor.getAttribute('data-preview-kind') || '');
  var previewName = String(
    anchor.getAttribute('data-preview-name') || 'attachment',
  );
  var sourceUrl = String(anchor.getAttribute('data-preview-source-url') || '');
  if (!previewUrl || !previewKind) return;

  ensureFloatingAttachmentPreview(app);
  app.attachmentPreviewAnchor = anchor;
  app.attachmentPreviewSourceUrl = sourceUrl;
  positionFloatingAttachmentPreview(app, anchor);
}

export function positionFloatingAttachmentPreview(app, anchor) {
  if (!anchor) {
    return;
  }
  var rect = anchor.getBoundingClientRect();
  var popupWidth = 320;
  var popupHeight = 280;
  var left = rect.left + window.scrollX;
  var top = rect.top + window.scrollY - popupHeight - 10;

  if (left + popupWidth > window.scrollX + window.innerWidth - 12) {
    left = window.scrollX + window.innerWidth - popupWidth - 12;
  }
  if (left < window.scrollX + 12) left = window.scrollX + 12;
  if (top < window.scrollY + 12) {
    top = rect.bottom + window.scrollY + 10;
  }

  app.floatingAttachmentPreviewUiState = {
    open: true,
    left: Math.round(left),
    top: Math.round(top),
    previewUrl: String(anchor.getAttribute('data-preview-url') || ''),
    sourceUrl: String(
      anchor.getAttribute('data-preview-source-url') ||
        anchor.getAttribute('data-preview-url') ||
        '',
    ),
    previewKind: String(anchor.getAttribute('data-preview-kind') || ''),
    previewName: String(
      anchor.getAttribute('data-preview-name') || 'attachment',
    ),
    sheetId: resolveAttachmentAnchorCellContext(app, anchor).sheetId,
    cellId: resolveAttachmentAnchorCellContext(app, anchor).cellId,
  };
  publishAttachmentUiState(app);
}

export function hideFloatingAttachmentPreview(app) {
  if (!app) return;
  clearAttachmentPreviewHideTimer(app);
  app.attachmentPreviewAnchor = null;
  app.attachmentPreviewSourceUrl = '';
  app.floatingAttachmentPreviewUiState = null;
  publishAttachmentUiState(app);
}

export function getVisibleAttachmentSheetId(app) {
  return getVisibleSheetId(app);
}
