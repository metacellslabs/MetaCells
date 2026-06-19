import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const appDir = path.resolve(path.dirname(__filename), '..');
const nodeBin = path.join(appDir, 'node_modules/.bin/node');

const commands = [
  ['--check', 'server.js'],
  ['--check', 'imports/api/sheets/index.js'],
  ['--check', 'scripts/reference-runtime-formulas.mjs'],
  [
    '--test',
    'tests/reference-runtime-formula-benchmarks.test.mjs',
    'tests/virtual-formula-revisions.test.mjs',
    'tests/virtual-formula-ai-queue-snapshot.test.mjs',
  ],
];

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(nodeBin, args, {
      cwd: appDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        METACELLS_EXTENSION_PROFILE:
          process.env.METACELLS_EXTENSION_PROFILE || 'app-internal-full',
      },
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${nodeBin} ${args.join(' ')} exited with ${code}`));
    });
  });
}

for (const args of commands) {
  await runNode(args);
}
