import { buildSimplePdfBase64 } from '../../../engine/pdf-utils.js';
import { buildAppAuthAssetUrl } from '../../../../lib/auth-client.js';
import { getAttachmentThumbnailUrl } from '../../../lib/attachment-thumbnails.js';

function isAttachmentPlaceholder(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : {};
  if (meta.pending || meta.converting) return false;
  if (String(meta.error || '').trim()) return false;
  if (String(meta.name || '').trim()) return false;
  if (String(meta.content || '').trim()) return false;
  if (String(meta.contentArtifactId || '').trim()) return false;
  if (String(meta.binaryArtifactId || '').trim()) return false;
  if (String(meta.downloadUrl || '').trim()) return false;
  if (String(meta.previewUrl || '').trim()) return false;
  if (String(meta.url || '').trim()) return false;
  return true;
}

export function getAttachmentDisplayLabel(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : {};
  var name = String(meta.name || '').trim();
  if (name) return name;
  if (String(meta.error || '').trim()) return 'Attachment failed';
  if (isAttachmentPlaceholder(meta)) return 'Select file';
  if (meta.converting) return 'Converting file...';
  if (meta.pending) return 'Choose file';
  return 'Attached file';
}

export function getAttachmentStatusLabel(attachment) {
  var meta = attachment && typeof attachment === 'object' ? attachment : {};
  var info = String(meta.info || '').trim();
  var error = String(meta.error || '').trim();
  if (error) return error;
  if (info) return info;
  if (String(meta.statusText || '').trim()) return String(meta.statusText || '').trim();
  if (isAttachmentPlaceholder(meta)) return '';
  if (meta.converting) return 'Converting file...';
  if (meta.pending) return 'Choose file';
  return '';
}

function getAttachmentPreviewKind(meta) {
  var source = meta && typeof meta === 'object' ? meta : {};
  var type = String(source.type || '').toLowerCase();
  var name = String(source.name || '').toLowerCase();
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) {
    return 'image';
  }
  if (type.indexOf('video/') === 0 || /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(name)) {
    return 'video';
  }
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
    return 'pdf';
  }
  return '';
}

function base64EncodeUtf8(value) {
  var text = String(value == null ? '' : value);
  if (typeof window !== 'undefined' && typeof window.btoa === 'function') {
    return window.btoa(unescape(encodeURIComponent(text)));
  }
  return '';
}

function buildGeneratedAttachmentServerHref(meta) {
  var payload = JSON.stringify(meta || {});
  var encoded = base64EncodeUtf8(payload);
  if (!encoded) return '';
  return buildAppAuthAssetUrl(
    '/api/generated-attachments/download?payload=' + encodeURIComponent(encoded),
  );
}

function authorizeAttachmentHref(href) {
  return buildAppAuthAssetUrl(String(href || '').trim());
}

function getAttachmentDirectUrl(meta, preferPreview) {
  var source = meta || {};
  var href = String(
    preferPreview
      ? source.previewUrl || source.downloadUrl || source.url || ''
      : source.downloadUrl || source.previewUrl || source.url || '',
  ).trim();
  return authorizeAttachmentHref(href);
}

function getAttachmentThumbnailHref(attachment, variantName) {
  var href = getAttachmentThumbnailUrl(attachment, variantName);
  if (!String(href || '').trim()) return '';
  return authorizeAttachmentHref(href);
}

export function buildAttachmentPreviewHref(grid, attachment, variantName) {
  void grid;
  var thumbnailHref = getAttachmentThumbnailHref(
    attachment,
    String(variantName || 'preview'),
  );
  if (thumbnailHref) return thumbnailHref;
  var directUrl = getAttachmentDirectUrl(attachment, true);
  if (directUrl) return directUrl;
  return buildAttachmentHref(grid, attachment);
}

