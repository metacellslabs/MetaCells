import { AppError } from '../../../lib/app-error.js';
import { getEmailTemplate } from './templates.js';

const MAX_VARIABLE_LENGTH = 20_000;
const BLOCKED_VARIABLE_KEY_PATTERN =
  /(?:^|[_-])(?:password|secret|token|credential|privatekey|private_key|authorization|cookie|apikey|api_key)(?:$|[_-])/i;

function normalizeText(value, maxLength = MAX_VARIABLE_LENGTH) {
  return String(value == null ? '' : value).slice(0, maxLength);
}

function normalizeVariables(variables) {
  const source = variables && typeof variables === 'object' && !Array.isArray(variables)
    ? variables
    : {};
  const result = {};
  Object.entries(source).forEach(([key, value]) => {
    const normalizedKey = normalizeText(key, 120).trim();
    if (!normalizedKey) return;
    if (BLOCKED_VARIABLE_KEY_PATTERN.test(normalizedKey)) {
      throw new AppError(
        'email-template-variable-forbidden',
        `Email template variable ${normalizedKey} is not allowed.`,
      );
    }
    if (value == null) {
      result[normalizedKey] = '';
    } else if (value instanceof Date) {
      result[normalizedKey] = value.toISOString();
    } else if (Array.isArray(value)) {
      result[normalizedKey] = value.map((item) => normalizeText(item, 1000)).join('\n');
    } else if (typeof value === 'object') {
      throw new AppError(
        'email-template-variable-invalid',
        `Email template variable ${normalizedKey} must be a scalar or string array.`,
      );
    } else {
      result[normalizedKey] = normalizeText(value);
    }
  });
  return result;
}

function validateRequiredVariables(template, variables) {
  const missing = (Array.isArray(template.requiredVariables) ? template.requiredVariables : [])
    .map((key) => normalizeText(key, 120).trim())
    .filter((key) => key && !normalizeText(variables[key]).trim());
  if (missing.length) {
    throw new AppError(
      'email-template-variable-missing',
      `Email template is missing required variables: ${missing.join(', ')}`,
    );
  }
}

function renderTemplateString(source, variables) {
  const withSections = normalizeText(source).replace(
    /\{\{#([A-Za-z0-9_.-]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
    (_match, key, body) => (normalizeText(variables[key]).trim() ? body : ''),
  );
  return withSections.replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (_match, key) =>
    normalizeText(variables[key]),
  );
}

export function escapeHtml(value) {
  return normalizeText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function textToBasicHtml(text, preheader = '') {
  const paragraphs = normalizeText(text)
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  const safePreheader = normalizeText(preheader).trim()
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>\n`
    : '';
  return `${safePreheader}${paragraphs}`;
}

export function renderEmailTemplate(templateId, variables = {}) {
  const normalizedTemplateId = normalizeText(templateId, 160).trim();
  const template = getEmailTemplate(normalizedTemplateId);
  if (!template) {
    throw new AppError('email-template-not-found', `Email template ${normalizedTemplateId} is not registered.`);
  }
  const normalizedVariables = normalizeVariables(variables);
  validateRequiredVariables(template, normalizedVariables);
  const subject = renderTemplateString(template.subject, normalizedVariables).trim();
  const preheader = renderTemplateString(template.preheader || '', normalizedVariables).trim();
  const text = renderTemplateString(template.text, normalizedVariables).trim();
  const html = template.html
    ? renderTemplateString(template.html, normalizedVariables).trim()
    : textToBasicHtml(text, preheader);
  if (!subject || !text) {
    throw new AppError('email-template-render-empty', `Email template ${normalizedTemplateId} rendered empty output.`);
  }
  return {
    templateId: normalizedTemplateId,
    subject,
    preheader,
    text,
    html,
    variables: normalizedVariables,
  };
}
