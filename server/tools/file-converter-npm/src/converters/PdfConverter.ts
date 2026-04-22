import pdfParse from 'pdf-parse';
import { ConversionResult, ConversionOptions } from '../types';
import { formatMarkdownResult, heading } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

export async function convertPdf(filePath: string, _options: ConversionOptions = {}): Promise<ConversionResult> {
  const buffer = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  let extractedText = '';
  let documentTitle = '';

  try {
    const data = await pdfParse(buffer, {
      pagerender: renderPage,
    });
    extractedText = String(data.text || '');
    documentTitle = String(data.info?.Title || '').trim();
  } catch (error) {
    extractedText = extractPdfTextFallback(buffer);
    if (!extractedText.trim()) {
      throw error;
    }
  }

  const parts: string[] = [];
  parts.push(heading(1, fileName));
  parts.push('');

  if (documentTitle) {
    parts.push(heading(2, documentTitle));
    parts.push('');
  }

  // Split by page markers we inserted
  const pages = extractedText.split('\n\n---PAGE_BREAK---\n\n').filter(p => p.trim());

  if (pages.length <= 1) {
    // Single page or no page breaks detected
    const processed = processPageText(extractedText.replace(/---PAGE_BREAK---/g, ''));
    parts.push(processed);
  } else {
    for (let i = 0; i < pages.length; i++) {
      if (pages.length > 1) {
        parts.push(heading(2, `Page ${i + 1}`));
        parts.push('');
      }
      const processed = processPageText(pages[i]);
      parts.push(processed);

      if (i < pages.length - 1) {
        parts.push('');
        parts.push('---');
        parts.push('');
      }
    }
  }

  return {
    fileName,
    markdown: formatMarkdownResult(parts.join('\n')),
    images: [],
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

async function renderPage(pageData: any): Promise<string> {
  const textContent = await pageData.getTextContent();
  const strings: string[] = [];

  let lastY: number | null = null;

  for (const item of textContent.items) {
    if (!item.str) continue;

    const y = item.transform ? item.transform[5] : null;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) {
      strings.push('\n');
    }

    strings.push(item.str);
    lastY = y;
  }

  return strings.join('') + '\n\n---PAGE_BREAK---\n\n';
}

function processPageText(text: string): string {
  const lines = text.split('\n');
  const processed: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // Skip empty lines but preserve paragraph breaks
    if (!line.trim()) {
      if (processed.length > 0 && processed[processed.length - 1] !== '') {
        processed.push('');
      }
      continue;
    }

    // Detect headings: all-caps lines that are relatively short
    if (isLikelyHeading(line)) {
      processed.push('');
      processed.push(heading(3, toTitleCase(line.trim())));
      processed.push('');
      continue;
    }

    // Detect lines ending with colon (section headers)
    if (line.trim().endsWith(':') && line.trim().length < 80 && !line.trim().includes('. ')) {
      processed.push('');
      processed.push(heading(3, line.trim()));
      processed.push('');
      continue;
    }

    // Handle hyphenated line breaks
    if (line.endsWith('-') && i + 1 < lines.length && lines[i + 1].trim()) {
      const nextLine = lines[i + 1].trim();
      // Check if it's a hyphenated word break
      if (line.match(/[a-zA-Z]-$/) && nextLine.match(/^[a-z]/)) {
        line = line.slice(0, -1) + nextLine;
        lines[i + 1] = '';
      }
    }

    processed.push(line.trimEnd());
  }

  return processed.join('\n');
}

function isLikelyHeading(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 3 || trimmed.length > 100) return false;
  if (trimmed.includes('. ') && trimmed.length > 60) return false;

  const upper = trimmed.replace(/[^a-zA-Z]/g, '');
  if (upper.length < 3) return false;

  return upper === upper.toUpperCase() && trimmed.length < 80;
}

function toTitleCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/(?:^|\s)\S/g, char => char.toUpperCase());
}

function extractPdfTextFallback(buffer: Buffer): string {
  const streams = collectPdfContentStreams(buffer);
  const extractedPages: string[] = [];

  for (const stream of streams) {
    const pageText = extractTextFromPdfOperators(stream);
    if (pageText.trim()) {
      extractedPages.push(pageText);
    }
  }

  return extractedPages.join('\n\n---PAGE_BREAK---\n\n').trim();
}

