import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'WEEKNUM',
  signature: 'WEEKNUM(date, [type])',
  summary: 'Returns the week number for a date.',
  examples: ['`=WEEKNUM(DATE(2026, 1, 1))`'],
  execute: ({ args, helpers }) => {
    const date = helpers.parseDate(args[0]);
    if (!date) return 0;
    const type = Math.trunc(helpers.toNumber(args[1]) || 1);
    const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const dayOfYear =
      Math.floor((date.getTime() - yearStart.getTime()) / (24 * 60 * 60 * 1000)) +
      1;
    const weekStart = type === 2 ? 1 : 0;
    const offset = (yearStart.getUTCDay() - weekStart + 7) % 7;
    return Math.floor((dayOfYear + offset - 1) / 7) + 1;
  },
});
