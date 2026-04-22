export const CELL_REFERENCE_SOURCE = '\\$?[A-Za-z]+\\$?[0-9]+';

export function parseCellReferenceParts(cellId) {
  var match = /^\$?([A-Za-z]+)\$?([0-9]+)$/.exec(String(cellId || '').trim());
  if (!match) return null;
  return {
    colLabel: String(match[1] || '').toUpperCase(),
    rowLabel: String(match[2] || ''),
  };
}

export function normalizeCellReference(cellId) {
  var parts = parseCellReferenceParts(cellId);
  if (!parts) return String(cellId || '').trim().toUpperCase();
  return parts.colLabel + parts.rowLabel;
}
