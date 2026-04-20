import { defineFormula } from './definition.js';

function buildPendingAttachment(name, statusText) {
  return (
    '__ATTACHMENT__:' +
    JSON.stringify({
      name,
      type: 'image/png',
      content: '',
      generated: true,
      pending: true,
      statusText: String(statusText || 'Generating image...'),
    })
  );
}

export default defineFormula({
  name: 'IMAGE',
  signature: 'IMAGE(prompt)',
  summary:
    'Generates an image attachment from text when the active AI provider supports image generation.',
  examples: ['`=IMAGE(@text)`', '`=IMAGE("minimal product photo on white background")`'],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const prompt = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    if (!prompt) return '';
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(
        `${String(cellId || 'image').toLowerCase()}.png`,
        'Generating image...',
      );
    }
    if (!engine || !engine.aiService || typeof engine.aiService.generateImageAttachment !== 'function') {
      throw new Error('IMAGE: AI image generation is unavailable');
    }
    return engine.aiService.generateImageAttachment(prompt, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        ...(options && options.interactionQueueMeta
          ? { interaction: options.interactionQueueMeta }
          : {}),
        formulaKind: 'image',
        sourceCellId: String(cellId || '').toUpperCase(),
        triggeredBy:
          options && options.manualTriggerAI
            ? 'user'
            : options && options.forceRefreshAI
              ? 'refresh'
              : 'auto',
      },
      fileName: `${String(cellId || 'image').toLowerCase()}.png`,
      pendingAttachmentSource: buildPendingAttachment(
        `${String(cellId || 'image').toLowerCase()}.png`,
        'Generating image...',
      ),
    });
  },
});
