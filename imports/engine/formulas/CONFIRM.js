import { defineFormula } from './definition.js';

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

export default defineFormula({
  name: 'CONFIRM',
  signature: 'CONFIRM(message, media)',
  summary:
    'Requests a human confirmation and returns TRUE after confirm and FALSE otherwise.',
  examples: ['`=CONFIRM(@A1, @B1)`'],
  execute: ({ args, helpers, engine, options, sheetId, cellId }) => {
    const message = firstArgText(args, helpers, 0);
    const media =
      typeof args[2] !== 'undefined'
        ? args[2]
        : typeof args[1] === 'undefined'
          ? ''
          : args[1];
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
      };
    }
    return false;
  },
});
