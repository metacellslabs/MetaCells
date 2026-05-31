import { defineFormula } from './definition.js';
import {
  createFormulaDateValueFromSerial,
  dateToSpreadsheetSerial,
} from '../date-values.js';

export default defineFormula({
  name: 'TODAY',
  signature: 'TODAY()',
  summary: "Returns today's date in YYYY-MM-DD format.",
  examples: ['`=TODAY()`'],
  execute: () => {
    const now = new Date();
    const localDateAsUtc = new Date(
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()),
    );
    return createFormulaDateValueFromSerial(
      dateToSpreadsheetSerial(localDateAsUtc),
    );
  },
});
