import ExcelJS from 'exceljs';
import { ConversionResult, ConversionOptions, ImageInfo } from '../types';
import { formatTable, formatMarkdownResult, heading } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

export async function convertExcel(filePath: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  const buffer = fs.readFileSync(filePath);
  const workbook = new ExcelJS.Workbook();

  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.csv') {
    const worksheet = workbook.addWorksheet('Sheet1');
    const content = fs.readFileSync(filePath, 'utf-8');
    const rows = parseCSV(content, ',');
    rows.forEach(row => worksheet.addRow(row));
  } else if (ext === '.tsv') {
    const worksheet = workbook.addWorksheet('Sheet1');
    const content = fs.readFileSync(filePath, 'utf-8');
    const rows = parseCSV(content, '\t');
    rows.forEach(row => worksheet.addRow(row));
  } else {
    await workbook.xlsx.load(buffer as any);
  }

  const fileName = path.basename(filePath);
  const parts: string[] = [];
  const images: ImageInfo[] = [];

  parts.push(heading(1, fileName));
  parts.push('');

  workbook.eachSheet((worksheet, sheetId) => {
    const sheetName = worksheet.name || `Sheet ${sheetId}`;

    if (workbook.worksheets.length > 1) {
      parts.push(heading(2, sheetName));
      parts.push('');
    }

    const { headers, rows, isSingleColumn } = extractSheetData(worksheet);

    if (headers.length === 0 && rows.length === 0) {
      parts.push('*Empty sheet*');
      parts.push('');
      return;
    }

    if (isSingleColumn) {
      for (const row of rows) {
        if (row[0] && row[0].trim()) {
          parts.push(row[0].trim());
        }
      }
      parts.push('');
    } else {
      parts.push(formatTable(headers, rows));
      parts.push('');
    }

    // Extract images from the worksheet
    const sheetImages = extractImages(worksheet, sheetName, options);
    images.push(...sheetImages);
  });

  return {
    fileName,
    markdown: formatMarkdownResult(parts.join('\n')),
    images,
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

function extractSheetData(worksheet: ExcelJS.Worksheet): { headers: string[]; rows: string[][]; isSingleColumn: boolean } {
  const allRows: string[][] = [];
  let maxCol = 0;

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cells[colNumber - 1] = formatCellValue(cell);
      maxCol = Math.max(maxCol, colNumber);
    });
    // Pad the row
    while (cells.length < maxCol) {
      cells.push('');
    }
    allRows.push(cells);
  });

  if (allRows.length === 0) {
    return { headers: [], rows: [], isSingleColumn: false };
  }

  // Trim empty trailing columns
  let lastNonEmptyCol = 0;
  for (const row of allRows) {
    for (let i = row.length - 1; i >= 0; i--) {
      if (row[i] && row[i].trim()) {
        lastNonEmptyCol = Math.max(lastNonEmptyCol, i);
        break;
      }
    }
  }
  maxCol = lastNonEmptyCol + 1;

  const trimmedRows = allRows.map(row => row.slice(0, maxCol));

  const isSingleColumn = maxCol === 1;

  if (isSingleColumn) {
    return { headers: [], rows: trimmedRows, isSingleColumn: true };
  }

  const headers = trimmedRows[0] || [];
  const dataRows = trimmedRows.slice(1);

  return { headers, rows: dataRows, isSingleColumn: false };
}

function formatCellValue(cell: ExcelJS.Cell): string {
  if (cell.value === null || cell.value === undefined) {
    return '';
  }

  if (cell.type === ExcelJS.ValueType.Date) {
    const date = cell.value as Date;
    return formatDate(date);
  }

  if (cell.type === ExcelJS.ValueType.Hyperlink) {
    const hyperlink = cell.value as ExcelJS.CellHyperlinkValue;
    return hyperlink.text?.toString() || hyperlink.hyperlink || '';
  }

  if (cell.type === ExcelJS.ValueType.Formula) {
    const formula = cell.value as ExcelJS.CellFormulaValue;
    if (formula.result !== undefined && formula.result !== null) {
      if (formula.result instanceof Date) {
        return formatDate(formula.result);
      }
      return String(formula.result);
    }
    return '';
  }

  if (cell.type === ExcelJS.ValueType.RichText) {
    const richText = cell.value as ExcelJS.CellRichTextValue;
    return richText.richText.map(segment => segment.text).join('');
  }

  const numFmt = cell.numFmt;
  const value = cell.value;

  if (typeof value === 'number' && numFmt) {
    return formatNumber(value, numFmt);
  }

  return String(value);
}

