const DAY_MS = 24 * 60 * 60 * 1000;
const SHEETS_EPOCH_UTC = Date.UTC(1899, 11, 30);

function normalizeTwoDigitYear(value) {
  const year = Number(value);
  if (!Number.isFinite(year)) return NaN;
  if (year >= 100) return year;
  return year >= 70 ? 1900 + year : 2000 + year;
}

function validUtcDate(year, month, day) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  ) {
    return null;
  }
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function normalizedUtcDate(year, month, day) {
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return null;
  }
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(Math.trunc(year), Math.trunc(month) - 1, Math.trunc(day));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function dateToSpreadsheetSerial(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return NaN;
  return Math.floor(
    (Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
    ) -
      SHEETS_EPOCH_UTC) /
      DAY_MS,
  );
}

export function spreadsheetSerialToDate(serial) {
  const value = Number(serial);
  if (!Number.isFinite(value)) return null;
  return new Date(SHEETS_EPOCH_UTC + Math.floor(value) * DAY_MS);
}

export function spreadsheetSerialToDateTime(serial) {
  const value = Number(serial);
  if (!Number.isFinite(value)) return null;
  return new Date(SHEETS_EPOCH_UTC + value * DAY_MS);
}

export function formatSpreadsheetDateISO(dateOrSerial) {
  const date =
    dateOrSerial instanceof Date
      ? dateOrSerial
      : spreadsheetSerialToDate(dateOrSerial);
  if (!date || Number.isNaN(date.getTime())) return '';
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function createSpreadsheetDateFromParts(year, month, day) {
  let normalizedYear = Number(year);
  const normalizedMonth = Number(month);
  const normalizedDay = Number(day);
  if (!Number.isFinite(normalizedYear)) return null;
  if (normalizedYear >= 0 && normalizedYear < 1900) {
    normalizedYear += 1900;
  }
  const date = normalizedUtcDate(normalizedYear, normalizedMonth, normalizedDay);
  if (!date) return null;
  const serial = dateToSpreadsheetSerial(date);
  return { date, serial, text: formatSpreadsheetDateISO(serial) };
}

export function parseSpreadsheetDateValue(value, options = {}) {
  if (value && typeof value === 'object' && value.kind === 'formula-date') {
    return {
      date: spreadsheetSerialToDate(value.serial),
      serial: value.serial,
      text: value.text,
    };
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const serial = dateToSpreadsheetSerial(value);
    return {
      date: spreadsheetSerialToDate(serial),
      serial,
      text: formatSpreadsheetDateISO(serial),
    };
  }
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;

  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match) {
    const date = validUtcDate(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
    );
    if (!date) return null;
    const serial = dateToSpreadsheetSerial(date);
    return { date, serial, text: formatSpreadsheetDateISO(serial) };
  }

  match = /^(\d{1,2})[\/.](\d{1,2})[\/.](\d{2}|\d{4})$/.exec(text);
  if (match) {
    const dayFirst = options.dayFirst !== false;
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = normalizeTwoDigitYear(match[3]);
    const day = dayFirst ? first : second;
    const month = dayFirst ? second : first;
    const date = validUtcDate(year, month, day);
    if (!date) return null;
    const serial = dateToSpreadsheetSerial(date);
    return { date, serial, text: formatSpreadsheetDateISO(serial) };
  }

  return null;
}

export function createFormulaDateValue(input) {
  const parsed = parseSpreadsheetDateValue(input);
  if (!parsed) return null;
  const value = {
    kind: 'formula-date',
    serial: parsed.serial,
    text: parsed.text,
  };
  Object.defineProperty(value, 'toString', {
    enumerable: false,
    value() {
      return this.text;
    },
  });
  Object.defineProperty(value, 'valueOf', {
    enumerable: false,
    value() {
      return this.serial;
    },
  });
  Object.defineProperty(value, Symbol.toPrimitive, {
    enumerable: false,
    value(hint) {
      return hint === 'string' ? this.text : this.serial;
    },
  });
  return value;
}

export function createFormulaDateValueFromSerial(serial) {
  const value = Number(serial);
  if (!Number.isFinite(value)) return null;
  return createFormulaDateValue(formatSpreadsheetDateISO(value));
}

export function isFormulaDateValue(value) {
  return !!(value && typeof value === 'object' && value.kind === 'formula-date');
}

export function formulaDateBinaryOp(op, left, right) {
  const leftDate =
    isFormulaDateValue(left) || left instanceof Date
      ? parseSpreadsheetDateValue(left)
      : null;
  const rightDate =
    isFormulaDateValue(right) || right instanceof Date
      ? parseSpreadsheetDateValue(right)
      : null;
  const leftNumber = Number(left);
  const rightNumber = Number(right);

  if (op === '+') {
    if (leftDate && Number.isFinite(rightNumber)) {
      return createFormulaDateValueFromSerial(leftDate.serial + rightNumber);
    }
    if (rightDate && Number.isFinite(leftNumber)) {
      return createFormulaDateValueFromSerial(rightDate.serial + leftNumber);
    }
    return left + right;
  }

  if (op === '-') {
    if (leftDate && rightDate) return leftDate.serial - rightDate.serial;
    if (leftDate && Number.isFinite(rightNumber)) {
      return createFormulaDateValueFromSerial(leftDate.serial - rightNumber);
    }
    return left - right;
  }

  return undefined;
}

export function formulaDateCompareOp(op, left, right) {
  const leftDate =
    isFormulaDateValue(left) || left instanceof Date
      ? parseSpreadsheetDateValue(left)
      : null;
  const rightDate =
    isFormulaDateValue(right) || right instanceof Date
      ? parseSpreadsheetDateValue(right)
      : null;
  const normalizedOp = String(op || '').trim();
  const leftComparable = leftDate ? leftDate.serial : left;
  const rightComparable = rightDate ? rightDate.serial : right;

  switch (normalizedOp) {
    case '=':
    case '==':
      return leftComparable == rightComparable;
    case '<>':
    case '!=':
      return leftComparable != rightComparable;
    case '>':
      return leftComparable > rightComparable;
    case '<':
      return leftComparable < rightComparable;
    case '>=':
      return leftComparable >= rightComparable;
    case '<=':
      return leftComparable <= rightComparable;
    default:
      return false;
  }
}
