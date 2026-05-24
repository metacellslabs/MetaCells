import { defineFormula } from '../../../../engine/formulas/definition.js';

const LINKEDIN_CONNECTOR_ID = 'linkedin';
const LINKEDIN_CHANNEL_LABEL = 'linkedin';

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

function resolveMediaPayload(mediaUrl) {
  const url = normalizeText(mediaUrl);
  if (!url) return {};
  if (/\.(?:mp4|mov|m4v|webm)(?:$|[?#])/i.test(url)) {
    return { videoUrl: url };
  }
  return { imageUrl: url };
}

function isWorkbookMediaReference(value) {
  return /^@/.test(normalizeText(value));
}

function isLinkedInAuthorReference(value) {
  const text = normalizeText(value);
  return (
    /^urn:li:(?:organization|organizationBrand|person):[A-Za-z0-9_-]+$/i.test(text) ||
    /^\d+$/.test(text) ||
    /^\s*[\[{]/.test(text)
  );
}

function isLikelyLinkedInMediaUrl(value) {
  const text = normalizeText(value);
  if (!text) return false;
  try {
    const url = new URL(text);
    return ['http:', 'https:'].includes(url.protocol);
  } catch (_error) {
    return false;
  }
}

function isLinkedInPageNameReference(value) {
  const text = normalizeText(value);
  if (!text) return false;
  return !isLikelyLinkedInMediaUrl(text);
}

function withChannelRuntimeMeta(runtimeMeta, payload) {
  if (!runtimeMeta || typeof runtimeMeta !== 'object') return;
  runtimeMeta.displayValue = normalizeText(payload.statusText);
  runtimeMeta.channelFormulaInvocation = {
    pending: true,
    connectorId: LINKEDIN_CONNECTOR_ID,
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
      engine.recordDependencyChannel(options, LINKEDIN_CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const linkedinChannelFormulaDefinitions = [
  defineFormula({
    name: 'LINKEDIN_PAGES',
    signature: 'LINKEDIN_PAGES([channel])',
    summary:
      'Lists LinkedIn company page names available to the connected account. Use a returned page name as the author for LINKEDIN_POST.',
    effectPolicy: {
      operation: 'channel:linkedin:pages',
      oncePerInput: true,
    },
    examples: [
      '`=LINKEDIN_PAGES()`',
      '`=LINKEDIN_POST(A2, B2)`',
      '`=LINKEDIN_POST(A2, C2, B2)`',
    ],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const channelLabel = scalarText(args, helpers, 0) || LINKEDIN_CHANNEL_LABEL;
      return {
        kind: 'pages',
        channelLabel,
        statusText: 'Loading LinkedIn pages...',
      };
    }),
  }),
  defineFormula({
    name: 'LINKEDIN_POST',
    signature: 'LINKEDIN_POST(text, [mediaUrl], [author])',
    summary:
      'Publishes a LinkedIn post from workbook text, optionally with a workbook attachment, public media URL, or company page author.',
    effectPolicy: {
      operation: 'channel:linkedin:post',
      oncePerInput: true,
    },
    examples: [
      '`=LINKEDIN_POST("Our launch update is live.")`',
      '`=LINKEDIN_POST(A2)`',
      '`=LINKEDIN_POST(@MEDIA, "Our launch update is live.")`',
      '`=LINKEDIN_POST(A2, B2)`',
      '`=LINKEDIN_POST(A2, C2, B2)`',
    ],
    execute: buildFormulaExecute(({ args, helpers, engine, options, sheetId, cellId }) => {
      const argSources = extractFormulaArgumentSources(engine, sheetId, cellId, options, [
        'LINKEDIN_POST',
      ]);
      recordMentionDependencies(engine, sheetId, options, argSources);
      const firstSource = normalizeText(argSources[0]);
      const firstIsMediaRef = isWorkbookMediaReference(firstSource);
      const body = firstIsMediaRef
        ? scalarText(args, helpers, 1)
        : scalarText(args, helpers, 0);
      const second = firstIsMediaRef
        ? scalarText(args, helpers, 2)
        : scalarText(args, helpers, 1);
      const third = firstIsMediaRef
        ? scalarText(args, helpers, 3)
        : scalarText(args, helpers, 2);
      const fourth = firstIsMediaRef
        ? scalarText(args, helpers, 4)
        : scalarText(args, helpers, 3);
      const secondIsAuthor =
        (isLinkedInAuthorReference(second) || isLinkedInPageNameReference(second)) &&
        !third;
      const mediaUrl = secondIsAuthor ? '' : second;
      const thirdIsAuthor =
        isLinkedInAuthorReference(third) || isLinkedInPageNameReference(third);
      const author = secondIsAuthor ? second : thirdIsAuthor ? third : '';
      const channelLabel = fourth || (!thirdIsAuthor && third) || LINKEDIN_CHANNEL_LABEL;
      if (!body) return null;
      return {
        kind: 'post',
        channelLabel,
        body,
        author,
        mediaRef: firstIsMediaRef ? firstSource : '',
        ...resolveMediaPayload(mediaUrl),
        statusText: 'Publishing LinkedIn post...',
      };
    }),
  }),
];
