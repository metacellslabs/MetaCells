# 2026-06-15 AI Text Cell Supersede Loop

## Summary

Production `=person(...)` cells repeatedly created and cancelled `ai.request_chat` jobs for the same source cells. The fix makes exact AI chat jobs reusable before same-cell cancellation and prevents skipped preflight completions from being reused as provider answers.

## Trigger

A read-only production inspection of workbook `9df76fa148ae6eeeac444dc4` showed `B7:B14` stuck across `stale`, `error`, and `(empty response)` runtime states while worker logs showed successful OpenAI responses.

## Impact

Text AI formula cells could remain visibly errored or empty even after provider responses completed. Repeated compute calls could also waste worker capacity by superseding active jobs for the same cell and payload.

## Root Cause

`imports/api/ai/index.js` treated same-cell newer jobs as superseding without first distinguishing exact same-payload jobs. `enqueueAIChatRequestJob` cancelled active same-cell jobs before checking for a reusable completed exact dedupe result. Preflight skip results such as `skip_superseded` and `waiting_dependencies` were stored as completed AI jobs without a `skipped`/`anomaly` marker, so later dedupe could interpret empty skipped completions as valid provider output.

## Fix

AI chat job supersede logic now requires a different run identity: different dedupe key or newer source version. Exact active and completed jobs are reused before broad same-cell cancellation. Skipped preflight completions are marked and treated as invalid completed AI results for future reuse.

## Verification

- `node --test tests/ai-job-skip.test.mjs`
- `node --test tests/job-runtime-stale-token.test.mjs`
- `node --test tests/compute-runtime-target-patch.test.mjs`
- `node --test tests/runtime-workbook-merge.test.mjs`
- `node --test tests/person-formula.test.mjs`
- `node --test tests/ai-service-queue-meta.test.mjs`
- `node --test tests/brainstorm-formula.test.mjs`

## Follow-Ups

After deployment, verify the affected workbook by recomputing `B7:B14` and checking that new jobs converge instead of producing repeated `Superseded by newer AI job` results.

## Search Terms

AI jobs, ai.request_chat, PERSON formula, Superseded by newer AI job, Timed out waiting for job, empty response, queueIdentity, dedupeKey, sourceVersion, computeGrid, runtimeWorkbook
