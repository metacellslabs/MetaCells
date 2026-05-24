import { defineFormula } from '../../../../engine/formulas/definition.js';

const FACEBOOK_CONNECTOR_ID = 'facebook';
const FACEBOOK_CHANNEL_LABEL = 'facebook';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function scalarText(args, helpers, index) {
  return normalizeText(
    helpers.firstScalar(args[index]) == null ? '' : helpers.firstScalar(args[index]),
  );
}

function extractFormulaArgumentSources(
  engine,
  sheetId,
  cellId,
  options,
  formulaNames = [],
) {
  const raw =
    engine && typeof engine.getCellSourceValue === 'function'
      ? String(engine.getCellSourceValue(sheetId, cellId, options) || '')
      : engine && engine.storageService
        ? String(engine.storageService.getCellValue(sheetId, cellId) || '')
      : '';
  const source = raw.trim().replace(/^=/, '').trim();
  if (!source) return [];
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)\s*$/.exec(source);
  if (!match) return [];
  const name = normalizeText(match[1]).toUpperCase();
  const allowed = Array.isArray(formulaNames)
    ? formulaNames.map((item) => normalizeText(item).toUpperCase()).filter(Boolean)
    : [];
  if (allowed.length && allowed.indexOf(name) === -1) return [];
  if (!engine || typeof engine.splitFormulaArgumentList !== 'function') return [];
  return engine.splitFormulaArgumentList(match[2] || '');
}

function recordMentionDependencies(engine, sheetId, options, argSources = []) {
  if (!engine || typeof engine.recordExplicitMentionDependenciesFromText !== 'function') return;
  argSources.forEach((item) => {
    const text = normalizeText(item);
    if (!text || text.indexOf('@') === -1) return;
    engine.recordExplicitMentionDependenciesFromText(sheetId, text, options);
  });
}

function isWorkbookMediaReference(value) {
  return /^@/.test(normalizeText(value));
}

function withChannelRuntimeMeta(runtimeMeta, payload) {
  if (!runtimeMeta || typeof runtimeMeta !== 'object') return;
  runtimeMeta.displayValue = normalizeText(payload.statusText);
  runtimeMeta.channelFormulaInvocation = {
    pending: true,
    connectorId: FACEBOOK_CONNECTOR_ID,
    ...payload,
  };
}

function buildFormulaExecute(buildPayload) {
  return ({ args, helpers, engine, options, sheetId, cellId }) => {
    const payload =
      typeof buildPayload === 'function'
        ? buildPayload({ args, helpers, engine, options, sheetId, cellId })
        : null;
    if (!payload) return '';
    if (engine && typeof engine.recordDependencyChannel === 'function') {
      engine.recordDependencyChannel(options, FACEBOOK_CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const facebookChannelFormulaDefinitions = [
  defineFormula({
    name: 'FACEBOOK_POST',
    signature: 'FACEBOOK_POST(text, [channel]) or FACEBOOK_POST(@MEDIA, text, [channel])',
    summary:
      'Publishes a text, image, or video post to a connected Facebook Page.',
    effectPolicy: {
      operation: 'channel:facebook:post',
      oncePerInput: true,
    },
    examples: [
      '`=FACEBOOK_POST("Our launch update is live.")`',
      '`=FACEBOOK_POST(A2)`',
      '`=FACEBOOK_POST(@MEDIA, "Our launch update is live.")`',
      '`=FACEBOOK_POST(@A2, B2)`',
      '`=FACEBOOK_POST(A2, "facebook")`',
    ],
    execute: buildFormulaExecute(({ args, helpers, engine, options, sheetId, cellId }) => {
      const argSources = extractFormulaArgumentSources(engine, sheetId, cellId, options, [
        'FACEBOOK_POST',
      ]);
      recordMentionDependencies(engine, sheetId, options, argSources);
      const firstSource = normalizeText(argSources[0]);
      const firstIsMediaRef = isWorkbookMediaReference(firstSource);
      const body = firstIsMediaRef
        ? scalarText(args, helpers, 1)
        : scalarText(args, helpers, 0);
      const channelLabel =
        (firstIsMediaRef ? scalarText(args, helpers, 2) : scalarText(args, helpers, 1)) ||
        FACEBOOK_CHANNEL_LABEL;
      if (!body) return null;
      return {
        kind: 'post',
        channelLabel,
        body,
        mediaRef: firstIsMediaRef ? firstSource : '',
        statusText: 'Publishing Facebook post...',
      };
    }),
  }),
];
