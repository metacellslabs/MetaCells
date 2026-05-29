# 2026-05-29 Manual Run Pending Video

## Summary
Manual mode could show a generated video cell as both running and runnable. The cell rendered a pending generated video attachment such as `Generating video...` while the manual run overlay still showed `Run`.

## Trigger
A workbook opened at `http://localhost:3401/metacell/e4c010c845fad469b46cecdf` on the `Manual mode` sheet showed cell `P5` with a pending video-generation status and a `Run` button.

## Impact
Workbook users could not tell whether the cell was already running or waiting for a manual action. The issue affected the web workbook UI for pending generated media formulas in manual AI mode.

## Root Cause
`imports/ui/metacell/runtime/manual-run-controls-runtime.js` treated every `pending` formula cell in manual mode as needing a manual run. Pending generated attachments use the same cell state while the media job is actively running, so the manual control did not distinguish manual-waiting cells from active generated-attachment cells.

## Fix
Manual run detection now only treats `pending` as runnable when the display or error text contains a manual-waiting message. Pending generated attachments parsed from the display or computed value suppress the manual run control, while `stale` cells and explicit manual-waiting cells still show the control.

## Verification
Ran:

```bash
node --test tests/manual-run-controls-runtime.test.mjs
node --test tests/action-formula-runtime-display.test.mjs tests/attachment-render-runtime.test.mjs
curl -I http://localhost:3401/metacell/e4c010c845fad469b46cecdf
```

The local server answered HTTP 200. MCP cell-state verification was blocked because debug auth was not configured for the local `3401` app server.

## Follow-Ups
None.

## Search Terms
manual mode, manual run control, pending generated attachment, Generating video, VIDEO formula, P5, manual-run-controls-runtime.js
