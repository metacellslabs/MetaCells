# 2026-06-20 Gemini Media Cell Chain

## Summary

Production workbook media cells exposed two separate Gemini media issues. Image generation could save a valid original artifact and then fail the cell because thumbnail decoding threw; Gemini Veo video generation could finish with zero samples and previously hid the provider filter reason.

## Trigger

Manual production inspection of workbook `6443fcb5ca264eed206e3cf5` cells `E8`, `E12`, and `C7`.

## Impact

`=IMAGE(...)` cells could remain failed even after the provider returned binary image data. `=VIDEO(...)` and nested virtual-formula video cells could show only a generic no-downloadable-URI error when Gemini Veo filtered the request.

## Root Cause

`createImageAttachmentThumbnails()` allowed PNG/JPEG decoder exceptions to escape even though thumbnails are optional attachment metadata. The original image artifact was already stored before thumbnail creation, so a post-processing exception incorrectly failed the whole AI job.

Gemini Veo terminal operation responses can return `done=true` with `generateVideoResponse.generatedSamples=[]` and filter metadata such as `raiMediaFilteredReasons`. The previous summary omitted these details.

## Fix

Thumbnail creation now catches decoder and external-tool failures and returns `null`, allowing the original image attachment to materialize without thumbnails.

Gemini Veo request parameters are normalized through a shared helper: supported durations are clamped to `4`, `6`, or `8`, image-to-video requests include `personGeneration: "allow_adult"`, and terminal summaries include filter details when present.

## Verification

- `node --check imports/api/files/image-thumbnail-pipeline.js tests/image-thumbnail-pipeline.test.mjs`
- `node --test tests/image-thumbnail-pipeline.test.mjs`
- `node --check imports/api/ai/index.js tests/video-params-inference-prompt.test.mjs`
- `node --test tests/video-params-inference-prompt.test.mjs`
- `node scripts/run-checks.mjs`
- `tsc -p tsconfig.cell-state.json --pretty false`
- `vite build`
- Production deploy through `./ops/deploy.sh up`
- Production smoke: compose `ps`, container-local `/api/auth/config`, public `https://app.metacells.dev`, and public `/api/auth/config`
- Production MCP cell-state inspection confirmed `E8` resolved after rerun with a stored image artifact.
- Production MCP cell-state inspection confirmed `C4`/`C7` now expose Gemini Veo filter metadata. In the inspected case, Gemini rejected the input because the reference image contained photorealistic children.

## Follow-Ups

- Existing failed image cells do not automatically materialize unless rerun or repaired from already-saved artifacts.
- Formula UX should avoid passing provider-filtered video attachments into nested virtual formulas as if they were valid image/video inputs.

## Search Terms

Gemini Veo, generatedSamples=0, raiMediaFilteredReasons, no downloadable video URI, unrecognised content at end of stream, createImageAttachmentThumbnails, image thumbnails, E8, E12, C7
