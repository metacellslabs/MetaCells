# 2026-07-01 Runtime V2 Execution Contracts

Reference document extracted from the Runtime V2 core blueprint. It owns canonical states and execution behavior for formulas, AI, mentions, channels, human-in-the-loop operations, artifacts, virtual/mobile runs, schedules, and exports.

## Canonical Runtime States

Runtime V2 should use a small state set:

- `not_started`: source exists but has not been run, mainly for manual
  generated/effectful cells;
- `stale`: source or dependency changed and output is no longer current;
- `blocked`: dependencies are unresolved or a required resource/binding is
  missing;
- `pending`: operation is planned or queued;
- `running`: operation is actively executing;
- `waiting_user`: waiting on `CONFIRM`, `INTERACT`, or another human response;
- `waiting_external`: waiting on provider webhook, channel event, schedule time,
  or external callback;
- `resolved`: committed current output exists;
- `failed`: terminal failure for the current source/dependency fingerprint;
- `cancelled`: current operation was cancelled and no current output exists;
- `superseded`: older operation was replaced by a newer source/fingerprint.

State transitions are committed only through the runtime mutation path.

Control outcomes such as `waiting_dependencies` or `skip_superseded` are
operation outcomes, not resolved runtime values.

## Execution Model

### Pure Formula Evaluation

Pure formulas run inside a compute transaction:

1. collect dependencies using the shared parser/mention engine;
2. read committed dependency outputs;
3. compute output;
4. write runtime node output and dependency fingerprint in one mutation.

Pure formulas do not create jobs. They may read artifacts/resources through
committed output refs.

### Async And Effectful Formula Evaluation

Effectful formulas create or reuse operations:

1. collect dependencies;
2. if dependencies are unresolved, write `blocked`;
3. build `inputFingerprint`;
4. find reusable resolved operation/cache result, or create an operation;
5. write node state as `pending`/`running` with `operationRef`;
6. worker executes the operation through a job;
7. operation result is applied through runtime mutation;
8. downstream graph nodes become stale or queued according to policy.

The runtime mutation verifies:

- current source version still matches;
- dependency fingerprint still matches or is intentionally superseded;
- operation id/key is current;
- output payload/artifact refs are valid;
- generated spill cells, if any, point to the source output version.

### AI Cells And AI Formulas

AI runs use one canonical run key:

```text
owner + sourceVersion + dependencyFingerprint + normalizedPrompt +
provider/model/options + triggerKind
```

Prompt hashes, prepared cache keys, queue identities, and dedupe keys may still
exist as diagnostics or backend implementation details, but the runtime decision
uses one canonical `runKey`.

AI provider output is applied only by a verified runtime mutation. Downstream
compute starts after the source output is authoritative.

### List/Table AI And Spill Cells

A list/table source node owns a spill group:

- source node output version;
- generated range shape;
- generated cell ids;
- per-cell value refs;
- blocked protected cells, if any.

Generated cells are reusable only when their source node is resolved at the
matching output version. If the source becomes stale, pending, blocked, failed,
or superseded, generated cells become unavailable to downstream dependencies.

### Mentions And References

The shared parser/mention engine is the only source of syntax truth.

It owns:

- cell refs, ranges, sheet-qualified refs, named refs;
- `@` mention tokens and `_@` source-preserving tokens;
- mentions inside AI prompts and string literals;
- formula-specific target preservation for `CONFIRM`, `RUN_AT`, `RUN_ON`, and
  `NEWFORMULA`;
- region expansion and dependency collection.

UI autocomplete and dependency hints may call the shared engine, but must not
reimplement partial syntax rules for runtime correctness.

#### Mention Error Protection Contract

Frontend and backend must consume the same parser package and the same canonical
token output. UI helpers may decorate tokens for autocomplete or preview, but
they cannot invent a separate parser or different fallback behavior.

Canonical mention token fields:

- `kind`: `cell`, `range`, `sheet-cell`, `sheet-range`, `named-ref`,
  `named-range`, `source-preserving`, `hidden-context`, `channel-label`,
  `artifact-ref`, or `unknown`;
