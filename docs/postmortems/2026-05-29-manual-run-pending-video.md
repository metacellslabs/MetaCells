# 2026-05-29 Manual Run Pending Video

## Summary
Manual mode could show generated media cells with misleading file UI. A cell could render a pending generated image or video attachment as if a file already existed, or show a running status and a `Run` button at the same time.

## Trigger
A workbook opened at `http://localhost:3401/metacell/e4c010c845fad469b46cecdf` on the `Manual mode` sheet showed cell `P5` with confusing generated-video state. Before image or video generation starts, the UI should show only a media intent icon and `Run`, not a paperclip, file name, or fake pending file status.

## Impact
Workbook users could not tell whether the cell was already running, waiting for a manual action, or had produced a file. The issue affected the web workbook UI for pending generated media formulas in manual AI mode.

## Root Cause
`imports/ui/metacell/runtime/manual-run-controls-runtime.js` treated every `pending` formula cell in manual mode as needing a manual run. Pending generated attachments use the same cell state while the media job is actively running, so the manual control did not distinguish manual-waiting cells from active generated-attachment cells. The attachment renderer also displayed manual-waiting generated media placeholders like real attachments, including predicted file names.

## Fix
Manual run detection now only treats `pending` as runnable when the display, error text, or generated attachment `statusText` contains a manual-waiting message. Active pending generated attachments suppress the manual run control, while manual-waiting generated image and video attachments show `Run`. The renderer displays manual-waiting generated media as compact image/video intent icons without a paperclip, file name, status line, or attachment tooltip.

## Verification
Ran:

```bash
node --test tests/manual-run-controls-runtime.test.mjs
node --test tests/action-formula-runtime-display.test.mjs tests/attachment-render-runtime.test.mjs
node --test --test-name-pattern "manual video waits" tests/compute-runtime-target-patch.test.mjs
curl -I http://localhost:3401/metacell/e4c010c845fad469b46cecdf
```

The local server answered HTTP 200. MCP cell-state verification was blocked because debug auth was not configured for the local `3401` app server.

## Follow-Ups
None.

## Search Terms
manual mode, manual run control, pending generated attachment, manual image wait, manual video wait, media intent icon, Generating image, Generating video, IMAGE formula, VIDEO formula, P5, manual-run-controls-runtime.js, attachment-render-runtime.js
