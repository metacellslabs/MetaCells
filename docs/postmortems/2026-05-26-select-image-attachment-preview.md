# 2026-05-26 SELECT Image Attachment Preview

## Summary
SELECT cells whose selected value was an image attachment rendered as the standard attachment preview instead of a dropdown control. The render model now resolves SELECT controls before attachment previews so image/file/artifact values remain selectable.

## Trigger
A workbook cell `H2` with `=select(@range_with_ai_generated_images)` displayed an image artifact preview and could not be clicked to choose another option.

## Impact
Workbook UI SELECT cells backed by generated images, files, media, or artifacts could lose their dropdown interaction and behave like regular attachment cells.

## Root Cause
`imports/ui/metacell/runtime/cell-render-model.js` resolved renderable attachments before SELECT controls. When the computed SELECT value was an `__ATTACHMENT__:` payload, `attachment` became truthy and the SELECT detection path was skipped.

## Fix
Moved SELECT control resolution ahead of attachment resolution. If a cell has SELECT display metadata or can rebuild SELECT metadata from its formula, the render model suppresses attachment preview rendering for that SELECT cell.

## Verification
Added a regression test covering a SELECT formula whose selected value is an image attachment and whose stored display is the image filename. Ran:

- `node --check imports/ui/metacell/runtime/cell-render-model.js`
- `node --test tests/select-formula-runtime.test.mjs tests/report-linked-input-runtime.test.mjs`
- `npm run build:frontend`

Direct browser verification of the provided local workbook was blocked by the sign-in screen in the MCP browser session.

## Follow-Ups
None.

## Search Terms
SELECT, select, image attachment, artifact preview, dropdown, cell-render-model, has-select-control, __ATTACHMENT__, __SELECT__
