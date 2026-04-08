import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const SERVER_PORTS = [3400];
const CLIENT_PORTS = [5173];

const managedProcesses = new Map();
let shuttingDown = false;
let shutdownReason = '';

function pipeOutput(stream, prefix, target) {
  if (!stream) return;
  let buffered = '';
  stream.on('data', (chunk) => {
    buffered += String(chunk);
    const lines = buffered.split('\n');
    buffered = lines.pop() || '';
    for (const line of lines) {
      target.write(`[${prefix}] ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (!buffered) return;
    target.write(`[${prefix}] ${buffered}\n`);
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listListeningProcesses(port) {
  try {
    const output = execFileSync(
      'lsof',
      ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpct'],
      { cwd: appRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const entries = [];
    let current = null;
    String(output || '')
      .split('\n')
      .forEach((line) => {
        if (!line) return;
        const tag = line.charAt(0);
        const value = line.slice(1);
        if (tag === 'p') {
          current = {
            pid: Number.parseInt(value, 10) || 0,
            command: '',
          };
          entries.push(current);
          return;
        }
        if (!current) return;
        if (tag === 'c') current.command = value;
      });
    return entries.filter((entry) => entry && entry.pid > 0);
  } catch (_error) {
    return [];
  }
}

function killProcess(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (_error) {
    return false;
  }
}

async function cleanupPorts(ports) {
  const killed = [];
  for (const port of ports) {
    const listeners = listListeningProcesses(port);
    for (const listener of listeners) {
      if (listener.command !== 'node') continue;
      if (killProcess(listener.pid, 'SIGTERM')) {
        killed.push({ port, pid: listener.pid, signal: 'SIGTERM' });
      }
    }
  }
  if (killed.length) {
    console.log('[dev] cleaned stale listeners', { killed });
    await wait(800);
  }
}

function spawnManagedProcess(name, command, args) {
  const child = spawn(command, args, {
    cwd: appRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  });
  managedProcesses.set(name, child);
  pipeOutput(child.stdout, name, process.stdout);
  pipeOutput(child.stderr, name, process.stderr);
  child.on('exit', (code, signal) => {
    const current = managedProcesses.get(name);
    if (current !== child) return;
    managedProcesses.delete(name);
    if (shuttingDown) return;
    if (signal) {
      console.error(`[dev] ${name} exited with signal ${signal}`);
    } else if (code != null && code !== 0) {
      console.error(`[dev] ${name} exited with code ${code}`);
    }
  });
  child.on('error', (error) => {
    if (shuttingDown) return;
    console.error(`[dev] ${name} failed`, error);
  });
  return child;
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[dev] shutdown.begin', {
    reason: shutdownReason || 'unknown',
    pid: process.pid,
    ppid: process.ppid,
    managed: Array.from(managedProcesses.keys()),
  });
  const children = Array.from(managedProcesses.values());
  children.forEach((child) => {
    try {
      child.kill('SIGTERM');
    } catch (_error) {}
  });
  await wait(400);
  Array.from(managedProcesses.values()).forEach((child) => {
    try {
      if (child.exitCode == null) child.kill('SIGKILL');
    } catch (_error) {}
  });
  process.exit(exitCode);
}

process.on('SIGINT', () => {
  shutdownReason = 'SIGINT';
  void shutdown(0);
});
process.on('SIGTERM', () => {
  shutdownReason = 'SIGTERM';
  void shutdown(0);
});
process.on('SIGHUP', () => {
  shutdownReason = 'SIGHUP';
  void shutdown(0);
});

await cleanupPorts([...SERVER_PORTS, ...CLIENT_PORTS]);

console.log('[dev] starting server');
spawnManagedProcess('server', process.execPath, ['server.js']);

console.log('[dev] starting client');
spawnManagedProcess('client', process.execPath, [
  'node_modules/vite/bin/vite.js',
  '--port',
  '5173',
  '--strictPort',
]);
