# Gemini Veo Legacy Model Selection

Date: 2026-06-20

## Summary

Production workbook `6443fcb5ca264eed206e3cf5` had `=VIDEO(...)` cells failing with `Video provider returned no downloadable video URI` even though the owner settings selected Gemini for video generation.

## Impact

Text and image formulas continued to work, but Gemini Veo video formulas could fail after all retries. Affected cells rendered failed generated-video attachments instead of materialized MP4 artifacts.

## Root Cause

The owner settings selected Gemini video generation, but the saved Gemini Veo capability model was the older `veo-3.0-fast-generate-001`. Current Gemini API video examples use `veo-3.1-fast-generate-preview` or `veo-3.1-generate-preview`. The runtime also emitted a generic no-URI error when the terminal operation response had no extractable video URI.

## Fix

Gemini provider defaults now use the current Veo 3.1 model ids. Runtime settings normalization maps saved `veo-3.0-fast-generate-001` Gemini Veo selections to `veo-3.1-fast-generate-preview`. Gemini Veo video URI extraction also accepts SDK-style `generatedVideos`/`generated_videos` response shapes and reports terminal response shape diagnostics when no URI is found.

## Verification

- `node --check imports/api/settings/index.js imports/api/ai/index.js imports/api/settings/providers/GEMINI.js tests/video-params-inference-prompt.test.mjs`
- `node --test tests/video-params-inference-prompt.test.mjs`
- `node scripts/run-checks.mjs`
- `tsc -p tsconfig.cell-state.json --pretty false`
- `vite build`
- Production deploy rebuilt and restarted `web` and `worker`.
- Production runtime check confirmed owner video provider resolves to Gemini `veo-3.1-fast-generate-preview` with an operator-managed key configured.

## Follow-Up

Existing failed video attachments do not automatically regenerate. Users must click Update or otherwise trigger a fresh generation for the corrected provider model to run.
