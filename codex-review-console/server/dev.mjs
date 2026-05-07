import { createServer as createHttpServer } from 'node:http';
import { mkdir, readFile, writeFile, appendFile, stat, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const appsRoot = path.resolve(projectRoot, '..', '..');
const dataDir = path.join(projectRoot, '.codex-review');
const tasksPath = path.join(dataDir, 'tasks.json');
const inboxPath = path.join(dataDir, 'inbox.jsonl');

function parseArgs(argv) {
  const options = { port: Number(process.env.PORT || 4573), staticDir: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port') options.port = Number(argv[i += 1]);
    if (arg === '--static') options.staticDir = path.resolve(projectRoot, argv[i += 1]);
  }
  return options;
}

async function ensureStore() {
  await mkdir(dataDir, { recursive: true });
  try {
    await stat(tasksPath);
  } catch {
    await writeFile(tasksPath, '[]\n');
  }
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

async function readTasks() {
  await ensureStore();
  const raw = await readFile(tasksPath, 'utf8');
  const tasks = JSON.parse(raw || '[]');
  return Array.isArray(tasks)
    ? tasks.map((task) => ({
        ...task,
        app: inferAppName(task),
      }))
    : [];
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

async function readApps() {
  const entries = await readdir(appsRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => ({
      id: entry.name,
      name: entry.name,
      path: path.join(appsRoot, entry.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function writeTasks(tasks) {
  await ensureStore();
  await writeFile(tasksPath, `${JSON.stringify(tasks, null, 2)}\n`);
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function normalizeTask(input) {
  const now = new Date().toISOString();
  const title = String(input.title || '').trim();
  const url = String(input.url || '').trim();
  if (!title || !url) {
    const error = new Error('Task title and URL are required.');
    error.status = 400;
    throw error;
  }
  return {
    id: String(input.id || `review-${Date.now().toString(36)}`),
    title,
    status: String(input.status || 'needs-review'),
    url,
    branch: String(input.branch || '').trim(),
    worktree: String(input.worktree || '').trim(),
    command: String(input.command || '').trim(),
    notes: String(input.notes || '').trim(),
    app: inferAppName(input),
    createdAt: input.createdAt || now,
    updatedAt: now,
  };
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && url.pathname === '/api/tasks') {
    sendJson(res, 200, { tasks: await readTasks() });
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/apps') {
    const tasks = await readTasks();
    const knownApps = await readApps();
    const appIds = new Set(knownApps.map((app) => app.id));
    for (const task of tasks) appIds.add(inferAppName(task));
    const apps = [...appIds]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b))
      .map((id) => knownApps.find((app) => app.id === id) || { id, name: id, path: '' });
    sendJson(res, 200, { apps });
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/tasks') {
    const tasks = await readTasks();
    const task = normalizeTask(await readJsonBody(req));
    tasks.unshift(task);
    await writeTasks(tasks);
    sendJson(res, 201, { task });
    return true;
  }

  if (req.method === 'PATCH' && parts[0] === 'api' && parts[1] === 'tasks' && parts[2]) {
    const patch = await readJsonBody(req);
    const tasks = await readTasks();
    const index = tasks.findIndex((task) => task.id === parts[2]);
    if (index === -1) {
      sendJson(res, 404, { error: 'Task not found.' });
      return true;
    }
    tasks[index] = {
      ...tasks[index],
      ...patch,
      id: tasks[index].id,
      updatedAt: new Date().toISOString(),
    };
    await writeTasks(tasks);
    sendJson(res, 200, { task: tasks[index] });
    return true;
  }

  if (
    req.method === 'POST' &&
    parts[0] === 'api' &&
    parts[1] === 'tasks' &&
    parts[2] &&
    parts[3] === 'feedback'
  ) {
    const tasks = await readTasks();
    const task = tasks.find((candidate) => candidate.id === parts[2]);
    if (!task) {
      sendJson(res, 404, { error: 'Task not found.' });
      return true;
    }
    const body = await readJsonBody(req);
    const feedback = {
      id: `feedback-${Date.now().toString(36)}`,
      taskId: task.id,
      taskTitle: task.title,
      action: String(body.action || 'comment'),
      comment: String(body.comment || '').trim(),
      createdAt: new Date().toISOString(),
      task,
    };
    await ensureStore();
    await appendFile(inboxPath, `${JSON.stringify(feedback)}\n`);
    task.status =
      feedback.action === 'approve'
        ? 'approved'
        : feedback.action === 'needs-changes'
          ? 'changes-requested'
          : 'commented';
    task.updatedAt = feedback.createdAt;
    await writeTasks(tasks);
    sendJson(res, 201, { feedback, task });
    return true;
  }

  return false;
}

async function serveStatic(req, res, staticDir) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requested = url.pathname === '/' ? '/index.html' : url.pathname;
  const filePath = path.resolve(staticDir, `.${requested}`);
  if (!filePath.startsWith(staticDir)) {
    sendJson(res, 403, { error: 'Forbidden.' });
    return;
  }
  try {
    createReadStream(filePath).pipe(res);
  } catch {
    createReadStream(path.join(staticDir, 'index.html')).pipe(res);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const vite = options.staticDir
    ? null
    : await createViteServer({
        root: projectRoot,
        server: { middlewareMode: true, host: '127.0.0.1' },
        appType: 'spa',
      });

  const server = createHttpServer(async (req, res) => {
    try {
      if (req.url?.startsWith('/api/') && (await handleApi(req, res))) return;
      if (vite) {
        vite.middlewares(req, res);
        return;
      }
      await serveStatic(req, res, options.staticDir);
    } catch (error) {
      sendJson(res, error.status || 500, { error: error.message || 'Request failed.' });
    }
  });

  server.listen(options.port, '127.0.0.1', () => {
    console.log(`Codex Review Console: http://127.0.0.1:${options.port}`);
    console.log(`Store: ${dataDir}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
