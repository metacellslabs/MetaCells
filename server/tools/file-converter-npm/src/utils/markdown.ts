export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-.!|])/g, '\\$1');
}

export function formatTable(headers: string[], rows: string[][]): string {
  if (headers.length === 0 && rows.length === 0) return '';

  const colCount = Math.max(
    headers.length,
    ...rows.map(r => r.length),
  );

  if (colCount === 0) return '';

  const normalizedHeaders = padRow(headers, colCount);
  const normalizedRows = rows.map(r => padRow(r, colCount));

  const colWidths = new Array(colCount).fill(3);
  for (let c = 0; c < colCount; c++) {
    colWidths[c] = Math.max(colWidths[c], normalizedHeaders[c].length);
    for (const row of normalizedRows) {
      colWidths[c] = Math.max(colWidths[c], row[c].length);
    }
  }

  const headerLine = '| ' + normalizedHeaders.map((h, i) => h.padEnd(colWidths[i])).join(' | ') + ' |';
  const separatorLine = '| ' + colWidths.map(w => '-'.repeat(w)).join(' | ') + ' |';
  const dataLines = normalizedRows.map(
    row => '| ' + row.map((cell, i) => cell.padEnd(colWidths[i])).join(' | ') + ' |',
  );

  return [headerLine, separatorLine, ...dataLines].join('\n');
}

function padRow(row: string[], length: number): string[] {
  const result = [...row];
  while (result.length < length) {
    result.push('');
  }
  return result.map(cell => cell.replace(/\|/g, '\\|').replace(/\n/g, ' ').trim());
}

export function cleanText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}

export function collapseBlankLines(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n');
}

export function trimLines(text: string): string {
  return text
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n');
}

export function formatMarkdownResult(text: string): string {
  return collapseBlankLines(trimLines(cleanText(text))).trim() + '\n';
}

export function heading(level: number, text: string): string {
  const prefix = '#'.repeat(Math.min(Math.max(level, 1), 6));
  return `${prefix} ${text.trim()}`;
}

export function bold(text: string): string {
  return text.trim() ? `**${text.trim()}**` : '';
}

export function italic(text: string): string {
  return text.trim() ? `*${text.trim()}*` : '';
}

export function getMimeType(ext: string): string | null {
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    bmp: 'image/bmp',
    tiff: 'image/tiff',
    tif: 'image/tiff',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    emf: 'image/emf',
    wmf: 'image/wmf',
  };
  return map[ext.toLowerCase()] || null;
}
