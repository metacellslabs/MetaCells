# 2026-05-29 Manual Media Cache Flicker

## Summary
Manual generated media cells could flicker between a resolved attachment and a `generating` placeholder after the job completed. The fix makes manual generated media formulas reuse the resolved cache during ordinary recomputes and only refresh on an explicit run or forced refresh.

## Trigger
Cells in `http://localhost:3401/metacell/e4c010c845fad469b46cecdf` showed the issue after manual generation:

- `P5` with `=video("jumping cat")`
- `P9` with `=image("for @O3")`

`P9` displayed the resolved image name and a generating image message together, and logs showed repeated accepted result updates.

## Impact
Users could not tell whether a finished generated media cell was stable. Repeated recomputes also risked unnecessary generated media requests and noisy job/result churn.

## Root Cause
`imports/ui/metacell/runtime/ai-service.js` treated all manual mode generated media evaluations as `forceRefresh`. After a result was cached, a normal manual recompute still bypassed the cache and returned a pending generated attachment placeholder, causing the UI to alternate between the cached result and `generating`.

A second path made the flicker broader: `forceRefreshAI` caused server compute to drop explicit `targetCellIds` and evaluate the full workbook. Clicking `Run` on one cell could therefore re-enter unrelated generated media cells. Video and audio formulas also did not short-circuit on `appliedAIResultsByCell`, so applying an async result could evaluate the formula again and start another generation cycle.

A third targeting path remained after the server scope fix: UI Run calls use `reason: manual-ai` with `localMutation: true`. `normalizeComputePolicy` treated that as `changed-closure` even when explicit `targetCellIds` were present, so running `P9` after editing `O3` could still include `P5` in the compute closure.

A fourth loop appeared for connected media cells such as `P9 -> P15`: after a media job completed, the server-side `ai-invalidate` pass forced another AI refresh because it evaluated invalidated cells with `forceRefreshAI: true`. The completed result was applied, then the follow-up invalidation immediately started a new generation.

## Fix
Generated image, video, website, and audio formulas now force refresh only for explicit refresh requests or the service-level refresh flag. Manual mode recomputes reuse the resolved cache after a run.

Server compute now keeps explicit target scope for manual force refreshes. Video and audio formulas now consume final applied attachment results during async result application instead of starting new generation requests.

`normalizeComputePolicy` now treats `manual-ai` like `manual-update`: explicit targets stay `explicit-targets`, otherwise the active sheet is used.

The server `ai-invalidate` pass now reuses applied/cache results instead of force-refreshing AI formulas after a job completion.

## Verification
Ran:

```bash
node --test tests/ai-service-queue-meta.test.mjs
node --test tests/attachment-render-runtime.test.mjs
node --test tests/compute-policy.test.mjs
node --test --test-name-pattern "force refresh stays scoped|applies video attachment|AI invalidation reuses" tests/compute-runtime-target-patch.test.mjs
```

Restarted `npm run local` on `http://localhost:3401` and checked the workbook with MCP cell-state:

- `P5` resolved to `jumping-cat.mp4` with no `Generating video...` UI.
- `P9` resolved to `for-hello-man.png` with no `Generating image...` UI.
- `P4` had no formula or server cell record in the workbook.

After the scoped refresh and result-apply fixes, a restart no longer produced repeated `ai result` log lines, and MCP cell-state showed both `P5` and `P9` resolved with stable attachment UI.

After the `manual-ai` targeting fix, `npm run local` built and restarted successfully. Startup/MCP verification produced normal `sheets.computeGrid` and `sheets.debugCellState` logs only, with no repeated `ai result` loop for `P5`/`P9`.

After the `ai-invalidate` fix, `P5`, `P9`, and downstream `P15` were all resolved in MCP cell-state, and a follow-up log poll showed no repeated `ai result` lines.

## Follow-Ups
Resolved generated attachment records can still carry a stale `artifactStatus` field while `pending` is false. The renderer ignores it today, but normalizing it on result persistence would reduce future ambiguity.

## Search Terms
manual mode, manual-ai, ai-invalidate, generated media, forceRefresh, targetPolicy, explicit-targets, changed-closure, cache, flicker, generating, IMAGE formula, VIDEO formula, P5, P9, P15, ai-service.js
