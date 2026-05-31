import { defineFormula } from './definition.js';
import {
  ARTIFACT_LIFECYCLES,
  ARTIFACT_STATUSES,
  INTERACT_PREVIEW_STATUSES,
  getAttachmentLifecycle,
  isRuntimePendingPlaceholder,
  isRuntimePreviewPending,
  normalizeArtifactStatus,
  RUNTIME_STATUS_CODES,
  runtimeStatusText,
} from '../../lib/cell-state.js';
import { RUNTIME_VALUE_MARKERS } from '../../lib/runtime-results.js';

const INTERACT_REVIEW_STATUS_TEXT = runtimeStatusText(
  RUNTIME_STATUS_CODES.CHECK_RESULT,
);
const INTERACT_ATTACHMENT_STATUS_TEXT = runtimeStatusText(
  RUNTIME_STATUS_CODES.ADD_FILE,
);
const INTERACT_BUILD_PREVIEW_STATUS_TEXT = runtimeStatusText(
  RUNTIME_STATUS_CODES.BUILD_PREVIEW,
);

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function splitArgs(source, splitFormulaArgumentList) {
  const text = String(source == null ? '' : source);
  if (typeof splitFormulaArgumentList === 'function') {
    return splitFormulaArgumentList(text);
  }
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = '';

  for (let index = 0; index < text.length; index += 1) {
    const ch = text.charAt(index);
    const prev = index > 0 ? text.charAt(index - 1) : '';
    if (quote) {
      current += ch;
      if (ch === quote && prev !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth > 0) depth -= 1;
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  if (current.trim() || text.endsWith(',')) {
    parts.push(current.trim());
  }
  return parts;
}

function readCurrentCellRaw(engine, sheetId, cellId, options) {
  if (!engine) return '';
  if (typeof engine.getCellSourceValue === 'function') {
    return String(engine.getCellSourceValue(sheetId, cellId, options) || '');
  }
  if (
    engine.storageService &&
    typeof engine.storageService.getCellValue === 'function'
  ) {
    return String(engine.storageService.getCellValue(sheetId, cellId) || '');
  }
  return '';
}

export function parseInteractFormulaSource(rawValue, engine = null) {
  const raw = String(rawValue == null ? '' : rawValue).trim();
  const match = /^=\s*INTERACT\s*\(([\s\S]*)\)\s*$/i.exec(raw);
  if (!match) return null;
  const interactArgs = splitArgs(
    String(match[1] || ''),
    engine && typeof engine.splitFormulaArgumentList === 'function'
      ? engine.splitFormulaArgumentList.bind(engine)
      : null,
  );
  return {
    raw,
    wrappedFormulaSource: String(interactArgs[0] || '').trim(),
    systemPromptSource: String(interactArgs[1] || '').trim(),
  };
}

function getTopLevelArgs(engine, expression) {
  const source = String(expression || '').trim();
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)\s*$/i.exec(source);
  if (!match) return null;
  const formulaName = String(match[1] || '').trim().toUpperCase();
  const argSource = String(match[2] || '');
  const args =
    engine && typeof engine.splitFormulaArgumentList === 'function'
      ? engine.splitFormulaArgumentList(argSource)
      : [argSource];
  return {
    formulaName,
    args,
  };
}

function evaluateExpression(engine, sheetId, cellId, expression, options) {
  if (
    !engine ||
    typeof engine.createContext !== 'function' ||
    typeof engine.preprocessFormula !== 'function'
  ) {
    return '';
  }
  const source = String(expression || '').trim();
  if (!source) return '';
  const rawOverrideValue = '=' + source;
  const sheetKey = String(sheetId || '');
  const cellKey = String(cellId || '').toUpperCase();
  const existingOverrides =
    options &&
    options.virtualFormulaOverrides &&
    typeof options.virtualFormulaOverrides === 'object'
      ? options.virtualFormulaOverrides
      : {};
  const sheetOverrides =
    existingOverrides[sheetKey] && typeof existingOverrides[sheetKey] === 'object'
      ? existingOverrides[sheetKey]
      : {};
  const isolatedRuntimeMeta = {};
  const evaluationOptions = {
    ...(options && typeof options === 'object' ? options : {}),
    runtimeMeta: isolatedRuntimeMeta,
    virtualFormulaOverrides: {
      ...existingOverrides,
      [sheetKey]: {
        ...sheetOverrides,
        [cellKey]: rawOverrideValue,
      },
    },
  };
  const context = engine.createContext(sheetId, cellId, {}, evaluationOptions, {
    emptyMentionAsZero:
      typeof engine.shouldTreatEmptyMentionsAsZero === 'function'
        ? engine.shouldTreatEmptyMentionsAsZero(source)
        : false,
  });
  const processed = engine.preprocessFormula(source, cellId);
  if (typeof engine.executeCompiledFormula === 'function') {
    return engine.executeCompiledFormula(source, processed, context);
  }
  const fn = Function('context', 'with (context) { return (' + processed + '); }');
  return fn(context);
}

function stringifyLiteral(value) {
  return JSON.stringify(String(value == null ? '' : value));
}

function getPromptSlotIndex(formulaName, args) {
  const normalized = String(formulaName || '').trim().toUpperCase();
  if (
    normalized === 'IMAGE' ||
    normalized === 'VIDEO' ||
    normalized === 'AUDIO'
  ) {
    return 0;
  }
  return Array.isArray(args) && args.length ? 0 : -1;
}

function readInteractionState(options, sheetId, cellId) {
  const opts = asPlainObject(options);
  const byCell = asPlainObject(opts.interactionStateByCell);
  const sheetState = asPlainObject(byCell[String(sheetId || '')]);
  return asPlainObject(sheetState[String(cellId || '').toUpperCase()]);
}

function normalizeChatMessages(items) {
  return (Array.isArray(items) ? items : [])
    .map((item, index) => {
      const source = asPlainObject(item);
      const text = normalizeText(source.text || source.content);
      if (!text) return null;
      return {
        id: normalizeText(source.id) || `msg-${index + 1}`,
        role: normalizeText(source.role) || 'assistant',
        kind: normalizeText(source.kind) || 'message',
        text,
        createdAt: source.createdAt || null,
      };
    })
    .filter(Boolean);
}

function normalizeRevisions(items) {
  return (Array.isArray(items) ? items : [])
    .map((item, index) => {
      const source = asPlainObject(item);
      const text = normalizeText(source.text || source.value || item);
      if (!text) return null;
      return {
        id: normalizeText(source.id) || `rev-${index + 1}`,
        kind: normalizeText(source.kind) || 'global_instruction',
        text,
      };
    })
    .filter(Boolean);
}

function buildSlotLabel(rawArg, index) {
  const raw = String(rawArg || '').trim();
  if (raw.indexOf('@') === 0) return raw;
  if (index === 0) return 'Prompt';
  return `Arg ${index + 1}`;
}

function parseMentionToken(rawArg) {
  const raw = String(rawArg || '').trim();
  if (!raw) return '';
  if (raw.indexOf('_@') === 0) return raw.slice(2).trim();
  if (raw.indexOf('@') === 0) return raw.slice(1).trim();
  return '';
}

function resolveAttachmentMention(engine, sheetId, token, options) {
  if (
    !engine ||
    typeof engine.getAttachmentForCell !== 'function' ||
    !sheetId ||
    !token
  ) {
    return null;
  }

  const sheetCellMatch =
    /^(?:'([^']+)'|([A-Za-z][A-Za-z0-9 _-]*))!([A-Za-z]+[0-9]+)$/i.exec(token);
  if (sheetCellMatch) {
    const sheetName = sheetCellMatch[1] || sheetCellMatch[2] || '';
    const refSheetId =
      typeof engine.findSheetIdByName === 'function'
        ? engine.findSheetIdByName(sheetName)
        : '';
    if (!refSheetId) return null;
    return engine.getAttachmentForCell(refSheetId, sheetCellMatch[3], options);
  }

  const localCellMatch = /^([A-Za-z]+[0-9]+)$/i.exec(token);
  if (localCellMatch) {
    return engine.getAttachmentForCell(sheetId, localCellMatch[1], options);
  }

  const named =
    engine.storageService &&
    typeof engine.storageService.resolveNamedCell === 'function'
      ? engine.storageService.resolveNamedCell(token)
      : null;
  if (named && named.sheetId && named.cellId) {
    return engine.getAttachmentForCell(named.sheetId, named.cellId, options);
  }
  return null;
}

