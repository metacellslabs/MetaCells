import {
  describeViolation,
  printViolationsAndExit,
  relativeFile,
  resolveFiles,
} from './guard-utils.mjs';
import { readFileSync } from 'node:fs';

const scanRoots = [
  'imports/api/sheets',
  'imports/api/sheets/server',
  'imports/ui/metacell/runtime',
];

const allowedMissingDisplayValue = new Set([
  'imports/ui/metacell/runtime/index.js',
  'imports/ui/metacell/runtime/structure-runtime.js',
]);

const violations = [];

for (const file of resolveFiles(scanRoots)) {
  const relativePath = relativeFile(file);
  if (allowedMissingDisplayValue.has(relativePath)) continue;
  const source = readFileSync(file, 'utf8');
  if (!/\bstate\s*:/.test(source)) continue;
  if (!/\bvalue\s*:/.test(source)) continue;
  if (/\bdisplayValue\s*:/.test(source)) continue;
  const lines = source.split('\n');
  const lineNumber =
    lines.findIndex((line) => /\bstate\s*:/.test(line) || /\bvalue\s*:/.test(line)) + 1;
  violations.push(describeViolation(file, lineNumber || 1, 'missing displayValue sync'));
}

printViolationsAndExit(
  'Runtime patch files with value/state updates but no displayValue sync found',
  violations,
  'No runtime patch files with unsynced value/state updates found.',
);
