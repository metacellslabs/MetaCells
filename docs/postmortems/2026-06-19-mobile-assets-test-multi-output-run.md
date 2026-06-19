# 2026-06-19 Mobile Assets Test Multi Output Run

## Summary
The latest mobile `ASSETS_TEST` run stayed in `working` because self-contained formula recovery treated completed AI jobs as active and multi-output recovery/materialization still assumed a single output cell. The fix makes runtime AI dependency checks ignore completed jobs, resets all `eval-output-source-*` steps during external recovery, and materializes each output into its declared runtime cell.

## Trigger
A production mobile run for `ASSETS_TEST` stayed at `await-external` after its text, image, and website AI jobs had completed.

## Impact
Mobile users saw a long-running automation instead of the completed scenario, image, and website outputs. The worker also looped repeated `B2` AI requests for the same virtual formula run until the stale active job was cancelled.

## Root Cause
`imports/api/sheets/index.js` checked for any job with the same runtime formula queue identity, including `completed` jobs, and then reported the dependency as pending. Separately, `resumeRunFromExternalSuccess` in `imports/api/virtual-formulas/index.js` reset only the literal `eval-output-source` step, leaving `eval-output-source-2` and `eval-output-source-3` with stale pending attachment outputs. The evaluator also returned the first declared `runtimeOutput` for every output step, so materialization collapsed multiple outputs into the invocation root cell.

## Fix
The runtime AI queue check now considers only active job statuses and skips dependencies already present in `appliedAIResultsByCell`. External success recovery now resets every `eval-output-source-*` step. Runtime cell evaluation now returns the `runtimeOutput` matching the evaluated target cell, and result patch fallback writes multi-output values to the declared runtime output cells.

## Verification
- `node --check imports/api/sheets/index.js`
- `node --check imports/api/virtual-formulas/index.js`
- `node --test tests/virtual-formula-ai-queue-snapshot.test.mjs tests/virtual-formula-revisions.test.mjs tests/reference-runtime-formula-benchmarks.test.mjs`
- Production deploy via `ops/deploy.sh up`; `metacells-search-1` stayed up and healthy without rebuild.
- Reprocessed production run `c3a4c4c2eddd054940dd0657`; final status is `completed` and `resultPatch.cells` contains `sheet-1:I2`, `sheet-1:H3`, and `sheet-1:H4`.

## Follow-Ups
Add a direct regression test for multi-output self-contained formula recovery that covers suffixed eval steps and result patch keys.

## 2026-06-19 Follow-Up: Completed Media Job Reconcile
The later `ASSETS_TEST` run `768ea33dd48318ab4ae64516` still stayed in `waiting` after its `ai.generate_image` and `ai.request_chat` website jobs completed. The waiting run depended on a pending attachment cell, but the virtual-formula reconcile path only checked already-materialized workbook attachments and producer job failures.

`virtualFormulas.reconcileRun` now asks the sheet runtime to reconcile pending attachment jobs for the target output cell before deciding that the run is still waiting. This reuses the existing completed-media-job recovery path, updates the runtime workbook from completed image/video jobs, then resumes the virtual formula run through the normal external-success flow.

## Search Terms
ASSETS_TEST, mobile automation working, virtual formula await-external, eval-output-source-2, appliedAIResultsByCell, runtimeOutputs, resultPatch, self-contained formula, completed media job reconcile, pending attachment recovery
