import {
  EXCEL_IMPORT_MAX_CELLS,
  EXCEL_IMPORT_MAX_SHEETS,
  EXCEL_IMPORT_VISIBLE_COLUMN_CAP,
  EXCEL_IMPORT_VISIBLE_ROW_CAP,
} from '../../lib/excel-workbook-transfer.js';
import {
  WorkbookStorageAdapter,
  createEmptyWorkbook,
} from '../../engine/workbook-storage-adapter.js';

const IMPORT_MAX_CELL_TEXT_LENGTH = 1_000_000;
const IMPORT_MAX_TOTAL_TEXT_LENGTH = 20_000_000;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeImportedSheetName(value, fallback) {
  const name = String(value || '')
    .replace(/[\\/?*\[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return name || fallback;
}

function normalizeWorkbookName(value) {
  const name = String(value || '')
    .replace(/\.(?:xlsx|xls)$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return name || 'Imported workbook';
}

function normalizeCellPresentation(cell) {
  const presentation = isPlainObject(cell && cell.presentation)
    ? cell.presentation
    : isPlainObject(cell)
      ? cell
      : {};
  const allowedFormats = new Set([
    'text',
    'number',
    'number_0',
    'number_2',
    'percent',
    'percent_2',
    'date',
    'time',
    'datetime',
    'currency_usd',
    'currency_eur',
    'currency_gbp',
  ]);
  const format = allowedFormats.has(String(presentation.format || ''))
    ? String(presentation.format)
    : 'text';
  const align = ['left', 'center', 'right'].includes(String(presentation.align || ''))
    ? String(presentation.align)
    : 'left';
  const backgroundColor = /^#[0-9a-f]{6}$/i.test(
    String(presentation.backgroundColor || ''),
  )
    ? String(presentation.backgroundColor)
    : '';
  const fontFamily = ['default', 'sans', 'serif', 'mono', 'display'].includes(
    String(presentation.fontFamily || ''),
  )
    ? String(presentation.fontFamily)
    : 'default';
  const decimalPlaces = Number.isInteger(presentation.decimalPlaces)
    ? Math.max(0, Math.min(6, presentation.decimalPlaces))
    : null;
  const borders = isPlainObject(presentation.borders) ? presentation.borders : {};
  return {
    format,
    align,
    wrapText: presentation.wrapText === true,
    bold: presentation.bold === true,
    italic: presentation.italic === true,
    backgroundColor,
    fontFamily,
    fontSize: Number.isFinite(Number(presentation.fontSize))
      ? Math.max(10, Math.min(28, Number(presentation.fontSize)))
      : 14,
    ...(decimalPlaces == null ? {} : { decimalPlaces }),
    borders: {
      top: borders.top === true,
      right: borders.right === true,
      bottom: borders.bottom === true,
      left: borders.left === true,
    },
  };
}

function isValidExcelCellId(value) {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/i.exec(String(value || ''));
  if (!match) return false;
  let column = 0;
  for (const character of match[1].toUpperCase()) {
    column = column * 26 + character.charCodeAt(0) - 64;
  }
  const row = Number(match[2]);
  return column >= 1 && column <= 16384 && row >= 1 && row <= 1048576;
}

function getCachedFormulaValue(cell) {
  const runtime = isPlainObject(cell && cell.runtime) ? cell.runtime : null;
  if (runtime && runtime.value != null) return String(runtime.value);
  const value = cell && typeof cell === 'object' ? Reflect.get(cell, 'value') : null;
  if (value != null) return String(value);
  return '';
}

export function normalizeImportedWorkbook(name, workbookValue) {
  if (!isPlainObject(workbookValue)) {
    throw new Error('Imported workbook payload is invalid.');
  }
  const sourceSheets = isPlainObject(workbookValue.sheets) ? workbookValue.sheets : {};
  const sourceTabs = Array.isArray(workbookValue.tabs) ? workbookValue.tabs : [];
  if (!sourceTabs.length || sourceTabs.length > EXCEL_IMPORT_MAX_SHEETS) {
    throw new Error('Imported workbooks must contain between 1 and 100 worksheets.');
  }

  const storage = new WorkbookStorageAdapter(createEmptyWorkbook());
  const tabs = [];
  let cellCount = 0;
  let totalTextLength = 0;

  sourceTabs.forEach((sourceTab, tabIndex) => {
    const sourceSheetId = String(sourceTab && sourceTab.id || '');
    const sourceSheet = isPlainObject(sourceSheets[sourceSheetId])
      ? sourceSheets[sourceSheetId]
      : {};
    const sheetId = `sheet-${tabIndex + 1}`;
    const sheetName = normalizeImportedSheetName(
      sourceTab && sourceTab.name,
      `Sheet ${tabIndex + 1}`,
    );
    tabs.push({ id: sheetId, name: sheetName, type: 'sheet' });
    storage.ensureSheet(sheetId);

    const cells = isPlainObject(sourceSheet.cells) ? sourceSheet.cells : {};
    for (const [rawCellId, rawCell] of Object.entries(cells)) {
      if (!isValidExcelCellId(rawCellId) || !isPlainObject(rawCell)) continue;
      cellCount += 1;
      if (cellCount > EXCEL_IMPORT_MAX_CELLS) {
        throw new Error('The spreadsheet contains more than 200,000 populated cells.');
      }
      const source = String(rawCell.source == null ? '' : rawCell.source);
      const cachedValue = getCachedFormulaValue(rawCell);
      if (
        source.length > IMPORT_MAX_CELL_TEXT_LENGTH ||
        cachedValue.length > IMPORT_MAX_CELL_TEXT_LENGTH
      ) {
        throw new Error('A spreadsheet cell exceeds the 1 MB text limit.');
      }
      totalTextLength += source.length + cachedValue.length;
      if (totalTextLength > IMPORT_MAX_TOTAL_TEXT_LENGTH) {
        throw new Error('The spreadsheet contains too much cell text.');
      }
      const cellId = String(rawCellId).toUpperCase();
      const presentation = normalizeCellPresentation(rawCell);
      storage.setCellSource(sheetId, cellId, source);
      storage.setCellFormat(sheetId, cellId, presentation.format);
      storage.setCellPresentation(sheetId, cellId, presentation);
      if (source.startsWith('=') && cachedValue !== '') {
        storage.setComputedCellValue(sheetId, cellId, cachedValue, 'resolved', '', {
          displayValue: String(
            rawCell.displayValue == null ? cachedValue : rawCell.displayValue,
          ),
        });
      }
    }

    const sourceColumnWidths = isPlainObject(sourceSheet.columnWidths)
      ? sourceSheet.columnWidths
      : {};
    Object.entries(sourceColumnWidths).forEach(([key, value]) => {
      const columnIndex = Number(key);
      const width = Number(value);
      if (!Number.isInteger(columnIndex) || columnIndex < 1 || !Number.isFinite(width)) return;
      storage.setColumnWidth(sheetId, columnIndex, Math.max(24, Math.min(1000, width)));
    });
    const sourceRowHeights = isPlainObject(sourceSheet.rowHeights)
      ? sourceSheet.rowHeights
      : {};
    Object.entries(sourceRowHeights).forEach(([key, value]) => {
      const rowIndex = Number(key);
      const height = Number(value);
      if (!Number.isInteger(rowIndex) || rowIndex < 1 || !Number.isFinite(height)) return;
      storage.setRowHeight(sheetId, rowIndex, Math.max(18, Math.min(1000, height)));
    });
    const normalizedSheet = storage.workbook.sheets[sheetId];
    const visibleRows = Math.min(
      EXCEL_IMPORT_VISIBLE_ROW_CAP,
      Math.max(0, Number(sourceSheet.rows && sourceSheet.rows.count) || 0),
    );
    const visibleColumns = Math.min(
      EXCEL_IMPORT_VISIBLE_COLUMN_CAP,
      Math.max(0, Number(sourceSheet.cols && sourceSheet.cols.count) || 0),
    );
    if (visibleRows > 100) normalizedSheet.rows = { count: visibleRows };
    if (visibleColumns > 26) normalizedSheet.cols = { count: visibleColumns };
  });

  storage.setTabs(tabs);
  storage.setActiveTabId(tabs[0].id);
  return {
    name: normalizeWorkbookName(name),
    workbook: storage.snapshot(),
    cellCount,
    sheetCount: tabs.length,
  };
}
