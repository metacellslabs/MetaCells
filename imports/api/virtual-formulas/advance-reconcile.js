import { VIRTUAL_FORMULA_RUN_STATUSES } from '../../lib/cell-state.js';

export const VIRTUAL_FORMULA_ADVANCE_TIMEOUT_GRACE_MS = 5_000;

export function getAdvanceJobTimeoutDecision(job, options = {}) {
  const activeJob = job && typeof job === 'object' ? job : null;
  if (!activeJob) return { timedOut: false };

  const status = String(activeJob.status || '').trim().toLowerCase();
  if (status !== VIRTUAL_FORMULA_RUN_STATUSES.RUNNING) {
    return { timedOut: false, status };
  }

  const startedAt = activeJob.startedAt ? new Date(activeJob.startedAt) : null;
  if (!startedAt || Number.isNaN(startedAt.getTime())) {
    return { timedOut: false, status };
  }

  const nowMs = Number.isFinite(Number(options.nowMs))
    ? Number(options.nowMs)
    : Date.now();
  const timeoutMs = Math.max(1_000, Number(activeJob.timeoutMs) || 0);
  const graceMs = Math.max(
    0,
    Number.isFinite(Number(options.graceMs))
      ? Number(options.graceMs)
      : VIRTUAL_FORMULA_ADVANCE_TIMEOUT_GRACE_MS,
  );
  return {
    timedOut: nowMs - startedAt.getTime() > timeoutMs + graceMs,
    status,
    startedAt,
    timeoutMs,
    graceMs,
  };
}
