import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  rootDir,
} from './guard-utils.mjs';

const scannedFiles = [
  'imports/api/sheets/index.js',
  'imports/api/sheets/server/compute.js',
  'imports/api/actions/index.js',
  'imports/api/schedules/index.js',
  'imports/api/virtual-formulas/index.js',
  'imports/engine/formula-engine.js',
  'imports/engine/formula-engine/ai-methods.js',
  'imports/engine/formula-engine/mention-methods.js',
  'imports/engine/formula-engine/virtual-formula-methods.js',
  'imports/engine/formulas/index.js',
  'imports/engine/formulas/INTERACT.js',
  'imports/engine/formulas/IMAGE.js',
  'imports/engine/formulas/VIDEO.js',
  'imports/engine/formulas/AUDIO.js',
  'imports/engine/formulas/WEBSITE.js',
  'imports/ui/metacell/runtime/ai-service.js',
  'imports/ui/metacell/runtime/app-methods-generated-results.js',
  'imports/ui/metacell/runtime/app-methods-local-compute.js',
  'imports/ui/metacell/runtime/cell-render-model.js',
  'imports/ui/metacell/runtime/cell-run-status.js',
  'imports/ui/metacell/runtime/grid-manager.js',
  'imports/ui/metacell/runtime/manual-run-controls-runtime.js',
  'imports/ui/metacell/runtime/report-transform-runtime.js',
  'imports/ui/metacell/runtime/toolbar-sync-runtime.js',
  'imports/ui/metacell/runtime/ui-snapshot-runtime.js',
].map((file) => path.join(rootDir, file));

const forbiddenTexts = [
  '(manual: click Update)',
  'Generating image...',
  'Generating video...',
  'Generating audio...',
  'Generating website...',
  'AI running',
  'Calculating',
  '...waiting',
  'Waiting for formula result',
  'Waiting for AI response',
  'Waiting for generated attachment',
  'Waiting for async result',
  'Waiting for dependency to recompute',
  'Waiting for recompute',
  'Waiting for confirmation',
  'Waiting for AI',
  'Waiting for file',
  'Check result',
];

const forbiddenCalls = [
  /runtimeStatusText\(\s*['"][A-Z_]+['"]/,
  /\bRUNTIME_STATUS_TEXT\b/,
];

const violations = [];

for (const file of scannedFiles) {
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (forbiddenCalls.some((pattern) => pattern.test(line))) {
      violations.push(describeViolation(file, index + 1, line.trim()));
      continue;
    }
    for (const text of forbiddenTexts) {
      if (!line.includes(text)) continue;
      violations.push(describeViolation(file, index + 1, line.trim()));
      break;
    }
  }
}

printViolationsAndExit(
  'Hardcoded runtime status text found in guarded runtime files',
  violations,
  'No hardcoded runtime status text found in guarded runtime files.',
);
