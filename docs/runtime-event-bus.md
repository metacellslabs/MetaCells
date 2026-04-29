# Runtime Event Bus

Runtime events use a small adapter layer so web and worker processes do not depend on a specific broker.

## Contract

The public API is:

- `subscribeRuntimeEvents(stream, listener)`
- `publishRuntimeEvent(stream, event, options)`

Domain APIs keep their existing names:

- `subscribeWorkbookEvents()` / `publishWorkbookEvent()`
- `subscribeServerEvents()` / `publishServerEvent()`

Callers should keep using the domain APIs. The adapter layer is only for transport selection.

## Streams

- `workbook`: workbook runtime patches, including AI/media/attachment/formula completion patches.
- `server`: operational events used by websocket clients, including jobs, channels, sheets, and action requests.

## Backends

`memory` is the default. It is synchronous and in-process, which keeps unit tests and browser-local runtime listeners deterministic.

`jetstream` uses NATS JetStream as the inter-process transport. The publishing process still notifies local listeners synchronously, then publishes the same normalized event to JetStream. Other processes consume the JetStream event and dispatch it to their local listeners.

## Configuration

Set these for web and worker processes:

```sh
METACELLS_EVENTS_BACKEND=jetstream
METACELLS_NATS_URL=nats://127.0.0.1:4222
```

Optional:

```sh
METACELLS_NATS_EVENTS_STREAM=METACELLS_EVENTS
METACELLS_NATS_EVENTS_SUBJECT_PREFIX=metacells.events
METACELLS_NATS_EVENTS_MAX_AGE_MS=86400000
```

`scripts/dev-watch.mjs --postgres` starts web and worker with
`METACELLS_EVENTS_BACKEND=jetstream`. `scripts/dev-watch.mjs --sqlite` uses the
in-memory runtime event bus for a Docker-free local run.

For local/server worker scaling, `scripts/dev-watch.mjs` also supports:

```sh
METACELLS_WORKER_COUNT=3
```

The default is `1`. Each worker receives `METACELLS_WORKER_INSTANCE_ID=worker-N` for logs.

## Delivery Model

JetStream uses a limits-retention stream, not a work-queue stream, because runtime events must be broadcast to every websocket process. Each process creates its own durable consumer with `DeliverPolicy.New`; historical replay is intentionally avoided because the database/runtime snapshot is the source of truth on load.

Events include a process origin id in the JetStream envelope. A process skips its own remote copy, so local websocket clients do not receive duplicate events.

Job execution still uses the jobs JetStream stream. Its shared durable consumer is per job type, and `max_ack_pending` is set from the handler concurrency. That makes handler concurrency a global per-type cap across all worker processes instead of `workerCount * concurrency`.

## Adding Another Broker

Add a transport module with the same shape as `imports/api/runtime-events/jetstream.js`:

- `publishRuntimeEvent(stream, event, options)`
- `subscribeRuntimeEvents(stream, listener)`

Then update `imports/api/runtime-events/index.js` to select the new backend from `METACELLS_EVENTS_BACKEND`.
