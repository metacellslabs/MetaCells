import {
  createFormulaMultiValue,
  createFormulaValueItem,
  formulaValueToString,
  isFormulaMultiValue,
  isFormulaValueItem,
  unwrapFormulaValue,
} from '../formula-value.js';
import {
  isFormulaDateValue,
  parseSpreadsheetDateValue,
  spreadsheetSerialToDate,
} from '../date-values.js';

function isNumberLike(value) {
  value = unwrapFormulaValue(value);
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!text) return false;
  return Number.isFinite(Number(text));
}

function toNumber(value) {
  value = unwrapFormulaValue(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return 0;
    const numeric = Number(text);
    return Number.isFinite(numeric) ? numeric : 0;
  }
  return 0;
}

function parseCsv(text) {
  const input = String(text == null ? '' : text);
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charAt(i);
    const next = input.charAt(i + 1);

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
        continue;
      }
      if (ch === '"') {
        inQuotes = false;
        continue;
      }
      cell += ch;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    if (ch === '\r') {
      continue;
    }
    cell += ch;
  }

  row.push(cell);
  rows.push(row);
  return rows;
}

function normalizeScalar(value) {
  value = unwrapFormulaValue(value);
  if (value == null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (isFormulaDateValue(value)) return value;
  return String(value);
}

function coerceScalar(value) {
  value = unwrapFormulaValue(value);
  if (value == null) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text && Number.isFinite(Number(text))) return Number(text);
    return value;
  }
  return value;
}

function toMatrix(value) {
  if (isFormulaMultiValue(value)) {
    return value.rows.map((row) =>
      (Array.isArray(row) ? row : [row]).map((item) =>
        normalizeScalar(item),
      ),
    );
  }

  if (isFormulaValueItem(value)) {
    return [[normalizeScalar(value)]];
  }

  if (Array.isArray(value)) {
    if (!value.length) return [];
    if (Array.isArray(value[0])) {
      return value.map((row) => row.map(normalizeScalar));
    }
    return [value.map(normalizeScalar)];
  }

  if (value == null) return [['']];

  if (typeof value === 'string') {
    const text = value;
    if (
      text.indexOf('\n') !== -1 ||
      text.indexOf(',') !== -1 ||
      text.indexOf('"') !== -1
    ) {
      return parseCsv(text);
    }
    return [[text]];
  }

  return [[normalizeScalar(value)]];
}

function flattenValues(values) {
  if (!Array.isArray(values)) return [];
  const out = [];

  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    const matrix = toMatrix(value);
    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
      for (
        let colIndex = 0;
        colIndex < matrix[rowIndex].length;
        colIndex += 1
      ) {
        out.push(matrix[rowIndex][colIndex]);
      }
    }
  }

  return out;
}

function firstScalar(value) {
  const matrix = toMatrix(value);
  if (!matrix.length || !matrix[0].length) return '';
  return matrix[0][0];
}

function isBlank(value) {
  value = unwrapFormulaValue(value);
  return value == null || String(value).trim() === '';
}

function matchesCriteria(candidate, criteria) {
  const rawCriteria = firstScalar(criteria);
  const text = String(rawCriteria == null ? '' : rawCriteria).trim();
  const candidateValue = normalizeScalar(candidate);

  if (!text) return isBlank(candidateValue);

  const match = /^(<=|>=|<>|=|<|>)(.*)$/.exec(text);
  const operator = match ? match[1] : '=';
  const operandText = match ? String(match[2] || '').trim() : text;

  const candidateNumeric = isNumberLike(candidateValue);
  const operandNumeric = isNumberLike(operandText);
  const candidateDate = parseSpreadsheetDateValue(candidateValue);
  const operandDate = parseSpreadsheetDateValue(operandText);

  const compareAsDate = !!(candidateDate && operandDate);
  const left = compareAsDate
    ? candidateDate.serial
    : candidateNumeric && operandNumeric
      ? Number(candidateValue)
      : String(candidateValue);
  const right = compareAsDate
    ? operandDate.serial
    : candidateNumeric && operandNumeric
      ? Number(operandText)
      : String(operandText);

  switch (operator) {
    case '=':
      return left === right;
    case '<>':
      return left !== right;
    case '>':
      return left > right;
    case '<':
      return left < right;
    case '>=':
      return left >= right;
    case '<=':
      return left <= right;
    default:
      return false;
  }
}

