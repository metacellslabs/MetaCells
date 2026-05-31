import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
  rootDir,
} from './guard-utils.mjs';

const scannedFiles = resolveFiles([
  'imports/api/channels/server/handlers',
  'imports/api/channels/extensions',
]);

const forbiddenPatterns = [
  /\bcomputedValue\s*:\s*['"]#ERROR['"]/,
  /\bdisplayValue\s*:\s*['"]#ERROR['"]/,
];

function isAllowedLine(file, line) {
  const relative = path.relative(rootDir, file);
  return (
    relative === 'imports/lib/runtime-results.js' ||
    relative.endsWith('.test.mjs') ||
    line.includes('buildFailedFormulaResult')
  );
}

const violations = [];

for (const file of scannedFiles) {
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isAllowedLine(file, line)) continue;
    if (forbiddenPatterns.some((pattern) => pattern.test(line))) {
      violations.push(describeViolation(file, index + 1, line.trim()));
    }
  }
}

printViolationsAndExit(
  'Hardcoded channel formula #ERROR result literals found',
  violations,
  'No hardcoded channel formula #ERROR result literals found.',
);
