function escapeCsvCell(value) {
  var text = String(value == null ? '' : value);
  if (/[",\n]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

function matrixToCsv(matrix) {
  var rows = Array.isArray(matrix) ? matrix : [];
  return rows
    .map((row) =>
      (Array.isArray(row) ? row : [row])
        .map((value) => escapeCsvCell(value))
        .join(','),
    )
    .join('\n');
}

export function isFormulaMultiValue(value) {
  return !!(
    value &&
    typeof value === 'object' &&
    value.kind === 'multi-value' &&
    Array.isArray(value.items)
  );
}

export function isFormulaValueItem(value) {
  return !!(
    value &&
    typeof value === 'object' &&
    value.kind === 'multi-value-item'
  );
}

export function unwrapFormulaValue(value) {
  if (isFormulaValueItem(value)) return value.value;
  if (isFormulaMultiValue(value)) return formulaValueToString(value);
  return value;
}

export function formulaValueToString(value) {
  if (isFormulaValueItem(value)) {
    return String(value.value == null ? '' : value.value);
  }
  if (!isFormulaMultiValue(value)) {
    return String(value == null ? '' : value);
  }
  var rows = Array.isArray(value.rows) ? value.rows : [];
  if (rows.length) {
    return matrixToCsv(
      rows.map((row) =>
        (Array.isArray(row) ? row : [row]).map((item) =>
          unwrapFormulaValue(item),
        ),
      ),
    );
  }
  return matrixToCsv(value.items.map((item) => [unwrapFormulaValue(item)]));
}

export function createFormulaValueItem(input) {
  var source = input && typeof input === 'object' ? input : {};
  var value = source.value;
  var item = {
    kind: 'multi-value-item',
    itemKind: String(source.itemKind || source.kind || 'literal'),
    value,
  };

  ['source', 'sheetId', 'ref', 'name', 'rawMode'].forEach((key) => {
    if (typeof source[key] !== 'undefined') item[key] = source[key];
  });

  Object.defineProperty(item, 'toString', {
    enumerable: false,
    value() {
      return String(this.value == null ? '' : this.value);
    },
  });
  Object.defineProperty(item, 'valueOf', {
    enumerable: false,
    value() {
      var text = String(this.value == null ? '' : this.value).trim();
      if (text && Number.isFinite(Number(text))) return Number(text);
      return this.toString();
    },
  });
  Object.defineProperty(item, Symbol.toPrimitive, {
    enumerable: false,
    value(hint) {
      if (hint === 'number') return this.valueOf();
      return this.toString();
    },
  });

  return item;
}

export function createFormulaMultiValue(input) {
  var source = input && typeof input === 'object' ? input : {};
  var items = Array.isArray(source.items) ? source.items : [];
  var rows = Array.isArray(source.rows) ? source.rows : [];
  var value = {
    kind: 'multi-value',
    source: String(source.source || ''),
    items,
    rows,
  };

  ['sheetId', 'startCellId', 'endCellId', 'rawMode'].forEach((key) => {
    if (typeof source[key] !== 'undefined') value[key] = source[key];
  });

  Object.defineProperty(value, 'toString', {
    enumerable: false,
    value() {
      return formulaValueToString(this);
    },
  });
  Object.defineProperty(value, 'valueOf', {
    enumerable: false,
    value() {
      return this.toString();
    },
  });
  Object.defineProperty(value, Symbol.toPrimitive, {
    enumerable: false,
    value() {
      return this.toString();
    },
  });

  return value;
}
