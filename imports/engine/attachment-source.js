export const ATTACHMENT_SOURCE_PREFIX = '__ATTACHMENT__:';
export const LEGACY_ATTACHMENT_SOURCE_PREFIX = 'ATTACHMENT:';

export function buildAttachmentSourceValue(attachment) {
  return ATTACHMENT_SOURCE_PREFIX + JSON.stringify(attachment || {});
}

export function parseAttachmentSourceValue(value, engine) {
  if (engine && typeof engine.parseAttachmentSource === 'function') {
    return engine.parseAttachmentSource(value);
  }
  const text = String(value == null ? '' : value);
  const prefix = text.indexOf(ATTACHMENT_SOURCE_PREFIX) === 0
    ? ATTACHMENT_SOURCE_PREFIX
    : text.indexOf(LEGACY_ATTACHMENT_SOURCE_PREFIX) === 0
      ? LEGACY_ATTACHMENT_SOURCE_PREFIX
      : '';
  if (!prefix) return null;
  try {
    const parsed = JSON.parse(text.slice(prefix.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

export function isAttachmentSourceValue(value) {
  const text = String(value == null ? '' : value);
  return (
    text.indexOf(ATTACHMENT_SOURCE_PREFIX) === 0 ||
    text.indexOf(LEGACY_ATTACHMENT_SOURCE_PREFIX) === 0
  );
}

function normalizeCellReference(cellId) {
  return String(cellId || '').trim().toUpperCase();
}

function findSheetIdByName(storageService, sheetName) {
  const normalizedName = String(sheetName || '').trim();
  if (!normalizedName || !storageService || typeof storageService.readTabs !== 'function') {
    return '';
  }
  const tabs = storageService.readTabs();
  if (!Array.isArray(tabs)) return '';
  const match = tabs.find((tab) => {
    if (!tab) return false;
    return (
      String(tab.name || '').trim() === normalizedName ||
      String(tab.id || '').trim() === normalizedName
    );
  });
  return match ? String(match.id || '').trim() : '';
}

function readAttachmentForCell(storageService, sheetId, cellId) {
  if (!storageService || !sheetId || !cellId) return null;
  const raw =
    typeof storageService.getCellValue === 'function'
      ? storageService.getCellValue(sheetId, cellId)
      : '';
  const computed =
    typeof storageService.getCellComputedValue === 'function'
      ? storageService.getCellComputedValue(sheetId, cellId)
      : '';
  return parseAttachmentSourceValue(raw) || parseAttachmentSourceValue(computed);
}

export function resolveImageAttachmentSourceToken(storageService, sheetId, token) {
  const sourceSheetId = String(sheetId || '').trim();
  const rawToken = String(token || '').trim();
  if (!storageService || !sourceSheetId || !rawToken) return null;

  let targetSheetId = sourceSheetId;
  let targetCellId = '';
  const sheetCellMatch =
    /^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$/i.exec(
      rawToken,
    );
  if (sheetCellMatch) {
    targetSheetId = findSheetIdByName(
      storageService,
      sheetCellMatch[1] || sheetCellMatch[2] || '',
    );
    targetCellId = normalizeCellReference(sheetCellMatch[3]);
  } else {
    const localCellMatch = /^([A-Za-z]+[0-9]+)$/i.exec(rawToken);
    if (localCellMatch) {
      targetCellId = normalizeCellReference(localCellMatch[1]);
    } else if (typeof storageService.resolveNamedCell === 'function') {
      const named = storageService.resolveNamedCell(rawToken);
      if (named && named.sheetId && named.cellId) {
        targetSheetId = String(named.sheetId || '').trim();
        targetCellId = normalizeCellReference(named.cellId);
      }
    }
  }
  if (!targetSheetId || !targetCellId) return null;

  const attachment = readAttachmentForCell(storageService, targetSheetId, targetCellId);
  if (!attachment || typeof attachment !== 'object') return null;
  const type = String(attachment.type || '').trim();
  const binaryArtifactId = String(attachment.binaryArtifactId || '').trim();
  if (type.toLowerCase().indexOf('image/') !== 0 || !binaryArtifactId) {
    return null;
  }
  const previewUrl = String(
    attachment.previewUrl || attachment.downloadUrl || attachment.url || '',
  );
  return {
    sheetId: targetSheetId,
    cellId: targetCellId,
    name: String(attachment.name || targetCellId),
    type,
    binaryArtifactId,
    url: previewUrl,
    downloadUrl: String(attachment.downloadUrl || previewUrl),
    previewUrl,
  };
}
