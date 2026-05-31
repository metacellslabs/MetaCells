import { rpc } from '../../../../lib/rpc-client.js';

export const HYDRATED_CELL_TEXT_PURPOSES = Object.freeze({
  DISPLAY_TEXT: 'displayText',
  COMPUTED_PAYLOAD: 'computedPayload',
  SOURCE_DRAFT: 'sourceDraft',
  MATERIALIZED_ARTIFACT_CONTENT: 'materializedArtifactContent',
});

export function getLocalCellRecord(app, sheetId, cellId) {
  if (
    !app ||
    !app.storage ||
    !app.storage.storage ||
    typeof app.storage.storage.getCellRecord !== 'function'
  ) {
    return null;
  }
  return (
    app.storage.storage.getCellRecord(
      sheetId,
      String(cellId || '').toUpperCase(),
    ) || null
  );
}

export function getPreferredCellPayloadField(app, sheetId, cellId) {
  var cell = getLocalCellRecord(app, sheetId, cellId);
  if (!cell || typeof cell !== 'object') return '';
  if (
    cell.displayValuePayloadRef &&
    typeof cell.displayValuePayloadRef === 'object'
  ) {
    return 'displayValue';
  }
  if (cell.valuePayloadRef && typeof cell.valuePayloadRef === 'object') {
    return 'value';
  }
  return '';
}

function getHydratedCellTextCache(app) {
  if (!app || !app.hydratedCellTextByKey) return null;
  return app.hydratedCellTextByKey;
}

function getPendingHydratedCellTextRequests(app) {
  if (!app || !app.pendingHydratedCellTextByKey) return null;
  return app.pendingHydratedCellTextByKey;
}

export function getHydratedCellTextCacheKey(sheetId, cellId, fieldKey) {
  return [
    String(sheetId || ''),
    String(cellId || '').toUpperCase(),
    String(fieldKey || 'displayValue'),
  ].join(':');
}

function getCellPayloadRefSignature(app, sheetId, cellId, fieldKey) {
  var cell = getLocalCellRecord(app, sheetId, cellId);
  if (!cell || typeof cell !== 'object') return '';
  var refKey = String(fieldKey || '') === 'value' ? 'valuePayloadRef' : 'displayValuePayloadRef';
  var ref = cell[refKey];
  if (!ref || typeof ref !== 'object') return '';
  return [
    String(ref.entryId || ''),
    String(ref.ownerId || ''),
    String(ref.fieldKey || ''),
    String(ref.checksum || ''),
    String(ref.updatedAt || ''),
    String(ref.size || ''),
  ].join(':');
}

export function getCachedHydratedCellText(app, sheetId, cellId, fieldKey) {
  var cache = getHydratedCellTextCache(app);
  if (!cache) return undefined;
  var cacheKey = getHydratedCellTextCacheKey(sheetId, cellId, fieldKey);
  if (!Object.prototype.hasOwnProperty.call(cache, cacheKey)) {
    return undefined;
  }
  var entry = cache[cacheKey];
  if (entry && typeof entry === 'object') {
    var expectedSignature = getCellPayloadRefSignature(app, sheetId, cellId, fieldKey);
    if (entry.signature && expectedSignature && entry.signature !== expectedSignature) {
      delete cache[cacheKey];
      return undefined;
    }
    return String(entry.value == null ? '' : entry.value);
  }
  return String(entry == null ? '' : entry);
}

export function getAnyCachedHydratedCellText(app, sheetId, cellId) {
  var displayValue = getCachedHydratedCellText(
    app,
    sheetId,
    cellId,
    'displayValue',
  );
  if (typeof displayValue !== 'undefined') return displayValue;
  return getCachedHydratedCellText(app, sheetId, cellId, 'value');
}

export function cacheHydratedCellText(app, sheetId, cellId, fieldKey, value) {
  var cache = getHydratedCellTextCache(app);
  if (!cache) return String(value == null ? '' : value);
  var cacheKey = getHydratedCellTextCacheKey(sheetId, cellId, fieldKey);
  cache[cacheKey] = {
    value: String(value == null ? '' : value),
    signature: getCellPayloadRefSignature(app, sheetId, cellId, fieldKey),
  };
  return cache[cacheKey].value;
}

