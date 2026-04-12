import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'SPEAK',
  signature: 'SPEAK(text)',
  summary: 'Speaks text through the client system TTS and returns the same text.',
  examples: ['`=SPEAK(@text)`', '`=SPEAK("Welcome to the weekly update.")`'],
  execute: ({ args, helpers }) => {
    const value = helpers.firstScalar(args[0]);
    if (value == null) return '';
    return String(value);
  },
});
