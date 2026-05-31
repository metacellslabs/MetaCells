import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
  rootDir,
} from './guard-utils.mjs';

const scanRoots = [
  'imports/ui/app',
  'imports/ui/metacell/runtime',
];

const allowedFiles = new Set([
  path.join(rootDir, 'imports/ui/metacell/runtime/attachment-cell-facade.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/attachment-upload-runtime.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/retry-stuck-cells-runtime.js'),
  path.join(rootDir, 'imports/ui/app/pages/sheetPageWorkbookHelpers.js'),
]);

const violations = [];

for (const file of resolveFiles(scanRoots)) {
  if (allowedFiles.has(file)) continue;
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!/\bresolveCellAttachment\s*\(/.test(line)) continue;
    violations.push(describeViolation(file, index + 1, line.trim()));
  }
}

printViolationsAndExit(
  'Raw attachment resolver found in UI surface code',
  violations,
  'No raw attachment resolver usage found in UI surfaces.',
);
