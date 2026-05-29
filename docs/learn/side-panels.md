---
sidebar_position: 40
---

# Side Panels

Side panels keep workbook context visible while you inspect, review, or change a workflow.

Use a side panel when the grid should stay open and the user needs detail next to the selected cell or request.

## Panel Types

| Panel | Use it for |
| --- | --- |
| Cell Inspector | Inspect selected cell content, formula, computed value, mentions, attachments, and formula help. |
| Requests | Review `CONFIRM` and `INTERACT` requests without leaving the workbook. |
| Generated Result | Continue an `INTERACT` review thread and approve, proceed, or cancel. |
| AI Assistant | Ask for workbook changes, attach files, and inspect recent tool activity. |
| Formula Tracker | Inspect runtime virtual formulas and package or publish reusable formulas. |

![Cell Inspector side panel showing formula, resolved mentions, and preview actions](/img/docs-ui/side-panels.png)

## Cell Inspector

Use Cell Inspector when a cell is doing more than plain text.

Good targets:

- formula cells
- AI prompt cells
- file cells
- `SELECT` cells
- cells with `@mentions`
- cells with generated artifacts

Use it to answer:

- What is the raw content?
- What formula is running?
- What value is displayed?
- Which mentions are resolved?
- Is the cell attached to a file or generated artifact?

## Requests Panel

Use Requests for human decisions.

It shows pending and archived approvals. It is the right place to review output before an external action.

Typical source formulas:

```text
=CONFIRM("Approve this reply?", @DraftReply, "", "Approve reply")
```

```text
=INTERACT("Review @GeneratedBrief", "Ask the user to confirm unsupported claims")
```

## Generated Result Panel

Use Generated Result for interactive review.

The panel can show:

- source formula
- changed fields
- preview text
- media or artifact preview
- message thread
- proceed or cancel actions

Use it when the user needs to amend AI output instead of accepting it immediately.

## AI Assistant Panel

Use AI Assistant when the user wants workbook edits in plain language.

Examples:

```text
Build a report tab from @source_file and add a review step.
```

```text
Rewrite @draft_prompt so it returns a table with columns: claim, evidence, risk.
```

After assistant changes, inspect the affected cells. Keep repeatable logic in the sheet.

## Formula Tracker Panel

Use Formula Tracker when working with virtual formulas.

Use it to:

- inspect runtime virtual formula entries
- jump to formula cells
- export a formula package
- prepare a Hub publish flow
- import reusable formulas from Hub

## Working Rule

Keep the grid as the source of truth.

Use side panels to inspect, review, and package. Do not let side panel conversation become the only place where workflow logic exists.

## Practice

Use [Example: Inspect And Review With Side Panels](./example-side-panel-review.md).
