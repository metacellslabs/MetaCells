import { defineFormula } from './definition.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

export default defineFormula({
  name: 'SHORT',
  signature: 'SHORT(url)',
  summary: 'Creates a short link through the configured shortener service.',
  effectPolicy: {
    operation: 'shortlink-create',
    oncePerInput: true,
  },
  examples: [
    '`=SHORT(A1)`',
    '`=SHORT("https://example.com/report")`',
  ],
  execute: ({ args, helpers, engine, options }) => {
    const url = normalizeText(
      helpers && typeof helpers.firstScalar === 'function'
        ? helpers.firstScalar(args[0])
        : args[0],
    );
    if (!url) return '';

    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    if (runtimeMeta && typeof runtimeMeta === 'object') {
      runtimeMeta.displayValue = 'Creating short link...';
      runtimeMeta.shortlinkFormulaInvocation = {
        pending: true,
        kind: 'shorten',
        url,
        statusText: 'Creating short link...',
      };
    }
    return '...';
  },
});