export function renderAttachmentValue(grid, attachment) {
  var meta = attachment || {};
  var pending = !!meta.pending;
  var generated = meta.generated === true;
  var failed = !!String(meta.error || '').trim();
  var info = String(meta.info || '').trim();
  var placeholder = isAttachmentPlaceholder(meta);
  var label = getAttachmentDisplayLabel(meta);
  var status = getAttachmentStatusLabel(meta);
  var name = grid.escapeHtml(String(label || ''));
  var previewUrl = buildAttachmentPreviewHref(grid, meta, 'preview');
  var cellPreviewUrl = buildAttachmentPreviewHref(grid, meta, 'cell');
  var downloadUrl = buildAttachmentHref(grid, meta);
  var hasDirectFileUrl = !!String(
    meta.downloadUrl || meta.previewUrl || meta.url || '',
  ).trim();
  var isImage =
    String(meta.type || '').toLowerCase().indexOf('image/') === 0 && !!previewUrl;
  if (pending || failed || placeholder || info) {
    var escapedStatus = grid.escapeHtml(String(status || 'Choose file'));
    var showSeparateStatus = !!String(meta.name || '').trim() && !!escapedStatus;
    var isInformational = !pending && !failed && !placeholder && !!info;
    var isGeneratedPending = pending && generated;
    return (
      "<div class='attachment-chip " +
      (failed
        ? 'failed'
        : pending
          ? isGeneratedPending
            ? 'pending generated-pending'
            : 'pending'
          : isInformational
            ? 'info'
            : 'placeholder') +
      " full' data-full-name='" +
      (name || 'Attached file') +
      "'><button type='button' class='attachment-select'" +
      (isGeneratedPending ? " disabled aria-disabled='true'" : '') +
      '>' +
      "<span class='attachment-select-icon' aria-hidden='true'>" +
      (isInformational
        ? '(i)'
        : "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'><path d='m21.44 11.05-8.49 8.49a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.82-2.82l8.49-8.48' /></svg>") +
      '</span>' +
      "<span class='attachment-select-text'>" +
      "<span class='attachment-select-label'>" +
      (name || grid.escapeHtml(String(label || escapedStatus))) +
      '</span>' +
      (showSeparateStatus
        ? "<span class='attachment-select-status'>" + escapedStatus + '</span>'
        : '') +
      '</span>' +
      '</button></div>'
    );
  }
  if (generated && downloadUrl) {
    return renderStandardAttachmentChip(
      grid,
      meta,
      name,
      cellPreviewUrl,
      previewUrl,
      downloadUrl,
      hasDirectFileUrl,
      isImage,
    );
  }
  return renderStandardAttachmentChip(
    grid,
    meta,
    name,
    cellPreviewUrl,
    previewUrl,
    downloadUrl,
    hasDirectFileUrl,
    isImage,
  );
}

function renderStandardAttachmentChip(
  grid,
  meta,
  name,
  cellPreviewUrl,
  previewUrl,
  downloadUrl,
  hasDirectFileUrl,
  isImage,
) {
  var previewKind = getAttachmentPreviewKind(meta);
  var previewDisplayUrl = previewKind === 'image' ? previewUrl : downloadUrl;
  var previewSourceUrl = downloadUrl || previewUrl;
  var inlinePreviewUrl = cellPreviewUrl || previewUrl;
  var previewAttrs =
    previewKind && (previewDisplayUrl || previewSourceUrl)
      ? " data-preview-kind='" +
        grid.escapeHtml(previewKind) +
        "' data-preview-url='" +
        grid.escapeHtml(previewDisplayUrl || previewSourceUrl) +
        "' data-preview-source-url='" +
        grid.escapeHtml(previewSourceUrl || previewDisplayUrl) +
        "' data-preview-name='" +
        (name || 'Attached file') +
        "'"
      : '';
  var contentPreviewable =
    isImage || !!String(meta.content || '').trim();
  return (
    "<div class='attachment-chip" +
    (isImage ? ' has-image-preview has-inline-image' : '') +
    "' data-full-name='" +
    (name || 'Attached file') +
    "'>" +
    "<button type='button' class='attachment-select'" +
    previewAttrs +
    (isImage
      ? " style=\"background-image:url('" +
        grid.escapeHtml(inlinePreviewUrl) +
        "')\""
      : '') +
    '>' +
    "<span class='attachment-select-icon' aria-hidden='true'>" +
    "<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'>" +
    "<path d='m21.44 11.05-8.49 8.49a6 6 0 0 1-8.49-8.49l9.2-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.82-2.82l8.49-8.48' />" +
    '</svg>' +
    '</span>' +
    "<span class='attachment-select-label'>" +
    (name || 'Attached file') +
    '</span>' +
    '</button>' +
    (isImage
      ? "<div class='attachment-image-preview'><img src='" +
        grid.escapeHtml(inlinePreviewUrl) +
        "' alt='" +
        (name || 'Attached image') +
        "' /></div>"
      : '') +
    '</div>'
  );
}

export function renderDownloadAttachmentLink(grid, label, href) {
  var name = String(label || 'attachment');
  var safeName = grid.escapeHtml(name);
  var safeHref = grid.escapeHtml(String(href || ''));
  return (
    "<span class='embedded-attachment-link'><a class='embedded-attachment-download' href='" +
    safeHref +
    "' download='" +
    safeName +
    "'>" +
    safeName +
    '</a></span>'
  );
}

