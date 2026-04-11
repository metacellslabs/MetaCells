export const JOB_STATUS = {
  QUEUED: 'queued',
  LEASED: 'leased',
  RUNNING: 'running',
  RETRYING: 'retrying',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

export const DEFAULT_WAIT_TIMEOUT_MS = 120_000;
export const DEFAULT_POLL_INTERVAL_MS = 250;
export const DEFAULT_LEASE_TIMEOUT_MS = 60_000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_RECOVERY_SWEEP_INTERVAL_MS = 15_000;
export const DEFAULT_RETRY_DELAY_MS = 1_000;
export const DEFAULT_TIMEOUT_MS = 180_000;
export const DEFAULT_BACKOFF_MULTIPLIER = 1.75;
export const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
