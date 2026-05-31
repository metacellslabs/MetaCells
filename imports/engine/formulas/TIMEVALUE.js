import { defineFormula } from './definition.js';

function parseTimeText(value) {
  const text = String(value == null ? '' : value).trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i.exec(text);
  if (!match) return NaN;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  const meridiem = String(match[4] || '').toUpperCase();
  if (meridiem === 'AM' && hour === 12) hour = 0;
  if (meridiem === 'PM' && hour < 12) hour += 12;
  if (hour < 0 || hour > 23 || minute > 59 || second > 59) return NaN;
  return (hour * 3600 + minute * 60 + second) / (24 * 60 * 60);
}

export default defineFormula({
  name: 'TIMEVALUE',
  signature: 'TIMEVALUE(timeText)',
  summary: 'Converts a time string to a fraction of a day.',
  examples: ['`=TIMEVALUE("13:30")`'],
  execute: ({ args, helpers }) => {
    const parsed = parseTimeText(helpers.firstScalar(args[0]));
    return Number.isFinite(parsed) ? parsed : 0;
  },
});
