import { defineFormula } from './definition.js';
import { buildPromptFileName } from './prompt-file-name.js';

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
  effectPolicy: {
    operation: 'ai:image',
    oncePerInput: true,
  },
  examples: ['`=IMAGE(@text)`', '`=IMAGE("minimal product photo on white background")`'],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const prompt = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    if (!prompt) return '';
    const fileName = buildPromptFileName(prompt, 'png', cellId || 'image');
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(
        fileName,
        'Generating image...',
      );
    }
    if (!engine || !engine.aiService || typeof engine.aiService.generateImageAttachment !== 'function') {
      throw new Error('IMAGE: AI image generation is unavailable');
    }
    return engine.aiService.generateImageAttachment(prompt, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: engine.buildAsyncCellQueueMeta(sheetId, cellId, {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        ...(options && options.interactionQueueMeta
          ? { interaction: options.interactionQueueMeta }
          : {}),
        forceRefresh: !!(options && options.forceRefreshAI),
        formulaKind: 'image',
        triggeredBy:
          options && options.manualTriggerAI
            ? 'user'
            : 'auto',
      }),
      fileName,
      pendingAttachmentSource: buildPendingAttachment(
        fileName,
        'Generating image...',
      ),
    });
  },
});
