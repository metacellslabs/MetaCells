# 2026-05-29 System Job Policy Env

## Context
Production job history showed that retry and timeout behavior needs an operator-controlled layer for external provider outages, missing configuration, and internal worker/broker issues. App settings alone are database state, so they are not always the right emergency control surface during production incidents.

## Decision
Job runtime policy is now resolved in this order:

1. `METACELLS_JOBS_<JOB_TYPE>_*`
2. `METACELLS_<GROUP>_JOBS_*`
3. `METACELLS_JOBS_*`
4. app settings and code defaults

Job type dots are converted to underscores, so `ai.generate_video` reads variables such as `METACELLS_JOBS_AI_GENERATE_VIDEO_TIMEOUT_MS`. Supported suffixes are `MAX_ATTEMPTS`, `RETRY_DELAY_MS`, `MAX_RETRY_DELAY_MS`, `BACKOFF_MULTIPLIER`, `TIMEOUT_MS`, `LEASE_TIMEOUT_MS`, `HEARTBEAT_INTERVAL_MS`, and `CONCURRENCY`.

## Consequences
Operators can slow down retries, lower attempts, extend media timeouts, or cap a hot job type without a database mutation. Worker code must resolve effective policy through the shared jobs policy layer so persisted job fields do not bypass emergency overrides. Env changes still require process/container restart.

## Verification
Added `tests/job-system-policy.test.mjs` for precedence and handler metadata. Ran focused jobs and AI dedupe tests plus syntax checks on the changed modules.
