// @ts-check

/** @typedef {import('../types/cell-state').CellState} CellState */

/**
 * @param {unknown} value
 * @returns {value is CellState}
 */
export function isCellState(value) {
  return (
    value === '' ||
    value === 'resolved' ||
    value === 'pending' ||
    value === 'stale' ||
    value === 'error'
  );
}

/**
 * @param {unknown} value
 * @param {CellState} [fallback='']
 * @returns {CellState}
 */
export function normalizeCellState(value, fallback = '') {
  var normalized = String(value == null ? '' : value).trim().toLowerCase();
  return isCellState(normalized) ? normalized : fallback;
}
