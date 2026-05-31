# 2026-05-30 Manual Run AI Running Status

## Summary
Manual AI text cells could show `Run` and `AI running` at the same time after an upstream dependency changed. The fix makes manual-run display override stale/running status text with the assembled prompt whenever the persisted cell value is still the manual-run placeholder.

## Trigger
Workbook `e4c010c845fad469b46cecdf`, cell `K16`, depended on `K14`. After changing `K14`, `K16` entered pending manual state with `displayValue` and `value` set to `(manual: click Update)`, but the rendered DOM showed `AI running` next to the manual `Run` button.

## Impact
Workbook users could not tell whether the manual AI cell was waiting for an explicit run or already running. The issue affected manual AI text cells whose runtime status classification produced `AI running` before manual-run UI projection finished.

## Root Cause
`buildCellRenderModel` replaced pending AI formula display text with `runStatus.title` before computing `manualRunControl`. The later manual-run override only checked the already-mutated `displayValue`, so it missed cases where the stored display/computed value still held the manual-run placeholder.

## Fix
`buildCellRenderModel` now checks stored display and computed values as well as the current display value. When a text manual-run control is visible and any persisted value is the manual-run placeholder, the model renders the assembled visible prompt and clears the system-message display flag.

## Verification
- `node --test tests/manual-run-controls-runtime.test.mjs`
- `node --test tests/attachment-render-runtime.test.mjs`
- Rebuilt and restarted local dev with `node scripts/dev-watch.mjs --postgres`; the generated client bundle contains the manual-run override.

MCP cell-state recheck against the restarted local server was blocked because debug auth was not configured on that dev-watch process.

## Follow-Ups
None.

## Search Terms
manual mode, Run, AI running, manual-run control, K16, K14, buildCellRenderModel, getManualRunControlState, visible prompt, manual-run placeholder
