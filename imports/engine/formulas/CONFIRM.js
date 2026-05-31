import { defineFormula } from './definition.js';
import { getRegisteredChannelFormulaDefinitions } from '../../api/channels/extensions/formulas.js';
import {
  RUNTIME_STATUS_CODES,
  runtimeStatusText,
} from '../../lib/cell-state.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function firstArgText(args, helpers, index) {
  return normalizeText(
    helpers && typeof helpers.firstScalar === 'function'
      ? helpers.firstScalar(args[index])
      : args[index],
  );
}

function argValue(args, helpers, index) {
  if (typeof args[index] === 'string') return args[index];
  return helpers && typeof helpers.firstScalar === 'function'
    ? helpers.firstScalar(args[index])
    : args[index];
}

const CHANNEL_FORMULA_NAMES = new Set(
  getRegisteredChannelFormulaDefinitions().map((definition) =>
    normalizeText(definition && definition.name).toUpperCase(),
  ),
);

function decodeDeferredActionSource(rawValue) {
  const source = normalizeText(rawValue);
  const prefix = '__CONFIRM_DEFERRED__:';
  if (source.indexOf(prefix) !== 0) return source;
  const encoded = source.slice(prefix.length);
  let decoded = '';
  for (let index = 0; index < encoded.length; index += 4) {
    const chunk = encoded.slice(index, index + 4);
    if (!chunk) continue;
    decoded += String.fromCharCode(parseInt(chunk, 16) || 0);
  }
  return decoded.trim();
}

function parseDeferredActionSource(rawValue) {
  const source = decodeDeferredActionSource(rawValue);
  if (!source) return null;
  const formulaSource = source.replace(/^=\s*/, '');
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(formulaSource);
  if (!match) {
    throw new Error('CONFIRM deferred action must be a formula call');
  }
  const formulaName = normalizeText(match[1]).toUpperCase();
  if (!CHANNEL_FORMULA_NAMES.has(formulaName)) {
    throw new Error(
      `CONFIRM deferred action does not support ${formulaName || 'this formula'} yet`,
    );
  }
  return {
    source: formulaSource,
    kind: 'channel',
    formulaName,
    preview: formulaName.replace(/_/g, ' ').toLowerCase(),
  };
}

export default defineFormula({
  name: 'CONFIRM',
  signature: 'CONFIRM(message, [media], [channel_action], [action_title])',
  summary:
    'Requests a human confirmation, optionally defers a supported channel formula until approval, and returns either TRUE/FALSE or the deferred action result.',
  effectPolicy: {
    operation: 'confirm-action',
    oncePerInput: true,
  },
  examples: [
    '`=CONFIRM("Publish this post?", @B1)`',
    '`=CONFIRM("Publish this post?", @B1, INSTAGRAM_POST(@B1, C1))`',
    '`=CONFIRM("Publish this post?", @B1, INSTAGRAM_POST(@B1, C1), "Approve post")`',
    '`=CONFIRM("Place this call?", CALL(A2, "Ask if they are available"))`',
  ],
  execute: ({ args, helpers, engine, options, sheetId, cellId }) => {
    const normalizedArgs = Array.isArray(args) ? args : [];
    const message = firstArgText(args, helpers, 0);
    const evaluatedMedia =
      typeof normalizedArgs[1] === 'undefined'
        ? ''
        : normalizedArgs[1];
    const rawMedia =
      typeof normalizedArgs[2] === 'undefined'
        ? undefined
        : argValue(normalizedArgs, helpers, 2);
    const media =
      typeof rawMedia === 'undefined' || String(rawMedia == null ? '' : rawMedia) === ''
        ? evaluatedMedia
        : rawMedia;
    const deferredActionArg =
      typeof normalizedArgs[3] === 'undefined'
        ? undefined
        : normalizedArgs[3];
    const deferredAction =
      typeof deferredActionArg === 'undefined'
        ? null
        : parseDeferredActionSource(argValue(normalizedArgs, helpers, 3));
    const actionTitle = firstArgText(normalizedArgs, helpers, 4);
    if (!message && (media == null || String(media) === '')) {
      return false;
    }

    const displayTitle = actionTitle || runtimeStatusText(RUNTIME_STATUS_CODES.WAITING_CONFIRMATION);
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    if (runtimeMeta && typeof runtimeMeta === 'object') {
      runtimeMeta.displayValue = displayTitle;
      runtimeMeta.actionFormulaInvocation = {
        pending: true,
        kind: 'confirm',
        formulaName: 'CONFIRM',
        message,
        media,
        title: actionTitle,
        actionTitle,
        actorId:
          options && typeof options === 'object'
            ? String(options.actionActorId || '').trim()
            : '',
        statusText: displayTitle,
        originLabel: `${String(sheetId || '').trim()}!${String(cellId || '').trim().toUpperCase()}`,
        deferredAction,
      };
    }
    return false;
  },
});
