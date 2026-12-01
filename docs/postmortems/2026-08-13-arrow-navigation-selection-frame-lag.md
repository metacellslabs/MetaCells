# 2026-08-13 Arrow Navigation Selection-Frame Lag

## Summary

During sustained Arrow Down navigation, scrolling and row values kept up, but the black active-cell frame could remain on an older row and jump to the current cell only after key repeat stopped.

## Timeline

- Detection: long downward key repeat occasionally left the selection frame visually above the actual active cell.
- Investigation: the navigation fast path changed `app.activeInput` before the normal focus handler ran, while the React selection overlay waited for a coalesced UI snapshot.
- Fix: synchronize active identity, the one DOM active marker, and the existing overlay geometry in the navigation fast path; retain React reconciliation as the settled authority.
- Verification: sampled every step in a 100-transition Arrow Down run on the affected local workbook.

## Root Cause

The navigation renderer directly assigned the next input to `app.activeInput`. The later focus handler therefore removed `active-cell` from the new cell instead of the previous cell, allowing stale active markers to survive. Separately, the visible black frame is a React overlay whose geometry is published through `requestAnimationFrame`. Under continuous keyboard input, that coalesced publication could trail the synchronous logical cursor and only catch up after the burst.

## Fix

- Remove `active-cell` from the previous input before changing active identity, then add it to the target cell.
- Update the selection model synchronously so subsequent snapshots use the correct cell id.
- Move the already-mounted active selection overlay and fill handle directly to the target cell geometry on every navigation step.
- Keep the normal focus handler and React UI snapshot path unchanged as the authoritative full-state reconciliation after the immediate presentation update.

## Verification

- `node --test tests/viewport-render-runtime.test.mjs tests/grid-cell-focus-runtime.test.mjs` — 13 tests passed.
- `npm run build:frontend` — passed.
- Browser verification completed 100 consecutive Arrow Down transitions, ending at `A102`. On every sampled step, the overlay id matched the sole DOM `active-cell`, and the overlay top edge matched the active cell geometry.
- The navigation window remained bounded at 34 mounted rows; observed control round trips averaged 56 ms with p95 72 ms and max 75 ms while each step also performed a diagnostic DOM sample.

## Follow-Up

Add the active-overlay identity and geometry assertions to the planned automated browser performance fixture so future selection rendering changes cannot reintroduce key-repeat lag.

## Secret Hygiene

The document contains no credentials, private payloads, or workbook cell contents.