- `rawText`: original mention text;
- `normalizedRef`: canonical sheet/cell/range/name/channel id where resolved;
- `sheetId`;
- `range`;
- `name`;
- `mode`: computed value, raw source, hidden context, attachment/media, or
  channel;
- `status`: `resolved`, `unknown`, `ambiguous`, `empty`, `protected`,
  `out_of_bounds`, or `unsupported`;
- `dependencyEdge`: runtime edge descriptor when the token should affect
  freshness;
- `displayPreview`: optional projection-only preview.

Runtime behavior for mention errors:

- `unknown` or `ambiguous` mention in a formula dependency blocks the node with
  a structured validation error; it is not silently treated as empty.
- `unknown` mention inside plain text can remain literal text when the formula
  semantics explicitly allow text passthrough.
- `empty` mention in an AI prompt is a validation/error or explicit empty value
  according to formula contract; it must not become an infinite pending loop.
- `source-preserving` `_@` reads authored source, not computed/display value.
- hidden context mentions are included in provider context but not user-visible
  prompt projection.
- attachment/media mentions resolve to artifact refs and provider capability
  checks, not raw UI preview text.
- cross-sheet refs and named refs resolve to stable ids before dependency
  fingerprints are built.
- generated spill refs are valid only through the source spill output version.

Frontend/backend parity requirements:

- the parser has shared fixtures for direct refs, absolute refs, sheet refs,
  named refs, ranges, ref arrays, prompt-string mentions, `_@`, hidden context,
  attachments, channel labels, protected spill targets, and malformed refs;
- frontend autocomplete/preview and backend dependency collection must produce
  the same canonical token list for every fixture;
- paste/fill/drag reference shifting uses the shared ref-shift helper for
  formulas, AI prompts, and plain text mentions;
- package export and virtual/mobile snapshot creation use parser-discovered
  prompt-mentioned dependencies even when dependency signatures are empty;
- runtime dependency fingerprints are built from canonical token edges, not
  regex scans in feature-specific code.

Forbidden mention patterns:

- frontend-only mention parsing for runtime-critical behavior;
- backend regex fallback that disagrees with UI parser;
- treating unresolved mentions as zero/empty unless a formula explicitly opts
  into that behavior;
- using display text as dependency identity;
- excluding prompt-string mentions from package export;
- applying generated spill rows from stale source versions;
- channel/action formulas manually scanning text instead of recording parser
  edges.

### Channels

Channels are runtime resources and operation providers.

Channel formulas and channel-triggered workflows depend on:

- channel connection identity;
- channel label;
- normalized channel event id/position;
- actor/owner identity;
- provider capability and action schema;
- attachments/artifacts passed to the action.

Channel events become graph inputs through committed event positions. Channel
actions become operations. Deferred actions inside `CONFIRM` are stored as
operation input descriptors and execute only after approval.

### `CONFIRM` And `INTERACT`

Human-in-the-loop formulas create runtime conversation/action operations.

They must preserve:

- message/prompt;
- media/artifact refs;
- deferred action descriptors;
- actor and owner;
- conversation thread;
- result value or approved action result.

The cell/step state is `waiting_user` until a user response commits the
operation result. The action request UI and mobile action APIs are read models
over the same operation/conversation state.

### `BRAINSTORM`

`BRAINSTORM` is an AI operation with structured progress:

- goal;
- optional materials;
- participants/personas;
- config such as rounds or outcome;
- transcript/progress events;
- final output and optional transcript artifact.

Progress events are operation timeline entries. The final brainstorm answer is
applied through the same verified runtime mutation as other AI results.

### Generated Artifacts

Artifact formulas use the operation ledger:

- pending state records intent, predicted kind, and user-facing status;
- running jobs materialize artifacts;
- resolved state points to artifact ids and metadata;
- manual mode can remain `not_started` until explicit run;
- downstream dependencies read artifact refs, not display strings.

Attachment/file UI is a projection of artifact output, not a source-cell string
contract.

### Virtual Formulas And `NEWFORMULA`

`NEWFORMULA` creates append-only package revisions. A run binds to a concrete
revision before execution starts.

Runtime V2 should treat a virtual formula run as a graph owner with:

