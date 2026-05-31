import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'DAY',
  signature: 'DAY(date)',
  summary: 'Returns the day of month from a date.',
  examples: ['`=DAY(DATE(2026, 5, 12))`'],
  execute: ({ args, helpers }) => {
    const date = helpers.parseDate(args[0]);
    return date ? date.getUTCDate() : 0;
  },
});
