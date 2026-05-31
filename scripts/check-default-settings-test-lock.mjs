import path from 'node:path';
import {
  describeViolation,
  printViolationsAndExit,
  readLines,
  resolveFiles,
  rootDir,
} from './guard-utils.mjs';

const testFiles = resolveFiles(['tests']).filter((file) => file.endsWith('.test.mjs'));
const lockHelperImport = './helpers/default-settings-lock.mjs';
const violations = [];

function fileText(file) {
  return readLines(file).join('\n');
}

for (const file of testFiles) {
  const text = fileText(file);
  const mutatesDefaultSettings =
    text.includes('DEFAULT_SETTINGS_ID') &&
    text.includes('AppSettings.updateAsync');
  if (!mutatesDefaultSettings) continue;

  const usesLock =
    text.includes(lockHelperImport) &&
    text.includes('installDefaultSettingsMutationLock(test)');
  if (usesLock) continue;

  const lines = readLines(file);
  const firstMutationLine = lines.findIndex((line) =>
    String(line || '').includes('AppSettings.updateAsync'),
  );
  violations.push(
    describeViolation(
      file,
      firstMutationLine >= 0 ? firstMutationLine + 1 : 1,
      `tests that mutate ${path.basename(rootDir)}/${'DEFAULT_SETTINGS_ID'} must install default settings mutation lock`,
    ),
  );
}

printViolationsAndExit(
  'Default AppSettings mutation tests without interprocess lock',
  violations,
  'Default AppSettings mutation tests are guarded by the interprocess lock.',
);
