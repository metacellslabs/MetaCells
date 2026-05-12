import { defineFormula } from './definition.js';

const MAX_MATERIAL_ITEMS = 20;
const MAX_PARTICIPANTS = 12;
const MAX_ITEM_CHARS = 2000;
const MAX_PROMPT_CHARS = 14000;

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

function formatItems(title, items, helpers, maxItems, fallbackPrefix) {
  const usable = (Array.isArray(items) ? items : [])
    .map((item, index) => {
      const value = normalizeText(itemValue(item, helpers));
      if (!value) return null;
      return {
        label: itemLabel(item, fallbackPrefix, index),
        value: clampText(value, MAX_ITEM_CHARS),
      };
    })
    .filter(Boolean)
    .slice(0, maxItems);

  if (!usable.length) return `${title}:\n- none`;

  return (
    `${title}:\n` +
    usable
      .map((item, index) => `${index + 1}. ${item.label}: ${item.value}`)
      .join('\n')
  );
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

function serializeItems(items, helpers) {
  return (Array.isArray(items) ? items : [])
    .map((item, index) => {
      const source = item && typeof item === 'object' ? item : {};
      const value = normalizeText(itemValue(item, helpers));
      if (!value) return null;
      return {
        id: normalizeText(source.name || source.ref || source.source) ||
          `item-${index + 1}`,
        label: itemLabel(item, 'Item', index),
        value: clampText(value, MAX_ITEM_CHARS),
        itemKind: normalizeText(source.itemKind) || 'literal',
        sheetId: normalizeText(source.sheetId),
        ref: normalizeText(source.ref),
      };
    })
    .filter(Boolean);
}

function parseRounds(configText) {
  const match = /(?:^|[;\s,])rounds\s*=\s*([0-9]+)/i.exec(configText);
  const parsed = match ? parseInt(match[1], 10) : 2;
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  if (parsed > 5) return 5;
  return parsed;
}

function parseGuidanceScale(configText) {
  const match = /(?:^|[;\s,])guidance(?:Scale)?\s*=\s*([0-9]+)/i.exec(
    configText,
  );
  const parsed = match ? parseInt(match[1], 10) : 2;
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  if (parsed > 5) return 5;
  return parsed;
}

function looksLikeConfigText(value, helpers) {
  const text = normalizeText(
    helpers && typeof helpers.firstScalar === 'function'
      ? helpers.firstScalar(value)
      : value,
  );
  if (!text) return false;
  return /(?:^|[;\s,])(?:rounds|guidance(?:Scale)?|outcome|format|style)\s*=/i.test(
    text,
  );
}

function buildBrainstormPrompt(goal, materials, participants, config, helpers) {
  const rounds = parseRounds(config);
  const guidanceScale = parseGuidanceScale(config);
  const sections = [
    `Goal:\n${clampText(goal, 3000)}`,
    formatItems(
      'Participants',
      participants,
      helpers,
      MAX_PARTICIPANTS,
      'Participant',
    ),
    formatItems('Materials', materials, helpers, MAX_MATERIAL_ITEMS, 'Material'),
    `Config:\n${config || `rounds=${rounds}; guidanceScale=${guidanceScale}; outcome=plain text synthesis`}`,
    `Instructions:\nRun a bounded ${rounds}-cycle coordinator-guided brainstorm internally. Have each participant privately prepare from the goal/materials first, then let the coordinator issue common tasks/questions. Guidance scale is ${guidanceScale} where 1 is focused and 5 is open. Return only the final plain-text outcome. Do not include hidden chain-of-thought or a transcript unless the config explicitly asks for it.`,
  ];
  return clampText(sections.join('\n\n'), MAX_PROMPT_CHARS);
}

export default defineFormula({
  name: 'BRAINSTORM',
  signature: 'BRAINSTORM(goal, [materials], participants, [config])',
  summary:
    'Runs a bounded AI brainstorm over a goal, optional materials, participant prompts, and config.',
  effectPolicy: {
    operation: 'ai:brainstorm',
    oncePerInput: true,
  },
  examples: [
    '`=BRAINSTORM(@B1, C1:F3, A2:A5, "rounds=2; outcome=decision memo")`',
    '`=BRAINSTORM("Choose launch angle", ["brief", @C4], A1:A3)`',
    '`=BRAINSTORM("Choose launch angle", A1:A3, "rounds=2")`',
  ],
  execute: ({ args, helpers, engine, sheetId, cellId, options }) => {
    const goal = normalizeText(
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(args[0])
        : args[0],
    );
    if (!goal) return '';

    const normalizedArgs = Array.isArray(args) ? args : [];
    const hasThreeArgsWithOmittedMaterials =
      normalizedArgs.length === 3 && looksLikeConfigText(normalizedArgs[2], helpers);
    const hasMaterialsArg =
      normalizedArgs.length >= 3 && !hasThreeArgsWithOmittedMaterials;
    const materialsArg = hasMaterialsArg ? normalizedArgs[1] : [];
    const participantsArg = hasMaterialsArg ? normalizedArgs[2] : normalizedArgs[1];
    const configArg = hasThreeArgsWithOmittedMaterials
      ? normalizedArgs[2]
      : hasMaterialsArg
        ? normalizedArgs[3]
        : normalizedArgs[2];
    const config = normalizeText(
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(configArg)
        : configArg,
    );
    const materials = normalizeItems(materialsArg, helpers, { empty: 'ignore' });
    const participants = normalizeItems(participantsArg, helpers, {
      empty: 'ignore',
    });

    if (!participants.length) {
      throw new Error('participants argument must include at least one value');
    }
    if (!engine || !engine.aiService || typeof engine.aiService.ask !== 'function') {
      throw new Error('AI text generation is unavailable');
    }

    const prompt = buildBrainstormPrompt(
      goal,
      materials,
      participants,
      config,
      helpers,
    );
    const dependencies = collectCellDependencies(materials).concat(
      collectCellDependencies(participants),
    );
    const queueMeta =
      engine && typeof engine.buildAsyncCellQueueMeta === 'function'
        ? engine.buildAsyncCellQueueMeta(sheetId, cellId, {
            ...(options && options.virtualFormulaQueueMeta
              ? { virtualFormula: options.virtualFormulaQueueMeta }
              : {}),
            formulaKind: 'brainstorm',
            outputFormat: 'text',
            promptTemplate: prompt,
            triggerReason: String(
              options && options.computeReasonAI ? options.computeReasonAI : '',
            ),
            manualTriggerAI: !!(options && options.manualTriggerAI),
            triggeredBy:
              options && options.manualTriggerAI ? 'user' : 'auto',
            dependencies,
            brainstorm: {
              goal,
              configText: config,
              materials: serializeItems(materials, helpers),
              participants: serializeItems(participants, helpers),
              materialCount: materials.length,
              participantCount: participants.length,
              rounds: parseRounds(config),
              guidanceScale: parseGuidanceScale(config),
            },
          })
        : null;

    return engine.aiService.ask(prompt, {
      forceRefresh: !!(options && options.forceRefreshAI),
      systemPrompt:
        'You are the internal MetaCells brainstorm facilitator. Coordinate participant perspectives privately and return the requested final plain-text result.',
      queueMeta,
    });
  },
});
