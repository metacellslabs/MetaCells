# 2026-05-28 Workbook Sidebar Container

## Context

Workbook detail surfaces had separate ownership of their right-side layout. The cell inspector and approvals panel used sheet-level sidebars, while the AI Assistant rendered as a floating draggable panel inside the workbook viewport. That made panel behavior diverge and allowed multiple right-side surfaces to compete for the same screen area.

## Decision

Workbook right-side panels share a single workspace sidebar container owned by `SheetPage`. AI Assistant, Requests/Generated Result, and Cell Inspector render as mutually exclusive contents inside that container. The container lives inside the workbook workspace below the formula toolbar, so it does not cover toolbar menus or icons. The workbook viewport should keep grid overlays and in-cell affordances, but it should not own the primary right sidebar.

## Consequences

Future workbook panels that occupy the right edge should register with the shared sidebar flow instead of adding independent fixed or absolute panels. Existing panel state remains owned by the feature that creates it, but `SheetPage` chooses which open panel is active and applies the single sidebar width to the grid/report viewport.

## Verification

- `npm run build:frontend`
- `curl -I http://localhost:3401/app`
