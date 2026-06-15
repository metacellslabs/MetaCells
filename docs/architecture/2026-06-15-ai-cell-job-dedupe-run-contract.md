# 2026-06-15 AI Cell Job Dedupe Run Contract

## Context

AI formula cells can be recomputed by multiple `sheets.computeGrid` calls while durable `ai.request_chat` jobs are still queued, running, or completed. The previous ordering allowed a repeated compute of the same formula payload to cancel active jobs for the same cell before checking for a reusable exact job result. Some preflight skips were also stored as completed AI jobs with empty content, which made later dedupe hits look like valid provider results.

## Decision

For AI chat jobs tied to a sheet cell, a newer job supersedes an older job only when it represents a different run: a different dedupe key or a newer source version. Jobs with the same dedupe key are the same run and must be reused instead of cancelling each other. Completed jobs that represent skipped preflight states, such as `skip_superseded` or `waiting_dependencies`, are not reusable provider results.

## Consequences

Repeated auto-compute calls for the same `queueIdentity` and payload should converge on the existing active or completed job instead of creating a cancellation loop. Manual refreshes and genuine source/payload changes can still supersede previous runs because they produce a different dedupe key or source version. Future queue changes must keep exact active/completed reuse checks before broad same-cell cancellation.

## Verification

- `node --test tests/ai-job-skip.test.mjs`
- `node --test tests/job-runtime-stale-token.test.mjs`
- `node --test tests/compute-runtime-target-patch.test.mjs`
- `node --test tests/runtime-workbook-merge.test.mjs`
- `node --test tests/person-formula.test.mjs`
- `node --test tests/ai-service-queue-meta.test.mjs`
- `node --test tests/brainstorm-formula.test.mjs`
