import { defineFormula } from './definition.js';
import {
  buildPersonProfilePrompt,
  getPersonProfileSystemPrompt,
} from '../../api/ai/person-profile.js';

const MAX_MATERIAL_ITEMS = 20;
const MAX_ITEM_CHARS = 2000;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function clampText(value, maxChars) {
  const text = String(value == null ? '' : value);
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 20)).trimEnd() + '\n[truncated]';
}

function itemValue(item, helpers) {
  return helpers && typeof helpers.unwrapFormulaValue === 'function'
    ? helpers.unwrapFormulaValue(item)
    : item && typeof item === 'object' && 'value' in item
      ? item.value
      : item;
}

function itemLabel(item, fallbackPrefix, index) {
  const source = item && typeof item === 'object' ? item : {};
  if (source.name) return String(source.name);
  if (source.ref) return String(source.ref);
  if (source.source) return String(source.source);
  return `${fallbackPrefix} ${index + 1}`;
}

function normalizeItems(value, helpers, options) {
  if (!helpers || typeof helpers.normalizeMultiValueArg !== 'function') {
    const single = normalizeText(value);
    return single ? [{ itemKind: 'literal', value: single }] : [];
  }
  const normalized = helpers.normalizeMultiValueArg(value, options);
  return Array.isArray(normalized && normalized.items) ? normalized.items : [];
}

function serializeMaterials(items, helpers) {
  return (Array.isArray(items) ? items : [])
    .map((item, index) => {
      const source = item && typeof item === 'object' ? item : {};
      const value = normalizeText(itemValue(item, helpers));
      if (!value) return null;
      return {
        id:
          normalizeText(source.name || source.ref || source.source) ||
          `material-${index + 1}`,
        label: itemLabel(item, 'Material', index),
        value: clampText(value, MAX_ITEM_CHARS),
        itemKind: normalizeText(source.itemKind) || 'literal',
        sheetId: normalizeText(source.sheetId),
        ref: normalizeText(source.ref),
      };
    })
    .filter(Boolean)
    .slice(0, MAX_MATERIAL_ITEMS);
}

function collectCellDependencies(items) {
  const seen = {};
  const dependencies = [];
  (Array.isArray(items) ? items : []).forEach((item) => {
    const source = item && typeof item === 'object' ? item : null;
    if (!source || source.itemKind !== 'cell' || !source.sheetId || !source.ref)
      return;
    const dependency = {
      kind: 'cell',
      sheetId: String(source.sheetId || ''),
      cellId: String(source.ref || '').toUpperCase(),
    };
    const key = `${dependency.sheetId}:${dependency.cellId}`;
    if (seen[key]) return;
    seen[key] = true;
    dependencies.push(dependency);
  });
  return dependencies;
}

export default defineFormula({
  name: 'PERSON',
  signature: 'PERSON(description, [materials])',
  summary:
    'Creates a reusable AI assistant profile/system prompt from a description and optional materials.',
  effectPolicy: {
    operation: 'ai:person',
    oncePerInput: true,
  },
  examples: [
    '`=PERSON(@A1, B1:B8)`',
    '`=PERSON("SaaS pricing strategist", [@pricingNotes, "Be skeptical"])`',
  ],
  execute: ({ args, helpers, engine, sheetId, cellId, options }) => {
    const description = normalizeText(
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(args[0])
        : args[0],
    );
    if (!description) return '';
    if (!engine || !engine.aiService || typeof engine.aiService.ask !== 'function') {
      throw new Error('AI text generation is unavailable');
    }

    const materialItems = normalizeItems(args[1], helpers, { empty: 'ignore' });
    const materials = serializeMaterials(materialItems, helpers);
    const prompt = buildPersonProfilePrompt({
      description,
      materials,
    });
    const systemPrompt = getPersonProfileSystemPrompt();
    const queueMeta =
      engine && typeof engine.buildAsyncCellQueueMeta === 'function'
        ? engine.buildAsyncCellQueueMeta(sheetId, cellId, {
            ...(options && options.virtualFormulaQueueMeta
              ? { virtualFormula: options.virtualFormulaQueueMeta }
              : {}),
            formulaKind: 'person',
            outputFormat: 'text',
            promptTemplate: prompt,
            triggerReason: String(
              options && options.computeReasonAI ? options.computeReasonAI : '',
            ),
            manualTriggerAI: !!(options && options.manualTriggerAI),
            triggeredBy:
              options && options.manualTriggerAI ? 'user' : 'auto',
            dependencies: collectCellDependencies(materialItems),
            personProfile: {
              description,
              materials,
              materialCount: materials.length,
            },
          })
        : null;

    return engine.aiService.ask(prompt, {
      forceRefresh: !!(options && options.forceRefreshAI),
      systemPrompt,
      queueMeta,
    });
  },
});
