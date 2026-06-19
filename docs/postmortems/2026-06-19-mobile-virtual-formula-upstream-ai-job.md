# 2026-06-19 Mobile Virtual Formula Upstream AI Job

## Summary
Mobile runs of `REEL_SCENARIO_FOR_ROLE` failed or stayed `working` because the exported formula output waited on a chain of internal AI value cells, the portable snapshot initially omitted prompt-mentioned dependencies, compacted AI jobs were not visible to the mobile guard's nested run-id selector, and portable AI continuations did not accumulate prior internal AI results. The runner now performs an enqueue pass for pending upstream AI dependencies, job detection accepts compacted `queueIdentity` records, AI value cells honor `appliedAIResultsByCell`, and virtual formula continuations merge applied results across the internal chain.

## Trigger
Fresh mobile runs for the `reel_scenario_for_role` definition entered `waitingOn: ["ai.request_chat"]`, then the mobile guard marked them failed because no `ai.request_chat` job existed for `payload.queueMeta.virtualFormula.runId`.

## Impact
Mobile automation could fail before the AI provider was called. Older installed definitions were also not self-contained because they had no `defaults.portableWorkbookSnapshot`, so they still depended on source workbook state.

## Root Cause
`evaluateRuntimeVirtualFormulaCell` evaluated the configured output cell and returned a pending invocation when that output was waiting for internal AI cells such as `B2` or `H2`. The export snapshot relied too heavily on dependency signatures, so prompt text mentions such as `@H2` and `@A12:D17` were omitted when signatures were empty. Portable workbooks also defaulted to manual AI mode, and large queued payloads were compacted so the visible job payload retained `queueIdentity` but not `payload.queueMeta.virtualFormula.runId`.

The second failure mode was in continuation state: text `ASK` results inside a self-contained virtual formula were routed through workbook-cell continuation code that requires a persisted workbook cell, but portable internal cells exist only in the snapshot. After bypassing that, the runtime still re-queued earlier AI cells because value-mode AI cells did not short-circuit from `appliedAIResultsByCell`, dependency readiness ignored applied results, and each virtual formula AI continuation replaced the applied-result map with only the latest cell instead of merging it with prior internal cells.

## Fix
`imports/api/sheets/index.js` now includes prompt-mentioned cells and regions in portable snapshots, reconstructs portable workbooks with AI mode set to auto, recursively walks upstream AI dependencies, falls back to accepted durable enqueue for the first dependency whose prompt dependencies are resolved, directly resumes virtual formula text `ASK` continuations, and carries a merged `appliedAIResultsByCell` map through nested virtual formula queue metadata. `imports/engine/formula-engine.js`, `imports/engine/formula-engine/ai-methods.js`, and `imports/engine/formula-engine/mention-methods.js` now treat applied AI value results as resolved and return them during portable evaluation. `server.js` now treats AI jobs with `queueIdentity` containing `:vf:<runId>` as valid run jobs, covering compacted payload records. The production formula was re-exported from `ff3b7ca9b768c28ec5f10755/sheet-1:J2`, producing package revision `sha1:7e4a9741d4984473dc929222de82ad2c6e0fb374` with a complete 34-cell portable snapshot.

## Verification
Ran `node --check` for touched runtime/engine files, focused formula-engine and virtual-formula tests, `scripts/run-reference-runtime-formula-regression.mjs`, `scripts/run-checks.mjs`, Vite production build, `tsc -p tsconfig.cell-state.json`, and `git diff --check`. Deployed to production with `ops/deploy.sh up`, verified `web` healthy, `worker` running, public auth config HTTP 200, production cell-state MCP reachability, and `search` untouched. The latest mobile run `6e3c61e93d680621083282bb` advanced from `waiting` to `completed`, accumulated internal results for `B2,C2,D2,E2,F2,G2,H2,I2`, and produced the final reel scenario output. A stale public Caddy fallback after web recreation was cleared by restarting only `caddy`.

## Follow-Ups
Run one fresh mobile automation from the app without manual resume to confirm the user-facing status no longer flips to failed or remains `working`. Add a deterministic integration test for output cells that wait on internal AI prompt dependency chains, including cumulative `appliedAIResultsByCell` and compacted AI job detection by `queueIdentity`.

## Search Terms
Mobile runtime AI job was not queued, reel_scenario_for_role, REEL_SCENARIO_FOR_ROLE, virtual formulas, portableWorkbookSnapshot, evaluateRuntimeVirtualFormulaCell, appliedAIResultsByCell, ai.request_chat, upstream AI dependency, Waiting for @H2 to recompute