function buildPreviewFromAttachment(attachment, fallbackDisplayValue = '') {
  if (!attachment || typeof attachment !== 'object') return null;
  const type = String(attachment.type || '').toLowerCase();
  const previewKind =
    type.indexOf('video/') === 0
      ? 'video'
      : type.indexOf('image/') === 0
        ? 'image'
        : 'attachment';
  return {
    kind: previewKind,
    value: String(
      attachment.url ||
        attachment.downloadUrl ||
        attachment.previewUrl ||
        attachment.content ||
        '',
    ),
    rawValue: String(
      attachment.url ||
        attachment.downloadUrl ||
        attachment.previewUrl ||
        attachment.content ||
        '',
    ),
    displayValue:
      normalizeText(attachment.name) ||
      normalizeText(fallbackDisplayValue) ||
      'Attachment preview',
    attachment: normalizePreviewAttachment(attachment),
    pending: false,
  };
}

function isSelectFileError(error) {
  const message = String(
    error && (error.reason || error.message) ? (error.reason || error.message) : error || '',
  ).trim();
  return (
    message === RUNTIME_VALUE_MARKERS.SELECT_FILE ||
    new RegExp(`^${RUNTIME_VALUE_MARKERS.SELECT_FILE}\\b`, 'i').test(message)
  );
}

