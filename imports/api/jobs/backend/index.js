import {
  enqueueJobToExecutionBackend as enqueueJetStreamJob,
  buildJobCancellationUpdate as buildJetStreamCancellationUpdate,
  ensureJobsExecutionBackendType as ensureJetStreamType,
  getActiveJobsSelector as getJetStreamActiveJobsSelector,
  getJobsBackendCapabilities as getJetStreamCapabilities,
  startJobsExecutionBackend as startJetStreamBackend,
} from './jetstream.js';
import {
  enqueueJobToExecutionBackend as enqueueInlineJob,
  buildJobCancellationUpdate as buildInlineCancellationUpdate,
  ensureJobsExecutionBackendType as ensureInlineType,
  getActiveJobsSelector as getInlineActiveJobsSelector,
  getJobsBackendCapabilities as getInlineCapabilities,
  startJobsExecutionBackend as startInlineBackend,
} from './inline.js';
import {
  enqueueJobToExecutionBackend as enqueueSqliteJob,
  buildJobCancellationUpdate as buildSqliteCancellationUpdate,
  ensureJobsExecutionBackendType as ensureSqliteType,
  getActiveJobsSelector as getSqliteActiveJobsSelector,
  getJobsBackendCapabilities as getSqliteCapabilities,
  startJobsExecutionBackend as startSqliteBackend,
} from './sqlite.js';
import {
  normalizeJobsBackendKind,
  validateJobsBackendImplementation,
} from './contract.js';

export function getJobsBackendKind() {
  return normalizeJobsBackendKind(process.env.METACELLS_JOBS_BACKEND);
}

export function isJetStreamJobsBackendEnabled() {
  return getJobsBackendKind() === 'jetstream';
}

function getActiveBackend() {
  const implementation = isJetStreamJobsBackendEnabled()
    ? validateJobsBackendImplementation('jetstream', {
        enqueueJobToExecutionBackend: enqueueJetStreamJob,
        ensureJobsExecutionBackendType: ensureJetStreamType,
        getJobsBackendCapabilities: getJetStreamCapabilities,
        getActiveJobsSelector: getJetStreamActiveJobsSelector,
        buildJobCancellationUpdate: buildJetStreamCancellationUpdate,
        startJobsExecutionBackend: startJetStreamBackend,
      })
    : getJobsBackendKind() === 'inline'
      ? validateJobsBackendImplementation('inline', {
          enqueueJobToExecutionBackend: enqueueInlineJob,
          ensureJobsExecutionBackendType: ensureInlineType,
          getJobsBackendCapabilities: getInlineCapabilities,
          getActiveJobsSelector: getInlineActiveJobsSelector,
          buildJobCancellationUpdate: buildInlineCancellationUpdate,
          startJobsExecutionBackend: startInlineBackend,
        })
      : validateJobsBackendImplementation('sqlite', {
        enqueueJobToExecutionBackend: enqueueSqliteJob,
        ensureJobsExecutionBackendType: ensureSqliteType,
        getJobsBackendCapabilities: getSqliteCapabilities,
        getActiveJobsSelector: getSqliteActiveJobsSelector,
        buildJobCancellationUpdate: buildSqliteCancellationUpdate,
        startJobsExecutionBackend: startSqliteBackend,
        });
  return implementation;
}

export async function enqueueJobToExecutionBackend(options = {}) {
  return getActiveBackend().enqueueJobToExecutionBackend(options);
}

export async function startJobsExecutionBackend(options = {}) {
  return getActiveBackend().startJobsExecutionBackend(options);
}

export async function ensureJobsExecutionBackendType(type, options = {}) {
  return getActiveBackend().ensureJobsExecutionBackendType(type, options);
}

export function getJobsBackendCapabilities() {
  return getActiveBackend().getJobsBackendCapabilities();
}

export function getActiveJobsSelector(now = new Date()) {
  return getActiveBackend().getActiveJobsSelector(now);
}

export function buildJobCancellationUpdate(now = new Date(), reason = 'Cancelled manually') {
  return getActiveBackend().buildJobCancellationUpdate(now, reason);
}
