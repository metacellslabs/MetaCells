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
  path.join(rootDir, 'imports/engine/formula-engine/ai-methods.js'),
  path.join(rootDir, 'imports/engine/formulas/IMAGE.js'),
  path.join(rootDir, 'imports/engine/formulas/INTERACT.js'),
  path.join(rootDir, 'imports/engine/formulas/VIDEO.js'),
]);

const violations = [];

for (const file of resolveFiles(scanRoots)) {
  if (allowedFiles.has(file)) continue;
  const lines = readLines(file);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (
      !line.includes('resolveImageAttachmentMention') &&
      !line.includes('resolveTextAttachmentMention') &&
      !line.includes('getAttachmentForCell(') &&
      !line.includes('getImageAttachmentForCell(') &&
      !line.includes('getTextAttachmentForCell(')
    ) {
      continue;
    }
    violations.push(describeViolation(file, index + 1, line.trim()));
  }
}

printViolationsAndExit(
  'Attachment mention resolution found outside mention engine',
  violations,
  'No attachment mention resolution found outside mention engine.',
);
