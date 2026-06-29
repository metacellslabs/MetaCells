# 2026-06-19 Mobile Virtual Formula AI Wait

## Summary
Mobile `REEL SCENARIO FOR ROLE` automation runs could remain in `waiting` forever when runtime virtual-formula evaluation returned `waitingOn: ["ai.request_chat"]` but no matching `ai.request_chat` job was queued for that run.

## Trigger
A mobile run for `REEL SCENARIO FOR ROLE` created virtual formula run `b0d33e426542386bd96c4ec3`. The run stopped at `Waiting for @H2 to recompute`, while the job table only contained the initial `virtual_formulas.advance_run` job and no AI job for the run.

## Impact
The mobile client kept polling a run that had no backend job capable of completing it. The user saw the automation working for too long without a result or terminal error.

## Root Cause
Mobile virtual-formula execution treated an active virtual formula run as valid whenever the run status was active. It did not reconcile the special case where the run was waiting on `ai.request_chat` but the queue had no corresponding AI job. Status polling had the same gap, so already-created orphaned runs stayed active.

## Fix
`server.js` now checks active mobile virtual-formula runs for orphaned AI waits. During initial execution, if a run waits on `ai.request_chat` and no AI job exists, the run is marked failed and mobile falls back to the prompt runner. During status polling, the same orphaned state is projected as a failed response without writing the run lifecycle, so clients stop polling while status remains a read-only path.

The affected production run was manually marked failed with `Mobile runtime AI job was not queued`.

## Deploy Note
Production deploys from `/opt/MetaCells-release` must pin `COMPOSE_PROJECT_NAME=metacells`. Without that, Docker Compose derives `metacells-release` from the directory name and can start duplicate `web`/`worker` containers that do not serve production traffic.

`ops/deploy.sh up` now builds only the app image and recreates `web` and `worker` with `--no-deps --no-build`, leaving `search` running. Full-stack rebuilds, including search, are explicit via `ops/deploy.sh stack-up` or `ops/deploy.sh build-stack`.

## Verification
- `./node_modules/.bin/node --check server.js`
- `git diff --check -- server.js ops/deploy.sh`
- Production `node --check server.js` in a Node 24 container
- Production `./ops/deploy.sh up`
- `metacells-web-1` healthy, `metacells-worker-1` running, `metacells-search-1` unchanged and healthy
- `https://app.metacells.dev/api/auth/config` returned `200`

## Follow-Ups
The prompt fallback is a stopgap for mobile orphaned AI waits. A deeper fix should make virtual-formula execution either enqueue/reconcile dependent AI cells reliably or support portable execution of transitive internal references without relying on stale workbook state.

## Search Terms
mobile automation, REEL SCENARIO FOR ROLE, virtual formula run, ai.request_chat, waitingOn, orphaned AI job, COMPOSE_PROJECT_NAME, deploy search rebuild
