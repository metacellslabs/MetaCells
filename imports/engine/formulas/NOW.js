import { dateToSpreadsheetSerial } from '../date-values.js';
import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'NOW',
  signature: 'NOW()',
  summary: 'Returns the current date and time as a spreadsheet serial number.',
  examples: ['`=NOW()`', '`=HOUR(NOW())`'],
  execute: () => {
    const now = new Date();
    const dateSerial = dateToSpreadsheetSerial(now);
    const seconds =
      now.getHours() * 3600 +
      now.getMinutes() * 60 +
      now.getSeconds() +
      now.getMilliseconds() / 1000;
    return dateSerial + seconds / (24 * 60 * 60);
  },
});
