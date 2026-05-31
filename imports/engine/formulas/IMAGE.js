import { defineFormula } from './definition.js';
import { buildPromptFileName } from './prompt-file-name.js';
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
    type: 'image/png',
    content: '',
    generated: true,
    generatedAs: 'IMAGE',
    pending: true,
    artifactStatus,
    startedAt: new Date().toISOString(),
  });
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
    const appliedResult = getAppliedAttachmentResult(options, sheetId, cellId, engine);
    if (appliedResult) return appliedResult;
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(fileName);
    }
    if (!engine || !engine.aiService || typeof engine.aiService.generateImageAttachment !== 'function') {
      throw new Error('IMAGE: AI image generation is unavailable');
    }
    const pendingAttachmentSource = buildPendingAttachment(fileName);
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
      pendingAttachmentSource,
    });
  },
});
