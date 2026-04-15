# Jobs Backends Desktop Runtime

This document fixes the operational model for the durable jobs stack in desktop and local development.

## Roles

- `jetstream`
  - primary durable execution backend
  - owns delivery, retry, claim, and heartbeat semantics
  - requires a local NATS server with JetStream enabled
- `sqlite`
  - fallback backend
  - keeps durable job state in SQLite
  - wakes the local executor directly without a separate signal bus
- `inline`
  - contract/test backend
  - not durable across process restarts

## Control Plane

The control plane is split in two:

- SQLite stores the job read model and user-visible projection
- the selected backend owns delivery semantics

For `jetstream`:

- `notBeforeAt` is a projection for scheduled jobs
- `nextRetryAt` is a projection for observability
- broker ack/retry/fail/heartbeat remains the execution control plane

For `sqlite`:

- lease fields such as `lockToken`, `lockUntil`, and `heartbeatAt` are internal to the local fallback executor
- they are not part of the portable backend contract

## Desktop Bootstrap

Desktop packaging should treat NATS/JetStream as a bundled runtime dependency, not as an external prerequisite.

Boot order:

1. start SQLite
2. start bundled NATS with JetStream enabled
3. wait for broker health
4. start the web runtime
5. start the worker runtime

Recommended fallback:

- if bundled NATS fails to start within the startup timeout, switch to `METACELLS_JOBS_BACKEND=sqlite`
- log the fallback explicitly
- keep the app usable in degraded local mode

## Recovery

When the desktop app restarts:

- `jetstream` should recover durable consumers from the broker state
- the worker should republish active SQLite jobs into JetStream by default
- set `METACELLS_JETSTREAM_REPUBLISH_ON_STARTUP=false` to disable that recovery path
- `sqlite` fallback should run interrupted-job recovery through the local executor

## Storage

Desktop bundle layout should keep these stores separate:

- SQLite database under the app data directory
- JetStream file storage under the app data directory, in a dedicated broker subdirectory

Do not mix JetStream storage files into the SQLite path.

## Packaging Notes

For Tauri packaging:

- bundle the NATS binary
- provide a bootstrap wrapper that enables JetStream explicitly
- use app-owned writable directories for stream storage
- ensure clean shutdown so the broker flushes state before process exit

## Auth Notes

Desktop packaging still uses the standalone local-runtime model.

The app-level Google sign-in layer does not require a shared session store:

- access tokens are locally verifiable JWTs
- refresh tokens are signed tokens
- OAuth `state` is signed and self-contained

So the desktop bundle does not need Redis or another auth-session service just to keep the auth layer scalable.

Default desktop expectation:

- if auth env is not configured, the bundled app behaves as before
- if auth env is configured, any bundled web runtime instance can validate tokens locally with the shared secret

## Verification Matrix

Before release, verify:

1. `jetstream` startup from a clean app data directory
2. restart with existing JetStream state
3. broker failure leading to `sqlite` fallback
4. scheduled jobs across restart
5. retry/fail behavior across restart
6. desktop shutdown without corrupted JetStream storage
