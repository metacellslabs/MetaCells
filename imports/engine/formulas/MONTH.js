import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'MONTH',
  signature: 'MONTH(date)',
  summary: 'Returns the month number from a date.',
  examples: ['`=MONTH(DATE(2026, 5, 12))`'],
  execute: ({ args, helpers }) => {
    const date = helpers.parseDate(args[0]);
    return date ? date.getUTCMonth() + 1 : 0;
  },
});
