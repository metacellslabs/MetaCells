import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'WEEKDAY',
  signature: 'WEEKDAY(date, [type])',
  summary: 'Returns the weekday number for a date.',
  examples: ['`=WEEKDAY(DATE(2026, 5, 12), 2)`'],
  execute: ({ args, helpers }) => {
    const date = helpers.parseDate(args[0]);
    if (!date) return 0;
    const type = Math.trunc(helpers.toNumber(args[1]) || 1);
    const sundayZero = date.getUTCDay();
    if (type === 2) return sundayZero === 0 ? 7 : sundayZero;
    if (type === 3) return sundayZero === 0 ? 6 : sundayZero - 1;
    return sundayZero + 1;
  },
});
