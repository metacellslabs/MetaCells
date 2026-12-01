import { WorkbookStorageAdapter, createEmptyWorkbook } from '../engine/workbook-storage-adapter.js';

export const EXCEL_IMPORT_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const EXCEL_IMPORT_MAX_SHEETS = 100;
export const EXCEL_IMPORT_MAX_CELLS = 200000;
export const EXCEL_IMPORT_VISIBLE_ROW_CAP = 500;
export const EXCEL_IMPORT_VISIBLE_COLUMN_CAP = 100;

const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function getPackageDefault(moduleValue) {
  return moduleValue && moduleValue.default ? moduleValue.default : moduleValue;
}

function cleanWorkbookName(value) {
  const normalized = String(value || '')
    .replace(/\.(?:xlsx|xls)$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || 'Imported workbook';
}

function cleanWorksheetName(value, fallback) {
  const normalized = String(value || '')
    .replace(/[\\/?*\[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31);
  return normalized || fallback;
}

function uniqueWorksheetName(value, fallback, usedNames) {
  const base = cleanWorksheetName(value, fallback);
  let candidate = base;
  let index = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` ${index}`;
    candidate = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    index += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function stringifySpreadsheetValue(value, cellType = '') {
  if (value == null) return '';
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (cellType === 'e' && typeof value === 'number') return `#ERROR_${value}`;
  return String(value);
}

function parseDecimalPlaces(numberFormat) {
  const firstSection = String(numberFormat || '').split(';')[0] || '';
  const decimalMatch = /\.(0+)/.exec(firstSection);
  if (!decimalMatch) return null;
  return Math.min(6, decimalMatch[1].length);
}

function inferPresentationFormat(numberFormat, cellValue) {
  const format = String(numberFormat || '').toLowerCase();
  const hasDate = /(^|[^a-z])[dy]([^a-z]|$)/.test(format) || /m{3,}/.test(format);
  const hasTime = /h|s/.test(format);
  if (hasDate && hasTime) return 'datetime';
  if (hasDate || cellValue instanceof Date) return 'date';
  if (hasTime) return 'time';
  if (format.includes('%')) return parseDecimalPlaces(format) === 2 ? 'percent_2' : 'percent';
  if (/[$]s*[^a-z]*[0#?]/.test(format)) return 'currency_usd';
  if (/[€]s*[^a-z]*[0#?]/.test(format)) return 'currency_eur';
  if (/[£]s*[^a-z]*[0#?]/.test(format)) return 'currency_gbp';
  if (/[0#?]/.test(format)) {
    const decimalPlaces = parseDecimalPlaces(format);
    if (decimalPlaces === 0) return 'number_0';
    if (decimalPlaces === 2) return 'number_2';
    return 'number';
  }
  if (typeof cellValue === 'number' && Number.isFinite(cellValue)) return 'number';
  return 'text';
}

function normalizeRgbColor(color) {
  if (!color || typeof color !== 'object') return '';
  const rgb = String(color.rgb || '').replace(/^#/, '').trim();
  if (/^[0-9a-f]{8}$/i.test(rgb)) return `#${rgb.slice(2)}`;
  if (/^[0-9a-f]{6}$/i.test(rgb)) return `#${rgb}`;
  return '';
}

function inferFontFamily(name) {
  const normalized = String(name || '').toLowerCase();
  if (/mono|courier|consolas|menlo/.test(normalized)) return 'mono';
  if (/georgia|times|serif/.test(normalized)) return 'serif';
  if (/avenir|futura|display/.test(normalized)) return 'display';
  if (/trebuchet|arial|helvetica|sans/.test(normalized)) return 'sans';
  return 'default';
}

function buildCellPresentation(cell) {
  const style = cell && cell.s && typeof cell.s === 'object' ? cell.s : {};
  const alignment = style.alignment && typeof style.alignment === 'object'
    ? style.alignment
    : {};
  const font = style.font && typeof style.font === 'object' ? style.font : {};
  const fill = style.fill && typeof style.fill === 'object' ? style.fill : {};
  const border = style.border && typeof style.border === 'object' ? style.border : {};
  const numberFormat = String(cell && cell.z || '');
  const decimalPlaces = parseDecimalPlaces(numberFormat);
  const presentation = {
    format: inferPresentationFormat(numberFormat, cell && cell.v),
    align: alignment.horizontal === 'center'
      ? 'center'
      : alignment.horizontal === 'right'
        ? 'right'
        : 'left',
    wrapText: alignment.wrapText === true,
    bold: font.bold === true,
    italic: font.italic === true,
    backgroundColor: normalizeRgbColor(fill.fgColor),
    fontFamily: inferFontFamily(font.name),
    fontSize: Number.isFinite(Number(font.sz))
      ? Math.max(10, Math.min(28, Number(font.sz)))
      : 14,
    borders: {
      top: !!border.top,
      right: !!border.right,
      bottom: !!border.bottom,
      left: !!border.left,
    },
  };
  if (decimalPlaces != null) presentation.decimalPlaces = decimalPlaces;
  return presentation;
}

function hasMeaningfulPresentation(presentation) {
  return !!(
    presentation.format !== 'text' ||
    presentation.align !== 'left' ||
    presentation.wrapText ||
    presentation.bold ||
    presentation.italic ||
    presentation.backgroundColor ||
    presentation.fontFamily !== 'default' ||
    presentation.fontSize !== 14 ||
    presentation.decimalPlaces != null ||
    Object.values(presentation.borders || {}).some(Boolean)
  );
}

function normalizeExcelFormula(cell) {
  const formula = String(cell && cell.f || '').trim();
  if (!formula) return '';
  return formula.startsWith('=') ? formula : `=${formula}`;
}

function getSheetCellAddresses(sheet, xlsx) {
  return Object.keys(sheet || {})
    .filter((key) => key && key.charAt(0) !== '!')
    .filter((key) => {
      try {
        const decoded = xlsx.utils.decode_cell(key);
        return decoded.r >= 0 && decoded.c >= 0;
      } catch (_error) {
        return false;
      }
    });
}

function mapColumnWidth(column) {
  if (!column || typeof column !== 'object') return null;
  if (Number.isFinite(Number(column.wpx))) return Math.max(24, Number(column.wpx));
  if (Number.isFinite(Number(column.wch))) return Math.max(24, Number(column.wch) * 7 + 12);
  return null;
}

function mapRowHeight(row) {
  if (!row || typeof row !== 'object') return null;
  if (Number.isFinite(Number(row.hpx))) return Math.max(18, Number(row.hpx));
  if (Number.isFinite(Number(row.hpt))) return Math.max(18, Number(row.hpt) * (4 / 3));
  return null;
}

export function workbookFileName(value) {
  const stem = cleanWorkbookName(value);
  return `${stem}.xlsx`;
}

export async function importExcelArrayBuffer(arrayBuffer, options = {}) {
  const byteLength = Number(arrayBuffer && arrayBuffer.byteLength) || 0;
  if (!byteLength) throw new Error('The selected spreadsheet is empty.');
  if (byteLength > EXCEL_IMPORT_MAX_FILE_BYTES) {
    throw new Error('The spreadsheet is too large. Keep Excel files under 20 MB.');
  }
  const xlsx = getPackageDefault(await import('xlsx'));
  const parsed = xlsx.read(arrayBuffer, {
    type: 'array',
    cellDates: true,
    cellFormula: true,
    cellNF: true,
    cellStyles: true,
    cellText: true,
    dense: false,
  });
  const sourceSheetNames = Array.isArray(parsed.SheetNames)
    ? parsed.SheetNames.slice(0, EXCEL_IMPORT_MAX_SHEETS)
    : [];
  if (!sourceSheetNames.length) throw new Error('The spreadsheet has no worksheets.');

  const storage = new WorkbookStorageAdapter(createEmptyWorkbook());
  const tabs = [];
  const usedNames = new Set();
  let importedCellCount = 0;
  let maxImportedRow = 0;
  let maxImportedColumn = 0;
  let mergedRangeCount = 0;

  sourceSheetNames.forEach((sourceSheetName, sheetIndex) => {
    const sheetId = `sheet-${sheetIndex + 1}`;
    const sheetName = uniqueWorksheetName(
      sourceSheetName,
      `Sheet ${sheetIndex + 1}`,
      usedNames,
    );
    const sheet = parsed.Sheets && parsed.Sheets[sourceSheetName]
      ? parsed.Sheets[sourceSheetName]
      : {};
    const addresses = getSheetCellAddresses(sheet, xlsx);
    if (importedCellCount + addresses.length > EXCEL_IMPORT_MAX_CELLS) {
      throw new Error('The spreadsheet contains more than 200,000 populated cells.');
    }
    tabs.push({ id: sheetId, name: sheetName, type: 'sheet' });
    storage.ensureSheet(sheetId);

    addresses.forEach((address) => {
      const cell = sheet[address] || {};
      const position = xlsx.utils.decode_cell(address);
      const normalizedAddress = xlsx.utils.encode_cell(position).toUpperCase();
      const formula = normalizeExcelFormula(cell);
      const value = stringifySpreadsheetValue(cell.v, cell.t);
      const source = formula || value;
      const presentation = buildCellPresentation(cell);
      storage.setCellSource(sheetId, normalizedAddress, source);
      if (formula && value !== '') {
        storage.setComputedCellValue(sheetId, normalizedAddress, value, 'resolved', '', {
          displayValue: String(cell.w != null ? cell.w : value),
        });
      }
      if (hasMeaningfulPresentation(presentation)) {
        storage.setCellFormat(sheetId, normalizedAddress, presentation.format);
        storage.setCellPresentation(sheetId, normalizedAddress, presentation);
      }
      importedCellCount += 1;
      maxImportedRow = Math.max(maxImportedRow, position.r + 1);
      maxImportedColumn = Math.max(maxImportedColumn, position.c + 1);
    });

    const importedSheet = storage.workbook.sheets[sheetId];
    const columns = Array.isArray(sheet['!cols']) ? sheet['!cols'] : [];
    columns.forEach((column, columnIndex) => {
      const width = mapColumnWidth(column);
      if (width != null) storage.setColumnWidth(sheetId, columnIndex + 1, width);
    });
    const rows = Array.isArray(sheet['!rows']) ? sheet['!rows'] : [];
    rows.forEach((row, rowIndex) => {
      const height = mapRowHeight(row);
      if (height != null) storage.setRowHeight(sheetId, rowIndex + 1, height);
    });
    const sheetRange = sheet['!ref'] ? xlsx.utils.decode_range(sheet['!ref']) : null;
    if (sheetRange) {
      const rowCount = Math.min(EXCEL_IMPORT_VISIBLE_ROW_CAP, sheetRange.e.r + 1);
      const columnCount = Math.min(
        EXCEL_IMPORT_VISIBLE_COLUMN_CAP,
        sheetRange.e.c + 1,
      );
      if (rowCount > 100) importedSheet.rows = { count: rowCount };
      if (columnCount > 26) importedSheet.cols = { count: columnCount };
    }
    mergedRangeCount += Array.isArray(sheet['!merges']) ? sheet['!merges'].length : 0;
  });

  storage.setTabs(tabs);
  storage.setActiveTabId(tabs[0].id);
  return {
    name: cleanWorkbookName(options.fileName),
    workbook: storage.snapshot(),
    summary: {
      sheetCount: tabs.length,
      cellCount: importedCellCount,
      maxRow: maxImportedRow,
      maxColumn: maxImportedColumn,
      mergedRangeCount,
      truncatedSheetCount: Math.max(0, (parsed.SheetNames || []).length - tabs.length),
    },
  };
}

function isNumericFormat(format) {
  return /^(?:number|number_0|number_2|percent|percent_2|currency_usd|currency_eur|currency_gbp)$/.test(
    String(format || ''),
  );
}

function parseExportValue(value, presentation) {
  const text = String(value == null ? '' : value);
  const format = String(presentation && presentation.format || 'text');
  if (format === 'date' || format === 'time' || format === 'datetime') {
    const date = new Date(text);
    if (Number.isFinite(date.getTime())) return date;
  }
  if (isNumericFormat(format) && text.trim() !== '') {
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return numeric;
  }
  if (/^(?:TRUE|FALSE)$/i.test(text.trim())) return text.trim().toUpperCase() === 'TRUE';
  return text;
}

function getExcelNumberFormat(presentation) {
  const format = String(presentation && presentation.format || 'text');
  const decimalPlaces = Number.isInteger(presentation && presentation.decimalPlaces)
    ? Math.max(0, Math.min(6, presentation.decimalPlaces))
    : null;
  const decimals = decimalPlaces == null ? '' : `.${'0'.repeat(decimalPlaces)}`;
  if (format === 'number_0') return '0';
  if (format === 'number_2') return '0.00';
  if (format === 'number') return decimalPlaces == null ? '0.##########' : `0${decimals}`;
  if (format === 'percent') return decimalPlaces == null ? '0%' : `0${decimals}%`;
  if (format === 'percent_2') return '0.00%';
  if (format === 'currency_usd') return `$#,##0${decimalPlaces == null ? '.00' : decimals}`;
  if (format === 'currency_eur') return `€#,##0${decimalPlaces == null ? '.00' : decimals}`;
  if (format === 'currency_gbp') return `£#,##0${decimalPlaces == null ? '.00' : decimals}`;
  if (format === 'date') return 'yyyy-mm-dd';
  if (format === 'time') return 'hh:mm:ss';
  if (format === 'datetime') return 'yyyy-mm-dd hh:mm:ss';
  return '@';
}

function getExcelFontName(fontFamily) {
  if (fontFamily === 'serif') return 'Georgia';
  if (fontFamily === 'mono') return 'Consolas';
  if (fontFamily === 'display') return 'Avenir Next';
  if (fontFamily === 'sans') return 'Trebuchet MS';
  return 'Arial';
}

function applyExcelPresentation(targetCell, cell) {
  const presentation = cell && cell.presentation && typeof cell.presentation === 'object'
    ? cell.presentation
    : cell || {};
  targetCell.numFmt = getExcelNumberFormat(presentation);
  targetCell.alignment = {
    horizontal: presentation.align === 'center'
      ? 'center'
      : presentation.align === 'right'
        ? 'right'
        : 'left',
    vertical: 'middle',
    wrapText: presentation.wrapText === true,
  };
  targetCell.font = {
    name: getExcelFontName(String(presentation.fontFamily || 'default')),
    size: Number.isFinite(Number(presentation.fontSize))
      ? Number(presentation.fontSize)
      : 14,
    bold: presentation.bold === true,
    italic: presentation.italic === true,
  };
  const backgroundColor = String(presentation.backgroundColor || '')
    .replace(/^#/, '')
    .toUpperCase();
  if (/^[0-9A-F]{6}$/.test(backgroundColor)) {
    targetCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: `FF${backgroundColor}` },
    };
  }
  const borders = presentation.borders && typeof presentation.borders === 'object'
    ? presentation.borders
    : {};
  const borderStyle = { style: 'thin', color: { argb: 'FFB7B7B7' } };
  targetCell.border = {
    ...(borders.top ? { top: borderStyle } : {}),
    ...(borders.right ? { right: borderStyle } : {}),
    ...(borders.bottom ? { bottom: borderStyle } : {}),
    ...(borders.left ? { left: borderStyle } : {}),
  };
}

function getExportDisplayValue(cell) {
  if (!cell || typeof cell !== 'object') return '';
  const runtime = cell.runtime && typeof cell.runtime === 'object' ? cell.runtime : null;
  if (runtime && runtime.value != null && String(runtime.value) !== '') {
    return String(runtime.value);
  }
  if (cell.value != null && String(cell.value) !== '') return String(cell.value);
  const sourceValue = Reflect.get(cell, 'source');
  return String(sourceValue == null ? '' : sourceValue);
}

export async function exportWorkbookToXlsx(workbookValue, options = {}) {
  const ExcelJSImport = getPackageDefault(await import('exceljs'));
  const workbook = new ExcelJSImport.Workbook();
  workbook.creator = 'MetaCells';
  workbook.created = new Date();
  const source = workbookValue && typeof workbookValue === 'object' ? workbookValue : {};
  const sheets = source.sheets && typeof source.sheets === 'object' ? source.sheets : {};
  const tabs = Array.isArray(source.tabs) && source.tabs.length
    ? source.tabs
    : Object.keys(sheets).map((id, index) => ({ id, name: `Sheet ${index + 1}`, type: 'sheet' }));
  const usedNames = new Set();

  tabs.forEach((tab, index) => {
    const sheetId = String(tab && tab.id || '');
    const sheetData = sheets[sheetId] && typeof sheets[sheetId] === 'object'
      ? sheets[sheetId]
      : {};
    const sheetName = uniqueWorksheetName(tab && tab.name, `Sheet ${index + 1}`, usedNames);
    const worksheet = workbook.addWorksheet(sheetName);
    if (tab && tab.type === 'report') {
      worksheet.getCell('A1').value = String(sheetData.reportContent || '');
      worksheet.getColumn(1).width = 80;
      worksheet.getCell('A1').alignment = { wrapText: true, vertical: 'top' };
      return;
    }
    const cells = sheetData.cells && typeof sheetData.cells === 'object'
      ? sheetData.cells
      : {};
    Object.entries(cells).forEach(([cellId, cellValue]) => {
      if (!/^[A-Z]+[1-9][0-9]*$/i.test(cellId)) return;
      const cell = cellValue && typeof cellValue === 'object' ? cellValue : {};
      const targetCell = worksheet.getCell(String(cellId).toUpperCase());
      const authoredSource = Reflect.get(cell, 'source');
      const sourceValue = String(authoredSource == null ? '' : authoredSource);
      const presentation = cell.presentation && typeof cell.presentation === 'object'
        ? cell.presentation
        : cell;
      const displayValue = getExportDisplayValue(cell);
      if (sourceValue.startsWith('=')) {
        targetCell.value = {
          formula: sourceValue.slice(1),
          result: parseExportValue(displayValue, presentation),
        };
      } else {
        targetCell.value = parseExportValue(sourceValue, presentation);
      }
      applyExcelPresentation(targetCell, cell);
    });
    const columnWidths = sheetData.columnWidths && typeof sheetData.columnWidths === 'object'
      ? sheetData.columnWidths
      : {};
    Object.entries(columnWidths).forEach(([columnIndex, width]) => {
      const indexValue = Number(columnIndex);
      const pixelWidth = Number(width);
      if (!Number.isInteger(indexValue) || indexValue < 1 || !Number.isFinite(pixelWidth)) return;
      worksheet.getColumn(indexValue).width = Math.max(3, (pixelWidth - 12) / 7);
    });
    const rowHeights = sheetData.rowHeights && typeof sheetData.rowHeights === 'object'
      ? sheetData.rowHeights
      : {};
    Object.entries(rowHeights).forEach(([rowIndex, height]) => {
      const indexValue = Number(rowIndex);
      const pixelHeight = Number(height);
      if (!Number.isInteger(indexValue) || indexValue < 1 || !Number.isFinite(pixelHeight)) return;
      worksheet.getRow(indexValue).height = pixelHeight * 0.75;
    });
  });

  if (!workbook.worksheets.length) workbook.addWorksheet('Sheet 1');
  const buffer = await workbook.xlsx.writeBuffer();
  return {
    buffer,
    fileName: workbookFileName(options.fileName),
    mimeType: XLSX_MIME_TYPE,
  };
}
