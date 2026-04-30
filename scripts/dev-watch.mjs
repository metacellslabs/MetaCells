import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { debugLog } from '../imports/lib/debug-log.js';
import { getDefaultNatsUrl } from '../lib/service-defaults.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const SERVER_PORTS = [3401];
const DOCKER_COMPOSE_FILE = path.join(appRoot, 'docker-compose.dev.yml');
const DOCKER_COMPOSE_PROJECT = 'metacells_app_dev';
const NATS_URL = getDefaultNatsUrl();
const POSTGRES_DATABASE_URL = 'postgresql://metacells:metacells_dev@127.0.0.1:5433/metacells_dev';
const POSTGRES_PORT = 5433;
const STDIO_MCP_MODE = process.env.METACELLS_STDIO_MCP_MODE === 'true';
const DEV_MODE = (() => {
  const args = new Set(process.argv.slice(2));
  if (args.has('--sqlite')) return 'sqlite';
  if (args.has('--postgres')) return 'postgres';
  return 'postgres';
})();
const NATS_PORT = (() => {
  try {
    const parsed = new URL(NATS_URL);
    return Number.parseInt(parsed.port || '', 10) || 4222;
  } catch (_error) {
    return 4222;
  }
})();

const managedProcesses = new Map();
let shuttingDown = false;
let shutdownReason = '';
let dockerComposeStarted = false;

function getWorkerCount() {
  const parsed = parseInt(process.env.METACELLS_WORKER_COUNT, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 1;
  return Math.min(parsed, 16);
}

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

function canConnect(port, host = '127.0.0.1', timeoutMs = 1_000) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch (_error) {}
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(true));
    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
  });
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
    debugLog('devWatch', '[dev] cleaned stale listeners', { killed });
    await wait(800);
  }
}

function runBuild() {
  debugLog('devWatch', '[dev] build.start', { cwd: appRoot });
  if (STDIO_MCP_MODE) {
    try {
      const output = execFileSync(
        process.execPath,
        ['node_modules/vite/bin/vite.js', 'build'],
        {
          cwd: appRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: process.env,
        },
      );
      if (output) process.stderr.write(output);
    } catch (error) {
      const stdout = String(error?.stdout || '');
      const stderr = String(error?.stderr || '');
      if (stdout) process.stderr.write(stdout);
      if (stderr) process.stderr.write(stderr);
      throw error;
    }
  } else {
    execFileSync(
      process.execPath,
      ['node_modules/vite/bin/vite.js', 'build'],
      {
        cwd: appRoot,
        stdio: 'inherit',
        env: process.env,
      },
    );
  }
  debugLog('devWatch', '[dev] build.done');
}

function runDockerCompose(args) {
  const shouldRetryApiVersions = !process.env.DOCKER_API_VERSION && args[0] === 'up';
  const apiVersions = shouldRetryApiVersions
    ? [null, '1.50', '1.49', '1.48', '1.47', '1.46', '1.45', '1.44']
    : [process.env.DOCKER_API_VERSION || null];
  let lastError = null;

  for (const apiVersion of apiVersions) {
    try {
      const env = {
        ...process.env,
        ...(apiVersion ? { DOCKER_API_VERSION: apiVersion } : {}),
      };
      if (STDIO_MCP_MODE) {
        const output = execFileSync(
          'docker',
          ['compose', '-p', DOCKER_COMPOSE_PROJECT, '-f', DOCKER_COMPOSE_FILE, ...args],
          {
            cwd: appRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env,
          },
        );
        if (output) process.stderr.write(output);
        return output;
      }
      return execFileSync(
        'docker',
        ['compose', '-p', DOCKER_COMPOSE_PROJECT, '-f', DOCKER_COMPOSE_FILE, ...args],
        {
          cwd: appRoot,
          stdio: 'inherit',
          env,
        },
      );
    } catch (error) {
      if (STDIO_MCP_MODE) {
        const stdout = String(error?.stdout || '');
        const stderr = String(error?.stderr || '');
        if (stdout) process.stderr.write(stdout);
        if (stderr) process.stderr.write(stderr);
      }
      lastError = error;
      if (!shouldRetryApiVersions || apiVersion === apiVersions.at(-1)) {
        throw error;
      }
      const nextApiVersion = apiVersions[apiVersions.indexOf(apiVersion) + 1];
      console.warn(
        `[dev] docker compose failed; retrying with DOCKER_API_VERSION=${nextApiVersion}`,
      );
    }
  }

  throw lastError;
}

