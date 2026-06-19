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

function firstText(value, helpers) {
  if (Array.isArray(value)) {
    const scalar = helpers.firstScalar(value);
    return String(scalar == null ? '' : scalar);
  }
  return String(value == null ? '' : value);
}

function collectMediaRefs(value, engine, output = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectMediaRefs(item, engine, output));
    return output;
  }
  const parsed = parseAttachmentSourceValue(value, engine);
  if (!parsed || !parsed.binaryArtifactId) return output;
  output.push({
    binaryArtifactId: String(parsed.binaryArtifactId || '').trim(),
    name: String(parsed.name || '').trim(),
    type: String(parsed.type || '').trim(),
  });
  return output;
}

function normalizeAttachmentRef(attachment) {
  if (!attachment || !attachment.binaryArtifactId) return null;
  return {
    binaryArtifactId: String(attachment.binaryArtifactId || '').trim(),
    name: String(attachment.name || '').trim(),
    type: String(attachment.type || '').trim(),
  };
}

function collectMediaRefsFromFormulaSource(engine, sheetId, cellId, options) {
  if (
    !engine ||
    !engine.storageService ||
    typeof engine.storageService.getCellValue !== 'function' ||
    typeof engine.splitFormulaArgumentList !== 'function'
  ) {
    return [];
  }
  const formulaSource = String(
    (typeof engine.getCellSourceValue === 'function'
      ? engine.getCellSourceValue(sheetId, cellId, options)
      : engine.storageService.getCellValue(sheetId, cellId)) || '',
  ).trim();
  const match = /^=\s*CREATE_CONTENT\s*\(([\s\S]*)\)\s*$/i.exec(formulaSource);
  if (!match) return [];
  const argList = engine.splitFormulaArgumentList(String(match[1] || ''));
  const mediaArg = String(argList[1] || '').trim();
  if (!mediaArg || mediaArg.charAt(0) !== '@') return [];
  const token = mediaArg.slice(1).trim();
  const cellMatch = /^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$|^([A-Za-z]+[0-9]+)$/i.exec(
    token,
  );
  if (!cellMatch) return [];
  const refSheetName = String(cellMatch[1] || cellMatch[2] || '').trim();
  const refCellId = String(cellMatch[3] || cellMatch[4] || '').trim().toUpperCase();
  let refSheetId = String(sheetId || '').trim();
  if (refSheetName && typeof engine.resolveSheetIdByName === 'function') {
    refSheetId = engine.resolveSheetIdByName(refSheetName) || refSheetId;
  }
  const raw = String(engine.storageService.getCellValue(refSheetId, refCellId) || '');
  const computed =
    typeof engine.storageService.getCellComputedValue === 'function'
      ? String(engine.storageService.getCellComputedValue(refSheetId, refCellId) || '')
      : '';
  const attachment =
    parseAttachmentSourceValue(raw, engine) ||
    parseAttachmentSourceValue(computed, engine);
  const normalized = normalizeAttachmentRef(attachment);
  return normalized ? [normalized] : [];
}

function getAppliedResult(options, sheetId, cellId, engine) {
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
  if (!attachment) return value;
  return getAttachmentLifecycle(attachment) === ARTIFACT_LIFECYCLES.MATERIALIZED
    ? value
    : '';
}

function buildPendingAttachment(name, artifactStatus = ARTIFACT_STATUSES.GENERATING) {
  return buildAttachmentSourceValue({
    name,
    type: 'application/octet-stream',
    content: '',
    generated: true,
    generatedAs: 'CREATE_CONTENT',
    pending: true,
    artifactStatus,
    startedAt: new Date().toISOString(),
  });
}

export default defineFormula({
  name: 'CREATE_CONTENT',
  signature: 'CREATE_CONTENT(task, [medias])',
  summary:
    'Sends a natural-language task and optional media attachments to the local media assistant.',
  effectPolicy: {
    operation: 'ai:content',
    oncePerInput: true,
  },
  examples: [
    '`=CREATE_CONTENT(@task)`',
    '`=CREATE_CONTENT(@task, @A1)`',
    '`=CREATE_CONTENT("Use this frame and make a 10 second video with sound", @image)`',
  ],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const task = firstText(args[0], helpers).trim();
    if (!task) return '';
    const appliedResult = getAppliedResult(options, sheetId, cellId, engine);
    if (appliedResult) return appliedResult;
    let media = collectMediaRefs(args[1], engine);
    if (!media.length) {
      media = collectMediaRefsFromFormulaSource(engine, sheetId, cellId, options);
    }
    const fileName = buildPromptFileName(task, 'bin', cellId || 'content');
    if (options && options.collectDependenciesOnly) {
      return buildPendingAttachment(fileName);
    }
    if (
      !engine ||
      !engine.aiService ||
      typeof engine.aiService.generateContentAttachment !== 'function'
    ) {
      throw new Error('CREATE_CONTENT: content generation is unavailable');
    }
    return engine.aiService.generateContentAttachment(task, {
      forceRefresh: !!(options && options.forceRefreshAI),
      queueMeta: engine.buildAsyncCellQueueMeta(sheetId, cellId, {
        ...(options && options.virtualFormulaQueueMeta
          ? { virtualFormula: options.virtualFormulaQueueMeta }
          : {}),
        formulaKind: 'content',
        triggeredBy: options && options.manualTriggerAI ? 'user' : 'auto',
      }),
      media,
      fileName,
      pendingAttachmentSource: buildPendingAttachment(fileName),
    });
  },
});
