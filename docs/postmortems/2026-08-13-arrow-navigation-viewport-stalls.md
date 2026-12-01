# 2026-08-13 Arrow Navigation Viewport Stalls

## Summary

Arrow-key navigation in a 500 × 26 workbook paused for roughly 0.6–0.7 seconds when focus crossed a viewport boundary. Navigation now keeps active-cell focus synchronous and defers/coalesces expensive viewport reconciliation until the keyboard burst pauses.

## Trigger

Open a large workbook, select `A1`, and hold Arrow Down far enough for the grid to scroll. Horizontal navigation into a previously pruned column could also stop because the recreated focus proxy was not rebound.

## Impact

Selection felt delayed during sustained keyboard navigation even though the workbook DOM was bounded. Large browser-driven scroll jumps caused several rows to materialize and render together, and a restored but unbound proxy could make the next arrow appear ignored.

## Root Cause

- Every scroll frame swept all logical rows, refreshed the mounted-input registry twice, and rebuilt the 13,000-entry logical cell-id list even though grid dimensions had not changed.
- Viewport rendering rebuilt render models and layout for cells that already had current render signatures.
- Native focus scrolling centered boundary cells, turning a small movement into a multi-row viewport jump.
- Scroll reconciliation could run in the middle of a key-repeat burst.
- Proxies recreated after horizontal pruning were not always rebound before receiving focus.
- Active-cell selection published redundant immediate UI snapshots.

## Fix

- Preserve `app.cellIds` during viewport-only changes and update `app.inputs` / `app.inputById` incrementally.
- Skip stable rendered cells and bind events only for added or restored inputs.
- Focus with `preventScroll`, then minimally reveal the target with nearest-edge scrolling.
- Debounce full viewport reconciliation and defer an already scheduled sweep on every arrow movement.
- Render and bind a pruned target before focus moves to it.
- Coalesce active-cell UI publication into the next animation frame.

## Verification

- `node --test tests/grid-cell-focus-runtime.test.mjs tests/grid-virtualization-runtime.test.mjs tests/viewport-render-runtime.test.mjs tests/keyboard-shortcuts-runtime.test.mjs tests/keyboard-focus-proxy-runtime.test.mjs tests/selection-runtime.test.mjs`
- `npm run check`
- `npm run build:frontend`
- Browser navigation on the 500 × 26 workbook completed `A1 → Z1 → A1 → A46 → A1`. Observed averages were approximately 31 ms right, 29 ms left, 42 ms down, and 46 ms up. The final viewport held 34 mounted rows, 884 cell inputs, and about 9,500 DOM elements.

## Follow-Ups

Add a browser performance fixture with budgets for repeated arrow navigation, post-burst reconciliation time, mounted row count, and restored-proxy continuity.

## Search Terms

arrow navigation, key repeat, viewport reconciliation, focus proxy, preventScroll, scrollIntoView nearest, mounted input registry, viewport debounce, grid virtualization