function buildPendingAttachmentPreview(engine, options, fallbackDisplayValue = '') {
  const appliedAIResultsByCell =
    options &&
    options.appliedAIResultsByCell &&
    typeof options.appliedAIResultsByCell === 'object'
      ? options.appliedAIResultsByCell
      : null;
  const collector =
    options && options.dependencyCollector && typeof options.dependencyCollector === 'object'
      ? options.dependencyCollector
      : null;
  const snapshot =
    collector && typeof collector.snapshot === 'function' ? collector.snapshot() : {};
  const attachments = Array.isArray(snapshot.attachments) ? snapshot.attachments : [];
  for (let index = attachments.length - 1; index >= 0; index -= 1) {
    const dependency = attachments[index] && typeof attachments[index] === 'object'
      ? attachments[index]
      : {};
    const sheetId = String(dependency.sheetId || '').trim();
    const cellId = String(dependency.cellId || '').trim().toUpperCase();
    if (!sheetId || !cellId || !engine) {
      continue;
    }
    let attachment = null;
    const appliedValue =
      appliedAIResultsByCell &&
      Object.prototype.hasOwnProperty.call(appliedAIResultsByCell, `${sheetId}:${cellId}`)
        ? appliedAIResultsByCell[`${sheetId}:${cellId}`]
        : null;
    if (appliedValue != null && typeof engine.parseAttachmentSource === 'function') {
      attachment = engine.parseAttachmentSource(appliedValue);
    }
    if (
      !attachment &&
      engine.storageService &&
      typeof engine.storageService.getCellComputedValue === 'function' &&
      typeof engine.parseAttachmentSource === 'function'
    ) {
      attachment = engine.parseAttachmentSource(
        engine.storageService.getCellComputedValue(sheetId, cellId),
      );
    }
    if (
      !attachment &&
      engine.storageService &&
      typeof engine.storageService.getCellValue === 'function' &&
      typeof engine.parseAttachmentSource === 'function'
    ) {
      attachment = engine.parseAttachmentSource(
        engine.storageService.getCellValue(sheetId, cellId),
      );
    }
    if (
      !attachment &&
      typeof engine.getAttachmentForCell === 'function'
    ) {
      try {
        attachment = engine.getAttachmentForCell(sheetId, cellId, options);
      } catch (error) {
        if (!isSelectFileError(error)) throw error;
      }
    }
    if (attachment) {
      const preview = buildPreviewFromAttachment(attachment, fallbackDisplayValue);
      if (preview) {
        preview.pending = true;
        return preview;
      }
    }
  }
  if (appliedAIResultsByCell && typeof engine.parseAttachmentSource === 'function') {
    const appliedValues = Object.values(appliedAIResultsByCell);
    for (let index = 0; index < appliedValues.length; index += 1) {
      const attachment = engine.parseAttachmentSource(appliedValues[index]);
      if (!attachment) continue;
      const preview = buildPreviewFromAttachment(attachment, fallbackDisplayValue);
      if (preview) {
        preview.pending = true;
        return preview;
      }
    }
  }
  return {
    kind: 'attachment',
    value: '',
    rawValue: '',
    displayValue: normalizeText(fallbackDisplayValue) || INTERACT_ATTACHMENT_STATUS_TEXT,
    attachment: null,
    pending: true,
  };
}

