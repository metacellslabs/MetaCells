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

function parseAttachmentSource(rawValue, engine) {
  return parseAttachmentSourceValue(rawValue, engine);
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
    getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.MATERIALIZED
  ) {
    return value;
  }
  return '';
}

function buildPendingAttachment(name, artifactStatus = ARTIFACT_STATUSES.GENERATING) {
  return buildAttachmentSourceValue({
    name,
    type: 'audio/mpeg',
    content: '',
    generated: true,
    generatedAs: 'AUDIO',
    pending: true,
    artifactStatus,
  });
}

export default defineFormula({
  name: 'AUDIO',
  signature: 'AUDIO(text)',
  summary:
    'Generates an audio attachment from text using the local TTS service.',
  effectPolicy: {
    operation: 'ai:audio',
    oncePerInput: true,
  },
  examples: ['`=AUDIO(@text)`', '`=AUDIO("Welcome to the weekly update.")`'],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const text = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    if (!text) return '';
    const appliedResult = getAppliedAttachmentResult(options, sheetId, cellId, engine);
    if (appliedResult) return appliedResult;
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(`${String(cellId || 'audio').toLowerCase()}.mp3`);
    }
    if (
      !engine ||
      !engine.aiService ||
      typeof engine.aiService.generateAudioAttachment !== 'function'
    ) {
      throw new Error('AUDIO: TTS service is unavailable');
    }
    const fileName = `${String(cellId || 'audio').toLowerCase()}.mp3`;
    const pendingAttachmentSource = buildPendingAttachment(fileName);
    return engine.aiService.generateAudioAttachment(text, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: engine.buildAsyncCellQueueMeta(sheetId, cellId, {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        formulaKind: 'audio',
        triggeredBy:
          options && options.manualTriggerAI
            ? 'user'
            : 'auto',
      }),
      fileName,
      pendingAttachmentSource,
    });
  },
});
