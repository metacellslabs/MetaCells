import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
  rootDir,
} from './guard-utils.mjs';

const scanRoots = ['imports'];
const allowedFiles = new Set([
  path.join(rootDir, 'imports/engine/workbook-storage-adapter.js'),
  path.join(rootDir, 'imports/api/sheets/index.js'),
  path.join(rootDir, 'imports/api/sheets/workbook-codec.js'),
  path.join(rootDir, 'imports/api/sheets/cell-record-helpers.js'),
  path.join(rootDir, 'imports/api/sheets/cell-payload-store.js'),
  path.join(rootDir, 'imports/api/artifacts/index.js'),
  path.join(rootDir, 'imports/api/schedules/index.js'),
]);

const patterns = [/\bsourceChanged\b/g, /\bcloneCellRecordWithSource\s*\(/g];
const violations = [];

for (const file of resolveFiles(scanRoots)) {
  if (allowedFiles.has(file)) continue;
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      if (!pattern.test(line)) continue;
      violations.push(describeViolation(file, index + 1, line.trim()));
      break;
    }
  }
}

printViolationsAndExit(
  'Formula/source normalization logic found outside approved source-normalizer files',
  violations,
  'No formula/source normalization logic found outside approved source-normalizer files.',
);
