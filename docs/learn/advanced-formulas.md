---
sidebar_position: 36
---

# Advanced Formulas

Advanced formulas combine workbook structure, AI work, generated artifacts, review gates, schedules, and reusable packages.

Use them when a workflow needs more than one cell result.

## Core Techniques

| Technique | Use it for | Example |
| --- | --- | --- |
| Named refs | Stable inputs that can move | `@customer_notes` |
| Ranges | Tables and repeated records | `@A2:F30` |
| Ref arrays | Multiple separate inputs or outputs | `[@brief,@policy,@tone]` |
| Error fallback | User-safe output when a lookup or run fails | `=IFERROR(@Draft, "Needs review")` |
| Review gates | Human approval before external use | `=CONFIRM("Approve?", @Draft, "", "Approve")` [Подробнее >>](../app-help-reference/ai-operator-formulas.md#confirm) |
| Interactive runs | Human-in-the-loop refinement | `=INTERACT("Review @Draft", "Ask for missing facts")` [Подробнее >>](../app-help-reference/ai-operator-formulas.md#interact) |
| Schedules | Repeatable future work | `=RUN_ON("monday 09:00", @WeeklyBrief)` |
| Runtime packages | Reusable workflow formulas | `=NEWFORMULA("support_pack", @Input, @Output)` |

## Formula Composition

Build advanced formulas in layers.

1. Put raw input in one cell or range.
2. Give important cells names.
3. Create intermediate results in visible cells.
4. Add review gates near risky outputs.
5. Package stable workflows with `NEWFORMULA`.
6. Schedule only after the manual version works.

Avoid hiding the whole workflow inside one giant formula. It is harder to inspect, retry, publish, and debug.

## Named Refs

Use named refs for important workflow boundaries.

```text
=SET_NAME(A1, "customer_notes")
```

Then formulas can refer to the stable name:

```text
=BRAINSTORM("Find the top support risks", @customer_notes, @reviewers, "rounds=2")
```

Named refs make AI Assistant edits, report inputs, `NEWFORMULA` packages, and Hub exports easier to read.

## Ref Arrays

Use arrays when one formula needs several separate inputs.

```text
=NEWFORMULA("renewal_review", [@AccountNotes,@UsageExport,@ContractTerms], [@RiskScore,@NextSteps,@DraftEmail])
```

Use arrays for outputs when each result has a different job.

Do not use an output array just to split a paragraph. Use separate outputs only when users will inspect, approve, export, or reuse them separately.

## Ranges

Use ranges for tabular work.

```text
=FILTER(A2:F50, F2:F50, "High")
```

```text
=VECLOOKUPS(@KnowledgeBase, @Question, 3, 5)
```

Ranges work best when each row has the same schema. If the range is part of a reusable workflow, name it before packaging.

## Vector Search

Use vector formulas when exact lookup is too brittle.

```text
=VECSEARCH(@KnowledgeBase, @CustomerQuestion)
```

```text
=VECLOOKUPS(@KnowledgeBase, @CustomerQuestion, 3, 5)
```

Good uses:

- find the closest policy paragraph;
- match a lead to a similar case;
- retrieve likely answers from a small table;
- rank rows by semantic similarity.

Keep source tables clean. Vector formulas are retrieval helpers, not a replacement for review.

## File And Artifact Formulas

Use file formulas when the output should be downloaded, previewed, or attached to another workflow.

```text
=DOCX("decision-brief.docx", @DecisionBrief)
```

```text
=PDF("weekly-summary.pdf", @ReportText)
```

```text
=XLS("triage.xlsx", @A1:E20)
```

Generated file cells should usually be followed by a preview or approval step.

```text
=CONFIRM("Approve this PDF?", @weekly_summary_pdf, "", "Approve PDF")
```

## Human Gates

Use `CONFIRM` before:

- sending a channel message;
- publishing content;
- updating an external record;
- using generated files with customers;
- triggering a workflow that costs money or changes state.

Use `INTERACT` when the reviewer may need to ask follow-up questions.

```text
=INTERACT("Review @DraftReply against @Policy", "Ask for missing facts before approving")
```

## Schedules

Use `RUN_AT` for one exact time.

```text
=RUN_AT("2026-06-01 09:00", @BoardBrief)
```

Use `RUN_ON` for a recurring or natural-language schedule.

```text
=RUN_ON("weekday 17:00", @DailyDigest)
```

Schedules should point at a target cell that a user can inspect. Keep the target workflow visible.

## Error Handling

Use `IFERROR` when the user needs a safe fallback.

```text
=IFERROR(VLOOKUP(@AccountId, A2:D50, 4, TRUE), "Account not found")
```

Use visible fallback text that tells the operator what to fix.

Avoid masking errors on cells that trigger sends, writes, or publishing. Review the real error first.

## Safe Advanced Formula Design

- Keep secrets out of cells.
- Keep source data, intermediate outputs, and final outputs separate.
- Use names for important refs.
- Add `CONFIRM` before external action.
- Use `IFERROR` for operator-facing fallbacks, not for hiding broken workflows.
- Inspect runs after changing schedules, files, channels, or runtime packages.
- Package with `NEWFORMULA` only after the workflow shape is stable.

## Related

- [Formulas](./formulas.md)
- [NEWFORMULA](./newformula.md)
- [Runs](./runs.md)
- [Artifacts And Preview](./artifacts-preview.md)
- [Example: Build An Advanced Formula Workflow](./example-advanced-formula-workflow.md)
