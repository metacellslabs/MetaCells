import { defineFormula } from './definition.js';

function timeFraction(value, helpers) {
  const numeric = helpers.parseDateSerial(value);
  return Number.isFinite(numeric) ? ((numeric % 1) + 1) % 1 : 0;
}

export default defineFormula({
  name: 'MINUTE',
  signature: 'MINUTE(time)',
  summary: 'Returns the minute from a time value.',
  examples: ['`=MINUTE(TIME(13, 30, 0))`'],
  execute: ({ args, helpers }) =>
    Math.floor((Math.round(timeFraction(args[0], helpers) * 86400) % 3600) / 60),
});
