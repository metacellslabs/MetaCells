# RFC: Cell Run History And Dependency Trace Graph

## Status

Draft.

This RFC defines how MetaCells should retain previous cell execution results and
the dependency graph snapshot that explains how each run's launch parameters were
assembled.

It builds on:

- `docs/workbook-runtime-state-compaction.md`
- `docs/workbook-runtime-state-compaction-implementation-plan.md`
- `docs/effectful-formula-operation-graph-rfc.md`
- `docs/formula-operation-runtime-contract-rfc.md`
- `docs/cell-inspector-sidebar-rfc.md`
- `docs/architecture/2026-06-15-ai-cell-job-dedupe-run-contract.md`

## Goal

Make every durable AI or effectful cell run inspectable after completion:

- what source formula or prompt was run
- what dependency values, artifacts, settings, and provider choices were used
- which previous cell runs produced those dependency values
- what job/provider request was created
- what result was returned
- why a later run superseded or reused an earlier run

The user should be able to open a cell, choose a previous run, and see the full
chain of inputs that produced that run without relying on the current workbook
state.

## Non-Goals

- Do not store full run history inside `workbook` or `runtimeWorkbook`.
- Do not make pure spreadsheet formula evaluation durable in the first slice.
- Do not store secrets, raw provider credentials, OAuth tokens, or full private
  settings payloads in trace records.
- Do not replace the jobs backend; jobs still execute work.
- Do not make the live workbook dependency graph double as an immutable audit log.
- Do not require exact provider-level replay in the first slice.

## Context

The current workbook model has separate concerns:

- `workbook` stores durable authoring state.
- `runtimeWorkbook` stores sparse current runtime deltas.
- `jobs` store durable background execution state.
- job payload stores keep heavy task payloads out of inline records.

That split is correct, but it leaves an observability gap. A cell can show the
latest value while older runs are only partially reconstructable from job rows,
runtime state, logs, and the current workbook. Once dependencies change, the
runtime can no longer answer exactly what inputs produced a previous AI result.

The June 2026 AI dedupe incident also showed that same-cell recompute, active
jobs, completed jobs, dependency signatures, source versions, and skipped
preflight states need one inspectable run contract. Without a durable run record,
it is hard to distinguish "same run reused", "new run superseded old run", and
"completed job was not a real provider result".

## Decision

Introduce an append-only cell run history layer in the runtime database.

`runtimeWorkbook` may keep a compact pointer such as `lastRunId`, but the run
history and dependency trace must live outside workbook-shaped documents.

```text
workbook source/current state
  -> formula evaluation collects dependencies
  -> AI/effectful runtime creates cell_run
  -> job executes provider or side effect
  -> completion updates cell_run output summary
  -> runtimeWorkbook projects the latest visible cell state
```

The durable history source of truth is:

- `cell_runs`: one record per logical cell execution.
- `cell_run_graphs`: one immutable dependency snapshot per run.
- existing payload stores: full prompt/result bodies when previews are not enough.

## Data Model

### `cell_runs`

One row per logical run of a cell.

```js
{
  _id: "run_...",
  sheetDocumentId: "9df76...",
  sheetId: "sheet-1",
  cellId: "B8",

  formulaKind: "person",
  formulaName: "PERSON",
  source: {
    raw: "=PERSON(@A8)",
    sourceVersion: 7,
    sourceHash: "sha256:...",
    dependencyVersion: 7,
    dependencySignature: "..."
  },

  trigger: {
    type: "auto",
    userId: "google:...",
    requestId: "rpc_...",
    jobId: "job_...",
    parentRunId: ""
  },

  identity: {
    dedupeKey: "chat:...",
    queueIdentity: {
      type: "sheet_cell_ai",
      sheetDocumentId: "9df76...",
      sheetId: "sheet-1",
      cellId: "B8"
    }
  },

  status: "completed",
  statusReason: "",
  startedAt: "2026-06-15T08:39:21.000Z",
  completedAt: "2026-06-15T08:40:04.000Z",

  input: {
    paramsHash: "sha256:...",
    resolvedPromptPreview: "Create a reusable AI assistant profile...",
    payloadRef: "job_payload_entries/...",
    provider: "openai",
    model: "gpt-...",
    settingsHash: "sha256:..."
  },

  output: {
    kind: "text",
    valuePreview: "You are a CBDO assistant...",
    valueHash: "sha256:...",
    payloadRef: "job_payload_entries/...",
    artifactId: ""
  },

  graphId: "graph_...",
  createdAt: "2026-06-15T08:39:21.000Z",
  updatedAt: "2026-06-15T08:40:04.000Z"
}
```

### `cell_run_graphs`

One immutable snapshot of the dependency graph used to assemble one run.

```js
{
  _id: "graph_...",
  runId: "run_...",
  root: { type: "cell", sheetId: "sheet-1", cellId: "B8" },

  nodes: [
    {
      id: "sheet-1!B8",
      type: "cell",
      sheetId: "sheet-1",
      cellId: "B8",
      sourceVersion: 7,
      sourceHash: "sha256:...",
      valueHash: "sha256:...",
      valuePreview: "",
      producerRunId: "run_..."
    },
    {
      id: "sheet-1!A8",
      type: "cell",
      sheetId: "sheet-1",
      cellId: "A8",
      sourceVersion: 3,
      valueHash: "sha256:...",
      valuePreview: "CBDO for MetaCells...",
      producerRunId: ""
    },
    {
      id: "settings:ai-provider:openai",
      type: "settings",
      settingsHash: "sha256:..."
    }
  ],

  edges: [
    {
      from: "sheet-1!B8",
      to: "sheet-1!A8",
      kind: "cell_reference",
      path: "prompt.userDescription"
    },
    {
      from: "sheet-1!B8",
      to: "settings:ai-provider:openai",
      kind: "provider_config",
      path: "provider"
    }
  ],

  graphHash: "sha256:...",
  createdAt: "2026-06-15T08:39:21.000Z"
}
```

