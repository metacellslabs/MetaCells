# 2026-05-29 AI Job Repeat Log Storm

## Summary
Production runtime history showed a large backlog of redundant AI media jobs and job logs. The fix stops completed dedupe hits from creating persisted `job_logs`, reuses existing media configuration failures instead of creating duplicate jobs, and removes full AI result bodies from server logs.

## Trigger
A production read-only inspection of `documents_runtime`, `jobs`, `dead_letter_jobs`, and Docker logs was requested after concern about unnecessary retries in job runs and logs.

## Impact
The app was not actively stuck at inspection time, but runtime storage had grown unnecessarily. The dominant historical signals were repeated `ai.generate_video` failures for the same workbook cells and a large number of `dedupe_hit_completed` log rows for already-completed jobs. Server logs also included full AI result attachment text.

## Root Cause
`enqueueDurableJob` returned completed dedupe jobs but still persisted a `dedupe_hit_completed` log row on every hit. Media enqueue paths handled active and completed jobs, but did not reuse terminal failed jobs caused by non-retryable provider configuration errors such as a missing API key. `logAIResultText` printed full result text to stdout.

## Fix
`imports/api/jobs/index.js` now returns completed dedupe jobs without writing `dedupe_hit_completed` rows. `imports/api/ai/index.js` reuses failed media jobs whose error is a provider configuration failure and reapplies the failure to the sheet cell instead of creating a new job. AI result logs now include only length, hash, and attachment-result metadata.

## Verification
Ran:

- `node --test tests/ai-media-completed-dedupe.test.mjs`
- `node --test tests/ai-media-completed-dedupe.test.mjs tests/image-thumbnail-repair-dedupe.test.mjs`
- `node --test tests/video-formula-prompt.test.mjs`
- `node --check imports/api/ai/index.js`
- `node --check imports/api/jobs/index.js`

`node --test tests/ai-image-provider-selection.test.mjs` still fails in the current dirty checkout because `image description does not call required-key providers without an API key` attempts a provider fetch. That failure appears outside this job-log fix and should be investigated separately before a broad release gate.

## Follow-Ups
Add an operator-approved runtime retention or compaction task for old terminal `job_logs`, `dead_letter_jobs`, and duplicate media configuration-failure jobs. Do not run destructive cleanup against production without a database backup and explicit approval.

## Search Terms
AI jobs, job_logs, dedupe_hit_completed, ai.generate_video, provider_not_configured, missing API key, dead_letter_jobs, documents_runtime, logAIResultText
