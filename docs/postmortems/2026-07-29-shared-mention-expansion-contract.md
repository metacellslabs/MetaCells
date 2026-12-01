# 2026-07-29 Shared Mention Expansion Contract

## Summary

Mention-bearing media formulas failed before provider execution with `EXPLICIT_MENTION_PATTERN is not defined`. Mention replacement now runs through the shared formula dependency parser instead of referencing parser-private regex state.

## Trigger

Compared a resolved text-derived AI cell with an `IMAGE` formula that referenced the same upstream cell. The value formula was able to queue, while the image formula immediately entered runtime error.

## Impact

Raw prompts and formulas such as `IMAGE`, `SPEAK`, and other consumers of `expandResolvableMentionsInTextValue` could fail whenever their input contained an explicit `@cell` or named reference.

## Root Cause

The mention parser refactor moved `EXPLICIT_MENTION_PATTERN` into `imports/lib/formula-dependency-parser.js` and made token collection use that shared module. `expandResolvableMentionsInTextValue` in `imports/engine/formula-engine/mention-methods.js` still referenced the removed module-local constant, leaving an undefined identifier at runtime.

## Fix

- Added `replaceExplicitMentionTokens` to the shared dependency parser. It owns regex cloning and explicit-mention replacement.
- Updated mention expansion to call that parser operation instead of accessing regex state.
- Added a regression that expands an explicit cell mention through `FormulaEngine`.

The formula syntax and persisted workbook format did not change.

## Verification

- Five shared parser and mention-method tests passed.
- Existing IMAGE and SPEAK mention-expansion tests passed.
- The reference runtime formula regression passed all 18 tests.
- An authenticated local browser check confirmed the value formula resolved and the IMAGE formula generated a materialized image with matching client/server state.
- The broader `image-async-continuation` file still has one separate existing failure in AI result persistence; the mention-expansion paths in that run succeeded.

## Follow-Ups

- Repair the independent attachment-continuation result-persistence regression.
- Keep regex state private to `formula-dependency-parser.js`; consumers should use exported parser operations.

## Search Terms

EXPLICIT_MENTION_PATTERN is not defined, replaceExplicitMentionTokens, mention-methods.js, formula-dependency-parser.js, IMAGE mention, expandResolvableMentionsInTextValue
