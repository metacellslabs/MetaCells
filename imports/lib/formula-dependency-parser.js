import {
  CELL_REFERENCE_SOURCE,
  normalizeCellReference,
  parseCellReferenceParts,
} from './cell-reference.js';

const EXPLICIT_MENTION_PATTERN = new RegExp(
  `(_)?@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|(_)?@(${CELL_REFERENCE_SOURCE}):(${CELL_REFERENCE_SOURCE})|(_)?@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!(${CELL_REFERENCE_SOURCE})|(_)?@(${CELL_REFERENCE_SOURCE})|(_)?@([A-Za-z_][A-Za-z0-9_]*)`,
  'g',
);

const LOCAL_CELL_REFERENCE_PATTERN = new RegExp(
  `(^|[^@!A-Za-z0-9_])(${CELL_REFERENCE_SOURCE})(?![A-Za-z0-9_])`,
  'g',
);

export function replaceExplicitMentionTokens(text, replacer) {
  const source = String(text == null ? '' : text);
  if (!source || typeof replacer !== 'function') return source;
  const pattern = new RegExp(
    EXPLICIT_MENTION_PATTERN.source,
    EXPLICIT_MENTION_PATTERN.flags,
  );
  return source.replace(pattern, replacer);
}

function expandRowOnlyMentionRanges(text) {
  return String(text == null ? '' : text).replace(
    /(_)?@((?:'[^']+'|[A-Za-z][A-Za-z0-9 _-]*)!)?(\$?[A-Za-z]+)(\$?[0-9]+):\$?([0-9]+)\b/g,
    function (_match, rawPrefix, sheetPrefix, columnLabel, startRow, endRow) {
      return (
        (rawPrefix || '') +
        '@' +
        (sheetPrefix || '') +
        columnLabel +
        startRow +
        ':' +
        columnLabel +
        endRow
      );
    },
  );
}

function maskQuotedText(text) {
  const source = String(text == null ? '' : text);
  let quote = '';
  let escaped = false;
  let result = '';
  for (let index = 0; index < source.length; index += 1) {
    const char = source.charAt(index);
    if (quote) {
      result += ' ';
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      result += ' ';
      continue;
    }
    result += char;
  }
  return result;
}

function columnLabelToNumber(label) {
  const normalized = String(label || '').trim().toUpperCase();
  let value = 0;
  for (const char of normalized) {
    value = value * 26 + (char.charCodeAt(0) - 64);
  }
  return value;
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

export function expandCanonicalCellRange(startCellId, endCellId, options = {}) {
  const start = parseCellReferenceParts(startCellId);
  const end = parseCellReferenceParts(endCellId);
  if (!start || !end) return [];
  const maxCells = Math.max(1, Number(options.maxCells) || 500);
  const startColumn = columnLabelToNumber(start.colLabel);
  const endColumn = columnLabelToNumber(end.colLabel);
  const minColumn = Math.min(startColumn, endColumn);
  const maxColumn = Math.max(startColumn, endColumn);
  const minRow = Math.min(Number(start.rowLabel), Number(end.rowLabel));
  const maxRow = Math.max(Number(start.rowLabel), Number(end.rowLabel));
  const cells = [];
  for (let row = minRow; row <= maxRow; row += 1) {
    for (let column = minColumn; column <= maxColumn; column += 1) {
      cells.push(`${columnNumberToLabel(column)}${row}`);
      if (cells.length > maxCells) {
        throw new Error(`Formula dependency range exceeds ${maxCells} cells`);
      }
    }
  }
  return cells;
}

export function collectExplicitMentionTokens(text) {
  const source = expandRowOnlyMentionRanges(text);
  if (!source) return [];

  const pattern = EXPLICIT_MENTION_PATTERN;
  pattern.lastIndex = 0;
  const results = [];
  const seen = new Set();
  let match;

  while ((match = pattern.exec(source))) {
    if (match.index > 0 && source.charAt(match.index - 1) === '@') {
      continue;
    }
    let token = null;

    if (match[4] && match[5]) {
      const rangeSheetName = match[2] || match[3] || '';
      token = {
        rawMode: match[1] === '_',
        kind: 'sheet-region',
        displayToken:
          '@' +
          (match[2]
            ? "'" + rangeSheetName + "'"
            : String(rangeSheetName || '')) +
          '!' +
          normalizeCellReference(match[4]) +
          ':' +
          normalizeCellReference(match[5]),
        sheetName: rangeSheetName,
        startCellId: normalizeCellReference(match[4]),
        endCellId: normalizeCellReference(match[5]),
      };
    } else if (match[7] && match[8]) {
      token = {
        rawMode: match[6] === '_',
        kind: 'region',
        displayToken:
          '@' +
          normalizeCellReference(match[7]) +
          ':' +
          normalizeCellReference(match[8]),
        startCellId: normalizeCellReference(match[7]),
        endCellId: normalizeCellReference(match[8]),
      };
    } else if (match[12]) {
      const sheetName = match[10] || match[11] || '';
      token = {
        rawMode: match[9] === '_',
        kind: 'sheet-cell',
        displayToken:
          '@' +
          (match[10] ? "'" + sheetName + "'" : String(sheetName || '')) +
          '!' +
          normalizeCellReference(match[12]),
        sheetName,
        cellId: normalizeCellReference(match[12]),
      };
    } else if (match[14]) {
      token = {
        rawMode: match[13] === '_',
        kind: 'plain',
        displayToken: '@' + normalizeCellReference(match[14]),
        token: normalizeCellReference(match[14]),
      };
    } else if (match[16]) {
      token = {
        rawMode: match[15] === '_',
        kind: 'plain',
        displayToken: '@' + String(match[16] || '').trim(),
        token: String(match[16] || '').trim(),
      };
    }

    if (!token || !token.displayToken || seen.has(token.displayToken)) continue;
    seen.add(token.displayToken);
    results.push(token);
  }

  return results;
}

export function collectLocalFormulaCellReferences(text) {
  const source = maskQuotedText(text);
  const pattern = LOCAL_CELL_REFERENCE_PATTERN;
  pattern.lastIndex = 0;
  const refs = [];
  const seen = new Set();
  let match;
  while ((match = pattern.exec(source))) {
    const cellId = normalizeCellReference(match[2]);
    if (!cellId || seen.has(cellId)) continue;
    seen.add(cellId);
    refs.push(cellId);
  }
  return refs.sort();
}

export function collectCanonicalFormulaDependencies(text, options = {}) {
  const currentSheetId = String(options.currentSheetId || '').trim();
  const resolveSheetId =
    typeof options.resolveSheetId === 'function' ? options.resolveSheetId : null;
  const resolveNamedRef =
    typeof options.resolveNamedRef === 'function' ? options.resolveNamedRef : null;
  const maxCells = Math.max(1, Number(options.maxCells) || 500);
  const dependencies = [];
  const seen = new Set();

  function pushCell(sheetId, cellId, metadata = {}) {
    const normalizedCellId = normalizeCellReference(cellId);
    if (!normalizedCellId) return;
    const normalizedSheetId = String(sheetId || currentSheetId || '').trim();
    const key = `cell:${normalizedSheetId}:${normalizedCellId}:${metadata.rawMode === true}`;
    if (seen.has(key)) return;
    seen.add(key);
    dependencies.push({
      kind: 'cell',
      sheetId: normalizedSheetId,
      cellId: normalizedCellId,
      rawMode: metadata.rawMode === true,
      source: String(metadata.source || 'formula-reference'),
      token: String(metadata.token || normalizedCellId),
    });
  }

  function pushRange(sheetId, startCellId, endCellId, metadata = {}) {
    const cells = expandCanonicalCellRange(startCellId, endCellId, { maxCells });
    for (const cellId of cells) {
      pushCell(sheetId, cellId, metadata);
    }
  }

  for (const mention of collectExplicitMentionTokens(text)) {
    if (mention.kind === 'region') {
      pushRange(currentSheetId, mention.startCellId, mention.endCellId, {
        rawMode: mention.rawMode,
        source: 'mention',
        token: mention.displayToken,
      });
      continue;
    }
    if (mention.kind === 'sheet-region') {
      const sheetId = resolveSheetId ? resolveSheetId(mention.sheetName) : '';
      pushRange(sheetId, mention.startCellId, mention.endCellId, {
        rawMode: mention.rawMode,
        source: 'mention',
        token: mention.displayToken,
      });
      continue;
    }
    if (mention.kind === 'sheet-cell') {
      const sheetId = resolveSheetId ? resolveSheetId(mention.sheetName) : '';
      pushCell(sheetId, mention.cellId, {
        rawMode: mention.rawMode,
        source: 'mention',
        token: mention.displayToken,
      });
      continue;
    }
    if (mention.kind !== 'plain') continue;
    if (parseCellReferenceParts(mention.token)) {
      pushCell(currentSheetId, mention.token, {
        rawMode: mention.rawMode,
        source: 'mention',
        token: mention.displayToken,
      });
      continue;
    }
    const named = resolveNamedRef ? resolveNamedRef(mention.token) : null;
    if (named && named.startCellId && named.endCellId) {
      pushRange(named.sheetId, named.startCellId, named.endCellId, {
        rawMode: mention.rawMode,
        source: 'named-ref',
        token: mention.displayToken,
      });
    } else if (named && named.cellId) {
      pushCell(named.sheetId, named.cellId, {
        rawMode: mention.rawMode,
        source: 'named-ref',
        token: mention.displayToken,
      });
    } else {
      const key = `named-ref:${String(mention.token || '').trim()}:${mention.rawMode === true}`;
      if (seen.has(key)) continue;
      seen.add(key);
      dependencies.push({
        kind: 'named-ref',
        name: String(mention.token || '').trim(),
        rawMode: mention.rawMode === true,
        source: 'mention',
        token: mention.displayToken,
      });
    }
  }

  for (const cellId of collectLocalFormulaCellReferences(text)) {
    pushCell(currentSheetId, cellId);
  }

  return dependencies;
}
