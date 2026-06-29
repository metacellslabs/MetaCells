# Workbook Payload Externalization Plan

Runtime patch and client render rules that keep compact payload refs consistent are documented in `docs/workbook-runtime-patch-contract.md`.

Runtime metadata density and workbook/runtimeWorkbook duplication are tracked separately in `docs/workbook-runtime-state-compaction.md`.

## Target Contract

- `workbook` and `runtimeWorkbook` keep only compact cell metadata, display fields, formula state, and lightweight refs.
- Large payloads move out of workbook storage:
  - file attachments and extracted text
  - generated content bodies
  - channel/media payloads (`instagram`, `schedules`, future channel blueprints, `video`, `img`, `drive_file`, and similar)
  - `cached_values`
- Server/UI/mobile fetch the heavy body lazily only when a preview, fullscreen content view, report mention, virtual formula run, or server compute explicitly needs it.

## Storage Split

1. Artifact store:
   - canonical home for attachment text, generated content, provider payloads, and other large cell bodies
   - workbook stores `artifactId` or compact payload refs only
2. Workbook cache backend:
   - default backend is Postgres-backed runtime document storage
   - backend is hidden behind an adapter boundary so Redis or another store can be plugged in later
   - workbook stores cache refs, not inline `cached_values`

## Write Path Rules

1. Server cell setters compact payloads before writing into workbook/runtimeWorkbook.
2. If payload content is large or attachment-like, persist it externally and write only metadata plus `artifactId`.
3. Any runtime merge path must use the shared `mergeRuntimeWorkbookIntoDocumentWorkbook` helper.
4. Channel handlers, schedules, actions, and mobile/server formula runs must not inline large fetched/generated payloads into workbook cells.

## Read Path Rules

1. Server cell getters hydrate payloads only on explicit demand.
2. `sheets.one` returns compact workbook data by default; hydration is opt-in.
3. UI preview/fullscreen/report mention paths request body content lazily by `artifactId`.
4. Server virtual formulas and mobile-triggered runs use the same compact storage contract and hydrate only the cells they actually need.
5. Mobile `run` summaries, workbook compute, scheduled inline invocations, and server-side virtual formula monitor/status APIs must read completed virtual formula output through `virtual_formula_run_output_projections`; run-level `resultPatch` is only an older-run fallback.

## Coverage Checklist

- `sheets.saveWorkbook`, runtime workbook patches, async attachment completion, and dependency bindings
- `sheets.one`, compute paths, server download/export helpers, and mobile attachment results
- UI preview/fullscreen content overlays, report linked inputs, mention resolution, and attachment chips
- action handlers, schedules, channel handlers, and channel blueprint boilerplates
- local image/video provider staging paths and webhook delivery state
- assistant conversation uploads should stay ref-only; no workbook snapshots in assistant chat state
- virtual formula runtime records externalize terminal `snapshot`, step `output`, and checkpoint `payload` into the runtime payload store; completed output/result patches are projected into `virtual_formula_run_output_projections`, with hydrated reads for monitor/mobile/server paths
- cached workbook values through the cache backend abstraction

## Migration

1. Migrate legacy inline attachment/generated payloads out of workbook:
   - `npm run db:migrate-workbook-payloads`
2. Migrate legacy inline cache payloads:
   - `npm run db:migrate-caches`
3. Optional DB compaction after migration if needed.

## Guard Rails

- guard scripts block direct cell mutation outside approved low-level helpers
- guard scripts block direct channel attachment resolution outside shared helpers
- guard scripts block channel runtime workbook access outside the shared merge/externalization contract
- channel boilerplates and blueprint templates document the same contract for new connectors

## Remaining Runtime Gap

- `assistant_conversations.uploads` already store only metadata plus `contentArtifactId` / `binaryArtifactId`; no extra workbook payload migration is needed there.
- `virtual_formula_runs`, `virtual_formula_run_steps`, and `virtual_formula_run_checkpoints` now use runtime document storage for terminal heavy JSON.
- Direct readers still need to keep using the hydration helpers rather than raw runtime docs. That includes:
  - run monitor RPCs
  - mobile/server completed-run summaries
  - any future direct terminal-run readers outside the monitor API
- A follow-up migration can sweep legacy terminal runtime docs and rewrite their heavy inline payloads into the same payload store.
- Separate from workbook storage, oversized `jobs` / `dead_letter_jobs` payloads can still bloat runtime DBs. Query paths must use SQL-level projection, and a follow-up should externalize or compact large AI job payload bodies the same way.

## Next Normalization Targets

Observed local runtime split after workbook/job/cell payload externalization:

- runtime DB remains dominated by historical external payload bodies, not workbook JSON.
- `job_payload_entries` can grow into gigabytes because completed/cancelled AI jobs retain full prompts, message arrays, generated media inputs, and repeated retry payloads.
- `virtual_formula_run_steps` and `virtual_formula_run_checkpoints` still duplicate large `previousOutputs` chains; `translate_file` runs currently copy large `invocationArgs` through `capture-inputs -> await-external -> materialize-output`.
- `virtual_formula_runs.invocationArgs` can still store large input bodies inline.
- `workbook_cache_entries` is compact now, but embedding/url markdown values should stay behind the cache adapter and get TTL/eviction before it grows.

