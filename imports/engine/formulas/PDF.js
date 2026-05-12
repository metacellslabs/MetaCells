import { defineFormula } from './definition.js';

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
  execute: ({ args, helpers }) => {
    const hasExplicitContentArg = Array.isArray(args) && args.length > 1;
    const firstArg = helpers.firstScalar(args[0]);
    const name = hasExplicitContentArg
      ? normalizePdfFileName(firstArg == null ? '' : firstArg)
      : derivePdfFileNameFromContent(resolveContentValue(args[0], helpers));
    const content = hasExplicitContentArg
      ? resolveContentValue(args[1], helpers)
      : resolveContentValue(args[0], helpers);

    if (!name) return '';

    return (
      '__ATTACHMENT__:' +
      JSON.stringify({
        name,
        type: 'application/pdf',
        content: String(content == null ? '' : content),
        encoding: 'utf8',
        generated: true,
        generatedAs: 'PDF',
      })
    );
  },
});
