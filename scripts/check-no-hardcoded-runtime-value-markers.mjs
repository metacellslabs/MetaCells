import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
  rootDir,
} from './guard-utils.mjs';

const scannedFiles = resolveFiles([
  'imports/api',
  'imports/engine',
  'imports/ui/app',
  'imports/ui/metacell/runtime',
]);

const forbiddenPattern = /['"]#(?:ERROR|REF!|SELECT_FILE)['"]/;

function isAllowedFile(file) {
  const relative = path.relative(rootDir, file);
  return (
    relative === 'imports/lib/runtime-results.js' ||
    relative.endsWith('.test.mjs')
  );
}

const violations = [];

for (const file of scannedFiles) {
  if (isAllowedFile(file)) continue;
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (forbiddenPattern.test(line)) {
      violations.push(describeViolation(file, index + 1, line.trim()));
    }
  }
}

printViolationsAndExit(
  'Hardcoded runtime value marker literals found',
  violations,
  'No hardcoded runtime value marker literals found.',
);
