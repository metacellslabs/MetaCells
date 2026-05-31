# 2026-05-30 Formula Bar Blur Dropped Draft

## Summary
Formula bar edits could be lost when the user typed a formula and moved focus away without pressing Enter. The blur handler cancelled the editing session; it now commits the current draft.

## Trigger
User-reported intermittent loss of values for newly entered formulas. The affected path was entering a formula in the formula bar and leaving the field by clicking elsewhere.

## Impact
Workbook UI could drop unsaved formula bar drafts before they reached storage. Enter-key commits still worked, which made the failure appear intermittent.

## Root Cause
`imports/ui/metacell/runtime/formula-bar-runtime.js` handled formula bar `blur` by calling `cancelCellEditing(activeInput, { syncFormula: true })` when focus left the formula bar. That reverted the editing session instead of persisting the typed raw formula.

## Fix
The formula bar blur path now calls `commitFormulaBarValue({ restoreFocus: false })`. Escape still cancels through `suppressFormulaBarBlurCommitOnce`, and focus moves into editor/autocomplete surfaces still keep the draft without committing.

## Verification
Ran:

```bash
node --test tests/editing-input-paste-runtime.test.mjs
node --test tests/cell-ui-projection-runtime.test.mjs tests/editor-overlay-draft-runtime.test.mjs tests/fullscreen-runtime.test.mjs tests/ai-list-spill-runtime.test.mjs
npm run check
npm run build:frontend
```

## Follow-Ups
None.

## Search Terms
formula bar blur, commitFormulaBarValue, cancelCellEditing, unsaved formula draft, dropped formula input, formula-bar-runtime
