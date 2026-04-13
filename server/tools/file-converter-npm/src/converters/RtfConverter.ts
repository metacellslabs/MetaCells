import { ConversionResult, ConversionOptions } from '../types';
import { formatMarkdownResult, heading, bold, italic } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

export async function convertRtf(filePath: string, _options: ConversionOptions = {}): Promise<ConversionResult> {
  const content = fs.readFileSync(filePath, 'utf-8');
  const fileName = path.basename(filePath);

  const parts: string[] = [];
  parts.push(heading(1, fileName));
  parts.push('');

  const text = parseRtf(content);
  parts.push(text);

  return {
    fileName,
    markdown: formatMarkdownResult(parts.join('\n')),
    images: [],
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

function parseRtf(rtf: string): string {
  // Remove RTF header/footer
  if (!rtf.startsWith('{\\rtf')) {
    // Not RTF, return as plain text
    return rtf;
  }

  const parts: string[] = [];
  let isBold = false;
  let isItalic = false;
  let currentText = '';
  let depth = 0;
  let skipGroup = false;
  let skipDepth = 0;
  let i = 0;

  // Groups to skip (contain non-text data)
  const skipPatterns = ['\\fonttbl', '\\colortbl', '\\stylesheet', '\\info', '\\*\\', '\\header', '\\footer', '\\pict'];

  function flushText(): void {
    if (!currentText) return;
    let formatted = currentText;
    if (isBold && isItalic) {
      formatted = `***${currentText.trim()}***`;
      if (currentText.startsWith(' ')) formatted = ' ' + formatted;
      if (currentText.endsWith(' ')) formatted += ' ';
    } else if (isBold) {
      formatted = bold(currentText);
      if (currentText.startsWith(' ')) formatted = ' ' + formatted;
      if (currentText.endsWith(' ')) formatted += ' ';
    } else if (isItalic) {
      formatted = italic(currentText);
      if (currentText.startsWith(' ')) formatted = ' ' + formatted;
      if (currentText.endsWith(' ')) formatted += ' ';
    }
    parts.push(formatted);
    currentText = '';
  }

  while (i < rtf.length) {
    const ch = rtf[i];

    if (ch === '{') {
      depth++;
      if (skipGroup) {
        i++;
        continue;
      }

      // Check if this group should be skipped
      const remaining = rtf.substring(i + 1, i + 30);
      for (const pattern of skipPatterns) {
        if (remaining.startsWith(pattern)) {
          skipGroup = true;
          skipDepth = depth;
          break;
        }
      }

      i++;
      continue;
    }

    if (ch === '}') {
      if (skipGroup && depth === skipDepth) {
        skipGroup = false;
      }
      depth--;
      i++;
      continue;
    }

    if (skipGroup) {
      i++;
      continue;
    }

    if (ch === '\\') {
      i++;
      if (i >= rtf.length) break;

      // Escaped characters
      if (rtf[i] === '{' || rtf[i] === '}' || rtf[i] === '\\') {
        currentText += rtf[i];
        i++;
        continue;
      }

      // Read control word
      let controlWord = '';
      while (i < rtf.length && /[a-zA-Z]/.test(rtf[i])) {
        controlWord += rtf[i];
        i++;
      }

      // Read optional numeric parameter
      let param = '';
      if (i < rtf.length && (rtf[i] === '-' || /[0-9]/.test(rtf[i]))) {
        if (rtf[i] === '-') {
          param += '-';
          i++;
        }
        while (i < rtf.length && /[0-9]/.test(rtf[i])) {
          param += rtf[i];
          i++;
        }
      }

      // Skip trailing space after control word
      if (i < rtf.length && rtf[i] === ' ') {
        i++;
      }

      // Handle control words
      switch (controlWord) {
        case 'par':
        case 'line':
          flushText();
          parts.push('\n\n');
          break;
        case 'tab':
          currentText += '\t';
          break;
        case 'b':
          flushText();
          isBold = param !== '0';
          break;
        case 'i':
          flushText();
          isItalic = param !== '0';
          break;
        case 'ul':
        case 'ulnone':
          // Underline - no direct markdown equivalent, skip
          break;
        case 'lquote':
        case 'rquote':
          currentText += "'";
          break;
        case 'ldblquote':
        case 'rdblquote':
          currentText += '"';
          break;
        case 'emdash':
          currentText += '—';
          break;
        case 'endash':
          currentText += '–';
          break;
        case 'bullet':
          flushText();
          parts.push('- ');
          break;
        case 'u': {
          // Unicode character
          const code = parseInt(param, 10);
          if (!isNaN(code)) {
            currentText += String.fromCharCode(code < 0 ? code + 65536 : code);
          }
          // Skip the replacement character that follows
          if (i < rtf.length && rtf[i] !== '\\' && rtf[i] !== '{' && rtf[i] !== '}') {
            i++;
          }
          break;
        }
        default:
          // Skip unknown control words
          break;
      }

      continue;
    }

    // Regular character
    if (ch === '\n' || ch === '\r') {
      i++;
      continue;
    }

    currentText += ch;
    i++;
  }

  flushText();

  // Clean up the result
  let result = parts.join('');

  // Remove excessive whitespace
  result = result.replace(/\n{3,}/g, '\n\n');
  result = result.trim();

  return result;
}
