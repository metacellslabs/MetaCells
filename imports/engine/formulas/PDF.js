import { defineFormula } from './definition.js';
import {
  isFormulaMultiValue,
  isFormulaValueItem,
  unwrapFormulaValue,
} from '../formula-value.js';

function sanitizePdfFileStem(name) {
  return String(name == null ? '' : name)
    .replace(/\s+/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .trim();
}

function normalizePdfFileName(name) {
  const raw = sanitizePdfFileStem(name);
  if (!raw) return '';
  if (/\.pdf$/i.test(raw)) return raw;
  return raw.replace(/\.[^./\\]+$/, '') + '.pdf';
}

function resolveContentValue(value, helpers) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return helpers.matrixToCsv(helpers.toMatrix(value));
}

function parseAttachmentSource(rawValue, engine) {
  if (engine && typeof engine.parseAttachmentSource === 'function') {
    return engine.parseAttachmentSource(rawValue);
  }
  const raw = String(rawValue == null ? '' : rawValue);
  if (raw.indexOf('__ATTACHMENT__:') !== 0) return null;
  try {
    const parsed = JSON.parse(raw.slice('__ATTACHMENT__:'.length));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function isImageAttachment(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  const type = String(source.type || '').trim().toLowerCase();
  const name = String(source.name || '').trim().toLowerCase();
  return type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
}

function buildPdfDocumentBlocksFromMatrix(value, engine) {
  const rows = isFormulaMultiValue(value)
    ? value.rows
    : [[isFormulaValueItem(value) ? value : unwrapFormulaValue(value)]];
  const blocks = [];
  (Array.isArray(rows) ? rows : []).forEach((row, rowIndex) => {
    (Array.isArray(row) ? row : [row]).forEach((item, colIndex) => {
      const cellValue = isFormulaValueItem(item) ? item.value : unwrapFormulaValue(item);
      const attachment =
        (item && typeof item === 'object' && item.attachment) ||
        parseAttachmentSource(cellValue, engine);
      if (attachment && isImageAttachment(attachment)) {
        blocks.push({
          type: 'image',
          rowIndex,
          colIndex,
          attachment,
        });
        return;
      }
      const text = String(cellValue == null ? '' : cellValue);
      if (text) {
        blocks.push({
          type: 'text',
          rowIndex,
          colIndex,
          text,
        });
      }
    });
  });
  return blocks;
}

function buildPdfDocumentContent(value, engine) {
  const blocks = buildPdfDocumentBlocksFromMatrix(value, engine);
  const hasRichBlocks = blocks.some((block) => block && block.type === 'image');
  if (!hasRichBlocks) return null;
  return JSON.stringify({
    version: 1,
    kind: 'metacells-pdf-document',
    blocks,
  });
}

function derivePdfFileNameFromContent(content) {
  const normalized = sanitizePdfFileStem(content);
  if (!normalized) return 'document.pdf';
  const stem = normalized.length > 120 ? normalized.slice(0, 120).trim() : normalized;
  return normalizePdfFileName(stem || 'document');
}

export default defineFormula({
  name: 'PDF',
  signature: 'PDF(name, content)',
  summary:
    'Creates a PDF file attachment from content. Equivalent to FILE(name, content, "PDF").',
  effectPolicy: {
    operation: 'content:pdf',
    oncePerInput: true,
  },
  examples: ['`=PDF("invoice.pdf", A1)`', '`=PDF("report.pdf", B2)`'],
  execute: ({ args, helpers, engine }) => {
    const hasExplicitContentArg = Array.isArray(args) && args.length > 1;
    const firstArg = helpers.firstScalar(args[0]);
    const name = hasExplicitContentArg
      ? normalizePdfFileName(firstArg == null ? '' : firstArg)
      : derivePdfFileNameFromContent(resolveContentValue(args[0], helpers));
    const rawContentArg = hasExplicitContentArg ? args[1] : args[0];
    const richContent = buildPdfDocumentContent(rawContentArg, engine);
    const content = richContent || resolveContentValue(rawContentArg, helpers);

    if (!name) return '';

    const attachment = {
      name,
      type: 'application/pdf',
      content: String(content == null ? '' : content),
      encoding: 'utf8',
      generated: true,
      generatedAs: 'PDF',
    };
    if (richContent) {
      attachment.contentFormat = 'metacells-pdf-document-v1';
    }

    return '__ATTACHMENT__:' + JSON.stringify(attachment);
  },
});
