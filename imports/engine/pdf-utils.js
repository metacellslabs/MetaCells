function renderMarkdownToPdfText(value) {
  var text = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
  var lines = text.split('\n');
  var rendered = [];
  var inCodeFence = false;

  for (var i = 0; i < lines.length; i++) {
    var line = String(lines[i] || '');
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      if (rendered.length && rendered[rendered.length - 1] !== '') {
        rendered.push('');
      }
      continue;
    }

    if (inCodeFence) {
      rendered.push('    ' + line);
      continue;
    }

    if (/^\s*\|/.test(line) && /\|\s*$/.test(line)) {
      var cells = line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map(function (cell) {
          return String(cell || '').trim();
        });
      var isSeparator = cells.every(function (cell) {
        return /^:?-{3,}:?$/.test(cell);
      });
      if (isSeparator) continue;
      line = cells.join(' | ');
    }

    line = line
      .replace(/^###\s+/, '')
      .replace(/^##\s+/, '')
      .replace(/^#\s+/, '')
      .replace(/^\s*[-*]\s+/, '* ')
      .replace(/^\s*\d+\.\s+/, function (match) {
        return match.trim() + ' ';
      })
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/_([^_\n]+)_/g, '$1');

    rendered.push(line);
  }

  return rendered.join('\n');
}

var PDF_PAGE_WIDTH = 612;
var PDF_PAGE_HEIGHT = 792;
var PDF_MARGIN_TOP = 64;
var PDF_MARGIN_RIGHT = 64;
var PDF_MARGIN_BOTTOM = 64;
var PDF_MARGIN_LEFT = 64;
var PDF_FONT_SIZE = 10;
var PDF_LINE_HEIGHT = 14;
var PDF_TEXT_WIDTH = PDF_PAGE_WIDTH - PDF_MARGIN_LEFT - PDF_MARGIN_RIGHT;
var PDF_FIRST_LINE_Y = PDF_PAGE_HEIGHT - PDF_MARGIN_TOP;
var PDF_MONOSPACE_CHAR_WIDTH = (PDF_FONT_SIZE * 600) / 1000;
var PDF_MAX_CHARS_PER_LINE = Math.max(
  12,
  Math.floor(PDF_TEXT_WIDTH / PDF_MONOSPACE_CHAR_WIDTH),
);
var PDF_MAX_LINES_PER_PAGE =
  Math.floor(
    (PDF_PAGE_HEIGHT - PDF_MARGIN_TOP - PDF_MARGIN_BOTTOM) / PDF_LINE_HEIGHT,
  ) + 1;

function normalizePdfText(value) {
  return renderMarkdownToPdfText(value)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/[^\x20-\x7E\n\t]/g, '?');
}

function escapePdfText(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function getUtf8Bytes(value) {
  var text = String(value == null ? '' : value);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  var encoded = unescape(encodeURIComponent(text));
  var bytes = new Uint8Array(encoded.length);
  for (var index = 0; index < encoded.length; index++) {
    bytes[index] = encoded.charCodeAt(index);
  }
  return bytes;
}

function getUtf8ByteLength(value) {
  if (typeof Buffer !== 'undefined' && Buffer && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(String(value == null ? '' : value), 'utf8');
  }
  return getUtf8Bytes(value).length;
}

function splitTextByLength(text, maxChars) {
  var source = String(text == null ? '' : text);
  if (!source) return [''];
  var lines = [];
  var start = 0;
  var size = Math.max(1, Number(maxChars) || 1);

  while (start < source.length) {
    lines.push(source.slice(start, start + size));
    start += size;
  }
  if (!lines.length) lines.push('');
  return lines;
}

function wrapPdfLine(line, maxChars) {
  var source = String(line == null ? '' : line);
  if (!source) return [''];

  if (/^\s{4}/.test(source)) {
    return splitTextByLength(source, maxChars);
  }

  if (!source.trim()) return [''];
  var words = source.split(/\s+/).filter(Boolean);
  var lines = [];
  var current = '';

  for (var index = 0; index < words.length; index++) {
    var word = String(words[index] || '');
    if (!word) continue;
    var candidate = current ? current + ' ' + word : word;
    if (candidate.length <= maxChars) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      current = '';
    }
    if (word.length <= maxChars) {
      current = word;
      continue;
    }
    var chunks = splitTextByLength(word, maxChars);
    for (var chunkIndex = 0; chunkIndex < chunks.length - 1; chunkIndex++) {
      lines.push(chunks[chunkIndex]);
    }
    current = chunks[chunks.length - 1] || '';
  }

  if (current || !lines.length) lines.push(current);
  return lines;
}

