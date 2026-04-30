import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import './lib/load-env.js';
import './lib/admin-local-overrides.js';
import { connectToDatabase } from './lib/db.js';
import { runStartupHooks } from './lib/startup-hooks.js';
import { validateDiscoveredFormulasOnServer } from './imports/startup/server/validate-formulas.js';
import { validateDiscoveredAIProvidersOnServer } from './imports/startup/server/validate-ai-providers.js';
import { validateDiscoveredChannelConnectorsOnServer } from './imports/startup/server/validate-channel-connectors.js';
import { getRuntimeRole } from './imports/startup/server/runtime-role.js';
import { initSettings, getJobSettingsSync } from './imports/api/settings/index.js';
import { initSheets } from './imports/api/sheets/index.js';
import {
  getJobsBackendKind,
  registerJobsRuntimeHooks,
  startJobsWorker,
} from './imports/api/jobs/index.js';
import { startChannelPollingWorker } from './imports/api/channels/server/index.js';
import { debugLog } from './imports/lib/debug-log.js';
import {
  logOperationalError,
  logOperationalEvent,
} from './lib/operational-log.js';
import './imports/api/artifacts/index.js';
import './imports/api/ai/index.js';
import './imports/api/automations/index.js';
import './imports/api/billing/index.js';
import './imports/api/email/index.js';
import './imports/api/files/index.js';
import './imports/api/jobs/index.js';
import './imports/api/provider-packages/index.js';
import './imports/api/schedules/index.js';
import './imports/api/settings/index.js';
import './imports/api/sheets/index.js';
import './imports/api/virtual-formulas/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_STARTUP_MARKER = `${process.pid}:${Date.now()}`;
const WORKER_INSTANCE_ID =
  String(process.env.METACELLS_WORKER_INSTANCE_ID || '').trim() ||
  `worker-pid-${process.pid}`;
const WORKER_INDEX = String(process.env.METACELLS_WORKER_INDEX || '').trim();
const WORKER_COUNT = String(process.env.METACELLS_WORKER_COUNT || '').trim();
const WORKER_STARTUP_TIMEOUT_MS = 30_000;
let shuttingDown = false;
let keepWorkerAliveResolve = null;
let keepWorkerAliveTimer = null;

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

async function withTimeout(promise, label, timeoutMs = WORKER_STARTUP_TIMEOUT_MS) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${String(label || 'worker startup step')} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        unrefTimer(timer);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getDatabasePaths() {
  const databaseBackend = String(process.env.METACELLS_DB_BACKEND || '').trim().toLowerCase();
  if (databaseBackend === 'postgres' || databaseBackend === 'postgresql') {
    return {
      backend: 'postgres',
      databaseUrl: String(process.env.DATABASE_URL || '').trim(),
    };
  }

  const dataDir = path.join(__dirname, '.data', 'sqlite');
  fs.mkdirSync(dataDir, { recursive: true });
  const legacyPath = String(process.env.SQLITE_PATH || '').trim();
  return {
    statePath:
      String(process.env.SQLITE_STATE_PATH || '').trim() ||
      path.join(dataDir, 'metacells-state.db'),
    runtimePath:
      String(process.env.SQLITE_RUNTIME_PATH || '').trim() ||
      path.join(dataDir, 'metacells-runtime.db'),
    legacyPath: legacyPath || path.join(dataDir, 'metacells.db'),
  };
}

function shutdownWorker(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logOperationalEvent('warn', 'worker', 'shutdown.begin', {
    signal: String(signal || 'unknown'),
    pid: process.pid,
    workerInstanceId: WORKER_INSTANCE_ID,
    workerIndex: WORKER_INDEX,
    workerCount: WORKER_COUNT,
    marker: WORKER_STARTUP_MARKER,
  });
  debugLog('workerStartup', '[worker] shutdown.begin', {
    signal: String(signal || 'unknown'),
    pid: process.pid,
    workerInstanceId: WORKER_INSTANCE_ID,
    workerIndex: WORKER_INDEX,
    workerCount: WORKER_COUNT,
    marker: WORKER_STARTUP_MARKER,
  });
  const timer = setTimeout(() => {
    process.exit(0);
  }, 0);
  unrefTimer(timer);
  if (typeof keepWorkerAliveResolve === 'function') {
    try {
      keepWorkerAliveResolve();
    } catch (_error) {}
    keepWorkerAliveResolve = null;
  }
  if (keepWorkerAliveTimer) {
    clearInterval(keepWorkerAliveTimer);
    keepWorkerAliveTimer = null;
  }
}

