import {
  CELL_ARTIFACT_LIFECYCLES,
  getAttachmentLifecycle,
} from '../../../metacell/runtime/cell-ui-projection-runtime.js';
import { isRuntimePreviewPending } from '../../../../lib/cell-state.js';
import { parseAttachmentSourceValue } from '../../../../engine/attachment-source.js';

export function asInteractObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function decodeInteractAttachmentValue(value) {
  const parsed = parseAttachmentSourceValue(value);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

export function getInteractPreviewAttachment(preview) {
  const source = asInteractObject(preview);
  const decoded =
    decodeInteractAttachmentValue(source.rawValue) ||
    decodeInteractAttachmentValue(source.value);
  const attachment = {
    ...asInteractObject(source.attachment),
    ...(decoded || {}),
  };
  return Object.keys(attachment).length ? attachment : {};
}

export function getMaterializedInteractPreviewAttachment(preview) {
  const attachment = getInteractPreviewAttachment(preview);
  if (!Object.keys(attachment).length) return {};
  return getAttachmentLifecycle(attachment) === CELL_ARTIFACT_LIFECYCLES.MATERIALIZED
    ? attachment
    : {};
}

export function isInteractPreviewPending(preview) {
  const source = asInteractObject(preview);
  const attachmentLifecycle = getAttachmentLifecycle(getInteractPreviewAttachment(source));
  return (
    isRuntimePreviewPending(source) ||
    attachmentLifecycle === CELL_ARTIFACT_LIFECYCLES.PENDING ||
    attachmentLifecycle === CELL_ARTIFACT_LIFECYCLES.INTENT
  );
}

export function isInteractHtmlAttachment(attachment) {
  const source = asInteractObject(attachment);
  const type = String(source.type || '').trim().toLowerCase();
  const generatedAs = String(source.generatedAs || '').trim().toUpperCase();
  const name = String(source.name || '').trim().toLowerCase();
  return generatedAs === 'WEBSITE' || type.indexOf('text/html') === 0 || /\.html?$/.test(name);
}

export function inferInteractArtifactPreviewKind(attachment, previewKind) {
  const source = asInteractObject(attachment);
  const type = String(source.type || '').trim().toLowerCase();
  const name = String(source.name || '').trim().toLowerCase();
  const kind = String(previewKind || '').trim().toLowerCase();
  if (isInteractHtmlAttachment(source)) return 'html';
  if (kind === 'image' || type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) return 'image';
  if (kind === 'video' || type.startsWith('video/') || /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(name)) return 'video';
  if (kind === 'pdf' || type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (String(source.content || '').trim() || String(source.contentArtifactId || '').trim()) return 'text';
  return '';
}

export function buildInteractArtifactPreviewUrl(attachment, preview, authorizeUrl) {
  const source = asInteractObject(attachment);
  const previewSource = asInteractObject(preview);
  const materialized =
    getAttachmentLifecycle(source) === CELL_ARTIFACT_LIFECYCLES.MATERIALIZED;
  if (isRuntimePreviewPending(previewSource)) return '';
  const candidates = [
    ...(materialized
      ? [
          source.previewUrl,
          source.url,
          source.downloadUrl,
          source.binaryArtifactId
            ? `/artifacts/${encodeURIComponent(String(source.binaryArtifactId))}`
            : '',
        ]
      : []),
    previewSource.previewUrl,
    previewSource.url,
  ];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = String(candidates[index] || '').trim();
    if (!candidate) continue;
    return typeof authorizeUrl === 'function' ? authorizeUrl(candidate) : candidate;
  }
  return '';
}

export function buildInteractArtifactPreviewDescriptor(preview, options = {}) {
  const source = asInteractObject(preview);
  const attachmentCandidate = getInteractPreviewAttachment(source);
  const attachmentLifecycle = getAttachmentLifecycle(attachmentCandidate);
  const pending = isInteractPreviewPending(source);
  const attachment =
    attachmentLifecycle === CELL_ARTIFACT_LIFECYCLES.MATERIALIZED
      ? attachmentCandidate
      : {};
  const hasAttachment = !!Object.keys(attachment).length;
  const previewKind = String(source.kind || '').trim().toLowerCase();
  const kind = hasAttachment
    ? inferInteractArtifactPreviewKind(attachment, previewKind)
    : previewKind === 'image' || previewKind === 'video' || previewKind === 'pdf'
      ? previewKind
      : '';
  if (!kind) return null;
  const title = String(
    attachment.name ||
      source.displayValue ||
      (kind === 'html' ? 'HTML preview' : 'Generated artifact'),
  ).trim();
  const inlineContent =
    String(attachment.encoding || 'utf8').toLowerCase() !== 'base64'
      ? String(attachment.content || '')
      : '';
  return {
    kind,
    title: title || 'Generated artifact',
    url: pending ? '' : buildInteractArtifactPreviewUrl(attachment, source, options.authorizeUrl),
    inlineContent,
    contentArtifactId: String(attachment.contentArtifactId || '').trim(),
    pending,
  };
}

export function buildInteractPreviewMediaUrl(preview, options = {}) {
  const descriptor = buildInteractArtifactPreviewDescriptor(preview, options);
  if (!descriptor || descriptor.pending || !descriptor.url) return '';
  return descriptor.kind === 'image' || descriptor.kind === 'video'
    ? descriptor.url
    : '';
}

export function buildInteractAttachmentMedia(attachment, options = {}) {
  const source = asInteractObject(attachment);
  if (getAttachmentLifecycle(source) !== CELL_ARTIFACT_LIFECYCLES.MATERIALIZED) {
    return null;
  }
  const type = String(source.type || '').trim().toLowerCase();
  const url = String(
    source.previewUrl ||
      source.url ||
      source.downloadUrl ||
      (source.binaryArtifactId
        ? `/artifacts/${encodeURIComponent(String(source.binaryArtifactId))}`
        : '') ||
      '',
  ).trim();
  const authorizedUrl =
    typeof options.authorizeUrl === 'function' ? options.authorizeUrl(url) : url;
  if (!authorizedUrl) return null;
  if (type.startsWith('image/')) return { kind: 'image', url: authorizedUrl };
  if (type.startsWith('video/')) return { kind: 'video', url: authorizedUrl };
  return null;
}
