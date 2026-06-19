import { defineFormula } from './definition.js';
import {
  ARTIFACT_LIFECYCLES,
  ARTIFACT_STATUSES,
  getAttachmentLifecycle,
} from '../../lib/cell-state.js';
import {
  buildAttachmentSourceValue,
  parseAttachmentSourceValue,
} from '../attachment-source.js';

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
  const attachment = parseAttachmentSourceValue(value, engine);
  return attachment &&
    getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.MATERIALIZED
    ? value
    : '';
}

function buildPendingAttachment(name, artifactStatus = ARTIFACT_STATUSES.GENERATING) {
  return buildAttachmentSourceValue({
    name,
    type: 'audio/wav',
    content: '',
    generated: true,
    generatedAs: 'MUSIC',
    pending: true,
    artifactStatus,
    startedAt: new Date().toISOString(),
  });
}

export default defineFormula({
  name: 'MUSIC',
  signature: 'MUSIC(prompt)',
  summary: 'Generates a music audio attachment from a prompt using the local media server.',
  effectPolicy: {
    operation: 'ai:audio',
    oncePerInput: true,
  },
  examples: ['`=MUSIC(@brief)`', '`=MUSIC("30 second upbeat synth intro")`'],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const prompt = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    if (!prompt) return '';
    const appliedResult = getAppliedAttachmentResult(options, sheetId, cellId, engine);
    if (appliedResult) return appliedResult;
    const fileName = `${String(cellId || 'music').toLowerCase()}.wav`;
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(fileName);
    }
    if (
      !engine ||
      !engine.aiService ||
      typeof engine.aiService.generateAudioAttachment !== 'function'
    ) {
      throw new Error('MUSIC: music generation is unavailable');
    }
    return engine.aiService.generateAudioAttachment(prompt, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: engine.buildAsyncCellQueueMeta(sheetId, cellId, {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        formulaKind: 'music',
        triggeredBy: options && options.manualTriggerAI ? 'user' : 'auto',
      }),
      fileName,
      mediaKind: 'music',
      pendingAttachmentSource: buildPendingAttachment(fileName),
    });
  },
});
