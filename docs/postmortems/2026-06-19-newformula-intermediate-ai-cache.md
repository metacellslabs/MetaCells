# 2026-06-19 NEWFORMULA Intermediate AI Cache

## Summary
Runtime `NEWFORMULA` invocations could reuse cached computed/display values from intermediate formula cells inside the definition instead of recalculating those intermediates with the invocation input overrides. AI prompt preparation now disables cached-display shortcuts when virtual formula overrides are active, and queued AI payload rebuilds reconstruct the same overrides for internal output cells.

## Trigger
A workbook defined a reusable formula from an example input and output. The output depended on intermediate AI cells derived from the example input. Invoking the formula with a different row input produced output that still reflected the example intermediate AI result.

## Impact
Workbook runtime formulas could produce mixed or stale AI prompts when the definition output referenced intermediate cells such as `B2` or `H2` that were supposed to recompute from the invocation argument. This affected runtime `NEWFORMULA` invocations and worker-side AI job payload preparation.

## Root Cause
`FormulaEngine.prepareAIPrompt(...)` set `aiPromptPreferDisplay: true` for mention resolution. That made references inside AI prompts prefer resolved cached computed/display values before evaluating the cell source. In a virtual formula invocation, declared inputs are represented by `virtualFormulaOverrides`, so dependent intermediate cells must be evaluated against those overrides instead of reading their cached workbook result.

The worker-side queued AI payload builder also only reconstructed virtual formula overrides when the queued source cell itself was the invocation cell. For internal output cells, the queued source is the definition output cell, so the builder needed to use `queueMeta.virtualFormula` to recover the definition and invocation args.

## Fix
Prompt preparation now sets `aiPromptPreferDisplay` to `false` whenever `virtualFormulaOverrides` are present, forcing intermediate references to evaluate from source under the invocation context. The AI queue payload builder now reconstructs runtime virtual formula overrides from `queueMeta.virtualFormula.definitionName`/definition cell and `queueMeta.virtualFormula.args` when rebuilding internal output-cell prompts.

## Verification
- `./node_modules/.bin/node --check imports/api/ai/index.js`
- `./node_modules/.bin/node --check imports/engine/formula-engine/ai-methods.js`
- `./node_modules/.bin/node --test tests/formula-engine-errors.test.mjs`
- `./node_modules/.bin/node --test tests/ai-job-skip.test.mjs`

## Follow-Ups
Deploy the fix before rerunning affected production workbook cells. Existing stale outputs may need a manual refresh because the fix changes future prompt preparation and queued AI payload rebuilding.

## Search Terms
NEWFORMULA, runtime formula, virtualFormulaOverrides, aiPromptPreferDisplay, prepareAIPrompt, intermediate AI cell, cached display value, queueMeta.virtualFormula, buildQueuedPayload
