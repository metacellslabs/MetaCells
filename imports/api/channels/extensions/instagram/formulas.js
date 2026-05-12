import { defineFormula } from '../../../../engine/formulas/definition.js';

const INSTAGRAM_CONNECTOR_ID = 'instagram';
const INSTAGRAM_CHANNEL_LABEL = 'instagram';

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
    connectorId: INSTAGRAM_CONNECTOR_ID,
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
      engine.recordDependencyChannel(options, INSTAGRAM_CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const instagramChannelFormulaDefinitions = [
  defineFormula({
    name: 'INSTAGRAM_POST',
    aliases: ['INSTAGRAN_POST'],
    signature: 'INSTAGRAM_POST(@MEDIA, text)',
    summary:
      'Publishes an Instagram image or video from a workbook file attachment and returns the published post URL. PNG workbook images are converted to JPEG before publish.',
    effectPolicy: {
      operation: 'channel:instagram:post',
      oncePerInput: true,
    },
    examples: [
      '`=INSTAGRAM_POST(@MEDIA, "Launch day")`',
      '`=INSTAGRAM_POST(@A2, B2)`',
    ],
    execute: buildFormulaExecute(({ args, helpers, engine, options, sheetId, cellId }) => {
      const argSources = extractFormulaArgumentSources(engine, sheetId, cellId, options, [
        'INSTAGRAM_POST',
        'INSTAGRAN_POST',
      ]);
      recordMentionDependencies(engine, sheetId, options, argSources);
      const mediaRef = normalizeText(argSources[0]);
      const caption = scalarText(args, helpers, 1);
      if (!mediaRef) return null;
      return {
        kind: 'post',
        channelLabel: INSTAGRAM_CHANNEL_LABEL,
        mediaRef,
        caption,
        statusText: 'Publishing Instagram post...',
      };
    }),
  }),
  defineFormula({
    name: 'INSTAGRAM_COMMENTS',
    signature: 'INSTAGRAM_COMMENTS(@URL)',
    summary:
      'Appends new comments for an Instagram post URL to the current cell value and keeps previously seen comments out of the next run.',
    effectPolicy: {
      operation: 'channel:instagram:comments',
      oncePerInput: true,
    },
    examples: ['`=INSTAGRAM_COMMENTS(@URL)`', '`=INSTAGRAM_COMMENTS(A4)`'],
    execute: buildFormulaExecute(({ args, helpers, engine, options, sheetId, cellId }) => {
      const argSources = extractFormulaArgumentSources(engine, sheetId, cellId, options, [
        'INSTAGRAM_COMMENTS',
      ]);
      recordMentionDependencies(engine, sheetId, options, argSources);
      const urlRef = normalizeText(argSources[0]);
      const url = scalarText(args, helpers, 0);
      if (!urlRef && !url) return null;
      return {
        kind: 'comments',
        channelLabel: INSTAGRAM_CHANNEL_LABEL,
        postUrlRef: urlRef,
        postUrl: url,
        statusText: 'Loading Instagram comments...',
      };
    }),
  }),
  defineFormula({
    name: 'INSTAGRAM_COMMENT',
    signature: 'INSTAGRAM_COMMENT(@URL, text)',
    summary: 'Publishes a comment to an Instagram post by URL.',
    effectPolicy: {
      operation: 'channel:instagram:comment',
      oncePerInput: true,
    },
    examples: [
      '`=INSTAGRAM_COMMENT(@URL, "Pinned for the launch queue")`',
      '`=INSTAGRAM_COMMENT(A4, B4)`',
    ],
    execute: buildFormulaExecute(({ args, helpers, engine, options, sheetId, cellId }) => {
      const argSources = extractFormulaArgumentSources(engine, sheetId, cellId, options, [
        'INSTAGRAM_COMMENT',
      ]);
      recordMentionDependencies(engine, sheetId, options, argSources);
      const urlRef = normalizeText(argSources[0]);
      const postUrl = scalarText(args, helpers, 0);
      const text = scalarText(args, helpers, 1);
      if ((!urlRef && !postUrl) || !text) return null;
      return {
        kind: 'comment',
        channelLabel: INSTAGRAM_CHANNEL_LABEL,
        postUrlRef: urlRef,
        postUrl,
        text,
        statusText: 'Posting Instagram comment...',
      };
    }),
  }),
];
