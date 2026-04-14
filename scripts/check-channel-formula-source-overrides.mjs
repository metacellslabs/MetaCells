import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
} from './guard-utils.mjs';

const scanRoots = ['imports/api/channels/extensions'];
const violations = [];

for (const file of resolveFiles(scanRoots)) {
  const lines = readLines(file);
  const text = lines.join('\n');
  const looksLikeFormulaModule =
    text.includes('defineFormula(') || text.includes('formulaDefinitions');
  if (!looksLikeFormulaModule) continue;

  const hasSafeCurrentSourceRead =
    text.includes('getCellSourceValue(sheetId, cellId, options)') ||
    text.includes('getCellSourceValue(sheetId, cellId, opts)');

  if (hasSafeCurrentSourceRead) continue;

  for (let index = 0; index < lines.length; index += 1) {
    const line = String(lines[index] || '');
    if (
      line.includes('storageService.getCellValue(sheetId, cellId)') ||
      line.includes('engine.storageService.getCellValue(sheetId, cellId)')
    ) {
      violations.push(
        describeViolation(
          file,
          index + 1,
          'Use engine.getCellSourceValue(sheetId, cellId, options) when reading the current formula source inside channel formulas.',
        ),
      );
    }
  }
}

printViolationsAndExit(
  'Channel formula modules read current cell source through workbook storage without virtual override support',
  violations,
  'No channel formula modules read current cell source through workbook storage without virtual override support.',
);
