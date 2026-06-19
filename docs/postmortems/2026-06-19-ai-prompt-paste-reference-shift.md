# 2026-06-19 AI Prompt Paste Reference Shift

## Summary
Pasting a copied AI prompt or plain text prompt with cell mentions into multiple destination cells could leave references tied to the original source cell, so each generated formula used the same input. The paste runtime now shifts AI/text mentions per destination cell, matching fill-down and fill-drag behavior.

## Trigger
A user reported that formulas used in `B3:B6` appeared to use the content of `B2` everywhere instead of generating from each row's input.

## Impact
Workbook users copying or pasting AI prompt-style formulas with references such as `@B2` across a range could enqueue or compute prompts against the wrong row input. The issue affected the web app workbook clipboard path and could produce repeated AI outputs.

## Root Cause
`imports/ui/metacell/runtime/drag-clipboard-runtime.js` only shifted pasted references when the raw value started with `=`. It did not apply the same AI formula and plain text mention detection used by fill-down/fill-drag. For a single copied value pasted into a selected range, the paste path also reused one offset for all destinations instead of calculating the offset for each target cell.

## Fix
The paste runtime now uses the same reference-shift predicate as fill behavior for `=`, AI formulas, and `@A1`/`@@A1` text mentions. Single-cell-to-range pastes shift references relative to each destination cell, while multi-cell range pastes shift each copied cell relative to its own source cell.

## Verification
- `./node_modules/.bin/node --test tests/drag-clipboard-runtime.test.mjs`
- `./node_modules/.bin/node --test tests/spreadsheet-shift-references.test.mjs`

The production workbook URL returned `Metacell not found` through the cell-state MCP probe, so verification used deterministic runtime tests rather than live workbook inspection.

## Follow-Ups
Deploy the patch before retesting the reported production workbook. If the workbook already contains copied formulas with stale `@B2` references, those cells may need to be refilled or edited after deployment because the fix affects future paste operations.

## Search Terms
AI formula paste, prompt mention shift, `@B2`, clipboard range paste, fill down, drag-clipboard-runtime, shiftFormulaReferences
