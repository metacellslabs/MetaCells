import {
  buildArtifactPath,
  parseAttachmentSourceValue,
} from '../artifacts/index.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function firstNonEmpty(...values) {
  for (let index = 0; index < values.length; index += 1) {
    const value = normalizeText(values[index]);
    if (value) return value;
  }
  return '';
}

function absolutizePublicUrl(publicBaseUrl, value) {
  const raw = normalizeText(value);
  if (!raw) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
  const base = normalizeText(publicBaseUrl).replace(/\/+$/g, '');
  if (!base) return raw;
  if (raw.startsWith('/')) return `${base}${raw}`;
  return `${base}/${raw}`;
}

export function normalizeChannelAttachment(attachment, options = {}) {
  const source = attachment && typeof attachment === 'object' ? attachment : null;
  if (!source) return null;
  const publicBaseUrl = normalizeText(options.publicBaseUrl);
  const binaryArtifactId = normalizeText(source.binaryArtifactId);
  const fallbackDownloadUrl = binaryArtifactId
    ? buildArtifactPath(binaryArtifactId)
    : '';
  const downloadUrl = absolutizePublicUrl(
    publicBaseUrl,
    firstNonEmpty(source.downloadUrl, source.previewUrl, source.url, fallbackDownloadUrl),
  );
  const previewUrl = absolutizePublicUrl(
    publicBaseUrl,
    firstNonEmpty(source.previewUrl, source.downloadUrl, source.url, fallbackDownloadUrl),
  );

  return {
    ...source,
    name: normalizeText(source.name),
    type: normalizeText(source.type).toLowerCase(),
    binaryArtifactId,
    url: absolutizePublicUrl(
      publicBaseUrl,
      firstNonEmpty(source.url, source.downloadUrl, source.previewUrl, fallbackDownloadUrl),
    ),
    downloadUrl,
    previewUrl,
  };
}

export function resolveAttachmentFromWorkbookStorage(
  storageService,
  sheetId,
  cellId,
  options = {},
) {
  if (!storageService || !sheetId || !cellId) return null;
  const raw =
    typeof storageService.getCellValue === 'function'
      ? storageService.getCellValue(sheetId, cellId)
      : '';
  const computed =
    typeof storageService.getCellComputedValue === 'function'
      ? storageService.getCellComputedValue(sheetId, cellId)
      : '';
  const display =
    typeof storageService.getCellDisplayValue === 'function'
      ? storageService.getCellDisplayValue(sheetId, cellId)
      : '';
  const attachment =
    parseAttachmentSourceValue(raw) ||
    parseAttachmentSourceValue(computed) ||
    parseAttachmentSourceValue(display);
  return normalizeChannelAttachment(attachment, options);
}
