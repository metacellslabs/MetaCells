# 2026-07-24 Mention Pattern Reference Error

## Summary

Opening the local `Arctic15 Overview` workbook completed successfully, but
mention-bearing AI and media cells failed with
`EXPLICIT_MENTION_PATTERN is not defined`. No code fix was applied during the
verification-only session.

## Trigger

Loaded
`/metacell/78919fdb46785aeaab877d2e/sheet-1` through the authenticated local
cell-state probe against the current checkout.

## Impact

- The workbook page and cell `A1` mounted successfully with the server-push
  connection active.
- The saved runtime contained 32 resolved, 11 error, and 5 pending cells after
  the load.
- `B3:B11`, `B16`, and `E6` failed through the same missing-pattern reference.
- Dependent media/report cells such as `B18:B20` remained pending.
- The workbook UI used the legacy `sheets.computeGrid` path. It made no
  workbook-scoped `/api/v2` request during this verification.

## Root Cause

`imports/engine/formula-engine/mention-methods.js` references
`EXPLICIT_MENTION_PATTERN` in `expandResolvableMentionsInTextValue`, but the
constant is private to `imports/lib/formula-dependency-parser.js` and is neither
exported nor imported by the mention-method module.

## Fix

Not applied. The user requested verification, not an implementation change.

## Verification

- HTTP route returned `200`.
- The headless workbook probe mounted `A1`, reported the correct local URL,
  resolved value, active-cell DOM state, and a connected server-push channel.
- Direct runtime-state inspection confirmed the common error string across all
  11 failed cells.
- Source inspection found the undefined reference in
  `mention-methods.js:288` and the private declaration in
  `formula-dependency-parser.js:7`.

Interactive desktop/mobile screenshots were not available because the session
had no in-app browser target.

## Follow-Ups

- Replace the duplicated regex dependency with an exported parser operation or
  otherwise keep mention expansion behind the shared parser contract.
- Add a regression covering mention expansion in raw AI prompts and
  `IMAGE`/`WEBSITE` formulas.
- Re-open this workbook after the fix and confirm that error cells resolve
  without replaying already completed external effects.

## Search Terms

`EXPLICIT_MENTION_PATTERN is not defined`, `mention-methods.js`,
`formula-dependency-parser.js`, mention expansion, Arctic15 Overview,
`78919fdb46785aeaab877d2e`, `sheets.computeGrid`