function collectPdfContentStreams(buffer: Buffer): string[] {
  const pdfText = buffer.toString('latin1');
  const matches = pdfText.matchAll(/<<(.*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/gs);
  const streams: string[] = [];

  for (const match of matches) {
    const dict = String(match[1] || '');
    const streamBody = Buffer.from(String(match[2] || ''), 'latin1');
    const decoded = decodePdfStream(dict, streamBody);
    if (!decoded) continue;
    streams.push(decoded);
  }

  return streams;
}

function decodePdfStream(dict: string, streamBody: Buffer): string {
  let buffer: Uint8Array = Buffer.from(streamBody);
  const normalizedDict = String(dict || '');

  if (/\/Filter\s*\[(?:[^\]]*\/ASCII85Decode[^\]]*)\]/.test(normalizedDict) || /\/Filter\s*\/ASCII85Decode\b/.test(normalizedDict)) {
    try {
      buffer = decodeAscii85(Buffer.from(buffer).toString('latin1'));
    } catch (_error) {
      return '';
    }
  }

  if (/\/Filter\s*\[(?:[^\]]*\/FlateDecode[^\]]*)\]/.test(normalizedDict) || /\/Filter\s*\/FlateDecode\b/.test(normalizedDict)) {
    try {
      buffer = zlib.inflateSync(buffer);
    } catch (_inflateError) {
      try {
        buffer = zlib.inflateRawSync(buffer);
      } catch (_inflateRawError) {
        return '';
      }
    }
  }

  return Buffer.from(buffer).toString('latin1');
}

function decodeAscii85(value: string): Buffer {
  const source = String(value || '');
  const start = source.indexOf('<~');
  const end = source.lastIndexOf('~>');
  const body = (start !== -1 && end !== -1 ? source.slice(start + 2, end) : source)
    .replace(/\s+/g, '');
  const bytes: number[] = [];
  let group: number[] = [];

  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (char === 'z') {
      if (group.length) throw new Error('Invalid ASCII85 stream');
      bytes.push(0, 0, 0, 0);
      continue;
    }
    const code = body.charCodeAt(index);
    if (code < 33 || code > 117) continue;
    group.push(code - 33);
    if (group.length !== 5) continue;
    let value32 = 0;
    for (let partIndex = 0; partIndex < 5; partIndex++) {
      value32 = value32 * 85 + group[partIndex];
    }
    bytes.push(
      (value32 >>> 24) & 0xff,
      (value32 >>> 16) & 0xff,
      (value32 >>> 8) & 0xff,
      value32 & 0xff,
    );
    group = [];
  }

  if (group.length) {
    const originalLength = group.length;
    while (group.length < 5) group.push(84);
    let value32 = 0;
    for (let partIndex = 0; partIndex < 5; partIndex++) {
      value32 = value32 * 85 + group[partIndex];
    }
    const tail = [
      (value32 >>> 24) & 0xff,
      (value32 >>> 16) & 0xff,
      (value32 >>> 8) & 0xff,
      value32 & 0xff,
    ];
    bytes.push(...tail.slice(0, originalLength - 1));
  }

  return Buffer.from(bytes);
}

function extractTextFromPdfOperators(contentStream: string): string {
  const blocks = String(contentStream || '').match(/BT[\s\S]*?ET/g) || [String(contentStream || '')];
  const lines: string[] = [];

  for (const block of blocks) {
    let currentLine = '';
    let index = 0;

    const flushLine = () => {
      const normalized = currentLine.replace(/\s+/g, ' ').trim();
      if (normalized) lines.push(normalized);
      currentLine = '';
    };

    while (index < block.length) {
      if (block[index] === '[') {
        const parsedArray = parsePdfArrayToken(block, index);
        if (parsedArray) {
          const operator = readPdfTextOperator(block, parsedArray.end);
          if (operator?.operator === 'TJ') {
            currentLine += parsedArray.text;
            index = operator.end;
            continue;
          }
        }
      }

      if (block[index] === '(' || (block[index] === '<' && block[index + 1] !== '<')) {
        const parsedString = parsePdfStringToken(block, index);
        if (parsedString) {
          const operator = readPdfTextOperator(block, parsedString.end);
          if (operator) {
            currentLine += parsedString.text;
            if (operator.operator === '\'' || operator.operator === '"') {
              flushLine();
            }
            index = operator.end;
            continue;
          }
        }
      }

      if (block.startsWith('T*', index)) {
        flushLine();
        index += 2;
        continue;
      }

      index += 1;
    }

    flushLine();
  }

  return lines.join('\n');
}

