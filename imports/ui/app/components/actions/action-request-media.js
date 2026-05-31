import { buildAppAuthAssetUrl } from '../../../../../lib/auth-client.js';
import { getAttachmentThumbnailUrl } from '../../../../lib/attachment-thumbnails.js';
import {
  CELL_ARTIFACT_LIFECYCLES,
  getAttachmentLifecycle,
} from '../../../metacell/runtime/cell-ui-projection-runtime.js';

function normalizeText(value) {
  return String(value || '').trim();
}

export function buildActionRequestMediaPreview(source, fallbackLabel = '') {
  const media = source && typeof source === 'object' ? source : null;
  if (!media) return null;

  const type = normalizeText(media.type).toLowerCase();
  const name = normalizeText(media.name);
  const label =
    normalizeText(fallbackLabel) ||
    name ||
    type ||
    normalizeText(media.url) ||
    normalizeText(media.kind);
  if (getAttachmentLifecycle(media) !== CELL_ARTIFACT_LIFECYCLES.MATERIALIZED) {
    return label ? { kind: 'label', label } : null;
  }
  const sourceUrl = buildAppAuthAssetUrl(
    normalizeText(media.previewUrl || media.url || media.downloadUrl),
  );
  const imageUrl = buildAppAuthAssetUrl(
    normalizeText(
      getAttachmentThumbnailUrl(media, 'preview') ||
        getAttachmentThumbnailUrl(media, 'cell') ||
        media.previewUrl ||
        media.url ||
        media.downloadUrl,
    ),
  );

  if (type.startsWith('image/')) {
    if (!imageUrl) {
      return label ? { kind: 'label', label } : null;
    }
    return {
      kind: 'image',
      url: imageUrl,
      sourceUrl: sourceUrl || imageUrl,
      alt: name || label || 'Approval attachment',
      label,
    };
  }
  if (!sourceUrl) {
    return label ? { kind: 'label', label } : null;
  }
  if (type.startsWith('video/')) {
    return {
      kind: 'video',
      url: sourceUrl,
      type,
      label,
    };
  }
  if (type === 'application/pdf') {
    return {
      kind: 'link',
      url: sourceUrl,
      label: label || name || 'Open PDF',
    };
  }
  return {
    kind: 'link',
    url: sourceUrl,
    label: label || name || 'Open attachment',
  };
}
