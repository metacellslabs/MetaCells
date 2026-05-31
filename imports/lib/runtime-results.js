import {
  CELL_STATUSES,
  getCellStatusName,
  isRuntimeInvocationPending,
  normalizeCellStatusCode,
} from './cell-state.js';

/** @typedef {import('../types/cell-state').CellStatusCode} CellStatusCode */
/** @typedef {Record<string, any>} RuntimeResultObject */

export const RUNTIME_VALUE_MARKERS = Object.freeze({
  ERROR: '#ERROR',
  REF: '#REF!',
  SELECT_FILE: '#SELECT_FILE',
});

/**
 * @param {unknown} value
 * @returns {value is RuntimeResultObject}
 */
function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

/**
 * @param {RuntimeResultObject | unknown} input
 * @param {CellStatusCode} [fallback]
 * @returns {CellStatusCode}
 */
function normalizeResultStatusCode(input = {}, fallback = CELL_STATUSES.RESOLVED) {
  const source = isPlainObject(input) ? input : {};
  if (source.error != null && normalizeText(source.error)) {
    return CELL_STATUSES.FAILED;
  }
  if (Object.prototype.hasOwnProperty.call(source, 'statusCode')) {
    return normalizeCellStatusCode(source.statusCode, fallback);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'state')) {
    return normalizeCellStatusCode(source.state, fallback);
  }
  return fallback;
}

/**
 * @param {RuntimeResultObject | unknown} [input]
 * @returns {RuntimeResultObject}
 */
export function buildCellRuntimePatch(input = {}) {
  const source = isPlainObject(input) ? input : {};
  const error = normalizeText(source.error);
  const statusCode = normalizeResultStatusCode(
    { ...source, error },
    error ? CELL_STATUSES.FAILED : CELL_STATUSES.RESOLVED,
  );
  const value = Object.prototype.hasOwnProperty.call(source, 'value')
    ? String(source.value == null ? '' : source.value)
    : Object.prototype.hasOwnProperty.call(source, 'computedValue')
      ? String(source.computedValue == null ? '' : source.computedValue)
      : '';
  const displayValue = Object.prototype.hasOwnProperty.call(source, 'displayValue')
    ? String(source.displayValue == null ? '' : source.displayValue)
    : value;

  const patch = /** @type {RuntimeResultObject} */ ({
    state: getCellStatusName(statusCode),
    value: error ? RUNTIME_VALUE_MARKERS.ERROR : value,
    displayValue: error ? RUNTIME_VALUE_MARKERS.ERROR : displayValue,
    error,
  });

  [
    'displayShort',
    'sourceVersion',
    'computedVersion',
    'dependencyVersion',
    'dependencySignature',
    'generatedBy',
    'lastProcessedChannelEventIds',
    'channelFeedMeta',
  ].forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      patch[key] = source[key];
    }
  });

  if (isPlainObject(source.meta)) {
    patch.meta = source.meta;
  }

  return patch;
}

/**
 * @param {RuntimeResultObject | unknown} [input]
 * @returns {RuntimeResultObject}
 */
export function buildFormulaRuntimeResult(input = {}) {
  const source = isPlainObject(input) ? input : {};
  const error = normalizeText(source.error);
  const statusCode = normalizeResultStatusCode(
    { ...source, error },
    error ? CELL_STATUSES.FAILED : CELL_STATUSES.RESOLVED,
  );
  const computedValue = Object.prototype.hasOwnProperty.call(source, 'computedValue')
    ? source.computedValue == null ? '' : source.computedValue
    : Object.prototype.hasOwnProperty.call(source, 'value')
      ? source.value == null ? '' : source.value
      : '';
  const displayValue = Object.prototype.hasOwnProperty.call(source, 'displayValue')
    ? String(source.displayValue == null ? '' : source.displayValue)
    : String(computedValue == null ? '' : computedValue);

  const result = /** @type {RuntimeResultObject} */ ({
    pending: isRuntimeInvocationPending(source),
    state: getCellStatusName(statusCode),
    error,
    computedValue: error ? RUNTIME_VALUE_MARKERS.ERROR : computedValue,
    displayValue: error ? RUNTIME_VALUE_MARKERS.ERROR : displayValue,
  });

  [
    'record',
    'spillMatrix',
    'connectorId',
    'kind',
    'channelLabel',
    'attachment',
    'artifactStatus',
    'runId',
  ].forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      result[key] = source[key];
    }
  });

  return result;
}

/**
 * @param {RuntimeResultObject} [input]
 * @returns {RuntimeResultObject}
 */
export function buildResolvedFormulaResult(input = {}) {
  return buildFormulaRuntimeResult({
    ...input,
    statusCode: CELL_STATUSES.RESOLVED,
    error: '',
  });
}

/**
 * @param {RuntimeResultObject | unknown} [input]
 * @returns {RuntimeResultObject}
 */
export function buildFailedFormulaResult(input = {}) {
  const source = isPlainObject(input) ? input : {};
  return buildFormulaRuntimeResult({
    ...source,
    statusCode: CELL_STATUSES.FAILED,
    error: normalizeText(source.error) || 'Formula invocation failed',
    computedValue: RUNTIME_VALUE_MARKERS.ERROR,
    displayValue: RUNTIME_VALUE_MARKERS.ERROR,
  });
}
