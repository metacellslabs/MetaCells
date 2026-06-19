import AUDIO from './AUDIO.js';

export default {
  ...AUDIO,
  name: 'SAY',
  signature: 'SAY(text)',
  summary: 'Generates a spoken audio attachment from text using the local media server.',
  examples: ['`=SAY(@script)`', '`=SAY("Welcome to the weekly update.")`'],
};