function assertDockerReady() {
  try {
    execFileSync('docker', ['version'], {
      cwd: appRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
  } catch (error) {
    const stderr = String(error?.stderr || '').trim();
    const stdout = String(error?.stdout || '').trim();
    const detail = stderr || stdout || error?.message || 'docker version failed';
    console.error('[dev] Docker is required for npm run dev because dev uses Postgres in Docker.');
    console.error(`[dev] Docker check failed: ${detail}`);
    console.error('[dev] Restart Docker Desktop, then verify `docker version` works before rerunning `npm run dev`.');
    console.error('[dev] For a Docker-free local run, use `npm run sqlite`.');
    process.exit(1);
  }
}

async function waitForPort(port, label, attempts = 60, delayMs = 500) {
  for (let index = 0; index < attempts; index += 1) {
    if (await canConnect(port)) {
      debugLog('devWatch', `[dev] ${label}.ready`, { port, attempts: index + 1 });
      return true;
    }
    await wait(delayMs);
  }
  throw new Error(`${label} did not become ready on port ${port}`);
}

async function waitForPostgres(connectionString, attempts = 60, delayMs = 500) {
  const { Pool } = await import('pg');
  let lastError = null;
  for (let index = 0; index < attempts; index += 1) {
    const pool = new Pool({
      connectionString,
      connectionTimeoutMillis: 1_000,
      max: 1,
    });
    try {
      await pool.query('SELECT 1');
      await pool.end();
      debugLog('devWatch', '[dev] postgres.ready', { attempts: index + 1 });
      return true;
    } catch (error) {
      lastError = error;
      try {
        await pool.end();
      } catch (_error) {}
      await wait(delayMs);
    }
  }
  throw new Error(`postgres did not become ready: ${lastError?.message || 'unknown error'}`);
}

async function ensureComposeServices() {
  if (DEV_MODE === 'sqlite') {
    debugLog('devWatch', '[dev] compose.skip', { mode: DEV_MODE });
    return;
  }
  const services = DEV_MODE === 'postgres' ? ['nats', 'postgres'] : ['nats'];
  debugLog('devWatch', '[dev] compose.start', {
    composeFile: DOCKER_COMPOSE_FILE,
    project: DOCKER_COMPOSE_PROJECT,
    mode: DEV_MODE,
    services,
    url: NATS_URL,
  });
  runDockerCompose(['up', '-d', ...services]);
  dockerComposeStarted = true;
  await waitForPort(NATS_PORT, 'nats');
  if (DEV_MODE === 'postgres') {
    await waitForPort(POSTGRES_PORT, 'postgres');
    await waitForPostgres(POSTGRES_DATABASE_URL);
  }
}

function stopComposeServices() {
  if (!dockerComposeStarted) return;
  try {
    debugLog('devWatch', '[dev] compose.stop', {
      composeFile: DOCKER_COMPOSE_FILE,
      project: DOCKER_COMPOSE_PROJECT,
    });
    runDockerCompose(['down', '--remove-orphans']);
  } catch (error) {
    console.error('[dev] failed to stop docker compose', error);
  } finally {
    dockerComposeStarted = false;
  }
}

function spawnManagedProcess(name, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: appRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
  managedProcesses.set(name, child);
  pipeOutput(child.stdout, name, STDIO_MCP_MODE ? process.stderr : process.stdout);
  pipeOutput(child.stderr, name, process.stderr);
  child.on('exit', (code, signal) => {
    const current = managedProcesses.get(name);
    if (current !== child) return;
    managedProcesses.delete(name);
    if (shuttingDown) return;
    if (signal) {
      console.error(`[dev] ${name} exited with signal ${signal}`);
      shutdownReason = `${name}:signal:${signal}`;
      void shutdown(1);
    } else if (code != null && code !== 0) {
      console.error(`[dev] ${name} exited with code ${code}`);
      shutdownReason = `${name}:code:${code}`;
      void shutdown(code || 1);
    } else if (name === 'web' || name.startsWith('worker')) {
      console.error(`[dev] ${name} exited unexpectedly`);
      shutdownReason = `${name}:unexpected-exit`;
      void shutdown(1);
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
  debugLog('devWatch', '[dev] shutdown.begin', {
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
  stopComposeServices();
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

if (DEV_MODE === 'postgres') {
  assertDockerReady();
}

runBuild();

await cleanupPorts([...SERVER_PORTS]);
await ensureComposeServices();

const runtimeEnv = DEV_MODE === 'postgres'
  ? {
      METACELLS_DB_BACKEND: 'postgres',
      DATABASE_URL: POSTGRES_DATABASE_URL,
      METACELLS_JOBS_BACKEND: 'jetstream',
      METACELLS_EVENTS_BACKEND: 'jetstream',
      METACELLS_NATS_URL: NATS_URL,
      NATS_URL,
    }
  : {
      METACELLS_DB_BACKEND: 'sqlite',
      METACELLS_JOBS_BACKEND: 'sqlite',
      METACELLS_EVENTS_BACKEND: 'memory',
    };

debugLog('devWatch', '[dev] starting web', { mode: DEV_MODE });
spawnManagedProcess('web', process.execPath, ['server.js'], {
  PORT: '3401',
  METACELLS_ROLE: 'web',
  ...runtimeEnv,
});

const workerCount = getWorkerCount();
if (DEV_MODE === 'postgres') {
  debugLog('devWatch', '[dev] starting workers', { workerCount, mode: DEV_MODE });
  for (let index = 0; index < workerCount; index += 1) {
    const workerInstanceId = `worker-${index + 1}`;
    spawnManagedProcess(workerInstanceId, process.execPath, ['worker.js'], {
      METACELLS_ROLE: 'worker',
      ...runtimeEnv,
      METACELLS_WORKER_COUNT: String(workerCount),
      METACELLS_WORKER_INDEX: String(index),
      METACELLS_WORKER_INSTANCE_ID: workerInstanceId,
    });
  }
} else {
  debugLog('devWatch', '[dev] workers.skip', { mode: DEV_MODE });
}