export function buildAttachmentHref(grid, attachment) {
  void grid;
  var meta = attachment || {};
  var directUrl = getAttachmentDirectUrl(meta, false);
  if (directUrl) return directUrl;

  var mimeType = String(meta.type || 'application/octet-stream').trim();
  var encoding = String(meta.encoding || 'utf8').trim().toLowerCase();
  var generatedAs = String(meta.generatedAs || '').toUpperCase();
  var contentArtifactId = String(meta.contentArtifactId || '').trim();
  if (
    contentArtifactId &&
    (generatedAs === 'DOCX_MD' || generatedAs === 'PDF' || generatedAs === 'XLSX')
  ) {
    return buildGeneratedAttachmentServerHref({
      name: String(meta.name || '').trim(),
      type: mimeType,
      content: '',
      contentArtifactId: contentArtifactId,
      encoding: encoding || 'utf8',
      generated: meta.generated === true,
      generatedAs: generatedAs,
    });
  }

  var content = meta.content;
  if (content == null || content === '') return '';

  if (generatedAs === 'DOCX_MD') {
    if (encoding === 'base64') {
      return 'data:' + mimeType + ';base64,' + String(content);
    }
    return buildGeneratedAttachmentServerHref({
      name: String(meta.name || '').trim(),
      type: mimeType,
      content: String(content),
      contentArtifactId: contentArtifactId,
      encoding: encoding || 'utf8',
      generated: meta.generated === true,
      generatedAs: 'DOCX_MD',
    });
  }
  if (generatedAs === 'PDF') {
    if (encoding === 'base64') {
      return 'data:' + mimeType + ';base64,' + String(content);
    }
    if (String(meta.contentFormat || '').trim() === 'metacells-pdf-document-v1') {
      return buildGeneratedAttachmentServerHref({
        name: String(meta.name || '').trim(),
        type: mimeType,
        content: String(content),
        contentArtifactId: contentArtifactId,
        contentFormat: 'metacells-pdf-document-v1',
        encoding: encoding || 'utf8',
        generated: meta.generated === true,
        generatedAs: 'PDF',
      });
    }
    return (
      'data:' +
      mimeType +
      ';base64,' +
      buildSimplePdfBase64(String(content))
    );
  }
  if (generatedAs === 'XLSX') {
    return buildGeneratedAttachmentServerHref({
      name: String(meta.name || '').trim(),
      type: mimeType,
      content: String(content),
      contentArtifactId: contentArtifactId,
      encoding: encoding || 'utf8',
      generated: meta.generated === true,
      generatedAs: 'XLSX',
    });
  }
  if (encoding === 'base64') {
    return 'data:' + mimeType + ';base64,' + String(content);
  }
  return 'data:' + mimeType + ';charset=utf-8,' + encodeURIComponent(String(content));
}

export function renderInternalAttachmentLink(grid, label, href) {
  var name = String(label || 'attachment');
  var safeName = grid.escapeHtml(name);
  var safeHref = grid.escapeHtml(String(href || ''));
  var lower = name.toLowerCase();
  var isImage = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(lower);
  var isVideo = /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(lower);
  var isPdf = /\.pdf$/i.test(lower);

  if (isImage) {
    return (
      "<span class='embedded-attachment-link has-preview is-image'><a class='embedded-attachment-open' href='" +
      safeHref +
      "' target='_blank' rel='noopener noreferrer' data-preview-kind='image' data-preview-url='" +
      safeHref +
      "' data-preview-name='" +
      safeName +
      "'>" +
      safeName +
      '</a></span>'
    );
  }

  if (isVideo) {
    return (
      "<span class='embedded-attachment-link has-preview is-video'><a class='embedded-attachment-open' href='" +
      safeHref +
      "' target='_blank' rel='noopener noreferrer' data-preview-kind='video' data-preview-url='" +
      safeHref +
      "' data-preview-name='" +
      safeName +
      "'>" +
      safeName +
      '</a></span>'
    );
  }

  if (isPdf) {
    return (
      "<span class='embedded-attachment-link has-preview is-pdf'><a class='embedded-attachment-open' href='" +
      safeHref +
      "' target='_blank' rel='noopener noreferrer' data-preview-kind='pdf' data-preview-url='" +
      safeHref +
      "' data-preview-name='" +
      safeName +
      "'>" +
      safeName +
      '</a></span>'
    );
  }

  return (
    "<span class='embedded-attachment-link'><a class='embedded-attachment-open' href='" +
    safeHref +
    "' target='_blank' rel='noopener noreferrer'>" +
    safeName +
    "</a><a class='embedded-attachment-download' href='" +
    safeHref +
    "' download='" +
    safeName +
    "'>Download</a></span>"
  );
}
