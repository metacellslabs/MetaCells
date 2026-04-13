import { defineFormula } from './definition.js';
import { getRegisteredChannelFormulaDefinitions } from '../../api/channels/extensions/formulas.js';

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
  signature: 'CONFIRM(message, media, channel_action)',
  summary:
    'Requests a human confirmation, optionally defers a supported channel formula until approval, and returns either TRUE/FALSE or the deferred action result.',
  examples: [
    '`=CONFIRM("Publish this post?", @B1)`',
    '`=CONFIRM("Publish this post?", @B1, INSTAGRAM_POST(@B1, C1))`',
  ],
  execute: ({ args, helpers, engine, options, sheetId, cellId }) => {
    const message = firstArgText(args, helpers, 0);
    const media =
      typeof args[2] !== 'undefined'
        ? args[2]
        : typeof args[1] === 'undefined'
          ? ''
          : args[1];
    const deferredAction =
      typeof args[3] === 'undefined'
        ? null
        : parseDeferredActionSource(
            helpers && typeof helpers.firstScalar === 'function'
              ? helpers.firstScalar(args[3])
              : args[3],
          );
    if (!message && (media == null || String(media) === '')) {
      return false;
    }

    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    if (runtimeMeta && typeof runtimeMeta === 'object') {
      runtimeMeta.displayValue = 'Waiting for confirmation';
      runtimeMeta.actionFormulaInvocation = {
        pending: true,
        kind: 'confirm',
        formulaName: 'CONFIRM',
        message,
        media,
        actorId:
          options && typeof options === 'object'
            ? String(options.actionActorId || '').trim()
            : '',
        statusText: 'Waiting for confirmation',
        originLabel: `${String(sheetId || '').trim()}!${String(cellId || '').trim().toUpperCase()}`,
        deferredAction,
      };
    }
    return false;
  },
});
