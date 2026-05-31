import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'TIME',
  signature: 'TIME(hour, minute, second)',
  summary: 'Returns a time as a fraction of a day.',
  examples: ['`=TIME(13, 30, 0)`'],
  execute: ({ args, helpers }) => {
    const totalSeconds =
      Math.trunc(helpers.toNumber(args[0])) * 3600 +
      Math.trunc(helpers.toNumber(args[1])) * 60 +
      Math.trunc(helpers.toNumber(args[2]));
    const daySeconds = 24 * 60 * 60;
    return ((totalSeconds % daySeconds) + daySeconds) % daySeconds / daySeconds;
  },
});
