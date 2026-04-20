import { defineFormula } from './definition.js';

function buildPendingAttachment(name, statusText) {
  return (
    '__ATTACHMENT__:' +
    JSON.stringify({
      name,
      type: 'audio/mpeg',
      content: '',
      generated: true,
      pending: true,
      statusText: String(statusText || 'Generating audio...'),
    })
  );
}

export default defineFormula({
  name: 'AUDIO',
  signature: 'AUDIO(text)',
  summary:
    'Generates an audio attachment from text using the local TTS service.',
  examples: ['`=AUDIO(@text)`', '`=AUDIO("Welcome to the weekly update.")`'],
  execute: ({ args, engine, cellId, helpers, options }) => {
    const text = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    if (!text) return '';
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(
        `${String(cellId || 'audio').toLowerCase()}.mp3`,
        'Generating audio...',
      );
    }
    if (
      !engine ||
      !engine.aiService ||
      typeof engine.aiService.generateAudioAttachment !== 'function'
    ) {
      throw new Error('AUDIO: TTS service is unavailable');
    }
    return engine.aiService.generateAudioAttachment(text, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        formulaKind: 'audio',
        sourceCellId: String(cellId || '').toUpperCase(),
        triggeredBy:
          options && options.manualTriggerAI
            ? 'user'
            : options && options.forceRefreshAI
              ? 'refresh'
              : 'auto',
      },
      fileName: `${String(cellId || 'audio').toLowerCase()}.mp3`,
      pendingAttachmentSource: buildPendingAttachment(
        `${String(cellId || 'audio').toLowerCase()}.mp3`,
        'Generating audio...',
      ),
    });
  },
});