function normalizePreviewAttachment(attachment) {
  const source = asPlainObject(attachment);
  if (!Object.keys(source).length) return null;
  const lifecycle = getAttachmentLifecycle(source);
  return {
    kind: 'attachment',
    name: normalizeText(source.name),
    type: normalizeText(source.type),
    url: normalizeText(source.url || source.downloadUrl),
    previewUrl: normalizeText(source.previewUrl),
    binaryArtifactId: normalizeText(source.binaryArtifactId),
    contentArtifactId: normalizeText(source.contentArtifactId),
    pending: lifecycle === ARTIFACT_LIFECYCLES.PENDING,
    converting:
      lifecycle === ARTIFACT_LIFECYCLES.PENDING &&
      normalizeArtifactStatus(source.artifactStatus) ===
        ARTIFACT_STATUSES.CONVERTING,
    statusText: normalizeText(source.statusText),
    generatedAs: normalizeText(source.generatedAs),
  };
}

export function buildInteractPreviewFromValue(engine, value) {
  const rawValue = String(value == null ? '' : value);
  const attachment =
    engine && typeof engine.parseAttachmentSource === 'function'
      ? engine.parseAttachmentSource(rawValue)
      : null;
  if (attachment) {
    const type = String(attachment.type || '').toLowerCase();
    const generatedAs = normalizeText(attachment.generatedAs).toUpperCase();
    const attachmentLifecycle = getAttachmentLifecycle(attachment);
    return {
      kind:
        generatedAs === 'WEBSITE' || type.indexOf('text/html') === 0
          ? 'html'
          : type.indexOf('video/') === 0
          ? 'video'
          : type.indexOf('image/') === 0
            ? 'image'
            : 'attachment',
      value: rawValue,
      rawValue,
      displayValue:
        normalizeText(attachment.name) ||
        normalizeText(attachment.statusText) ||
        normalizeText(attachment.generatedAs) ||
        'Generated attachment',
      attachment: normalizePreviewAttachment(attachment),
      pending: attachmentLifecycle === ARTIFACT_LIFECYCLES.PENDING,
    };
  }
  return {
    kind: 'text',
    value: rawValue,
    rawValue,
    displayValue: rawValue,
    attachment: null,
    pending: isRuntimePendingPlaceholder(rawValue),
  };
}

function isPendingPreviewValue(value) {
  return isRuntimePendingPlaceholder(value);
}