function keepWorkerAlive() {
  return new Promise((resolve) => {
    keepWorkerAliveResolve = resolve;
    if (!keepWorkerAliveTimer) {
      keepWorkerAliveTimer = setInterval(() => {}, 60_000);
    }
  });
}

async function main() {
  logOperationalEvent('info', 'worker', 'startup.begin', {
    pid: process.pid,
    marker: WORKER_STARTUP_MARKER,
    workerInstanceId: WORKER_INSTANCE_ID,
    workerIndex: WORKER_INDEX,
    workerCount: WORKER_COUNT,
    role: getRuntimeRole(),
    backend: getJobsBackendKind(),
  });
  debugLog('workerStartup', '[worker] startup.begin', {
    pid: process.pid,
    marker: WORKER_STARTUP_MARKER,
    workerInstanceId: WORKER_INSTANCE_ID,
    workerIndex: WORKER_INDEX,
    workerCount: WORKER_COUNT,
    role: getRuntimeRole(),
    backend: getJobsBackendKind(),
  });

  await withTimeout(connectToDatabase(getDatabasePaths()), 'connectToDatabase');
  validateDiscoveredFormulasOnServer();
  validateDiscoveredAIProvidersOnServer();
  validateDiscoveredChannelConnectorsOnServer();
  await withTimeout(initSettings(), 'initSettings');
  await withTimeout(initSheets(), 'initSheets');
  await withTimeout(runStartupHooks(), 'runStartupHooks');

  debugLog('runtimeRole', '[runtime] role', { role: getRuntimeRole() });
  debugLog('startupJobsSettings', '[runtime] jobs.settings', {
    workerEnabled: getJobSettingsSync().workerEnabled,
    backend: getJobsBackendKind(),
    workerInstanceId: WORKER_INSTANCE_ID,
    workerIndex: WORKER_INDEX,
    workerCount: WORKER_COUNT,
  });

  registerJobsRuntimeHooks({
    isWorkerEnabled: () => getJobSettingsSync().workerEnabled,
  });
  if (getJobSettingsSync().workerEnabled) {
    startJobsWorker();
  }
  startChannelPollingWorker();

  debugLog('workerStartup', '[worker] ready', {
    pid: process.pid,
    marker: WORKER_STARTUP_MARKER,
    workerInstanceId: WORKER_INSTANCE_ID,
    workerIndex: WORKER_INDEX,
    workerCount: WORKER_COUNT,
    backend: getJobsBackendKind(),
  });
  logOperationalEvent('info', 'worker', 'startup.ready', {
    pid: process.pid,
    marker: WORKER_STARTUP_MARKER,
    workerInstanceId: WORKER_INSTANCE_ID,
    workerIndex: WORKER_INDEX,
    workerCount: WORKER_COUNT,
    backend: getJobsBackendKind(),
  });

  // Dedicated worker runtimes do not own an HTTP listener. Keep the process
  // alive explicitly so background consumers remain attached until shutdown.
  await keepWorkerAlive();
}

process.on('SIGINT', () => shutdownWorker('SIGINT'));
process.on('SIGTERM', () => shutdownWorker('SIGTERM'));
process.on('uncaughtException', (error) => {
  logOperationalError('worker', 'process.uncaught_exception', error, {
    pid: process.pid,
    workerInstanceId: WORKER_INSTANCE_ID,
  });
});
process.on('unhandledRejection', (reason) => {
  logOperationalError('worker', 'process.unhandled_rejection', reason, {
    pid: process.pid,
    workerInstanceId: WORKER_INSTANCE_ID,
  });
});

main().catch((error) => {
  logOperationalError('worker', 'startup.failed', error, {
    pid: process.pid,
    marker: WORKER_STARTUP_MARKER,
    workerInstanceId: WORKER_INSTANCE_ID,
  });
  console.error('[worker] startup.failed', error);
  process.exit(1);
});