function resolveHydratedPayloadValue(payload, fallbackValue) {
  if (payload && Object.prototype.hasOwnProperty.call(payload, 'value')) {
    return String(payload.value == null ? '' : payload.value);
  }
  return String(fallbackValue == null ? '' : fallbackValue);
}

function normalizeHydratedCellTextPurpose(options) {
  var opts = options && typeof options === 'object' ? options : {};
  var purpose = String(opts.purpose || '').trim();
  var allowed = HYDRATED_CELL_TEXT_PURPOSES;
  if (
    purpose === allowed.DISPLAY_TEXT ||
    purpose === allowed.COMPUTED_PAYLOAD ||
    purpose === allowed.SOURCE_DRAFT ||
    purpose === allowed.MATERIALIZED_ARTIFACT_CONTENT
  ) {
    return purpose;
  }
  return opts.preferDisplayValue === true
    ? allowed.DISPLAY_TEXT
    : allowed.COMPUTED_PAYLOAD;
}

export function loadHydratedCellText(
  app,
  sheetId,
  cellId,
  fallbackValue,
  preferredFieldKey,
  options,
) {
  var fallback = String(fallbackValue == null ? '' : fallbackValue);
  var opts = options && typeof options === 'object' ? options : {};
  var purpose = normalizeHydratedCellTextPurpose(opts);
  var normalizedSheetId = String(sheetId || '');
  var normalizedCellId = String(cellId || '').toUpperCase();
  if (purpose === HYDRATED_CELL_TEXT_PURPOSES.SOURCE_DRAFT) {
    return Promise.resolve(fallback);
  }
  if (!app || !app.sheetDocumentId || !normalizedSheetId || !normalizedCellId) {
    return Promise.resolve(fallback);
  }

  var payloadField = String(
    preferredFieldKey ||
      getPreferredCellPayloadField(app, normalizedSheetId, normalizedCellId) ||
      '',
  );
  if (payloadField) {
    var cachedPayloadValue = getCachedHydratedCellText(
      app,
      normalizedSheetId,
      normalizedCellId,
      payloadField,
    );
    if (typeof cachedPayloadValue !== 'undefined') {
      return Promise.resolve(cachedPayloadValue);
    }
    var pendingRequests = getPendingHydratedCellTextRequests(app);
    var pendingKey = getHydratedCellTextCacheKey(
      normalizedSheetId,
      normalizedCellId,
      payloadField,
    );
    if (
      pendingRequests &&
      Object.prototype.hasOwnProperty.call(pendingRequests, pendingKey)
    ) {
      return pendingRequests[pendingKey];
    }
    var request = rpc(
      'sheets.cellPayload',
      app.sheetDocumentId,
      normalizedSheetId,
      normalizedCellId,
      payloadField,
    )
      .then(function (payload) {
        var hydrated = resolveHydratedPayloadValue(payload, fallback);
        cacheHydratedCellText(
          app,
          normalizedSheetId,
          normalizedCellId,
          payloadField,
          hydrated,
        );
        return hydrated;
      })
      .finally(function () {
        if (pendingRequests) delete pendingRequests[pendingKey];
      });
    if (pendingRequests) pendingRequests[pendingKey] = request;
    return request;
  }

  var pendingFallbackRequests = getPendingHydratedCellTextRequests(app);
  var fallbackKey = getHydratedCellTextCacheKey(
    normalizedSheetId,
    normalizedCellId,
    'cellContent',
  );
  if (
    pendingFallbackRequests &&
    Object.prototype.hasOwnProperty.call(pendingFallbackRequests, fallbackKey)
  ) {
    return pendingFallbackRequests[fallbackKey];
  }

  var contentRequest = rpc(
    'sheets.cellContent',
    app.sheetDocumentId,
    normalizedSheetId,
    normalizedCellId,
  )
    .then(function (cellContent) {
      if (!cellContent) return fallback;
      if (
        String(preferredFieldKey || '') === 'displayValue' ||
        purpose === HYDRATED_CELL_TEXT_PURPOSES.DISPLAY_TEXT
      ) {
        return String(
          cellContent.displayValue || cellContent.value || fallback || '',
        );
      }
      return String(
        cellContent.value || cellContent.displayValue || fallback || '',
      );
    })
    .finally(function () {
      if (pendingFallbackRequests) delete pendingFallbackRequests[fallbackKey];
    });
  if (pendingFallbackRequests) pendingFallbackRequests[fallbackKey] = contentRequest;
  return contentRequest;
}
