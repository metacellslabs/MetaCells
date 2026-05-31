import {
  createFormulaDateValueFromSerial,
  createSpreadsheetDateFromParts,
} from '../date-values.js';
import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'DATE',
  signature: 'DATE(year, month, day)',
  summary: 'Returns a spreadsheet date from year, month, and day parts.',
  examples: ['`=DATE(2026, 5, 12)`', '`=DATE(2026, 5, 12) + 12`'],
  execute: ({ args, helpers }) => {
    const parsed = createSpreadsheetDateFromParts(
      helpers.toNumber(args[0]),
      helpers.toNumber(args[1]),
      helpers.toNumber(args[2]),
    );
    return parsed ? createFormulaDateValueFromSerial(parsed.serial) : '';
  },
});
