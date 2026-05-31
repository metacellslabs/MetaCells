import { defineFormula } from './definition.js';

function timeFraction(value, helpers) {
  const numeric = helpers.parseDateSerial(value);
  return Number.isFinite(numeric) ? ((numeric % 1) + 1) % 1 : 0;
}

export default defineFormula({
  name: 'SECOND',
  signature: 'SECOND(time)',
  summary: 'Returns the second from a time value.',
  examples: ['`=SECOND(TIME(13, 30, 45))`'],
  execute: ({ args, helpers }) =>
    Math.round(timeFraction(args[0], helpers) * 86400) % 60,
});
