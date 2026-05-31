import { parseSpreadsheetDateValue } from '../date-values.js';
import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'DATEVALUE',
  signature: 'DATEVALUE(dateText)',
  summary: 'Converts a date value or date text to its spreadsheet serial number.',
  examples: ['`=DATEVALUE("2026-05-12")`'],
  execute: ({ args, helpers }) => {
    const value = helpers.firstScalar(args[0]);
    const parsed = parseSpreadsheetDateValue(value);
    return parsed ? parsed.serial : 0;
  },
});
