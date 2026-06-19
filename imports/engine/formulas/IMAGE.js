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

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function getMentionCellTargets(engine, sheetId, text) {
  if (
    !engine ||
    typeof engine.collectExplicitMentionTokens !== 'function'
  ) {
    return [];
  }
  const tokens = engine.collectExplicitMentionTokens(text);
  const targets = [];
  const seen = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] && typeof tokens[index] === 'object'
      ? tokens[index]
      : {};
    let targetSheetId = '';
    let targetCellId = '';
    if (token.kind === 'sheet-cell') {
      targetSheetId =
        typeof engine.findSheetIdByName === 'function'
          ? engine.findSheetIdByName(token.sheetName)
          : '';
      targetCellId = normalizeText(token.cellId).toUpperCase();
    } else if (token.kind === 'plain') {
      const tokenText = normalizeText(token.token);
      if (typeof engine.isExistingCellId === 'function' && engine.isExistingCellId(tokenText)) {
        targetSheetId = normalizeText(sheetId);
        targetCellId = tokenText.toUpperCase();
      } else if (
        engine.storageService &&
        typeof engine.storageService.resolveNamedCell === 'function'
      ) {
        const named = engine.storageService.resolveNamedCell(tokenText);
        if (named && named.sheetId && named.cellId) {
          targetSheetId = normalizeText(named.sheetId);
          targetCellId = normalizeText(named.cellId).toUpperCase();
        }
      }
    }
    const key = `${targetSheetId}:${targetCellId}`;
    if (!targetSheetId || !targetCellId || seen.has(key)) continue;
    seen.add(key);
    targets.push({
      sheetId: targetSheetId,
      cellId: targetCellId,
      label: normalizeText(token.displayToken) || `@${targetCellId}`,
    });
  }
  return targets;
}

function getImagePromptSourceArgument(engine, sheetId, cellId, options) {
  if (
    !engine ||
    typeof engine.getCellSourceValue !== 'function' ||
    typeof engine.splitFormulaArgumentList !== 'function'
  ) {
    return '';
  }
  const formulaSource = normalizeText(
    engine.getCellSourceValue(sheetId, cellId, options),
  );
  const match = /^=\s*IMAGE\s*\(([\s\S]*)\)\s*$/i.exec(formulaSource);
  if (!match) return '';
  const args = engine.splitFormulaArgumentList(String(match[1] || ''));
  return normalizeText(args[0]);
}

function buildMentionPromptContext(engine, sheetId, text, basePrompt, stack, options) {
  if (!engine || !text || text.indexOf('@') === -1) return '';
  const targets = getMentionCellTargets(engine, sheetId, text);
  const sections = [];
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];
    const sourceText =
      typeof engine.getCellSourceValue === 'function'
        ? normalizeText(engine.getCellSourceValue(target.sheetId, target.cellId, options))
        : '';
    if (!sourceText || sourceText.indexOf('@') === -1) continue;
    let expandedSource = sourceText;
    if (typeof engine.expandResolvableMentionsInTextValue === 'function') {
      expandedSource = normalizeText(
        engine.expandResolvableMentionsInTextValue(
          target.sheetId,
          sourceText,
          stack || {},
          options,
        ),
      );
    }
    if (!expandedSource || expandedSource === sourceText || expandedSource === basePrompt) {
      continue;
    }
    sections.push(
      `${target.label} was generated from this prompt context:\n${expandedSource.slice(0, 2400)}`,
    );
  }
  return sections.length
    ? `\n\nReferenced prompt context:\n${sections.join('\n\n')}`
    : '';
}

function buildImageGenerationPrompt(prompt, engine, sheetId, cellId, stack, options) {
  const basePrompt = normalizeText(prompt);
  if (!basePrompt) return '';
  const sourceArg = getImagePromptSourceArgument(engine, sheetId, cellId, options);
  const context = buildMentionPromptContext(
    engine,
    sheetId,
    sourceArg,
    basePrompt,
    stack,
    options,
  );
  return context ? `${basePrompt}${context}` : basePrompt;
}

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
    throw new Error('IMAGE: second argument must be an image attachment');
  }
  const binaryArtifactId = String(attachment.binaryArtifactId || '').trim();
  if (!binaryArtifactId) {
    throw new Error('IMAGE: reference image must be a stored image attachment');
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
  if (raw && typeof engine.parseAttachmentSource === 'function') {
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
    throw new Error('IMAGE: second argument must be an image attachment');
  }
  const formulaSource = String(
    (typeof engine.getCellSourceValue === 'function'
      ? engine.getCellSourceValue(sourceSheetId, sourceCellId, options)
      : engine.storageService.getCellValue(sourceSheetId, sourceCellId)) || '',
  ).trim();
  const match = /^=\s*IMAGE\s*\(([\s\S]*)\)\s*$/i.exec(formulaSource);
  if (!match) {
    if (!raw) return null;
    throw new Error('IMAGE: second argument must be an image attachment');
  }
  const argList = engine.splitFormulaArgumentList(String(match[1] || ''));
  const secondArg = String(argList[1] || '').trim();
  if (!secondArg) return null;
  const mentionMatch = /^@(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$|^@([A-Za-z_][A-Za-z0-9_]*)$/i.exec(
    secondArg,
  );
  if (!mentionMatch) {
    throw new Error('IMAGE: second argument must be an @image reference');
  }
  const token = secondArg.slice(1);
  const attachment = engine.resolveImageAttachmentMention(
    sourceSheetId,
    token,
    options,
  );
  if (!attachment) {
    throw new Error('IMAGE: second argument must reference an image attachment');
  }
  return normalizeReferenceAttachment(attachment);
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
  signature: 'IMAGE(prompt, [referenceImage])',
  summary:
    'Generates an image attachment from text, optionally using an image attachment as a reference for edits.',
  effectPolicy: {
    operation: 'ai:image',
    oncePerInput: true,
  },
  examples: [
    '`=IMAGE(@text)`',
    '`=IMAGE("minimal product photo on white background")`',
    '`=IMAGE("change the background to a white studio", @A1)`',
  ],
  execute: ({ args, engine, sheetId, cellId, helpers, options }) => {
    const prompt = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    const referenceImage = resolveReferenceImageArg(
      engine,
      sheetId,
      cellId,
      helpers.firstScalar(args[1]),
      options,
    );
    if (!prompt) return '';
    const generationPrompt = buildImageGenerationPrompt(
      prompt,
      engine,
      sheetId,
      cellId,
      {},
      options,
    );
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
    return engine.aiService.generateImageAttachment(generationPrompt, {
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
      referenceImage,
      fileName,
      pendingAttachmentSource,
    });
  },
});
