import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'NEWFORMULA',
  signature: 'NEWFORMULA(name, @inputs, @output, description)',
  summary:
    'Registers a runtime virtual formula that maps declared input cells to a declared output cell or report.',
  examples: [
    '`=NEWFORMULA(mySummary, @A1:A2, @B5, "Summarise two inputs into B5")`',
    '`=NEWFORMULA(makeReport, @A1, @report, "Render the report from input A1")`',
  ],
  execute: ({ engine, sheetId, cellId, options }) => {
    const raw =
      engine && typeof engine.getCellSourceValue === 'function'
        ? String(engine.getCellSourceValue(sheetId, cellId, options) || '')
        : engine && engine.storageService
          ? String(engine.storageService.getCellValue(sheetId, cellId) || '')
        : '';
    const definition =
      engine && typeof engine.parseNewFormulaDefinitionSource === 'function'
        ? engine.parseNewFormulaDefinitionSource(sheetId, cellId, raw)
        : null;
    if (!definition || !definition.name) return '';
    const badge = '__FORMULA_BADGE__:' + String(definition.name || '').toUpperCase();
    if (engine && typeof engine.setDisplayPlaceholder === 'function') {
      engine.setDisplayPlaceholder(options, badge);
    }
    return badge;
  },
});