export function buildInteractSpec(engine, sheetId, cellId, options) {
  const parsed = parseInteractFormulaSource(
    readCurrentCellRaw(engine, sheetId, cellId, options),
    engine,
  );
  if (!parsed || !parsed.wrappedFormulaSource) return null;
  const interactionState = readInteractionState(options, sheetId, cellId);
  const topLevel = getTopLevelArgs(engine, parsed.wrappedFormulaSource);
  const revisions = normalizeRevisions(interactionState.revisions);
  const chat = normalizeChatMessages(interactionState.chat);
  const slotOverrides = asPlainObject(interactionState.slotOverrides);
  let resolvedSystemPrompt = '';
  if (parsed.systemPromptSource) {
    try {
      const evaluated = evaluateExpression(
        engine,
        sheetId,
        cellId,
        parsed.systemPromptSource,
        options,
      );
      resolvedSystemPrompt = String(evaluated == null ? '' : evaluated).trim();
    } catch (_error) {
      resolvedSystemPrompt = parsed.systemPromptSource;
    }
  }
  const slots = [];
  let effectiveFormulaSource = parsed.wrappedFormulaSource;
  let primaryAttachmentPreview = null;

  if (topLevel && Array.isArray(topLevel.args) && topLevel.args.length) {
    const nextArgs = topLevel.args.slice();
    const promptSlotIndex = getPromptSlotIndex(topLevel.formulaName, topLevel.args);
    for (let index = 0; index < topLevel.args.length; index += 1) {
      const slotId = `arg:${index}`;
      const rawArg = String(topLevel.args[index] || '').trim();
      let resolvedValue = '';
      try {
        const evaluated = evaluateExpression(engine, sheetId, cellId, rawArg, options);
        resolvedValue = String(
          evaluated == null ? '' : evaluated,
        );
      } catch (_error) {
        resolvedValue = rawArg;
      }
      let effectiveValue = Object.prototype.hasOwnProperty.call(slotOverrides, slotId)
        ? String(slotOverrides[slotId] == null ? '' : slotOverrides[slotId])
        : resolvedValue;
      if (index === promptSlotIndex && revisions.length) {
        effectiveValue = [
          effectiveValue,
          '',
          'Additional instructions:',
          ...revisions.map((item) => `- ${item.text}`),
        ].join('\n');
      }
      const mentionToken = parseMentionToken(rawArg);
      const mentionAttachment = mentionToken
        ? resolveAttachmentMention(engine, sheetId, mentionToken, options)
        : null;
      slots.push({
        id: slotId,
        kind: index === promptSlotIndex ? 'prompt_text' : 'parameter',
        label: buildSlotLabel(rawArg, index),
        rawValue: rawArg,
        baseValue: resolvedValue,
        effectiveValue,
        attachment: normalizePreviewAttachment(mentionAttachment),
        editable: true,
      });
      if (index === 0 && mentionAttachment && !primaryAttachmentPreview) {
        primaryAttachmentPreview = buildPreviewFromAttachment(
          mentionAttachment,
          effectiveValue,
        );
      }
      if (Object.prototype.hasOwnProperty.call(slotOverrides, slotId)) {
        nextArgs[index] = stringifyLiteral(slotOverrides[slotId]);
      } else if (index === promptSlotIndex && revisions.length) {
        nextArgs[index] = stringifyLiteral(effectiveValue);
      }
    }
    effectiveFormulaSource = `${topLevel.formulaName}(${nextArgs.join(', ')})`;
  }

  let previewValue = '';
  let pendingAttachmentPreview = null;
  const previewOptions = {
    ...(options && typeof options === 'object' ? options : {}),
    interactionQueueMeta: asPlainObject(
      options && options.interactionQueueMeta,
    ),
    interactionCurrentHtml: String(interactionState.currentHtml || ''),
    interactionCurrentPreview: asPlainObject(interactionState.preview),
  };
  const directPreviewMention = parseMentionToken(effectiveFormulaSource);
  const appliedAIResultsByCell =
    previewOptions.appliedAIResultsByCell &&
    typeof previewOptions.appliedAIResultsByCell === 'object'
      ? previewOptions.appliedAIResultsByCell
      : null;
  const directPreviewKey = directPreviewMention
    ? `${String(sheetId || '').trim()}:${directPreviewMention.toUpperCase()}`
    : '';
  const hasDirectAppliedPreview = !!(
    directPreviewKey &&
    appliedAIResultsByCell &&
    Object.prototype.hasOwnProperty.call(appliedAIResultsByCell, directPreviewKey)
  );
  if (directPreviewMention && appliedAIResultsByCell) {
    if (hasDirectAppliedPreview) {
      previewValue = String(
        appliedAIResultsByCell[directPreviewKey] == null
          ? ''
          : appliedAIResultsByCell[directPreviewKey],
      );
    }
  }
  let waitingForPreviewDependency = false;
  try {
    if (!previewValue) {
      previewValue = evaluateExpression(
        engine,
        sheetId,
        cellId,
        effectiveFormulaSource,
        previewOptions,
      );
    }
  } catch (error) {
    if (!isSelectFileError(error)) throw error;
    if (directPreviewMention && !hasDirectAppliedPreview) {
      waitingForPreviewDependency = true;
      pendingAttachmentPreview = {
        kind: 'text',
        value: '',
        rawValue: '',
        displayValue: INTERACT_BUILD_PREVIEW_STATUS_TEXT,
        attachment: null,
        pending: true,
      };
    } else {
      pendingAttachmentPreview = buildPendingAttachmentPreview(
        engine,
        previewOptions,
        INTERACT_REVIEW_STATUS_TEXT,
      );
    }
  }
  if (
    directPreviewMention &&
    !hasDirectAppliedPreview &&
    isPendingPreviewValue(previewValue)
  ) {
    waitingForPreviewDependency = true;
  }
  const preview = {
    iteration: Math.max(1, Number(interactionState.iteration) || revisions.length + 1),
    status: INTERACT_PREVIEW_STATUSES.READY,
    ...(pendingAttachmentPreview || buildInteractPreviewFromValue(engine, previewValue)),
  };
  if (
    primaryAttachmentPreview &&
    preview.kind === 'text' &&
    (isRuntimePreviewPending(preview) || preview.rawValue === '...' || !preview.rawValue)
  ) {
    preview.kind = primaryAttachmentPreview.kind;
    preview.value = primaryAttachmentPreview.value;
    preview.rawValue = primaryAttachmentPreview.rawValue;
    preview.displayValue =
      primaryAttachmentPreview.displayValue || preview.displayValue;
    preview.attachment = primaryAttachmentPreview.attachment;
    preview.pending = isRuntimePreviewPending(preview);
  }

  return {
    sourceKind:
      preview.kind === 'image'
        ? 'image'
        : preview.kind === 'video'
          ? 'video'
          : 'ai-value',
    wrappedFormulaSource: parsed.wrappedFormulaSource,
    effectiveFormulaSource,
    systemPromptSource: parsed.systemPromptSource,
    systemPrompt: resolvedSystemPrompt,
    slots,
    revisions,
    chat,
    preview,
    waitingForPreviewDependency,
    rewriteStrategy: 'self_contained_formula',
  };
}

