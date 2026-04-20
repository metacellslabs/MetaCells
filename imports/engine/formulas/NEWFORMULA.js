import { defineFormula } from './definition.js';

export default defineFormula({
  name: 'NEWFORMULA',
  signature: 'NEWFORMULA(name, inputs, outputs)',
  summary:
    'Registers a runtime virtual formula that maps declared input cells to one or more declared output cells, regions, or reports.',
  examples: [
    '`=NEWFORMULA(mySummary, @A1:A2, @B5)`',
    '`=NEWFORMULA(prices, [@B2,@B3,@B4], [@B10,@B11])`',
    '`=NEWFORMULA(makeReport, @A1, @report)`',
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
