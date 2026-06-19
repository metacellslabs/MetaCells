# 2026-06-19 Virtual Formula Revisions

## Context
Exported `NEWFORMULA` packages previously stored the latest package shape directly on the definition record. Re-exporting a formula could overwrite the behavior that installed formulas and in-flight runs implicitly resolved by name/definition id. This made it hard to make formulas self-contained, because the runtime had no stable package revision to execute.

## Decision
Virtual formula definitions now carry append-only revision metadata. Each package save/import computes a stable revision id from execution-affecting package content, records `latestRevisionId`, and appends a revision history entry when content changes. Installations default to `updatePolicy: "pinned"` and store `installedRevisionId`; runs store `packageRevisionId`, `formulaVersion`, and `snapshotFormatVersion`.

The runtime invariant is that a run is bound to the package revision resolved at run creation. Future portable workbook snapshots and isolated execution must use that revision binding rather than resolving "latest by name" after the run has started.

Exported runtime packages now carry `definition.selfContained` and `definition.defaults.portableWorkbookSnapshot`. The snapshot is the frozen workbook fragment for the formula package: cells are role-tagged as `input`, `definition`, `derived`, `resource`, or `output`; named refs, channels, attachment dependencies, tabs, output refs, and snapshot warnings travel with the package. `displayPreview` is debug/UI data only; formula source and cell metadata are the execution contract.

Queued AI work created inside a self-contained formula run must also carry the same revision binding, portable snapshot, invocation args, and resolved input overrides. The worker builds its prompt from that portable snapshot and should hard-fail if a self-contained queued job has no snapshot.

## Consequences
Self-contained formula execution should not preserve legacy workbook-bound behavior as a runtime compatibility requirement. Packages without a concrete revision and `portableWorkbookSnapshot` are migration inputs, not the target execution format; users should re-export them before relying on self-contained execution. The isolated runner should hard-fail missing snapshots instead of silently falling back to `sourceWorkbookId`.

The first implementation keeps revision history on the definition record to avoid introducing storage migration work before the snapshot runner exists. A later storage split can move full snapshot payloads into `VirtualFormulaRevisions` without changing the run/install binding contract.

`sourceWorkbookId` remains provenance/debug metadata. It must not become the execution source for self-contained packages once `portableWorkbookSnapshot` execution is enabled.

## Verification
- `./node_modules/.bin/node --check imports/api/virtual-formulas/index.js`
- `./node_modules/.bin/node --check imports/api/sheets/index.js`
- Focused virtual-formula tests covering revision history and run revision binding.
