# 2026-06-29 AI Supersede Spill Propagation

## Summary
Production workbook `4621ac924e8e7675733e3b22` had an AI list cell with a persisted `#AI_ERROR: Superseded by newer AI job for the same source cell` result. The failed result spilled into generated downstream cells and was then treated as normal resolved input by later AI prompts.

## Trigger
Read-only production inspection of `https://app.metacells.dev/metacell/4621ac924e8e7675733e3b22` with cell-state MCP and debug-token browser inspection.

## Impact
The workbook showed a bad competitor-analysis chain:

- `B18` was an AI list cell in `error` state with the superseded-job message.
- `B19` was a generated spill cell from `B18` whose raw/source text contained the `#AI_ERROR` message while its state was `resolved`.
- `E19`, `B26`, `B27`, and `B28` consumed the error spill through normal dependency signatures.
- `B27` also referenced empty `B17`, producing `Params: @B17 are empty`; `B28` stayed pending while waiting for `B27`.

## Root Cause
The persisted workbook state matches the older AI job supersede-loop class: repeated compute could cancel an active same-cell AI job before exact active/completed job reuse, causing `skip_superseded`/superseded messages to become workbook runtime outputs. Once that happened, generated spill cells copied the error text as ordinary raw/resolved cell content, so downstream dependency collection could not distinguish a valid generated row from an error projection.

Current code already records the architectural invariant from `docs/architecture/2026-06-15-ai-cell-job-dedupe-run-contract.md`: exact same-payload jobs must be reused before broad same-cell cancellation, and skipped preflight completions must not be reused as provider results. This inspected workbook still contains stale bad output from the old failure mode or from a run that needs explicit recompute.

## Fix
No runtime fix was made in this session. The remediation for this workbook is to clear or recompute `B18` and its generated spill range, then recompute downstream cells after providing or removing the empty `B17` dependency.

For this class of errors, keep these architecture rules:

- AI job identity is `queueIdentity`/dedupe key plus source version; same identity means reuse, not cancellation.
- `skip_superseded` and `waiting_dependencies` are control states, not provider results.
- Generated spill cells should not turn `#AI_ERROR` source output into healthy resolved downstream inputs.
- Empty referenced cells should produce explicit validation failures rather than indefinite pending states.

## Verification
- `get_cell_state_mcp_status` reached `https://app.metacells.dev` with production debug auth.
- `get_cell_state` inspected `B18`, `B19`, `B26`, `B27`, and `B28`.
- A read-only Puppeteer/debug-token inspection enumerated `sheet-1` populated cells and found the error/pending cluster.
- No tests were run because no runtime code was changed.

## Follow-Ups
- Add a targeted repair path or operator runbook for clearing stale AI error spill cells and recomputing dependent ranges.
- Consider a regression test that ensures list/table spill projection does not mark generated cells containing `#AI_ERROR` as healthy resolved inputs.
- Consider surfacing empty required mentions such as `@B17` as terminal validation errors instead of long-lived pending cells.

## Search Terms
AI jobs, ai.request_chat, Superseded by newer AI job, skip_superseded, generated spill, AI list spill, B18, B19, B27, B28, queueIdentity, dedupeKey, sourceVersion
