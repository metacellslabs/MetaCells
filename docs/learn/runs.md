---
sidebar_position: 44
---

# Runs

A run is one execution of workbook work.

Use runs to understand what happened, what is still waiting, what failed, and what needs human review.

Advanced formulas often create multiple run surfaces: one formula result, one generated artifact, one approval request, and one reusable package run. Keep those cells visible while debugging.

## Run Types

| Run type | What starts it |
| --- | --- |
| Manual AI cell run | User runs or reruns a selected AI cell. |
| Formula run | Formula dependencies change or a formula is refreshed. |
| Effectful formula run | A formula creates files, media, approvals, schedules, or channel actions. |
| Scheduled run | `RUN_AT` or `RUN_ON` registers future work. |
| Mobile run | A mobile operator starts an installed automation. |
| Virtual formula run | A reusable package or [`NEWFORMULA`](./newformula.md) workflow executes with inputs. |

## How To Run Work

Common actions:

- `Cmd/Ctrl+K`: run the active manual AI update.
- `Cmd/Ctrl+8`: rerun selected AI cell with refresh.
- Manual mode cells that are waiting for calculation show `Run`; generated AI text, image, and video waits show intent icons before the assembled prompt text, and upstream formula chains show `Run All`.
- Cell Inspector: use `Run` or `Retry` when available.
- Schedule dialog: use `Run now` for an active `RUN_AT` or `RUN_ON` schedule.
- Mobile app: run an installed automation with declared inputs.
- AI Assistant: ask for workbook changes, then inspect the changed cells.

## Run States

Common visible states:

- `...Waiting for...`: the cell is queued or waiting for an upstream dependency.
- `...Asking...`: the app is actively sending or processing a request.
- `pending`: work is registered but not complete.
- `running`: work is in progress.
- `completed`: work finished and output should be available.
- `failed`: work ended with an error.
- `retrying`: background job is retrying.
- `confirmed`: a human approval completed.
- `cancelled`: a human stopped the request.

## Where To Inspect Runs

Use the smallest surface first:

1. Cell display: quick status.
2. Cell Inspector: selected cell run state, value, formula, and retry action.
3. Requests panel: pending `CONFIRM` and `INTERACT` work.
4. Schedule Run History: runs for `RUN_AT` or `RUN_ON`.
5. `/runs` and `/runs/:runId`: runtime execution status pages.
6. Troubleshooting: symptom-based checks.

![Runs monitor showing completed, pending, and failed run states](/img/docs-ui/runs-monitor.png)

## Scheduled Runs

Use `RUN_AT` for a specific date/time:

```text
=RUN_AT("2026-06-01 09:00", @WeeklyBrief)
```

Use `RUN_ON` for a natural-language schedule:

```text
=RUN_ON("monday 09:00", @PipelineReview)
```

The schedule registers future work. It should not hide the workflow logic. Keep the target cell inspectable.

## Approval Runs

Use review gates before risky actions:

```text
=CONFIRM("Approve this report?", @report_pdf, "", "Approve report")
```

```text
=INTERACT("Review @draft_reply", "Ask for clarification before proceeding")
```

Approval state is part of the run story. Check Requests before assuming a workflow is stuck.

## Retry Pattern

When a run fails:

1. Read the visible error.
2. Open Cell Inspector.
3. Check mentions and inputs.
4. Check provider/channel setup if the run used AI or external systems.
5. Retry the cell only after fixing the missing dependency.
6. Use fake data if the workflow sends or publishes externally.

## Good Run Design

- Name inputs.
- Keep target cells visible.
- Keep generated outputs separate from source inputs.
- Add `CONFIRM` before external actions.
- Use schedules only after the manual workflow works.
- Keep mobile runs short and input-driven.
- Record expected output shape in the workbook or report.

## Practice

Use [Example: Run And Retry A Workflow](./example-run-workflow.md).

For reusable runtime packages, use [Example: Package A Workflow With NEWFORMULA](./example-newformula-package.md).
