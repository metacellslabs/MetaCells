# MetaCells Project Memory Index

Use this index as the starting point for durable project knowledge. Keep entries short and point to canonical documents.

## Core Architecture

- General architecture overview: `docs/architecture.md`
- Runtime event bus: `docs/runtime-event-bus.md`
- Runtime conversation contract: `docs/runtime-conversation-contract.md`
- Workbook runtime patch contract: `docs/workbook-runtime-patch-contract.md`
- Jobs backends and desktop runtime: `docs/jobs-backends-desktop-runtime.md`
- Artifact generation UI lifecycle: `docs/architecture/2026-05-29-artifact-generation-ui-lifecycle.md`
  - Future artifact-generating formulas and runtime flows must separate pre-run intent from materialized files.
  - Manual not-started state shows artifact intent icon + `Run`, without paperclip, predicted file name, preview, or open/download behavior.
  - Dependency chains with upstream manual not-started artifact generation show `Run All` and include upstream targets.
  - Running state shows progress and no `Run`; materialized state is the first state that can show file-like attachment affordances.

## Debugging And Incidents

- Postmortems live in `docs/postmortems/`.
- New error investigations should search postmortems before editing.
- New application-error sessions should add a postmortem at closeout.

## Architecture Decisions

- New architecture decision notes live in `docs/architecture/`.
- For incident-driven architecture corrections, also create or link a postmortem.

## Memory Workflow

- Use `metacells-postmortem` for incident learning.
- Use `metacells-architecture-decision` for new invariants and boundaries.
- Use `metacells-debug-loop` before speculative fixes.
- Use Qdrant as semantic discovery over curated repo notes, not as the source of truth.
