# 2026-05-29 Manual Run Started Media Status

## Summary
Manual generated media cells could keep showing the pre-run `manual_wait` UI after the user clicked `Run`, even though the AI media request had started. The fix makes started generated attachments use `generating` while preserving `manual_wait` before a request is actually sent.

## Trigger
Cell `P5` in `http://localhost:3401/metacell/e4c010c845fad469b46cecdf` contained `=video("jumping cat")`. After clicking `Run`, MCP cell-state still showed `artifactStatus: "manual_wait"` and the cell UI still said the video would be generated after Run.

## Impact
Workbook users could not tell whether a manual media formula had accepted the click, was running, or still needed action. The issue affected generated image, video, audio, and website placeholders in manual AI mode.

## Root Cause
`imports/ui/metacell/runtime/ai-service.js` selected the pending generated attachment status only from AI mode. In manual mode it always produced `manual_wait`, even when `manualTrigger` or `forceRefresh` meant a request was being sent.

## Fix
Pending generated attachment status now depends on whether a request is actually being sent. Manual mode without a request still returns `manual_wait`; manual run and forced refresh paths return `generating`.

## Verification
Ran:

```bash
node --test tests/ai-service-queue-meta.test.mjs
node --test tests/attachment-render-runtime.test.mjs
```

Restarted `npm run local` on `http://localhost:3401` and checked `P5` with MCP cell-state. The cell resolved to `jumping-cat.mp4` with stored video and thumbnail artifacts.

## Follow-Ups
None.

## Search Terms
manual mode, Run, manual_wait, generating, generated media, VIDEO formula, IMAGE formula, AUDIO formula, WEBSITE formula, P5, ai-service.js, artifactStatus
