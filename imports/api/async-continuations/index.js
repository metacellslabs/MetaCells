const continuationHandlersByKind = new Map();

function normalizeContinuationKind(kind) {
  return String(kind || '').trim().toLowerCase();
}

export const ASYNC_CONTINUATION_KIND = {
  WORKBOOK_CELL: 'workbook-cell',
  VIRTUAL_FORMULA_EXTERNAL: 'virtual-formula-external',
};

export function registerAsyncContinuationHandler(kind, handlers = {}) {
  const normalizedKind = normalizeContinuationKind(kind);
  if (!normalizedKind) return;
  const source = handlers && typeof handlers === 'object' ? handlers : {};
  continuationHandlersByKind.set(normalizedKind, {
    onSuccess:
      typeof source.onSuccess === 'function' ? source.onSuccess : null,
    onFailure:
      typeof source.onFailure === 'function' ? source.onFailure : null,
  });
}

export async function continueAsyncContinuationSuccess(
  kind,
  queueMeta,
  payload = {},
) {
  const normalizedKind = normalizeContinuationKind(kind);
  const handlers = continuationHandlersByKind.get(normalizedKind) || null;
  if (!handlers || typeof handlers.onSuccess !== 'function') {
    return null;
  }
  return handlers.onSuccess(queueMeta, payload);
}

export async function continueAsyncContinuationFailure(
  kind,
  queueMeta,
  payload = {},
) {
  const normalizedKind = normalizeContinuationKind(kind);
  const handlers = continuationHandlersByKind.get(normalizedKind) || null;
  if (!handlers || typeof handlers.onFailure !== 'function') {
    return null;
  }
  return handlers.onFailure(queueMeta, payload);
}
