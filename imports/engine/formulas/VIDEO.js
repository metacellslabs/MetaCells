import { defineFormula } from './definition.js';

function buildPendingAttachment(name, statusText) {
  return (
    '__ATTACHMENT__:' +
    JSON.stringify({
      name,
      type: 'video/mp4',
      content: '',
      generated: true,
      pending: true,
      statusText: String(statusText || 'Generating video...'),
    })
  );
}

export default defineFormula({
  name: 'VIDEO',
  signature: 'VIDEO(prompt)',
  summary:
    'Generates a video attachment from text when the active AI provider supports video generation.',
  examples: ['`=VIDEO(@description)`', '`=VIDEO("cinematic product reveal with soft studio light")`'],
  execute: ({ args, engine, cellId, helpers, options }) => {
    const prompt = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    if (!prompt) return '';
    if (!engine || !engine.aiService || typeof engine.aiService.generateVideoAttachment !== 'function') {
      throw new Error('VIDEO: AI video generation is unavailable');
    }
    return engine.aiService.generateVideoAttachment(prompt, {
      queueMeta: {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        formulaKind: 'video',
        sourceCellId: String(cellId || '').toUpperCase(),
      },
      fileName: `${String(cellId || 'video').toLowerCase()}.mp4`,
      pendingAttachmentSource: buildPendingAttachment(
        `${String(cellId || 'video').toLowerCase()}.mp4`,
        'Generating video...',
      ),
    });
  },
});