## Trace Collection Contract

Formula evaluation should expose a trace collector that records dependency reads
while the runtime builds the launch payload.

The collector should record:

- cell references and range references
- named references after they resolve to concrete cells or ranges
- artifact references and file-derived content
- provider/model selection
- owner-scoped settings resolution as hashes and safe labels
- result mode, AI mode, manual/auto run mode, and formula options
- upstream `producerRunId` when the dependency value came from a prior run

The collector should not record:

- provider API keys
- OAuth tokens
- raw secrets
- full private settings payloads
- unbounded file contents
- full prompts/results inline when payload stores are available

## Dependency Chain Reconstruction

A chain is reconstructed by following `producerRunId` links:

```text
B8 run
  -> graph node sheet-1!A8
  -> producerRunId of A8, if present
  -> A8 graph
  -> upstream nodes
```

For dependencies that were raw user-entered cells, `producerRunId` is empty and
the graph node's `sourceVersion`, `valueHash`, and `valuePreview` are the terminal
evidence.

For dependencies produced by formulas, attachments, or virtual formula steps,
`producerRunId` links the user to the previous run that created that value.

## Runtime Integration

### AI and effectful formulas

The first implementation should cover AI and effectful formula runs:

- plain AI prompt cells
- `ASK`, `PERSON`, and other AI value/list/table formulas
- generated media formulas such as `IMAGE`, `VIDEO`, `MUSIC`, and `SAY`
- virtual formula steps that enqueue provider or connector work
- channel formulas and scheduled runs in later phases

Pure spreadsheet formulas should not create `cell_runs` by default. If a pure
formula result is used as an input to an AI/effectful run, its value is captured
as a graph node inside the consuming run.

### Jobs

Jobs remain execution units. A job may reference `cellRunId`, and a `cell_run`
may reference `jobId`.

The job dedupe contract still applies:

- same dedupe key means same logical run and should be reused
- different dedupe key or newer source version means a new run can supersede an
  older one
- skipped preflight states are terminal execution facts, but not reusable provider
  results

### Workbook projection

`runtimeWorkbook` should only project current state:

- current value/status/error
- `lastRunId`
- optional compact latest run summary for fast render paths

It must not contain the full run history or graph.

## API Shape

Initial read APIs:

```text
sheets.cellRuns.list(sheetDocumentId, sheetId, cellId, limit)
sheets.cellRuns.get(runId)
sheets.cellRuns.graph(runId)
sheets.cellRuns.chain(runId, depth)
```

Initial write APIs should stay internal to runtime code. Clients should not create
run history directly.

## UI Shape

The Cell Inspector can add a `History` tab or action:

- latest runs ordered by time
- status, trigger, provider/model, duration, and output preview
- dependency graph view for the selected run
- "Show chain" to follow `producerRunId` upstream
- "Reuse result" or "Run again" as future actions

The UI should show safe previews and hashes by default. Full payloads should only
load through existing permission-checked payload/artifact APIs.

## Retention And Compaction

Run history is useful but can grow quickly.

Suggested defaults:

- keep recent run summaries for all cells
- keep full payload refs only within the configured retention window
- keep compact graph summaries after payload pruning
- keep failed/superseded run summaries for debugging
- preserve active/running runs until terminal
- allow workspace or workbook-level retention policy later

Garbage collection should prune payload entries only after the owning run is
terminal and outside the retention window.

## Rollout Plan

### Phase 1: Schema and helpers

- add runtime models for `cell_runs` and `cell_run_graphs`
- add hashing and safe preview helpers
- add indexes by `sheetDocumentId/sheetId/cellId/createdAt`, `jobId`,
  `dedupeKey`, and `producerRunId`

### Phase 2: AI value runs

- create `cell_run` before enqueueing AI chat jobs
- attach `cellRunId` to job queue metadata
- update `cell_run` on completion/failure/supersede
- store dependency graph snapshots for prompt assembly

### Phase 3: Inspector and debug APIs

- expose read APIs for run list, selected run, graph, and upstream chain
- add a Cell Inspector History surface
- add local/debug MCP support for run graph inspection

### Phase 4: Extend to media, virtual formulas, and channels

- cover generated media formulas
- cover virtual formula steps
- cover connector/channel side effects
- align scheduled run history with the same graph model

### Phase 5: Retention and maintenance

- add runtime DB retention policy
- prune large payload refs safely
- keep compact run/graph summaries
- add audit scripts for run history growth

## Compatibility Risks

- Old workbooks will not have run history for past results.
- Old clients should ignore `lastRunId` if it appears in runtime state.
- Desktop builds with local runtime DB need the same retention behavior.
- Provider settings must be represented by hashes and labels, not raw secrets.
- Migrations must not move existing runtime state into dense workbook snapshots.

## Open Questions

- Should manual reruns always create a new run even when the dedupe key is
  identical?
- How much prompt/result text is safe as inline preview versus payload-only?
- Should graph nodes include exact argument indexes for every formula call?
- Should pure formulas get sampled run records for debugging complex sheets?
- How should shared workbook permissions affect access to older run payloads?

## Verification

When implemented, cover at least:

- same-dedupe AI recompute reuses the same logical run
- sourceVersion change creates a new run and links superseded history
- dependency change records old dependency values in the old run graph
- upstream `producerRunId` reconstructs a multi-cell AI chain
- payload pruning leaves compact graph summaries readable
- `runtimeWorkbook` stays sparse and does not absorb run history
