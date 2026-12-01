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
  path.join(rootDir, 'imports/engine/storage-service.js'),
  path.join(rootDir, 'imports/engine/formula-engine.js'),
  path.join(rootDir, 'imports/engine/workbook-storage-adapter.js'),
  path.join(rootDir, 'imports/api/actions/index.js'),
  path.join(rootDir, 'imports/api/ai/index.js'),
  path.join(rootDir, 'imports/api/files/image-thumbnail-repair-queue.js'),
  path.join(rootDir, 'imports/api/files/index.js'),
  path.join(rootDir, 'imports/api/jobs/payload-store.js'),
  path.join(rootDir, 'imports/api/jobs/runtime/stale-check.js'),
  path.join(rootDir, 'imports/api/runtime-v2/ai-transport.js'),
  path.join(rootDir, 'imports/api/runtime-v2/compatibility.js'),
  path.join(rootDir, 'imports/api/runtime-v2/core.js'),
  path.join(rootDir, 'imports/api/runtime-v2/schedules.js'),
  path.join(rootDir, 'imports/api/runtime-v2/server.js'),
  path.join(rootDir, 'imports/api/schedules/index.js'),
  path.join(rootDir, 'imports/api/sheets/index.js'),
  path.join(rootDir, 'imports/api/sheets/attachment-thumbnail-backfill.js'),
  path.join(rootDir, 'imports/api/sheets/cell-run-token.js'),
  path.join(rootDir, 'imports/api/sheets/calc-graph/in-memory-calc-graph.js'),
  path.join(rootDir, 'imports/api/sheets/events/events-bus.js'),
  path.join(rootDir, 'imports/api/sheets/runtime-workbook-merge.js'),
  path.join(rootDir, 'imports/api/sheets/workbook-codec.js'),
  path.join(rootDir, 'imports/api/sheets/cell-record-helpers.js'),
  path.join(rootDir, 'imports/api/sheets/server/compute.js'),
  path.join(rootDir, 'imports/lib/compute-runtime-status.js'),
  path.join(rootDir, 'imports/lib/runtime-results.js'),
  path.join(rootDir, 'imports/ui/app/pages/sheetPageWorkbookHelpers.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/app-methods-dependency-graph.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/ai-service.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/attachment-upload-runtime.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/cell-render-model.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/compute-runtime.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/drag-debug-runtime.js'),
  path.join(rootDir, 'imports/ui/metacell/runtime/sheet-events-runtime.js'),
]);

const patterns = [
  /\bsourceVersion\b/g,
  /\bcomputedVersion\b/g,
  /\bdependencyVersion\b/g,
  /\bdependencySignature\b/g,
];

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
  'Dependency version/signature logic found outside approved dependency-version files',
  violations,
  'No dependency version/signature logic found outside approved dependency-version files.',
);
