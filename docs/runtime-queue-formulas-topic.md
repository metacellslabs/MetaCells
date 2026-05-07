# Topic: Runtime Queue Formulas and Queue Provider Abstraction

## Status

Draft notes for a future RFC.

This document now includes recommended answers to the open questions.

These are working positions, not final RFC decisions.

## Requested Scope

Add runtime queue formulas:

```text
=PUSH(value, @queue)
=POP(@queue)
```

Add user-scoped global queue formulas:

```text
=PUSH_GLOBAL(value, @queue)
=POP_GLOBAL(@queue)
```

Initial intent:

- local queues are used inside one `RUN` session
- global queues are user-scoped and survive beyond one run
- implementation should reuse the current queue/job machinery where it fits
- queue transport/provider should stay swappable so a future cloud provider such as Kafka can be introduced without changing formula semantics

## Why This Exists

We need a place to capture the feature shape and unresolved design questions before writing a full RFC.

This topic intersects three existing areas:

- durable runtime runs, steps, and checkpoints
- existing pluggable jobs backends
- runtime waiting/resume semantics inside `RUN`

Relevant code and docs:

- [contract.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/jobs/backend/contract.js)
- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/jobs/backend/index.js)
- [index.js](/Users/zentelechia/projects/MetaCells/apps/app/imports/api/virtual-formulas/index.js)
- [VIRTUAL_FORMULAS.md](/Users/zentelechia/projects/MetaCells/apps/app/VIRTUAL_FORMULAS.md)
- [runtime-interaction-unification-plan.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/runtime-interaction-unification-plan.md)
- [NATS_rpc_ws_refactor.md](/Users/zentelechia/projects/MetaCells/plan/NATS_rpc_ws_refactor.md)

## Working Direction

The rough direction for the future RFC is:

1. define formula-level semantics for queue operations
2. define runtime/checkpoint semantics for `RUN`-scoped queues
3. define storage and provider abstraction for local and global queues
4. keep provider choice behind a server-side contract so UI and formulas do not depend on Kafka, JetStream, Postgres, or any other transport by name

## Process-Oriented Framing

The main design constraint is larger than `PUSH` and `POP`.

We need a format where formulas can eventually behave like durable processes or agents:

- start from a formula-driven definition
- run as durable runtime instances
- wait for input
- react to queue events, schedules, human actions, and external triggers
- keep local runtime state
- optionally use global user-scoped queues

Recommended position:

- ordinary spreadsheet recompute should stay mostly pure and projection-oriented
- long-lived process behavior should belong to the durable runtime layer
- workbook cells should remain authoring and projection surfaces
- durable process identity should belong to runtime `run` / `step` / `watcher` records, not to incidental recalculation

This matches the existing direction in:

- [automation-runtime-architecture-direction.md](/Users/zentelechia/projects/MetaCells/apps/app/docs/automation-runtime-architecture-direction.md)
- [VIRTUAL_FORMULAS.md](/Users/zentelechia/projects/MetaCells/apps/app/VIRTUAL_FORMULAS.md)

## Recommended Baseline Model

### 1. Queue formulas are runtime-first

Recommended answer:

- `PUSH`, `POP`, `PUSH_GLOBAL`, and `POP_GLOBAL` should be valid in durable runtime execution such as `RUN` and future agent-like virtual formulas
- they should not be treated as ordinary spreadsheet-safe formulas during reactive workbook recompute

Reason:

- side effects inside normal recompute are too easy to duplicate accidentally
- replay, retries, and stale recompute would create unclear enqueue semantics
- durable runtime already has the correct place for checkpointing and waiting

### 2. Formula process == durable runtime instance

Recommended answer:

- do not make a normal cell itself into a forever-running process
- instead, make a runtime-owned process that is authored from formulas and projected back into the workbook

In practice:

- the workbook defines the logic
- the runtime owns execution, waiting, resume, retries, and subscriptions
- the cell shows state, progress, and outputs

### 3. `POP` is a waiting boundary

Recommended answer:

- `POP(@queue)` inside a runtime process should be a first-class waiting step
- if the queue is empty, the run moves to a durable waiting state instead of returning an empty scalar
- a later queue event resumes the run

Reason:

- this is the cleanest bridge toward agent/process semantics
- it matches the existing waiting-step model used elsewhere in the runtime
- it avoids polling formulas and hidden busy loops

### 4. `PUSH` is a durable runtime side effect

Recommended answer:

- `PUSH` should append one item durably and return a lightweight success value
- suggested return value for v1: `true`

Reason:

- queue length is operational metadata, not core formula output
- returning `true` keeps the formula surface small
- richer queue inspection can be added later by separate formulas

### 5. Local and global queues should stay conceptually separate

Recommended answer:

- local queues are process-local coordination primitives
- global queues are user-scoped integration primitives

They should share a provider contract, but not be conflated in identity or lifecycle.

## Open Questions and Recommended Answers

### 1. What exactly is `@queue`?

Open question:

- Should `@queue` identify a queue by cell identity or by the referenced cell value?

Recommended answer:

- treat `@queue` as a reference to a queue declaration cell
- resolve the queue name from that cell's scalar value
- snapshot the resolved name at runtime step execution boundaries

Reason:

- keeps the surface aligned with existing formula reference patterns
- keeps queue names inspectable in the workbook
- avoids hidden identity rules

