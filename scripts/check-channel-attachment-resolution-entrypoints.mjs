import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
  rootDir,
} from './guard-utils.mjs';

const scanRoots = [
  'imports/api/channels/server/handlers',
  'imports/api/channels/extensions',
];

const allowedFiles = new Set([
  path.join(rootDir, 'imports/api/channels/attachment-cell.js'),
]);

const violations = [];

for (const file of resolveFiles(scanRoots)) {
  if (allowedFiles.has(file)) continue;
  const lines = readLines(file);
  const text = lines.join('\n');
  const readsWorkbookStorage =
    text.includes('storageService.getCellValue(') ||
    text.includes('storageService.getCellComputedValue(') ||
    text.includes('storageService.getCellDisplayValue(');
  const parsesAttachment =
    text.includes('parseAttachmentSource(') ||
    text.includes('parseAttachmentSourceValue(') ||
    text.includes('function loadAttachmentFromWorkbookCell(') ||
    text.includes('const loadAttachmentFromWorkbookCell =') ||
    text.includes('loadAttachmentFromWorkbookCell(');
  const usesSharedResolver =
    text.includes('resolveAttachmentFromWorkbookStorage(') ||
    text.includes('normalizeChannelAttachment(');

  if (!readsWorkbookStorage || !parsesAttachment || usesSharedResolver) {
    continue;
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (
      line.includes('parseAttachmentSource(') ||
      line.includes('parseAttachmentSourceValue(') ||
      line.includes('loadAttachmentFromWorkbookCell(')
    ) {
      violations.push(describeViolation(file, index + 1, line.trim()));
    }
  }
}

printViolationsAndExit(
  'Direct workbook attachment resolution found in channel code outside approved helper',
  violations,
  'No direct workbook attachment resolution found outside approved channel helper.',
);
