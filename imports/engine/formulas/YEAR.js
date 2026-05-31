import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'YEAR',
  signature: 'YEAR(date)',
  summary: 'Returns the year from a date.',
  examples: ['`=YEAR(DATE(2026, 5, 12))`'],
  execute: ({ args, helpers }) => {
    const date = helpers.parseDate(args[0]);
    return date ? date.getUTCFullYear() : 0;
  },
});