Follow-up constraint:

- for one durable run, queue identity should not drift because the declaration cell changed after the run already started

### 2. Should string queue names also be allowed?

Open question:

- Do we allow both `@queue` and raw string names?

Recommended answer:

- v1 should support only `@queue`
- string-based overloads can be added later only if needed

Reason:

- one canonical shape keeps parsing, explainability, and UI guidance simpler
- reference syntax matches the rest of the workbook model better

### 3. What should `PUSH` and `POP` return?

Open question:

- What is the value contract of queue formulas?

Recommended answer:

- `PUSH(...)` returns `true`
- `POP(...)` returns the popped typed value
- if empty, `POP(...)` creates a waiting boundary in runtime execution

Reason:

- small surface
- no operational metadata leakage into formula outputs
- clean compatibility with process-like waiting semantics

### 4. What queue discipline do we support first?

Open question:

- FIFO only, or a more general queue family?

Recommended answer:

- v1 should be FIFO only
- do not add stack, priority, delayed, or partitioned semantics yet

Reason:

- simpler mental model
- simpler portability across providers
- enough to validate the runtime process model first

### 5. How should local queue identity work?

Open question:

- What owns a local queue?

Recommended answer:

- local queue key should be `runId + queueName`
- local queues live inside one durable runtime instance
- rerun/resume of the same run keeps the same local queues
- a brand new run gets new local queues

Reason:

- this makes local queues process-local, not workbook-global
- it avoids surprising cross-run bleed
- it fits the future agent model cleanly

### 6. How should global queue identity work?

Open question:

- What owns a global queue?

Recommended answer:

- global queue key should be `workspaceId + userId + queueName`
- if workspace identity is unavailable in some surfaces, the RFC should define one explicit fallback owner domain instead of silently widening scope

Reason:

- user-only scope is too ambiguous for multi-tenant evolution
- explicit owner domain keeps later cloud transport feasible

### 7. What data types can be queued?

Open question:

- How much of the formula value model should queue items preserve?

Recommended answer:

- queue items should preserve typed runtime values, not just strings
- attachments, artifact references, structured objects, arrays, and scalars should all be allowed if they already have portable runtime representations
- ranges/spills should be pushed as one item unless an explicit fan-out formula is introduced later

Reason:

- lossy stringification would make queues much less useful for agent-like workflows
- implicit item fan-out creates hidden side effects

### 8. What are the checkpoint semantics of `POP`?

Open question:

- When does an item truly leave the queue?

Recommended answer:

- `POP` should use claim-then-commit semantics
- the item is claimed when the step resumes
- it is acknowledged only when the step checkpoint commits
- if the run crashes before commit, the item becomes visible again

Reason:

- this is the minimum correct semantics for durable process execution
- it avoids silent item loss
- it keeps the door open for Kafka/JetStream style backends later

### 9. What delivery guarantees should v1 target?

Open question:

- at-most-once or at-least-once?

Recommended answer:

- v1 should target at-least-once delivery semantics
- runtime steps must therefore be written to tolerate duplicates where needed
- dedupe hooks may be added at queue-item metadata level, but should not be mandatory in the first slice

Reason:

- exactly-once across portable backends is not a realistic starting point
- at-least-once is easier to preserve across Postgres and future brokers

### 10. Should queue formulas reuse the jobs backend directly?

Open question:

- Is queue transport the same abstraction as job execution transport?

Recommended answer:

- no
- introduce a sibling queue provider contract rather than forcing queue semantics into the jobs backend contract
- both contracts may share utility layers and capability patterns

Reason:

- execution jobs and user-visible queue items have different semantics
- queue formulas need claim/pop/ack visibility and owner scoping
- keeping the contracts separate lowers accidental coupling and side effects

### 11. What is the default provider strategy?

Open question:

- What do we run locally first, and how do we keep the cloud path open?

Recommended answer:

- v1 local/default provider should be Postgres-backed durable queue state
- provider interface should be designed so a future Kafka-backed provider can implement the same logical operations
- Kafka should remain a server-side transport detail, not a formula-level concept

Reason:

- Postgres matches current local/runtime direction
- Kafka is attractive later for cloud-scale event flow, but the formula contract should not depend on Kafka vocabulary

### 12. Who may access global queues?

Open question:

- Are global queues read/write only for the owning user, or also for that user's automations?

Recommended answer:

- allow access for runtime executions explicitly running on behalf of the owning user
- deny cross-user access by default
- require owner identity to be attached at queue creation and enforced on every read/write

Reason:

- this fits scheduled runs, mobile-launched runs, and future agents
- it avoids turning global queues into implicit shared workspace buses by accident

### 13. What observability should exist from day one?

Open question:

- How visible should queue state be?

Recommended answer:

- expose queue depth, oldest item age, claim age, and last error
- show waiting-on-queue state in run monitoring
- keep per-item audit fields for global queues at least in debug/admin surfaces

Reason:

- long-lived agents without queue observability will be hard to debug
- these metrics also make provider swaps safer

## Future RFC Should Decide

The eventual RFC should make explicit decisions on:

- whether queue formulas remain runtime-only or gain a controlled workbook-facing surface later
- how formula-authored processes map onto durable runtime agents
- formula contract and return values
- queue scoping rules
- checkpoint and failure semantics
- provider contract
- security model for global queues
- operational limits and observability
