---
sidebar_position: 49
---

# Example: Run And Retry A Workflow

Goal: run a small AI workflow, inspect status, add approval, and know where to retry.

## Steps

1. Put fake source notes in `A1`.
2. Name `A1` as `source_notes`.
3. In `B1`, set AI prompt mode to `Value`.
4. Enter this prompt:

```text
Summarize @source_notes into facts, risks, and next actions.
```

5. Run the AI cell with `Cmd/Ctrl+K`.
6. Watch the cell state: `...Waiting for...`, `...Asking...`, then output.
7. Open Cell Inspector on `B1` and check the run/value state.
8. If the run failed, fix the missing provider, mention, file, or input, then use `Retry`.
9. Name `B1` as `summary_text`.
10. Add approval in `C1`:

```text
=CONFIRM("Approve this summary?", @summary_text, "", "Approve summary")
```

## Technique

Run one visible step first. Inspect the state before adding schedules, channels, or mobile packaging.

## Next

Read [Runs](./runs.md), [Troubleshooting](./troubleshooting.md), and [Side Panels](./side-panels.md).