function matrixColumn(matrix, columnIndex) {
  const col = Math.max(0, Number(columnIndex || 0));
  return matrix.map((row) =>
    Array.isArray(row) && row.length > col ? row[col] : '',
  );
}

function matrixCell(matrix, rowIndex, columnIndex) {
  const row = Math.max(0, Number(rowIndex || 0));
  const col = Math.max(0, Number(columnIndex || 0));
  if (!Array.isArray(matrix[row])) return '';
  return typeof matrix[row][col] === 'undefined' ? '' : matrix[row][col];
}

function escapeCsvCell(value) {
  const text = String(value == null ? '' : value);
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function matrixToCsv(matrix) {
  const rows = Array.isArray(matrix) ? matrix : [];
  return rows
    .map((row) =>
      (Array.isArray(row) ? row : [row])
        .map((value) => escapeCsvCell(value))
        .join(','),
    )
    .join('\n');
}

function normalizeMultiValueArg(value, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const source = String(
    opts.source || (isFormulaMultiValue(value) ? value.source : '') || '',
  );
  const items = [];
  const rows = [];

  function pushValue(itemValue) {
    if (isFormulaMultiValue(itemValue)) {
      for (let i = 0; i < itemValue.items.length; i += 1) {
        items.push(itemValue.items[i]);
      }
      if (Array.isArray(itemValue.rows) && itemValue.rows.length) {
        for (let r = 0; r < itemValue.rows.length; r += 1) {
          rows.push(itemValue.rows[r]);
        }
      }
      return;
    }
    if (isFormulaValueItem(itemValue)) {
      items.push(itemValue);
      rows.push([itemValue]);
      return;
    }
    const item = createFormulaValueItem({
      itemKind: 'literal',
      source: '',
      value: itemValue == null ? '' : itemValue,
    });
    items.push(item);
    rows.push([item]);
  }

  if (Array.isArray(value) && !isFormulaMultiValue(value)) {
    for (let i = 0; i < value.length; i += 1) {
      pushValue(value[i]);
    }
  } else {
    pushValue(value);
  }

  const emptyMode = String(opts.empty || 'preserve');
  const filteredItems =
    emptyMode === 'ignore'
      ? items.filter((item) => String(unwrapFormulaValue(item)).trim() !== '')
      : items;
  const normalizedRows =
    emptyMode === 'ignore' ? filteredItems.map((item) => [item]) : rows;

  return createFormulaMultiValue({
    source,
    items: filteredItems,
    rows: normalizedRows,
  });
}

function parseDate(value) {
  const parsed = parseSpreadsheetDateValue(value);
  if (parsed) return parsed.date;
  const scalar = firstScalar(value);
  const numeric = Number(scalar);
  return Number.isFinite(numeric) ? spreadsheetSerialToDate(numeric) : null;
}

function parseDateSerial(value) {
  const parsed = parseSpreadsheetDateValue(value);
  if (parsed) return parsed.serial;
  const scalar = firstScalar(value);
  const numeric = Number(scalar);
  return Number.isFinite(numeric) ? numeric : NaN;
}

function diffDays(start, end) {
  const dayMs = 24 * 60 * 60 * 1000;
  return Math.floor((end.getTime() - start.getTime()) / dayMs);
}

function diffMonths(start, end) {
  let months =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (end.getUTCMonth() - start.getUTCMonth());
  if (end.getUTCDate() < start.getUTCDate()) {
    months -= 1;
  }
  return months;
}

function diffYears(start, end) {
  let years = end.getUTCFullYear() - start.getUTCFullYear();
  const endMonth = end.getUTCMonth();
  const startMonth = start.getUTCMonth();
  if (
    endMonth < startMonth ||
    (endMonth === startMonth && end.getUTCDate() < start.getUTCDate())
  ) {
    years -= 1;
  }
  return years;
}

export const formulaHelpers = {
  toNumber,
  toMatrix,
  flattenValues,
  firstScalar,
  coerceScalar,
  isBlank,
  isNumberLike,
  matchesCriteria,
  matrixColumn,
  matrixCell,
  matrixToCsv,
  normalizeMultiValueArg,
  formulaValueToString,
  isFormulaMultiValue,
  isFormulaValueItem,
  unwrapFormulaValue,
  parseDate,
  parseDateSerial,
  diffDays,
  diffMonths,
  diffYears,
};