function formatNumber(value: number, fmt: string): string {
  if (fmt.includes('%')) {
    const decimals = (fmt.match(/0/g) || []).length - 1;
    return (value * 100).toFixed(Math.max(decimals, 0)) + '%';
  }

  if (fmt.includes('$') || fmt.includes('€') || fmt.includes('£') || fmt.includes('¥')) {
    const symbol = fmt.match(/[$€£¥]/)?.[0] || '$';
    const decimals = (fmt.split('.')[1] || '').replace(/[^0#]/g, '').length;
    const useCommas = fmt.includes(',') || fmt.includes('#,##');
    const formatted = useCommas
      ? value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals || 2 })
      : value.toFixed(decimals || 2);
    return symbol + formatted;
  }

  if (fmt.includes(',')) {
    const decimals = (fmt.split('.')[1] || '').replace(/[^0#]/g, '').length;
    return value.toLocaleString('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals || 2,
    });
  }

  const decimalPart = fmt.split('.')[1];
  if (decimalPart) {
    const decimals = decimalPart.replace(/[^0#]/g, '').length;
    return value.toFixed(decimals);
  }

  return String(value);
}

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function extractImages(worksheet: ExcelJS.Worksheet, sheetName: string, options: ConversionOptions): ImageInfo[] {
  const images: ImageInfo[] = [];
  const wsImages = worksheet.getImages();

  for (const img of wsImages) {
    const workbook = worksheet.workbook;
    const imageData = workbook.getImage(parseInt(img.imageId, 10)) as any;
    if (!imageData) continue;

    const ext = imageData.extension || imageData.type || 'png';
    const imageInfo: ImageInfo = {
      originalPath: `${sheetName}/image_${img.imageId}.${ext}`,
      suggestedFileName: `${sheetName.replace(/\s+/g, '_')}_image_${img.imageId}.${ext}`,
      mimeType: `image/${ext === 'jpg' ? 'jpeg' : ext}`,
      isImportant: false,
      matchedTags: [],
      position: sheetName,
      altText: `Image from ${sheetName}`,
      width: null,
      height: null,
      detectedObjects: [],
      exportedPath: null,
      format: ext.toUpperCase(),
      metadata: null,
      extractedText: null,
      data: imageData.buffer ? Buffer.from(imageData.buffer) : null,
    };

    if (options.imageTags && options.imageTags.length > 0) {
      const lowerPath = imageInfo.originalPath.toLowerCase();
      for (const tag of options.imageTags) {
        if (lowerPath.includes(tag.toLowerCase())) {
          imageInfo.isImportant = true;
          imageInfo.matchedTags.push(tag);
        }
      }
    }

    images.push(imageInfo);
  }

  return images;
}

function parseCSV(content: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  const lines = content.split('\n');
  let currentRow: string[] = [];
  let inQuote = false;
  let currentField = '';

  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];

      if (inQuote) {
        if (ch === '"') {
          if (i + 1 < line.length && line[i + 1] === '"') {
            currentField += '"';
            i++;
          } else {
            inQuote = false;
          }
        } else {
          currentField += ch;
        }
      } else {
        if (ch === '"') {
          inQuote = true;
        } else if (ch === delimiter) {
          currentRow.push(currentField);
          currentField = '';
        } else if (ch === '\r') {
          // skip
        } else {
          currentField += ch;
        }
      }
    }

    if (inQuote) {
      currentField += '\n';
    } else {
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.some(cell => cell.trim())) {
        rows.push(currentRow);
      }
      currentRow = [];
    }
  }

  if (currentRow.length > 0 || currentField) {
    currentRow.push(currentField);
    if (currentRow.some(cell => cell.trim())) {
      rows.push(currentRow);
    }
  }

  return rows;
}
