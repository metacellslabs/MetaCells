---
sidebar_position: 34
---

# Formulas

Formulas start with `=`.

Use formulas when the workflow needs structure, repeatability, files, approvals, schedules, or channels.

For layered formulas that combine refs, ranges, generated files, review gates, schedules, retrieval, and packages, see [Advanced Formulas](./advanced-formulas.md).

## Basic Pattern

```text
=FORMULA(argument1, argument2)
```

Example:

```text
=XLS("weekly-report.xlsx", @A1:D12)
```

## Calculation Formulas

Use calculation formulas for deterministic spreadsheet work:

```text
=SUM(B2:B12)
```

```text
=AVERAGE(C2:C12)
```

```text
=XLOOKUP(@AccountId, A2:A50, D2:D50, "Not found")
```

## AI Workflow Formulas

Use workflow formulas when the AI step should be reusable or auditable.

For detailed `PERSON`, `BRAINSTORM`, `CONFIRM`, and `INTERACT` cases, read [AI Operator Formulas](../app-help-reference/ai-operator-formulas.md).

```text
=PERSON("A careful finance reviewer", @finance_policy)
```

```text
=BRAINSTORM("Find risks in this renewal", @account_notes, @reviewers, "rounds=2")
```

## File Formulas

Create generated files from workbook content:

```text
=DOCX("decision-brief.docx", @DecisionBrief)
```

```text
=PDF("summary.pdf", @ReportText)
```

```text
=XLS("triage.xlsx", @A1:E20)
```

## Review Formulas

Ask a person before using an output:

```text
=CONFIRM("Approve this reply?", @DraftReply, "", "Approve reply")
```

Use review formulas before external sends, public publishing, destructive actions, or record updates.

[Подробнее >>](../app-help-reference/ai-operator-formulas.md#confirm)

## Schedule Formulas

Register a future run:

```text
=RUN_AT("2026-06-01 09:00", @WeeklyBrief)
```

```text
=RUN_ON("monday 09:00", @PipelineReview)
```

## Interactive Formula

Use `INTERACT` when a result needs chat-style review before final output:

```text
=INTERACT("SUMMARIZE(@Transcript)", "Ask the user to approve unclear claims")
```

[Подробнее >>](../app-help-reference/ai-operator-formulas.md#interact)

## Runtime Formula

Use `NEWFORMULA` when a working workflow should become reusable:

```text
=NEWFORMULA("support_review_pack", @customer_notes, [@draft_reply,@escalation_note])
```

See [NEWFORMULA](./newformula.md) for inputs, outputs, runs, reports, mobile use, and publishing rules.

## More Reference

See [App Help Reference](../app-help-reference.md) for the current in-app formula list.
