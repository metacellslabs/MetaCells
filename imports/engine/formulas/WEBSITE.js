import { defineFormula } from './definition.js';
import { buildPromptFileName } from './prompt-file-name.js';
import { createFormulaMultiValue } from '../formula-value.js';

const WEBSITE_ASSET_PLACEHOLDER_PREFIX = '{{WEBSITE_ASSET:';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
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

function getAppliedAttachmentResult(options, sheetId, cellId, engine) {
  const applied =
    options &&
    options.appliedAIResultsByCell &&
    typeof options.appliedAIResultsByCell === 'object'
      ? options.appliedAIResultsByCell
      : null;
  if (!applied) return '';
  const key = `${String(sheetId || '')}:${String(cellId || '').trim().toUpperCase()}`;
  if (!Object.prototype.hasOwnProperty.call(applied, key)) return '';
  const value = String(applied[key] == null ? '' : applied[key]);
  const attachment = parseAttachmentSource(value, engine);
  if (
    attachment &&
    attachment.pending !== true &&
    attachment.converting !== true
  ) {
    return value;
  }
  return '';
}

function extractArtifactIdFromPath(value) {
  const text = String(value || '').trim();
  const match = text.match(/\/artifacts\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

function getAttachmentArtifactId(attachment) {
  const source = attachment && typeof attachment === 'object' ? attachment : {};
  return (
    normalizeText(source.binaryArtifactId) ||
    extractArtifactIdFromPath(source.previewUrl) ||
    extractArtifactIdFromPath(source.downloadUrl) ||
    extractArtifactIdFromPath(source.url)
  );
}

function getAttachmentKind(attachment) {
  const type = normalizeText(attachment && attachment.type).toLowerCase();
  const name = normalizeText(attachment && attachment.name).toLowerCase();
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)) {
    return 'image';
  }
  if (type.indexOf('video/') === 0 || /\.(mp4|mov|m4v|webm|ogg|ogv)$/i.test(name)) {
    return 'video';
  }
  if (type.indexOf('audio/') === 0 || /\.(mp3|wav|m4a|ogg|oga)$/i.test(name)) {
    return 'audio';
  }
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'document';
  return 'file';
}

function pushUniqueArtifact(artifacts, artifact) {
  const id = normalizeText(artifact && artifact.artifactId);
  if (!id) return;
  if (artifacts.some((item) => item.artifactId === id)) return;
  artifacts.push({
    artifactId: id,
    name: normalizeText(artifact.name),
    type: normalizeText(artifact.type),
    kind: normalizeText(artifact.kind) || 'file',
    cellRef: normalizeText(artifact.cellRef),
    placeholder: `${WEBSITE_ASSET_PLACEHOLDER_PREFIX}${id}}}`,
  });
}

function serializeContextArg(value, helpers, engine, artifacts, label) {
  const multi =
    helpers && typeof helpers.normalizeMultiValueArg === 'function'
      ? helpers.normalizeMultiValueArg(value, { empty: 'ignore' })
      : null;
  const rows = multi && Array.isArray(multi.rows) ? multi.rows : [[value]];
  const lines = [];
  rows.forEach((row, rowIndex) => {
    const cells = Array.isArray(row) ? row : [row];
    cells.forEach((item, colIndex) => {
      const rawValue =
        helpers && typeof helpers.unwrapFormulaValue === 'function'
          ? helpers.unwrapFormulaValue(item)
          : item && typeof item === 'object' && item.kind === 'multi-value-item'
            ? item.value
            : item;
      const attachment =
        (item && typeof item === 'object' && item.attachment) ||
        parseAttachmentSource(rawValue, engine);
      const ref =
        normalizeText(item && item.ref) ||
        [label, `r${rowIndex + 1}c${colIndex + 1}`].filter(Boolean).join(':');
      if (attachment) {
        const artifactId = getAttachmentArtifactId(attachment);
        const kind = getAttachmentKind(attachment);
        if (artifactId) {
          pushUniqueArtifact(artifacts, {
            artifactId,
            name: attachment.name,
            type: attachment.type,
            kind,
            cellRef: ref,
          });
        }
        lines.push(
          [
            ref,
            `attachment ${normalizeText(attachment.name) || 'file'}`,
            normalizeText(attachment.type) || 'application/octet-stream',
            artifactId ? `public URL placeholder ${WEBSITE_ASSET_PLACEHOLDER_PREFIX}${artifactId}}}` : '',
            kind === 'image' ? 'Use as an <img> source when visually useful.' : '',
            kind === 'video' ? 'Use as a <video controls> source when visually useful.' : '',
          ]
            .filter(Boolean)
            .join(' | '),
        );
        return;
      }
      const text = normalizeText(rawValue);
      if (text) lines.push(`${ref}: ${text}`);
    });
  });
  return lines.join('\n');
}

function extractInteractionCurrentHtml(options, engine) {
  const opts = options && typeof options === 'object' ? options : {};
  const explicitHtml = String(opts.interactionCurrentHtml || '').trim();
  if (explicitHtml) return explicitHtml;
  const preview =
    opts.interactionCurrentPreview && typeof opts.interactionCurrentPreview === 'object'
      ? opts.interactionCurrentPreview
      : {};
  const raw = String(
    Object.prototype.hasOwnProperty.call(preview, 'rawValue')
      ? preview.rawValue
      : preview.value || '',
  );
  const attachment = parseAttachmentSource(raw, engine);
  if (!attachment || typeof attachment !== 'object') return '';
  const type = normalizeText(attachment.type).toLowerCase();
  const generatedAs = normalizeText(attachment.generatedAs).toUpperCase();
  if (generatedAs !== 'WEBSITE' && type.indexOf('text/html') !== 0) return '';
  return String(attachment.content || '').trim();
}