- revision id;
- input bindings;
- resource/artifact bindings;
- portable workbook snapshot when needed;
- operation nodes for internal AI/effectful cells;
- output projection nodes.

Internal cells in a virtual formula do not read cached workbook display values
when invocation overrides are active. They evaluate from source under the run's
input context.

Portable execution must be self-contained: no hidden temporary invocation sheet
is required for `/api/runtime-formulas/run`, installed mobile automations, or
marketplace package runs.

### Mobile Runs

Mobile runs are virtual formula run owners with mobile-specific actor and device
context.

Mobile status endpoints are projection-only:

- no reconcile;
- no step reset;
- no `startRun`;
- no job-history scanning that mutates lifecycle;
- no cleanup of invocation sheets from polling paths.

Run summaries read output projections, operation timeline, action requests, and
artifact previews. Push notifications can be added later as delivery over the
same read models.

### Scheduling: `RUN_AT` And `RUN_ON`

Schedules are runtime operations and schedule records, not only workbook-save
scan results.

Runtime V2 supports these schedule owners:

- workbook cell;
- virtual formula step;
- mobile installed automation;
- scheduled occurrence.

A schedule target stores a replayable descriptor:

- target kind: source cell, inline source, virtual formula revision, installed
  automation, or operation descriptor;
- owner/actor;
- input/resource binding snapshot;
- recurrence spec or one-time timestamp;
- confirmation policy;
- next occurrence state.

Future occurrences create new runtime graph owners or operations from this
descriptor. They must not depend on a temporary mobile sheet remaining alive.

Schedule state is split into schedule definition and due occurrences:

`runtime_schedule`

- `scheduleId`;
- tenant/workspace/actor scope;
- owner: workbook cell, virtual step, mobile installed automation, or package
  run descriptor;
- `targetDescriptor`;
- `runAt` for one-time `RUN_AT` or normalized `recurrenceSpec` for `RUN_ON`;
- timezone;
- confirmation policy;
- `nextOccurrenceAt`;
- state: `active`, `paused`, `cancelled`, `completed`, or `failed`;
- source version and dependency fingerprint that produced the descriptor.

`runtime_schedule_occurrence`

- `occurrenceId`;
- `scheduleId`;
- `dueAt`;
- state: `due`, `claimed`, `command_created`, `skipped`, `completed`, or
  `failed`;
- `commandId`;
- `operationId` or `runId`;
- idempotency key.

Due occurrence execution:

1. `scheduler-service` claims the due occurrence under lease.
2. It verifies the schedule is still active and the actor/workspace/capability
   envelope is still allowed.
3. It verifies the target descriptor is still valid for the schedule source
   version.
4. It creates one runtime command from the target descriptor:
   - run workbook cell;
   - start virtual formula revision run;
   - start installed mobile automation;
   - create operation descriptor.
5. It records `commandId`, `operationId` or `runId`, and moves the occurrence
   to `command_created`.
6. Normal runtime execution owns the rest of the lifecycle.

Idempotency key:

```text
scheduleId + occurrenceDueAt + targetFingerprint
```

If confirmation is required, the due occurrence creates a `CONFIRM` action
operation first. Approval creates the target command exactly once. Rejection
marks the occurrence skipped/rejected.

If the source formula or target changes, the old schedule descriptor is
cancelled/superseded or updated with a new source version. Due occurrences with
stale source versions must not execute.

Forbidden schedule patterns:

- `setTimeout`/`setInterval` owns a schedule;
- GET status or mobile polling materializes due occurrences;
- scheduler executes channel/provider action directly instead of creating an
  operation/command;
- schedule target references temporary invocation sheet state;
- recurring occurrence retry creates duplicate external effects.

AWS services such as EventBridge Scheduler, SQS delayed messages, or Step
Functions can deliver due signals, but the MetaCells schedule record remains
the source of truth. AWS timer delivery is transport, not product state.

### Export And Package Runs

Export packages include:

- formula revision metadata;
- source cells and required dependencies;
- named refs and region definitions;
- resource/artifact binding descriptors;
- required provider/channel capabilities;
- portable execution manifest;
- examples/tests when available.

Exported packages should not include private runtime outputs unless explicitly
selected as sanitized package resources.