export default defineFormula({
  name: 'INTERACT',
  signature: 'INTERACT(formula, [system_prompt])',
  summary:
    'Runs a formula through an interactive review chat before returning the final confirmed result.',
  effectPolicy: {
    operation: 'interactive-action',
    oncePerInput: true,
  },
  examples: [
    '`=INTERACT(IMAGE(@A1))`',
    '`=INTERACT(VIDEO(@A1, @B1, 6))`',
    '`=INTERACT(INSTAGRAM_POST(@B1, @C1), @D1)`',
  ],
  execute: ({ engine, options, sheetId, cellId }) => {
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    const interactionSpec = buildInteractSpec(engine, sheetId, cellId, options);
    if (runtimeMeta && typeof runtimeMeta === 'object' && interactionSpec) {
      if (interactionSpec.waitingForPreviewDependency === true) {
        runtimeMeta.displayValue = INTERACT_BUILD_PREVIEW_STATUS_TEXT;
        return '...';
      }
      const preview =
        interactionSpec.preview && typeof interactionSpec.preview === 'object'
          ? interactionSpec.preview
          : {};
      const previewDisplayValue =
        normalizeText(preview.displayValue) || INTERACT_REVIEW_STATUS_TEXT;
      runtimeMeta.displayValue =
        isRuntimePreviewPending(preview) && !preview.attachment
          ? INTERACT_REVIEW_STATUS_TEXT
          : previewDisplayValue;
      runtimeMeta.actionFormulaInvocation = {
        pending: true,
        kind: 'interact',
        formulaName: 'INTERACT',
        actorId:
          options && typeof options === 'object'
            ? String(options.actionActorId || '').trim()
            : '',
        statusText: INTERACT_REVIEW_STATUS_TEXT,
        title: 'Review generated result',
        originLabel: `${String(sheetId || '').trim()}!${String(cellId || '').trim().toUpperCase()}`,
        interactionSpec,
      };
    }
    return '';
  },
});
