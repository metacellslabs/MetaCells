import pdfParse from 'pdf-parse';
import { ConversionResult, ConversionOptions } from '../types';
import { formatMarkdownResult, heading } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

export async function convertPdf(filePath: string, _options: ConversionOptions = {}): Promise<ConversionResult> {
  const buffer = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);

  const data = await pdfParse(buffer, {
    pagerender: renderPage,
  });

  const parts: string[] = [];
  parts.push(heading(1, fileName));
  parts.push('');

  if (data.info) {
    if (data.info.Title) {
      parts.push(heading(2, data.info.Title));
      parts.push('');
    }
  }

  // Split by page markers we inserted
  const pages = data.text.split('\n\n---PAGE_BREAK---\n\n').filter(p => p.trim());

  if (pages.length <= 1) {
    // Single page or no page breaks detected
    const processed = processPageText(data.text.replace(/---PAGE_BREAK---/g, ''));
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