function parsePdfArrayToken(source: string, startIndex: number): { text: string; end: number } | null {
  let index = startIndex + 1;
  const parts: string[] = [];

  while (index < source.length) {
    const char = source[index];
    if (char === ']') {
      return {
        text: parts.join(''),
        end: index + 1,
      };
    }
    if (char === '(' || (char === '<' && source[index + 1] !== '<')) {
      const parsed = parsePdfStringToken(source, index);
      if (parsed) {
        parts.push(parsed.text);
        index = parsed.end;
        continue;
      }
    }
    index += 1;
  }

  return null;
}

function parsePdfStringToken(source: string, startIndex: number): { text: string; end: number } | null {
  if (source[startIndex] === '(') {
    return parsePdfLiteralString(source, startIndex);
  }
  if (source[startIndex] === '<' && source[startIndex + 1] !== '<') {
    return parsePdfHexString(source, startIndex);
  }
  return null;
}

function parsePdfLiteralString(source: string, startIndex: number): { text: string; end: number } | null {
  let index = startIndex + 1;
  let depth = 1;
  let result = '';

  while (index < source.length) {
    const char = source[index];
    if (char === '\\') {
      const next = source[index + 1] || '';
      if (/[0-7]/.test(next)) {
        let octal = next;
        index += 2;
        while (index < source.length && octal.length < 3 && /[0-7]/.test(source[index])) {
          octal += source[index];
          index += 1;
        }
        result += String.fromCharCode(parseInt(octal, 8));
        continue;
      }
      result += decodePdfEscape(next);
      index += 2;
      continue;
    }
    if (char === '(') {
      depth += 1;
      result += char;
      index += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      if (depth === 0) {
        return { text: result, end: index + 1 };
      }
      result += char;
      index += 1;
      continue;
    }
    result += char;
    index += 1;
  }

  return null;
}

function parsePdfHexString(source: string, startIndex: number): { text: string; end: number } | null {
  let index = startIndex + 1;
  let hex = '';

  while (index < source.length) {
    const char = source[index];
    if (char === '>') {
      return {
        text: decodePdfHexString(hex),
        end: index + 1,
      };
    }
    hex += char;
    index += 1;
  }

  return null;
}

function decodePdfHexString(source: string): string {
  const cleaned = source.replace(/\s+/g, '');
  if (!cleaned) return '';
  const normalized = cleaned.length % 2 === 0 ? cleaned : `${cleaned}0`;
  const buffer = Buffer.from(normalized, 'hex');
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const utf16 = Buffer.from(buffer.slice(2));
    if (utf16.length % 2 === 0) utf16.swap16();
    return utf16.toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString('utf16le');
  }
  return buffer.toString('latin1');
}

function decodePdfEscape(char: string): string {
  switch (char) {
    case 'n':
      return '\n';
    case 'r':
      return '\r';
    case 't':
      return '\t';
    case 'b':
      return '\b';
    case 'f':
      return '\f';
    case '(':
      return '(';
    case ')':
      return ')';
    case '\\':
      return '\\';
    case '\r':
      return '';
    case '\n':
      return '';
    default:
      return char || '';
  }
}

function readPdfTextOperator(source: string, index: number): { operator: string; end: number } | null {
  let cursor = index;
  while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
  if (source.startsWith('Tj', cursor)) {
    return { operator: 'Tj', end: cursor + 2 };
  }
  if (source.startsWith('TJ', cursor)) {
    return { operator: 'TJ', end: cursor + 2 };
  }
  if (source[cursor] === '\'') {
    return { operator: '\'', end: cursor + 1 };
  }
  if (source[cursor] === '"') {
    return { operator: '"', end: cursor + 1 };
  }
  return null;
}
