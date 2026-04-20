import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
} from './guard-utils.mjs';

const scanRoots = [
  'imports/api/channels/server',
  'imports/api/channels/extensions',
];

const violations = [];
const runtimeWorkbookAccessPatterns = [
  /sheetDocument\??\.runtimeWorkbook/,
  /\bruntimeWorkbook\s*\|\|/,
  /\bruntimeWorkbook\s*[:=]\s*/,
];

for (const file of resolveFiles(scanRoots)) {
  const lines = readLines(file);
  const text = lines.join('\n');
  const touchesRuntimeWorkbook = runtimeWorkbookAccessPatterns.some((pattern) => pattern.test(text));
  const usesSharedMergeHelper = text.includes('mergeRuntimeWorkbookIntoDocumentWorkbook(');

  if (touchesRuntimeWorkbook && !usesSharedMergeHelper) {
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!runtimeWorkbookAccessPatterns.some((pattern) => pattern.test(line))) continue;
      violations.push(describeViolation(file, index + 1, line.trim()));
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (
      line.includes('decodeWorkbookDocument(sheetDocument.runtimeWorkbook') ||
      line.includes('decodeWorkbookDocument(sheetDocument?.runtimeWorkbook') ||
      line.includes('decodeWorkbookDocument(runtimeWorkbook') ||
      line.includes('setWorkbookCellRecord(mergedWorkbook') ||
      line.includes('setWorkbookCellSource(mergedWorkbook') ||
      /function\s+mergeRuntimeWorkbook\s*\(/.test(line) ||
      /(?:const|let|var)\s+mergeRuntimeWorkbook\s*=/.test(line)
    ) {
      violations.push(describeViolation(file, index + 1, line.trim()));
    }
  }
}

printViolationsAndExit(
  'Channel runtime workbook access found outside approved merge/externalization contract',
  violations,
  'No forbidden channel runtime workbook entrypoints found.',
);
