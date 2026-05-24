import { defineFormula } from '../../../../engine/formulas/definition.js';

const TIKTOK_CONNECTOR_ID = 'tiktok';
const TIKTOK_CHANNEL_LABEL = 'tiktok';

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

function withChannelRuntimeMeta(runtimeMeta, payload) {
  if (!runtimeMeta || typeof runtimeMeta !== 'object') return;
  runtimeMeta.displayValue = normalizeText(payload.statusText);
  runtimeMeta.channelFormulaInvocation = {
    pending: true,
    connectorId: TIKTOK_CONNECTOR_ID,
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
      engine.recordDependencyChannel(options, TIKTOK_CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const tiktokChannelFormulaDefinitions = [
  defineFormula({
    name: 'TIKTOK_POST',
    signature: 'TIKTOK_POST(@MEDIA, caption, [channel])',
    summary:
      'Publishes a workbook video attachment to a connected TikTok account.',
    effectPolicy: {
      operation: 'channel:tiktok:post',
      oncePerInput: true,
    },
    examples: [
      '`=TIKTOK_POST(@MEDIA, "Launch day")`',
      '`=TIKTOK_POST(@A2, B2)`',
      '`=TIKTOK_POST(@A2, B2, "tiktok")`',
    ],
    execute: buildFormulaExecute(({ args, helpers, engine, options, sheetId, cellId }) => {
      const argSources = extractFormulaArgumentSources(engine, sheetId, cellId, options, [
        'TIKTOK_POST',
      ]);
      recordMentionDependencies(engine, sheetId, options, argSources);
      const mediaRef = normalizeText(argSources[0]);
      const caption = scalarText(args, helpers, 1);
      const channelLabel = scalarText(args, helpers, 2) || TIKTOK_CHANNEL_LABEL;
      if (!mediaRef || mediaRef.charAt(0) !== '@') return null;
      return {
        kind: 'post',
        channelLabel,
        mediaRef,
        caption,
        statusText: 'Publishing TikTok post...',
      };
    }),
  }),
];
