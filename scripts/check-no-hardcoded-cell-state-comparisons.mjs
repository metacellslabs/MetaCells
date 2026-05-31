import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  rootDir,
} from './guard-utils.mjs';

const scannedFiles = [
  'imports/api/ai/index.js',
  'imports/api/actions/index.js',
  'imports/api/sheets/cell-record-helpers.js',
  'imports/api/sheets/index.js',
  'imports/api/sheets/server/compute.js',
  'imports/engine/formula-engine/ai-methods.js',
  'imports/engine/formula-engine/mention-methods.js',
  'imports/engine/workbook-storage-adapter.js',
  'imports/ui/app/pages/TestPage.jsx',
  'imports/ui/metacell/runtime/ai-service.js',
  'imports/ui/metacell/runtime/app-methods-local-compute.js',
  'imports/ui/metacell/runtime/cell-run-status.js',
  'imports/ui/metacell/runtime/compute-runtime.js',
  'imports/ui/metacell/runtime/retry-stuck-cells-runtime.js',
  'imports/ui/metacell/runtime/toolbar-sync-runtime.js',
].map((file) => path.join(rootDir, file));

const forbiddenComparisons = [
  /\bstate\s*(?:===|!==)\s*['"](?:pending|stale|resolved|error|failed)['"]/,
  /['"](?:pending|stale|resolved|error|failed)['"]\s*(?:===|!==)\s*\bstate\b/,
  /getCellStateText\([^)]*\)[^;\n]*(?:===|!==)\s*['"](?:pending|stale|resolved|error|failed)['"]/,
  /getCellState\([^)]*\)[^;\n]*(?:===|!==)\s*['"](?:pending|stale|resolved|error|failed)['"]/,
  /normalizeCellState\([^)]*\)[^;\n]*(?:===|!==)\s*['"](?:pending|stale|resolved|error|failed)['"]/,
];

function isAllowedUiSubstateLine(line) {
  return (
    line.includes('runStatus.state') ||
    line.includes('dataset.runState') ||
    line.includes('makeStatus(')
  );
}

const violations = [];

for (const file of scannedFiles) {
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isAllowedUiSubstateLine(line)) continue;
    if (forbiddenComparisons.some((pattern) => pattern.test(line))) {
      violations.push(describeViolation(file, index + 1, line.trim()));
    }
  }
}

printViolationsAndExit(
  'Hardcoded cell-state comparisons found in guarded files',
  violations,
  'No hardcoded cell-state comparisons found in guarded files.',
);