Planned follow-ups:

1. Add runtime payload GC/retention:
   - keep live/running job payloads until execution completes
   - after completion, keep only compact audit summaries and artifacts needed for explicit result replay
   - purge orphaned `job_payload_entries`, old logs, old recompute traces, and dead terminal payloads
2. Normalize virtual formula runtime:
   - store `invocationArgs`, step `output`, checkpoint `payload`, and `previousOutputs` as refs
   - replace chained `previousOutputs` copies with `{ stepId, outputRef }`
   - hydrate only the specific step output requested by monitor/mobile/server result APIs
3. Narrow compute hydration:
   - hydrate only target cells plus dependency closure instead of the whole workbook
   - load channel payloads only for labels mentioned by the formula/dependency closure, not every active channel
   - apply the same path to schedules, assistant, Instagram/local image/video providers, mobile runs, and server virtual formula runs
4. Replace remaining broad ORM hot paths:
   - `findOneAndUpdate`, `updateAsync`, and `removeAsync` now use `_id` fast paths and SQL-filtered candidate rows where possible
   - add collection-specific claim/update paths for any remaining complex job and virtual formula step selectors that still fall back to `loadCollectionDocs()`
   - avoid complex `$or`/regex selectors on large runtime collections in frequent operations
5. Split runtime cell state:
   - keep workbook/runtimeWorkbook as metadata and layout
   - move per-cell runtime state into a keyed runtime table/collection by `{ sheetDocumentId, sheetId, cellId }`
   - make `sheets.one` load active sheet/visible or requested cell state, while compute loads dependency cells explicitly
6. Normalize artifact text bodies:
   - keep artifact metadata in `artifacts`
   - move large text bodies to artifact storage/blob table via the same adapter boundary
   - hydrate only for preview, fullscreen, download, explicit formula dependency, or channel normalization
7. Compact persisted runtime cell state:
   - make `runtimeWorkbook` sparse instead of storing derivable raw-cell runtime
   - stop persisting nested `cell.runtime` and other runtime mirrors in document `workbook`
   - drop empty/default runtime fields and duplicated presentation fields
   - track the detailed rollout in `docs/workbook-runtime-state-compaction-implementation-plan.md`

## Latest Runtime Compaction

- `virtual_formula_run_steps`, `virtual_formula_run_checkpoints`, and terminal run records now keep compact refs for large execution inputs/state instead of duplicated `previousOutputs` trees.
- `virtual_formula_payload_entries` is now the canonical home for large virtual formula `invocationArgs`, step `output`, checkpoint `payload`, `snapshot`, and projection payload bodies.
- `virtual_formula_run_output_projections` is the canonical home for completed virtual formula output; terminal compaction backfills it from older run-level patches and clears `VirtualFormulaRuns.resultPatch`.
- Terminal job payload GC can be run with `node scripts/compact-db-history.mjs --gc-terminal-job-payloads --vacuum`; it removes completed/failed/cancelled job payload bodies while keeping queue metadata summaries inline.
- Local runtime DB was compacted from roughly 5.0 GB to roughly 425 MB after the virtual formula normalization and terminal job payload GC pass.

## Latest Channel Payload Narrowing

- `getActiveChannelPayloadMap` accepts `labels` / `channelLabels`; when labels are provided, only those channel events and attachment texts are hydrated.
- Targeted sheet recompute paths collect channel labels from static `/channel` mentions and stored `dependency.channelLabels` before loading channel payloads.
- AI queue rebuilds load only channel payloads referenced by the queued formula prompt/dependencies.
- Virtual formula `snapshot-channel` steps load only the labels configured for that step.
- Full workbook recomputes and schedule force-refresh paths still load all channel payloads until compute supports targeted force refresh safely.

## Latest DB Query Narrowing

- Collection updates/removes now avoid full collection loads when the selector contains a scalar `_id`; compare-and-set selectors such as `{ _id, status, lockToken }` still validate the full selector after loading the single candidate row.
- Non-id collection `findOneAndUpdate`, `updateAsync`, and `removeAsync` first use SQL-filtered candidate rows for simple selectors (`sheetDocumentId`, `status`, `$in`, date bounds, etc.) and only fall back to full loads for unsupported complex selectors.
- Legacy sheet ownership claiming is now guarded by `app_settings.migrations.legacySheetOwnerClaimedAt`, so `sheets.computeGrid`, `sheets.saveWorkbook`, and `sheets.one` no longer rescan all users/sheets on every accessible workbook read.
- Simple top-level `$or` selectors now execute as separate SQL-filtered branches with dedupe/sort/limit in the collection layer; this covers channel event history and newer queued AI job lookups without full collection scans.
- `jobs.listActive` no longer relies on a raw SQL `OR` over `jobs`; it uses narrower indexed branches for active job views.
- Channel event window reads no longer use `RegExp` selectors; new events store `labelNormalized`, and channel history/window lookups use exact indexed label branches plus the created-at range.
