import { defineFormula } from './definition.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  const text = normalizeText(value).toLowerCase();
  return text === 'true' || text === '1' || text === 'yes';
}

export default defineFormula({
  name: 'SHORT_STATS',
  signature: 'SHORT_STATS(shortlink, [full])',
  summary:
    'Returns total clicks for a short link through the configured shortener service.',
  effectPolicy: {
    operation: 'shortlink-stats',
    oncePerInput: true,
  },
  examples: [
    '`=SHORT_STATS(A2)`',
    '`=SHORT_STATS("https://link.metacells.dev/AbCdEfG")`',
  ],
  execute: ({ args, helpers, engine, options }) => {
    const shortlink = normalizeText(
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(args[0])
        : args[0],
    );
    if (!shortlink) return '';
    const full = toBoolean(
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(args[1])
        : args[1],
    );

    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    if (runtimeMeta && typeof runtimeMeta === 'object') {
      runtimeMeta.displayValue = 'Loading short link stats...';
      runtimeMeta.shortlinkFormulaInvocation = {
        pending: true,
        kind: 'stats',
        shortlink,
        full,
        statusText: 'Loading short link stats...',
      };
    }
    return '...';
  },
});
