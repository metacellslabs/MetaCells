import { defineFormula } from './definition.js';
import { buildAttachmentSourceValue } from '../attachment-source.js';

const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function sanitizeWorkbookFileStem(name) {
  return String(name == null ? '' : name)
    .replace(/\s+/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .trim();
}

function normalizeWorkbookFileName(name) {
  const raw = sanitizeWorkbookFileStem(name);
  if (!raw) return '';
  if (/\.xlsx$/i.test(raw)) return raw;
  return raw.replace(/\.[^./\\]+$/, '') + '.xlsx';
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeCellValue(value, helpers) {
  const unwrapped = helpers.unwrapFormulaValue(value);
  if (unwrapped == null) return '';
  if (typeof unwrapped === 'number' || typeof unwrapped === 'boolean') {
    return unwrapped;
  }
  return String(unwrapped);
}

function getCellPresentation(engine, item) {
  if (!engine || !engine.storageService || !isPlainObject(item)) return null;
  const sheetId = String(item.sheetId || '').trim();
  const cellId = String(item.ref || item.cellId || '').trim().toUpperCase();
  if (!sheetId || !cellId) return null;
  if (typeof engine.storageService.getCellPresentation === 'function') {
    return engine.storageService.getCellPresentation(sheetId, cellId) || null;
  }
  if (typeof engine.storageService.getCellFormat === 'function') {
    return {
      format: engine.storageService.getCellFormat(sheetId, cellId) || 'text',
    };
  }
  return null;
}

function buildCell(value, helpers, engine) {
  const presentation = getCellPresentation(engine, value);
  const cell = {
    value: normalizeCellValue(value, helpers),
  };
  if (presentation && typeof presentation === 'object') {
    cell.presentation = presentation;
  }
  return cell;
}

function resolveGeneratedSpillBlock(value, helpers, engine, stack, options) {
  if (!engine || !engine.storageService || !helpers.isFormulaMultiValue(value)) {
    return null;
  }
  const rows = Array.isArray(value.rows) ? value.rows : [];
  if (rows.length !== 1 || !Array.isArray(rows[0]) || rows[0].length !== 1) {
    return null;
  }
  const sourceItem = rows[0][0];
  const sourceSheetId = String(sourceItem && sourceItem.sheetId ? sourceItem.sheetId : '');
  const sourceCellId = String(sourceItem && sourceItem.ref ? sourceItem.ref : '').toUpperCase();
  if (!sourceSheetId || !sourceCellId) return null;
  if (typeof engine.storageService.listGeneratedCellsBySource !== 'function') {
    return null;
  }
  const generatedIds =
    engine.storageService.listGeneratedCellsBySource(sourceSheetId, sourceCellId) || [];
  const generatedCells = generatedIds
    .map((cellId) => {
      const parsed =
        typeof engine.parseCellId === 'function' ? engine.parseCellId(cellId) : null;
      if (!parsed) return null;
      return {
        cellId: String(cellId || '').toUpperCase(),
        row: parsed.row,
        col: parsed.col,
      };
    })
    .filter(Boolean);
  if (!generatedCells.length) return null;
  let minRow = generatedCells[0].row;
  let maxRow = generatedCells[0].row;
  let minCol = generatedCells[0].col;
  let maxCol = generatedCells[0].col;
  const generatedMap = {};
  generatedCells.forEach((cell) => {
    minRow = Math.min(minRow, cell.row);
    maxRow = Math.max(maxRow, cell.row);
    minCol = Math.min(minCol, cell.col);
    maxCol = Math.max(maxCol, cell.col);
    generatedMap[cell.cellId] = true;
  });
  const blockRows = [];
  for (let row = minRow; row <= maxRow; row += 1) {
    const blockRow = [];
    for (let col = minCol; col <= maxCol; col += 1) {
      const cellId =
        typeof engine.columnIndexToLabel === 'function'
          ? engine.columnIndexToLabel(col) + row
          : '';
      if (!cellId || !generatedMap[cellId]) {
        blockRow.push({ value: '' });
        continue;
      }
      const cellValue =
        typeof engine.evaluateCell === 'function'
          ? engine.evaluateCell(sourceSheetId, cellId, stack || {}, options || {})
          : '';
      blockRow.push(
        buildCell(
          {
            kind: 'multi-value-item',
            itemKind: 'cell',
            sheetId: sourceSheetId,
            ref: cellId,
            value: cellValue,
          },
          helpers,
          engine,
        ),
      );
    }
    blockRows.push(blockRow);
  }
  return { rows: blockRows };
}

function blockFromMultiValue(value, helpers, engine, stack, options) {
  const generatedBlock = resolveGeneratedSpillBlock(
    value,
    helpers,
    engine,
    stack,
    options,
  );
  if (generatedBlock) return generatedBlock;
  const rows = Array.isArray(value && value.rows) ? value.rows : [];
  if (!rows.length) {
    return {
      rows: [[buildCell(value, helpers, engine)]],
    };
  }
  return {
    rows: rows.map((row) =>
      (Array.isArray(row) ? row : [row]).map((item) =>
        buildCell(item, helpers, engine),
      ),
    ),
  };
}

function blockFromValue(value, helpers, engine, stack, options) {
  if (helpers.isFormulaMultiValue(value)) {
    return blockFromMultiValue(value, helpers, engine, stack, options);
  }
  return {
    rows: helpers.toMatrix(value).map((row) =>
      (Array.isArray(row) ? row : [row]).map((item) =>
        buildCell(item, helpers, engine),
      ),
    ),
  };
}

export default defineFormula({
  name: 'XLS',
  aliases: ['XSL'],
  signature: 'XLS(name, content...)',
  summary:
    'Creates an XLSX workbook attachment from cells, regions, AI list/table cells, or ref arrays.',
  effectPolicy: {
    operation: 'content:xlsx',
    oncePerInput: true,
  },
  examples: [
    '`=XLS("report.xlsx", @A1:D12)`',
    '`=XLS("report.xlsx", @A1:B4, @D1:E4)`',
  ],
  execute: ({ args, helpers, engine, stack, options }) => {
    const name = normalizeWorkbookFileName(helpers.firstScalar(args[0]));
    if (!name) return '';

    const blocks = [];
    for (let index = 1; index < args.length; index += 1) {
      blocks.push(blockFromValue(args[index], helpers, engine, stack, options));
    }

    return buildAttachmentSourceValue({
      name,
      type: XLSX_MIME_TYPE,
      content: JSON.stringify({ version: 1, blocks }),
      encoding: 'utf8',
      generated: true,
      generatedAs: 'XLSX',
    });
  },
});
