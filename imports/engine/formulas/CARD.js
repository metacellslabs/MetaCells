import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'CARD',
  signature: 'CARD(name)',
  summary:
    'Starts or resumes Leadtone KYC and card issuance for a matching cardholder and returns a KYC handoff link until the card is issued.',
  examples: [
    '`=CARD("John Doe")`',
    '`=CARD("employee-42")`',
  ],
  execute: ({ args, helpers, engine, options }) => {
    const cardName = String(
      helpers.firstScalar(args[0]) == null ? '' : helpers.firstScalar(args[0]),
    ).trim();
    if (!cardName) return '';
    if (engine && typeof engine.recordDependencyChannel === 'function') {
      engine.recordDependencyChannel(options, 'cards');
    }
    const runtimeMeta =
      engine && typeof engine.getRuntimeMeta === 'function'
        ? engine.getRuntimeMeta(options)
        : null;
    if (runtimeMeta) {
      runtimeMeta.displayValue = 'Preparing card KYC...';
      runtimeMeta.cardsFormulaInvocation = {
        pending: true,
        cardName,
        channelLabel: 'cards',
        statusText: 'Preparing card KYC...',
      };
    }
    return '...';
  },
});
