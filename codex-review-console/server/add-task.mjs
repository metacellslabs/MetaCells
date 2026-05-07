import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const dataDir = path.join(projectRoot, '.codex-review');
const tasksPath = path.join(dataDir, 'tasks.json');

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    options[key.slice(2)] = argv[i + 1] || '';
    i += 1;
  }
  return options;
}

async function readTasks() {
  await mkdir(dataDir, { recursive: true });
  try {
    const raw = await readFile(tasksPath, 'utf8');
    const tasks = JSON.parse(raw || '[]');
    return Array.isArray(tasks) ? tasks : [];
  } catch {
    await writeFile(tasksPath, '[]\n');
    return [];
  }
}

function inferAppName(input) {
  const explicit = String(input.app || input.appName || '').trim();
  if (explicit) return explicit;
  const haystack = [
    String(input.worktree || ''),
    String(input.command || ''),
    String(input.url || ''),
    String(input.notes || ''),
    String(input.title || ''),
  ].join(' ');
  const match = haystack.match(/\/apps\/([^/\s]+)/);
  return match ? match[1] : 'app';
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.title || !options.url) {
    console.error('Usage: npm run add-task -- --title "Task" --url http://127.0.0.1:5174');
    process.exit(2);
  }

  const now = new Date().toISOString();
  const task = {
    id: options.id || `review-${Date.now().toString(36)}`,
    title: options.title,
    status: options.status || 'needs-review',
    url: options.url,
    branch: options.branch || '',
    worktree: options.worktree || '',
    command: options.command || '',
    notes: options.notes || '',
    app: inferAppName(options),
    createdAt: now,
    updatedAt: now,
  };

  const tasks = await readTasks();
  tasks.unshift(task);
  await writeFile(tasksPath, `${JSON.stringify(tasks, null, 2)}\n`);
  console.log(JSON.stringify(task, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
