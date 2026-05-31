import {
  createFormulaDateValueFromSerial,
  dateToSpreadsheetSerial,
} from '../date-values.js';
import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'EOMONTH',
  signature: 'EOMONTH(startDate, months)',
  summary: 'Returns the last day of the month before or after a start date.',
  examples: ['`=EOMONTH(DATE(2026, 5, 12), 0)`'],
  execute: ({ args, helpers }) => {
    const start = helpers.parseDate(args[0]);
    if (!start) return '';
    const months = Math.trunc(helpers.toNumber(args[1]));
    const date = new Date(
      Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months + 1, 0),
    );
    return createFormulaDateValueFromSerial(dateToSpreadsheetSerial(date));
  },
});