function clipCurrentHtmlForPrompt(value) {
  const html = String(value || '').trim();
  if (!html) return '';
  const maxLength = 120000;
  if (html.length <= maxLength) return html;
  return (
    html.slice(0, maxLength) +
    '\n<!-- Existing HTML truncated before refinement because it exceeded the prompt limit. -->'
  );
}

function buildWebsitePrompt(description, contextParts, currentHtml = '') {
  const parts = [description];
  const nonEmpty = contextParts.filter((part) => normalizeText(part.text));
  if (nonEmpty.length) {
    parts.push(
      'Additional context from referenced cells/ranges/files:\n' +
        nonEmpty
          .map((part, index) => {
            const label = part.label || `context ${index + 1}`;
            return `\n[${label}]\n${part.text}`;
          })
          .join('\n'),
    );
    parts.push(
      'When context includes a public URL placeholder like {{WEBSITE_ASSET:...}}, use that exact placeholder as the src or href value for relevant images, videos, audio, or file links. Do not invent asset URLs.',
    );
    parts.push(
      'If context includes image attachments, include those images in the generated page unless the user explicitly says not to use them.',
    );
  }
  parts.push(
    'Linking rules: do not create links to pages that do not exist. Navigation links must point only to sections inside this same HTML document, using matching internal anchors such as href="#about". External href/src URLs are allowed only when the user or context explicitly provides them.',
  );
  const existingHtml = clipCurrentHtmlForPrompt(currentHtml);
  if (existingHtml) {
    parts.push(
      [
        'Existing generated HTML to revise:',
        existingHtml,
        '',
        'Apply the latest description and refinement instructions to this existing HTML instead of starting from scratch. Preserve useful structure, styling, media references, and copy that still fits. Return one complete updated static HTML document with no JavaScript.',
      ].join('\n'),
    );
  }
  return parts.join('\n\n');
}

function buildContextArgs(args, helpers) {
  const sourceArgs = Array.isArray(args) ? args : [];
  const contextArgs = sourceArgs.slice(1);
  if (
    sourceArgs.length !== 1 ||
    !helpers ||
    typeof helpers.normalizeMultiValueArg !== 'function'
  ) {
    return contextArgs;
  }
  const multi = helpers.normalizeMultiValueArg(sourceArgs[0], { empty: 'ignore' });
  const items = multi && Array.isArray(multi.items) ? multi.items : [];
  if (items.length <= 1) return contextArgs;
  const contextItems = items.slice(1);
  contextArgs.push(
    createFormulaMultiValue({
      source: multi.source || '',
      sheetId: multi.sheetId,
      rawMode: multi.rawMode,
      items: contextItems,
      rows: contextItems.map((item) => [item]),
    }),
  );
  return contextArgs;
}

export default defineFormula({
  name: 'WEBSITE',
  aliases: ['website', 'WEB', 'WEBPAGE', 'PAGE'],
  signature: 'WEBSITE(description, [context...])',
  summary: 'Creates a rendered HTML website attachment from a description.',
  effectPolicy: {
    operation: 'content:website',
    oncePerInput: true,
  },
  examples: [
    '`=website("Landing page for a workflow audit offer")`',
    '`=webpage("Landing page for a workflow audit offer")`',
  ],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const description = normalizeText(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    );
    if (!description) return '';
    const artifacts = [];
    const contextParts = buildContextArgs(args, helpers).map((arg, index) => ({
      label: `arg ${index + 2}`,
      text: serializeContextArg(arg, helpers, engine, artifacts, `arg${index + 2}`),
    }));
    const prompt = buildWebsitePrompt(
      description,
      contextParts,
      extractInteractionCurrentHtml(options, engine),
    );
    const fileName = buildPromptFileName(description, 'html', cellId || 'website');
    const appliedResult = getAppliedAttachmentResult(options, sheetId, cellId, engine);
    if (appliedResult) return appliedResult;

    if (options && options.collectDependenciesOnly) {
      return (
        '__ATTACHMENT__:' +
        JSON.stringify({
          name: fileName,
          type: 'text/html; charset=utf-8',
          content: '',
          generated: true,
          generatedAs: 'WEBSITE',
          websiteContextArtifacts: artifacts,
          pending: true,
          statusText: 'Generating website...',
          startedAt: new Date().toISOString(),
        })
      );
    }
    if (
      !engine ||
      !engine.aiService ||
      typeof engine.aiService.generateWebsiteAttachment !== 'function'
    ) {
      throw new Error('WEBSITE: AI website generation is unavailable');
    }
    return engine.aiService.generateWebsiteAttachment(prompt, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: engine.buildAsyncCellQueueMeta(sheetId, cellId, {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        ...(options && options.interactionQueueMeta
          ? { interaction: options.interactionQueueMeta }
          : {}),
        forceRefresh: !!(options && options.forceRefreshAI),
        formulaKind: 'website',
        outputFormat: 'html_attachment',
        promptTemplate: prompt,
        websiteContextArtifacts: artifacts,
        triggerReason: String(
          options && options.computeReasonAI ? options.computeReasonAI : '',
        ),
        manualTriggerAI: !!(options && options.manualTriggerAI),
        triggeredBy: options && options.manualTriggerAI ? 'user' : 'auto',
      }),
      fileName,
      websiteContextArtifacts: artifacts,
    });
  },
});
