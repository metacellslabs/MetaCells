# 2026-06-30 AI Result Runtime Application Contract

## Context

Production workbook `4621ac924e8e7675733e3b22` repeatedly showed completed AI
jobs whose provider result was not visible in the workbook runtime. The visible
symptoms moved between cells (`B2`, `B3`, `B18`, `B26:B30`) because AI job
completion, workbook compute snapshots, generated spills, and long text payload
refs all had partial ownership of the same computed value.

The failed assumption was that an async AI result could be mixed into a full
workbook compute snapshot and then considered applied when the job completed.
That allowed stale snapshots, `skip_resolved`, payload refs, or concurrent source
cell jobs to leave old runtime values while the job history said
`completed/provider_fetch/appliedToSheet=true`.

## Decision

An AI job result is not applied until a cell-scoped runtime patch for its source
cell has been persisted and verified from the stored workbook. ASK results patch
only the source cell. LIST/TABLE results patch the source cell plus the generated
spill cells for that source. Downstream compute runs after the source result is
authoritative, not as the mechanism that decides whether the source result was
applied.

Runtime freshness for AI reuse must include the source cell token and dependency
fingerprint. A resolved runtime value is reusable only when source version,
dependency signature, and prepared prompt/cache identity match the current run.
Control outcomes such as superseded, waiting dependencies, stale apply, and
missing result metadata are not provider results.

## Consequences

Background AI workers must fail or retry when the source result cannot be
persisted; they must not mark the job as a successful applied provider result.
Full workbook compute snapshots can still recompute downstream cells, but they
must not be the source-of-truth write path for AI provider output.

Long text payload refs remain a compatibility risk. Existing workbooks can carry
owner-based refs that point to old payload entries, so AI result patches must
clear or replace stale refs before verification. A future migration should make
computed text payload refs immutable or content-versioned.

## Verification

Focused regression checks cover dependency-token stale detection, runtime
revision conflict guarding, and stale payload-ref clearing on computed value
replacement. The production workbook must also be verified end-to-end after
deploy: change `B1`, wait for completion, and confirm the relevant AI source
cells have one current provider job and hydrated runtime values matching their
latest job result.
