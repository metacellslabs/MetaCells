# 2026-08-13 Viewport-Backed Grid Materialization

## Status

Accepted.

## Context

The workbook model can contain many more cells than a browser should mount. The previous grid treated `app.inputs` and the DOM as the logical cell registry, built every persisted row eagerly, and retained detached `<tr>` elements. A 500 × 26 sheet therefore mounted 13,000 inputs even though only a few dozen rows were visible.

## Decision

Workbook storage and logical cell IDs are authoritative; DOM inputs are only a viewport projection.

- `app.cellIds` covers the full logical grid and formula storage scans cover all persisted cells.
- `app.inputs` contains only currently mounted rows.
- Initial construction and row-capacity growth materialize at most the initial row window; other rows are single-cell height-preserving placeholders.
- The viewport keeps visible rows and columns plus overscan and the active cell. Multi-cell selection state remains logical and must not pin every selected row or column in DOM.
- Offscreen row DOM is destroyed, not cached. Any structural operation that truly needs the full table must call the explicit remount boundary.
- A render pass ends with a cleanup sweep so helper code cannot leave dependency or layout rows mounted outside the window.

## Consequences

- Scrolling rebuilds row DOM from workbook storage; DOM identity outside the viewport is not stable.
- Cell lookup may materialize a requested row, but the next viewport sweep reclaims it when it is not visible or active.
- Formula discovery, uncomputed monitoring, copy/export, and server compute must not infer workbook completeness from `app.inputs`.
- Placeholder rows preserve scroll geometry but do not expose row-header controls until materialized.

## Keyboard Navigation Invariant

- Moving the active cell and focusing its proxy are synchronous; full viewport reconciliation is coalesced until a keyboard-navigation burst pauses.
- The navigation fast path synchronizes logical active-cell identity, the single DOM `active-cell` marker, and the existing selection overlay geometry before focus moves. React UI snapshots remain authoritative after reconciliation, but a coalesced snapshot must not make the visible selection frame lag behind key repeat.
- Focus entering a target that the navigation fast path already activated must not repeat the full active-cell UI synchronization. Formula-bar, dependency, toolbar, floating-action, persisted scroll-position, and React snapshot work is reconciled once after the keyboard burst pauses, including moves that did not cause native scrolling.
- During vertical key repeat, the active row's actually visible horizontal slice receives a lightweight storage-backed preview. Rich rendering and layout remain deferred, but no visible neighbor may stay blank while the cursor moves.
- Navigation-time row materialization must reclaim the farthest mounted rows incrementally. A key-repeat burst must not grow DOM in proportion to the number of rows crossed.
- Focus uses `preventScroll` followed by `scrollIntoView({ block: 'nearest', inline: 'nearest' })` so the browser does not center a target row and force a large materialization jump.
- A viewport-only row change updates `app.inputs` and `app.inputById` incrementally. It must not rebuild the stable logical `app.cellIds` registry.
- A cell restored after row or column pruning must recreate and bind its focus proxy before focus moves to it. Otherwise the next arrow event has no cell-local handler.
- Reconciliation renders only newly materialized or restored cells; cells with a current render signature are not rebuilt during scroll.
- The settling pass treats `app.activeInput` as authoritative, fully renders its visible row slice after row synchronization, and restores nearest-edge focus after wrapped-height changes.

## Alternatives Considered

- Keeping detached full rows was rejected because it reduces paint work but retains nearly all memory.
- Virtualizing only computed cell chrome was rejected because 13,000 inputs and cells still dominated DOM size.
- Paging workbook data was deferred because the current 11.9 MB read payload is a separate transport concern from DOM materialization.

## Verification

- `node --test tests/grid-virtualization-runtime.test.mjs tests/viewport-render-runtime.test.mjs`
- `npm run check`
- `npm run build:frontend`
- Browser verification on the 500-row workbook confirmed 31–45 mounted rows while scrolling and reclamation after returning to the top.
- Mixed arrow navigation reached `A1 → Z1 → A1 → A46 → A1`; average observed control round trips were about 29–46 ms by direction, with no previous 0.6–0.7 second viewport-boundary stalls and 31–48 rows mounted after reconciliation.
- A 60-step uninterrupted Arrow Down run kept the active row and six visible neighbors populated immediately, held 32 rows during the burst, and measured 37 ms p50 / 60 ms p95 / 69 ms max automation round trips. After settling, focus and values remained on the active row and full render signatures were present.
- A follow-up 100-step Arrow Down run kept the overlay cell id, DOM active marker, and cell geometry synchronized on every sampled step, ended at `A102`, and retained a bounded 34-row mounted window.
- After deferring redundant focus-time UI synchronization, the profiled 24-step horizontal run averaged 15.9 ms right and 18.1 ms left, with no active-cell/overlay mismatch; the previous rightward sample averaged 26.8 ms.

## Follow-Up

Add a browser performance fixture and budgets for DOM node count and scroll-window stability. Preserve the storage/DOM boundary when selection, clipboard, resizing, or formula rendering changes.
