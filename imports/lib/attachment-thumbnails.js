export const ATTACHMENT_IMAGE_THUMBNAIL_VARIANTS = Object.freeze({
  cell: Object.freeze({
    maxWidth: 128,
    maxHeight: 128,
  }),
  preview: Object.freeze({
    maxWidth: 200,
    maxHeight: 200,
  }),
});

function normalizeText(value) {
  return String(value || '').trim();
}

function normalizeThumbnailEntry(value) {
  const source = value && typeof value === 'object' ? value : null;
  if (!source) return null;
  const binaryArtifactId = normalizeText(source.binaryArtifactId);
  const url = normalizeText(source.url);
  if (!binaryArtifactId && !url) return null;
  return {
    binaryArtifactId,
    url,
    width: Math.max(0, Number(source.width) || 0),
    height: Math.max(0, Number(source.height) || 0),
    type: normalizeText(source.type),
    name: normalizeText(source.name),
  };
}

export function normalizeAttachmentThumbnails(value) {
  const source = value && typeof value === 'object' ? value : null;
  if (!source) return null;
  const next = {};
  Object.keys(ATTACHMENT_IMAGE_THUMBNAIL_VARIANTS).forEach((key) => {
    const normalized = normalizeThumbnailEntry(source[key]);
    if (normalized) {
      next[key] = normalized;
    }
  });
  return Object.keys(next).length ? next : null;
}

export function getAttachmentThumbnailUrl(attachment, variantName) {
  const source = attachment && typeof attachment === 'object' ? attachment : null;
  if (!source) return '';
  const thumbnails = normalizeAttachmentThumbnails(source.thumbnails);
  if (!thumbnails) return '';
  const variant = normalizeText(variantName);
  if (!variant || !thumbnails[variant]) return '';
  return normalizeText(thumbnails[variant].url);
}
