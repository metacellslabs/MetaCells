function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function stripCodeFence(value) {
  const text = normalizeText(value);
  const match = /^```(?:json|csv|text)?\s*([\s\S]*?)\s*```$/i.exec(text);
  return match ? normalizeText(match[1]) : text;
}

function normalizeSpillValue(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return JSON.stringify(value);
}

function normalizeMatrix(rows, maxCells) {
  const source = Array.isArray(rows) ? rows : [];
  const matrix = source.map((row) =>
    (Array.isArray(row) ? row : [row]).map(normalizeSpillValue),
  );
  const columnCount = matrix.reduce(
    (maximum, row) => Math.max(maximum, row.length),
    0,
  );
  const normalized = matrix
    .filter((row) => row.length > 0)
    .map((row) => {
      const next = row.slice();
      while (next.length < columnCount) next.push('');
      return next;
    });
  const cellCount = normalized.length * columnCount;
  if (cellCount > maxCells) {
    const error = new Error(`Runtime V2 spill exceeds ${maxCells} cells`);
    error.retryable = false;
    throw error;
  }
  return normalized;
}

function parseJsonMatrix(text, kind, maxCells) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_error) {
    return null;
  }
  const value =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed.rows || parsed.items || parsed.data || parsed
      : parsed;
  if (!Array.isArray(value)) return null;
  if (kind === 'list') {
    return normalizeMatrix(
      value.map((item) => [normalizeSpillValue(item)]),
      maxCells,
    );
  }
  if (value.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
    const headers = [];
    for (const item of value) {
      for (const key of Object.keys(item)) {
        if (!headers.includes(key)) headers.push(key);
      }
    }
    return normalizeMatrix(
      [
        headers,
        ...value.map((item) => headers.map((header) => item[header])),
      ],
      maxCells,
    );
  }
  return normalizeMatrix(value, maxCells);
}

function parseDelimitedTable(text, maxCells) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  const delimiter = lines.some((line) => line.includes('|')) ? '|' : ',';
  return normalizeMatrix(
    lines
      .map((line) =>
        line
          .replace(/^\||\|$/g, '')
          .split(delimiter)
          .map((value) => value.trim()),
      )
      .filter(
        (row) =>
          !row.every((value) => /^:?-{2,}:?$/.test(value)),
      ),
    maxCells,
  );
}

export function parseRuntimeV2SpillMatrix(content, kind, options = {}) {
  const normalizedKind = normalizeText(kind).toLowerCase();
  if (!['list', 'table'].includes(normalizedKind)) {
    throw new Error(`Unsupported Runtime V2 spill kind: ${normalizedKind || 'missing'}`);
  }
  const maxCells = Math.max(1, Number(options.maxCells) || 500);
  const text = stripCodeFence(content);
  if (!text) {
    const error = new Error('Runtime V2 spill provider result is empty');
    error.retryable = false;
    throw error;
  }
  const jsonMatrix = parseJsonMatrix(text, normalizedKind, maxCells);
  if (jsonMatrix) return jsonMatrix;
  if (normalizedKind === 'table') {
    return parseDelimitedTable(text, maxCells);
  }
  return normalizeMatrix(
    text
      .split(/\r?\n/)
      .map((line) =>
        line
          .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
          .trim(),
      )
      .filter(Boolean)
      .map((line) => [line]),
    maxCells,
  );
}

function parseCellAddress(cellId) {
  const match = /^([A-Z]+)([1-9][0-9]*)$/.exec(
    normalizeText(cellId).toUpperCase(),
  );
  if (!match) throw new Error(`Invalid spill source cell: ${cellId}`);
  let column = 0;
  for (const char of match[1]) {
    column = column * 26 + (char.charCodeAt(0) - 64);
  }
  return {
    column,
    row: Number(match[2]),
  };
}

function columnNumberToLabel(value) {
  let current = Math.max(0, Number(value) || 0);
  let label = '';
  while (current > 0) {
    const remainder = (current - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    current = Math.floor((current - 1) / 26);
  }
  return label;
}

export function buildRuntimeV2SpillTargets(sourceCellId, matrix) {
  const source = parseCellAddress(sourceCellId);
  const rows = Array.isArray(matrix) ? matrix : [];
  const targets = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : [];
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      targets.push({
        rowIndex,
        columnIndex,
        cellId:
          columnNumberToLabel(source.column + columnIndex) +
          String(source.row + rowIndex + 1),
        value: row[columnIndex],
      });
    }
  }
  return targets;
}
