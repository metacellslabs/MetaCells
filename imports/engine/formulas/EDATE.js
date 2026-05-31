import {
  createFormulaDateValueFromSerial,
  dateToSpreadsheetSerial,
} from '../date-values.js';
import { defineFormula } from './definition.js';

function lastDayOfUtcMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

export default defineFormula({
  name: 'EDATE',
  signature: 'EDATE(startDate, months)',
  summary: 'Returns the date a number of months before or after a start date.',
  examples: ['`=EDATE(DATE(2026, 5, 31), 1)`'],
  execute: ({ args, helpers }) => {
    const start = helpers.parseDate(args[0]);
    if (!start) return '';
    const months = Math.trunc(helpers.toNumber(args[1]));
    const year = start.getUTCFullYear();
    const month = start.getUTCMonth() + months;
    const day = Math.min(
      start.getUTCDate(),
      lastDayOfUtcMonth(year, month),
    );
    const date = new Date(Date.UTC(year, month, day));
    return createFormulaDateValueFromSerial(dateToSpreadsheetSerial(date));
  },
});
