# Database Backend Guidelines

This runtime uses the collection/model document-store layer with two logical
stores:

- `state`
  - user-visible data and durable app state
  - examples: sheets, action requests, settings, installed definitions
- `runtime`
  - execution state and background processing records
  - examples: jobs, recompute traces, virtual formula runs, run steps, checkpoints

The app enables:

- `WAL` journal mode
- `busy_timeout = 5000`

That helps, but it does not remove the need for careful write-path design. New features can still introduce `database is locked` failures if they bypass the existing collection/ORM rules.

SQLite is still the default local/desktop backend. Cloud deployments can select
the Postgres document-store backend for provider-managed databases.

## Backend selection

SQLite is the default backend:

```env
METACELLS_DB_BACKEND=sqlite
```

The cloud target is expected to use:

```env
METACELLS_DB_BACKEND=postgres
DATABASE_URL=postgresql://...
```

`postgres` requires an explicit `DATABASE_URL` during startup and initializes
the JSONB document-store tables automatically. Code that calls `getDb()` is
explicitly SQLite-native and must stay out of runtime app paths that need to run
on the cloud managed database target.

## Default rules

1. Use `Model` / `Collection` APIs for normal reads and writes.
2. Do not open raw SQLite transactions from feature code unless there is no existing abstraction that fits.
3. Do not keep transactions open across network calls, AI calls, file conversion, polling, timers, or any other long operation.
4. Read/compute first, write last.
5. Keep write transactions small and deterministic.
6. If you add a new low-level write path, it must include SQLite busy retry handling.

## Safe write paths

Preferred layers:

- `Model.createAsync / insertAsync`
- `Model.updateAsync`
- `Model.removeAsync`
- `rawCollection().findOneAndUpdate(...)`

These collection write paths are the place where lock retry must remain intact. If you refactor them, preserve the retry behavior.

If you must work below the collection layer:

- use `withSqliteBusyRetry(...)` from [lib/db.js](../lib/db.js)
- keep the retried block narrowly scoped to SQLite work
- do not put unrelated expensive logic inside the retried function

## What not to do

Do not do this in feature code:

- call `getDb().exec('BEGIN IMMEDIATE ...')` directly
- hold a transaction open while awaiting RPC, `fetch`, AI, file IO, sleep, or websocket work
- perform many unrelated writes one document at a time inside interleaved async loops
- add a new write helper that bypasses collection retry behavior
- swallow `database is locked` and continue as if the action succeeded

## Transaction shape

Good shape:

1. load current state
2. compute next values in memory
3. perform one short write transaction
4. return

Bad shape:

1. begin transaction
2. fetch remote data
3. wait for AI/provider response
4. loop over more reads/writes
5. commit

## Retry guidance

Retry is for transient SQLite contention only.

Use retry for:

- `database is locked`
- `database is busy`
- `SQLITE_BUSY`-style failures from short write collisions

Do not blindly retry:

- validation errors
- malformed input
- missing records that indicate logic bugs
- external API failures
- permission/auth failures

## State vs runtime store

Before adding a collection, place it deliberately:

- put it in `state` if the data is part of workbook/app state or should survive as user-visible history
- put it in `runtime` if the data is execution machinery, queue state, checkpoints, or recompute bookkeeping

The runtime collections are declared in [lib/db.js](../lib/db.js). If you introduce a new runtime-only collection, update that list.

## Long-running workflows

For runs, jobs, and async formulas:

- persist checkpoints between phases
- never keep one transaction open for the whole workflow
- each phase transition should be its own short write
- if the workflow can pause for human/runtime interaction, mark waiting state and exit the transaction

This matters for:

- virtual formula runs
- action request materialization
- job claiming / heartbeats / retries
- mobile automation execution

## Error handling policy

When a DB write fails after retries:

- surface the error clearly
- mark the run/request as failed when possible
- do not silently fall back to a path that can report false success

If you intentionally add fallback behavior, document exactly when it triggers and what guarantees are lost.

## Review checklist for DB-affecting changes

Before merging a feature that touches persistence, check:

- Does it use the existing `Model` / `Collection` path?
- If not, where is busy retry handled?
- Is any transaction held across `await` or network/AI work?
- Are writes grouped into the smallest practical transaction?
- Does the collection belong in `state` or `runtime`?
- If this path fails, can the user receive a false success message?
- Is there a focused test for the risky write path?

## Minimum test expectation

For new write-heavy or concurrency-sensitive features, add at least one focused test that covers one of:

- retry on transient lock contention
- run-step/state transition persistence
- failure propagation without false success
- correct store placement and collection behavior

The regression for SQLite lock retry lives in [sqlite-lock-retry.test.mjs](../tests/sqlite-lock-retry.test.mjs).
