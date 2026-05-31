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

function normalizeReferenceAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object') return null;
  const type = String(attachment.type || '').trim().toLowerCase();
  if (type.indexOf('image/') !== 0) {
    throw new Error('VIDEO: second argument must be an image attachment');
  }
  const binaryArtifactId = String(attachment.binaryArtifactId || '').trim();
  if (!binaryArtifactId) {
    throw new Error('VIDEO: reference image must be a stored image attachment');
  }
  return {
    binaryArtifactId,
    name: String(attachment.name || '').trim(),
    type: String(attachment.type || '').trim(),
  };
}

function resolveReferenceImageArg(engine, sheetId, cellId, value, options) {
  if (!engine) return null;
  const raw = String(value == null ? '' : value).trim();
  if (
    raw &&
    typeof engine.parseAttachmentSource === 'function'
  ) {
    const parsed = engine.parseAttachmentSource(raw);
    if (parsed) {
      return normalizeReferenceAttachment(parsed);
    }
  }
  const sourceSheetId = String(sheetId || '').trim();
  const sourceCellId = String(cellId || '').trim().toUpperCase();
  if (
    !sourceSheetId ||
    !sourceCellId ||
    !engine.storageService ||
    typeof engine.storageService.getCellValue !== 'function' ||
    typeof engine.splitFormulaArgumentList !== 'function' ||
    typeof engine.resolveImageAttachmentMention !== 'function'
  ) {
    if (!raw) return null;
    throw new Error('VIDEO: second argument must be an image attachment');
  }
  const formulaSource = String(
    (typeof engine.getCellSourceValue === 'function'
      ? engine.getCellSourceValue(sourceSheetId, sourceCellId, options)
      : engine.storageService.getCellValue(sourceSheetId, sourceCellId)) || '',
  ).trim();
  const match = /^=\s*VIDEO\s*\(([\s\S]*)\)\s*$/i.exec(formulaSource);
  if (!match) {
    if (!raw) return null;
    throw new Error('VIDEO: second argument must be an image attachment');
  }
  const argList = engine.splitFormulaArgumentList(String(match[1] || ''));
  const secondArg = String(argList[1] || '').trim();
  if (!secondArg) return null;
  const mentionMatch = /^@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$|^@([A-Za-z_][A-Za-z0-9_]*)$/i.exec(
    secondArg,
  );
  if (!mentionMatch) {
    throw new Error('VIDEO: second argument must be an @image reference');
  }
  const token = secondArg.slice(1);
  const attachment = engine.resolveImageAttachmentMention(
    sourceSheetId,
    token,
    options,
  );
  if (!attachment) {
    throw new Error('VIDEO: second argument must reference an image attachment');
  }
  return normalizeReferenceAttachment(attachment);
}

function resolveDurationArg(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const duration = Number(raw);
  if (!Number.isFinite(duration)) {
    throw new Error('VIDEO: third argument must be a number of seconds');
  }
  if (duration <= 0) {
    throw new Error('VIDEO: third argument must be greater than 0');
  }
  return Math.round(duration);
}

function isDurationLikeArg(value) {
  if (value == null) return false;
  const raw = String(value).trim();
  if (!raw) return false;
  const duration = Number(raw);
  return Number.isFinite(duration);
}

function resolvePromptArg(value, helpers) {
  if (Array.isArray(value)) {
    return String(
      helpers.firstScalar(value) == null ? '' : helpers.firstScalar(value),
    );
  }
  return String(value == null ? '' : value);
}

function buildPendingAttachment(name, artifactStatus = ARTIFACT_STATUSES.GENERATING) {
  return buildAttachmentSourceValue({
    name,
    type: 'video/mp4',
    content: '',
    generated: true,
    generatedAs: 'VIDEO',
    pending: true,
    artifactStatus,
    startedAt: new Date().toISOString(),
  });
}

export default defineFormula({
  name: 'VIDEO',
  signature: 'VIDEO(prompt, [referenceImage], [durationSeconds])',
  summary:
    'Generates a video attachment from text, optionally using an image attachment as the first reference frame and a custom duration in seconds.',
  effectPolicy: {
    operation: 'ai:video',
    oncePerInput: true,
  },
  examples: [
    '`=VIDEO(@prompt)`',
    '`=VIDEO("animate this product shot", @A1)`',
    '`=VIDEO(@prompt, @A1)`',
    '`=VIDEO(@prompt, @A1, 6)`',
    '`=VIDEO("cinematic product reveal with soft studio light", 8)`',
  ],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const prompt = resolvePromptArg(args[0], helpers).trim();
    const secondArg = helpers.firstScalar(args[1]);
    const secondArgIsDuration =
      typeof args[2] === 'undefined' && isDurationLikeArg(secondArg);
    const referenceImage = secondArgIsDuration
      ? null
      : resolveReferenceImageArg(
          engine,
          sheetId,
          cellId,
          secondArg,
          options,
        );
    const durationSeconds = resolveDurationArg(
      secondArgIsDuration ? secondArg : helpers.firstScalar(args[2]),
    );
    if (!prompt) return '';
    const fileName = buildPromptFileName(prompt, 'mp4', cellId || 'video');
    const appliedResult = getAppliedAttachmentResult(options, sheetId, cellId, engine);
    if (appliedResult) return appliedResult;
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(fileName);
    }
    if (!engine || !engine.aiService || typeof engine.aiService.generateVideoAttachment !== 'function') {
      throw new Error('VIDEO: AI video generation is unavailable');
    }
    const pendingAttachmentSource = buildPendingAttachment(fileName);
    return engine.aiService.generateVideoAttachment(prompt, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: engine.buildAsyncCellQueueMeta(sheetId, cellId, {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        ...(options && options.interactionQueueMeta
          ? { interaction: options.interactionQueueMeta }
          : {}),
        formulaKind: 'video',
        triggeredBy:
          options && options.manualTriggerAI
            ? 'user'
            : 'auto',
      }),
      referenceImage,
      durationSeconds,
      fileName,
      pendingAttachmentSource,
    });
  },
});
