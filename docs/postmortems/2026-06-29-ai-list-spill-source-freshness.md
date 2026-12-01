# 2026-06-29 AI List Spill Source Freshness

## Summary
AI list/table generated spill cells could remain visible and be reused as resolved inputs while their source AI cell was still pending, stale, or waiting on changed dependencies. The same production workbook then exposed queue and cache invariants that could convert skipped/canceled AI work into visible empty results or leave pending placeholders without active jobs.

## Trigger
Workbook `4621ac924e8e7675733e3b22` had `B18` as an AI list source and downstream formulas in `C19:E23` depending on generated rows `B19:B23`. Old generated values persisted from earlier runs and were reused before `B18` finished producing the new list.

## Impact
Workbook compute could produce stale downstream AI prompts or formula outputs for cells that depend on generated spill rows. The affected surface is server workbook compute and any app surface that relies on its runtime patch.

## Root Cause
`canReuseComputedCell(...)` treated any resolved generated cell as reusable solely from the generated cell's own state. It did not check whether the source cell named by `generatedBy` was currently resolved and fresh, so pending/stale AI list sources did not block reuse of their previous spill rows.

The same workbook also exposed two follow-on failure modes. First, legacy runtime snapshots could explicitly store a non-generated AI formula cell as an empty raw runtime cell at the same `sourceVersion`, which let runtime state mask the durable formula source and leave upstream cells stale or pending forever. Second, AI chat retry cooldown logic initially treated canceled retry jobs as reusable; a canceled retry has no worker behind it, so dependent cells could remain pending without active work.

The production incident continued after those fixes because `runtimeWorkbook.aiMode` was not persisted by `buildRuntimeWorkbookSnapshot(...)`, so server runtime snapshots could default back to manual AI mode even when the workbook was auto. Skipped jobs with reasons such as `waiting_dependencies`, `skip_superseded`, or `cancelled` were also returned through synchronous `waitForJobResult(...)` as ordinary completed results. `AIService` parsed those skipped envelopes as empty responses and cached the placeholder. Finally, active-job dedupe was keyed by full prompt hash, so a downstream AI cell could enqueue another provider call for the same source cell/source version while the previous same-cell call was already active but had a slightly different prompt hash.

After switching production text AI to Bedrock/Nova Micro, the same workbook exposed a legacy completed-job reuse problem. A diagnostic `- recalc <timestamp>` suffix in `B1` made strict value-only prompts produce timestamp-like results; older completed jobs also had incomplete `queueMeta` without prompt/source text. Because scalar strings such as `1000` or `$1782751651512` were not classified as invalid for descriptive prompts, `B6` could reuse a stale completed job instead of fetching a fresh ICP description.

## Fix
Generated-cell reuse now also checks the source cell. A generated spill cell is reusable only when its own state is resolved and its source cell is resolved by the shared compute-runtime status rules. Force/manual AI refreshes also deny reuse for generated list/table spill cells until the source finishes. When an AI list/table source waits on dependencies or enters pending compute without a new spill matrix, the runtime clears its old generated rows immediately.

Runtime workbook merging now ignores legacy empty raw snapshots only when they would mask a newer durable formula/AI source. AI chat retry cooldown now reuses only active or failed retry jobs, not canceled ones, so a replacement retry can be enqueued and the cell can settle to a real result or provider error.

Runtime workbook snapshots now preserve `workbook.aiMode`. AI job waiting now returns result metadata to synchronous callers, and skipped/canceled job envelopes are treated as pending/no-result states rather than provider text. `AIService.loadCache(...)` ignores and removes invalid reusable cache values such as `...`, `(empty response)`, `#AI_ERROR`, `Waiting for ... to recompute`, technical object strings, and skipped envelopes. The AI chat queue now reuses an active same-cell job when the source version is the same or newer, even if the prompt hash changed, unless the request is manual, forced, user-triggered, or retrying.

Completed-job and skip-resolved guards now reject timestamp-like scalar artifacts, including currency-prefixed variants, and reject scalar-only results for prompts that clearly expect descriptive/list/analyze text. Legacy completed `ask` jobs that lack prompt/source context are not reusable when their result is scalar-only. Scalar prompts such as percentages or market-size estimates remain allowed to return numeric results.

## Verification
- `node --test tests/ai-list-spill-runtime.test.mjs tests/ai-job-skip.test.mjs tests/compute-pending-attachment-reuse.test.mjs tests/compute-runtime-status.test.mjs`
- `node --test --test-name-pattern 'mergeRuntimeWorkbookIntoDocumentWorkbook' tests/runtime-workbook-merge.test.mjs`
- `/Users/zentelechia/.codex/skills/metacells-runtime-formula-regression/scripts/run.sh`
- `npm run check`
- `npm run typecheck:cell-state`
- `node --test tests/ai-job-skip.test.mjs tests/ai-list-spill-runtime.test.mjs tests/runtime-workbook-merge.test.mjs` mostly passed; one DB-backed runtime merge test could not connect to local Postgres `127.0.0.1:5433`.
- Production workbook `4621ac924e8e7675733e3b22`: no active `ai.request_chat` jobs, no unresolved runtime cells, and no `#AI_ERROR` cells after the final production deploy and recompute. Post-16:05 UTC provider fetches were bounded to the recompute chain (`B27` and `B28` three each; `B10`, `B12`, `B15`, `B26`, `B29`, `B30` one each).
- Production workbook `4621ac924e8e7675733e3b22`: after the scalar-result guard deploy and cleanup, `B1` no longer contains the diagnostic recalc suffix, `B6` is resolved with ICP text instead of `1000`, `B19:E23` is resolved, `B26:B30` is resolved, there are no active `ai.request_chat` jobs, and no `178275...`/`1000` artifacts remain in B/C/D/E/H cells.

## Follow-Ups
Keep production Caddy fallback/Docker DNS recovery in the deploy checklist; after web/worker recreation, a Caddy-only restart may be needed if public routes return fallback while container-local web health is good. Add more integration coverage for durable runtime snapshots that combine auto AI mode, skipped job results, and stored pending placeholders.

## Search Terms
AI list spill, generatedBy, generated cell reuse, source freshness, stale spill, B18, B19, B26, B27, B28, B30, C19:E23, canReuseComputedCell, LISTAI, runtimeWorkbook, aiMode, canceled retry, waiting_dependencies, skip_superseded, skipped envelope, pending cache, same-cell dedupe