function paginatePdfLines(lines) {
  var pages = [];
  var currentPage = [];
  for (var index = 0; index < lines.length; index++) {
    if (currentPage.length >= PDF_MAX_LINES_PER_PAGE) {
      pages.push(currentPage);
      currentPage = [];
    }
    currentPage.push(lines[index]);
  }
  if (currentPage.length || !pages.length) pages.push(currentPage);
  return pages;
}

function buildPdfContentStream(lines) {
  var pageLines = Array.isArray(lines) && lines.length ? lines : [''];
  var contentOps = [
    'BT',
    '/F1 ' + String(PDF_FONT_SIZE) + ' Tf',
    String(PDF_LINE_HEIGHT) + ' TL',
    String(PDF_MARGIN_LEFT) + ' ' + String(PDF_FIRST_LINE_Y) + ' Td',
  ];

  for (var index = 0; index < pageLines.length; index++) {
    if (index > 0) contentOps.push('T*');
    contentOps.push('(' + escapePdfText(pageLines[index]) + ') Tj');
  }
  contentOps.push('ET');
  return contentOps.join('\n');
}

function base64EncodeUtf8(value) {
  var text = String(value == null ? '' : value);
  if (typeof Buffer !== 'undefined' && Buffer && typeof Buffer.from === 'function') {
    return Buffer.from(text, 'utf8').toString('base64');
  }
  var bytes = getUtf8Bytes(text);
  var binary = '';
  for (var index = 0; index < bytes.length; index++) {
    binary += String.fromCharCode(bytes[index]);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  throw new Error('Base64 encoding is not available in this environment');
}


export function buildSimplePdfBase64(content) {
  var normalized = normalizePdfText(content);
  var sourceLines = normalized.split('\n');
  var wrappedLines = [];
  for (var index = 0; index < sourceLines.length; index++) {
    var nextLines = wrapPdfLine(sourceLines[index], PDF_MAX_CHARS_PER_LINE);
    for (var lineIndex = 0; lineIndex < nextLines.length; lineIndex++) {
      wrappedLines.push(nextLines[lineIndex]);
    }
  }
  if (!wrappedLines.length) wrappedLines = [''];
  var pages = paginatePdfLines(wrappedLines);

  var objects = [];
  objects[1] = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  objects[3] =
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n';

  var pageRefs = [];
  var nextObjectId = 4;
  for (var pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    var pageObjectId = nextObjectId++;
    var contentObjectId = nextObjectId++;
    var streamText = buildPdfContentStream(pages[pageIndex]);
    var streamLength = getUtf8ByteLength(streamText);
    pageRefs.push(String(pageObjectId) + ' 0 R');
    objects[pageObjectId] =
      String(pageObjectId) +
      ' 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
      String(PDF_PAGE_WIDTH) +
      ' ' +
      String(PDF_PAGE_HEIGHT) +
      '] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
      String(contentObjectId) +
      ' 0 R >>\nendobj\n';
    objects[contentObjectId] =
      String(contentObjectId) +
      ' 0 obj\n<< /Length ' +
      String(streamLength) +
      ' >>\nstream\n' +
      streamText +
      '\nendstream\nendobj\n';
  }
  objects[2] =
    '2 0 obj\n<< /Type /Pages /Kids [' +
    pageRefs.join(' ') +
    '] /Count ' +
    String(pages.length) +
    ' >>\nendobj\n';

  var pdf = '%PDF-1.4\n';
  var offsets = [0];
  for (var objectId = 1; objectId < objects.length; objectId++) {
    if (!objects[objectId]) continue;
    offsets[objectId] = getUtf8ByteLength(pdf);
    pdf += objects[objectId];
  }

  var xrefOffset = getUtf8ByteLength(pdf);
  pdf += 'xref\n0 ' + String(objects.length) + '\n';
  pdf += '0000000000 65535 f \n';
  for (var offsetId = 1; offsetId < objects.length; offsetId++) {
    pdf += String(offsets[offsetId] || 0).padStart(10, '0') + ' 00000 n \n';
  }
  pdf +=
    'trailer\n<< /Size ' +
    String(objects.length) +
    ' /Root 1 0 R >>\nstartxref\n' +
    String(xrefOffset) +
    '\n%%EOF';

  return base64EncodeUtf8(pdf);
}
