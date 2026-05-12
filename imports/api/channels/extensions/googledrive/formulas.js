import { defineFormula } from '../../../../engine/formulas/definition.js';

const GOOGLE_DRIVE_CONNECTOR_ID = 'google-drive';
const GOOGLE_DRIVE_CHANNEL_LABEL = 'drive';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function scalarText(args, helpers, index) {
  return normalizeText(
    helpers.firstScalar(args[index]) == null ? '' : helpers.firstScalar(args[index]),
  );
}

function parseSearchLimit(value, fallback = 20) {
  return Math.max(1, Math.min(100, parseInt(normalizeText(value), 10) || fallback));
}

function isLimitLike(value) {
  const text = normalizeText(value);
  if (!text) return false;
  const parsed = Number(text);
  return Number.isFinite(parsed);
}

function withChannelRuntimeMeta(runtimeMeta, payload) {
  if (!runtimeMeta || typeof runtimeMeta !== 'object') return;
  runtimeMeta.displayValue = normalizeText(payload.statusText);
  runtimeMeta.channelFormulaInvocation = {
    pending: true,
    connectorId: GOOGLE_DRIVE_CONNECTOR_ID,
    ...payload,
  };
}

function buildFormulaExecute(buildPayload) {
  return ({ args, helpers, engine, options }) => {
    const payload =
      typeof buildPayload === 'function'
        ? buildPayload({ args, helpers, engine, options })
        : null;
    if (!payload) return '';
    if (engine && typeof engine.recordDependencyChannel === 'function') {
      engine.recordDependencyChannel(options, GOOGLE_DRIVE_CONNECTOR_ID);
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    withChannelRuntimeMeta(runtimeMeta, payload);
    return '...';
  };
}

export const googleDriveChannelFormulaDefinitions = [
  defineFormula({
    name: 'DRIVE_SEARCH',
    aliases: ['GOOGLE_DRIVE_SEARCH'],
    signature: 'DRIVE_SEARCH(query, [channelLabel], [limit])',
    summary:
      'Searches Google Drive files and spills `id`, `name`, `mimeType`, and `url` into the sheet.',
    effectPolicy: {
      operation: 'channel:google-drive:search',
      oncePerInput: true,
    },
    examples: [
      '`=DRIVE_SEARCH("invoice")`',
      '`=DRIVE_SEARCH("invoice", 25)`',
      '`=DRIVE_SEARCH("quarterly report", "drive")`',
      '`=DRIVE_SEARCH(A1, "drive-2", 25)`',
    ],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const query = scalarText(args, helpers, 0);
      const second = scalarText(args, helpers, 1);
      const third = scalarText(args, helpers, 2);
      const secondIsLimit = isLimitLike(second) && !third;
      const channelLabel = secondIsLimit
        ? GOOGLE_DRIVE_CHANNEL_LABEL
        : second || GOOGLE_DRIVE_CHANNEL_LABEL;
      const limit = parseSearchLimit(secondIsLimit ? second : third);
      if (!query) return null;
      return {
        kind: 'search',
        channelLabel,
        query,
        limit,
        statusText: 'Searching Google Drive...',
      };
    }),
  }),
  defineFormula({
    name: 'DRIVE_FILE',
    aliases: ['GOOGLE_DRIVE_FILE'],
    signature: 'DRIVE_FILE(fileId, [channelLabel])',
    summary:
      'Downloads a Google Drive file as a workbook attachment so `@thatCell` resolves to its content.',
    effectPolicy: {
      operation: 'channel:google-drive:file',
      oncePerInput: true,
    },
    examples: [
      '`=DRIVE_FILE(A2)`',
      '`=DRIVE_FILE("1AbCdEfGh", "drive")`',
    ],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const fileId = scalarText(args, helpers, 0);
      const channelLabel = scalarText(args, helpers, 1) || GOOGLE_DRIVE_CHANNEL_LABEL;
      if (!fileId) return null;
      return {
        kind: 'file',
        channelLabel,
        fileId,
        statusText: 'Loading Google Drive file...',
      };
    }),
  }),
  defineFormula({
    name: 'DRIVE_FILE_TEXT',
    aliases: ['GOOGLE_DRIVE_FILE_TEXT'],
    signature: 'DRIVE_FILE_TEXT(fileId, [channelLabel])',
    summary: 'Downloads a Google Drive file and returns extracted text content.',
    effectPolicy: {
      operation: 'channel:google-drive:file-text',
      oncePerInput: true,
    },
    examples: [
      '`=DRIVE_FILE_TEXT(A2)`',
      '`=DRIVE_FILE_TEXT("1AbCdEfGh", "drive")`',
    ],
    execute: buildFormulaExecute(({ args, helpers }) => {
      const fileId = scalarText(args, helpers, 0);
      const channelLabel = scalarText(args, helpers, 1) || GOOGLE_DRIVE_CHANNEL_LABEL;
      if (!fileId) return null;
      return {
        kind: 'file-text',
        channelLabel,
        fileId,
        statusText: 'Extracting Google Drive file text...',
      };
    }),
  }),
];
