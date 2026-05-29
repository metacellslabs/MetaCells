---
sidebar_position: 38
---

# AI Operators

An AI operator is a workbook pattern where AI performs a defined job inside visible boundaries.

The human designs the process. The AI operator executes a step. The human reviews risky output before it leaves the workbook.

## Operator Shape

An AI operator has five parts:

- **Role**: what the operator is responsible for.
- **Inputs**: cells, ranges, files, and channels it may use.
- **Instructions**: visible prompt text and hidden context.
- **Tools**: formulas, file generation, channels, schedules, approvals.
- **Review gate**: human approval before external or risky action.

## Use AI Operators For

- support triage
- customer follow-up drafts
- research extraction
- weekly business briefs
- recruiting interview packs
- content repurposing
- file-to-report workflows
- channel message drafts

## Do Not Use AI Operators For

- unreviewed external sends
- hidden destructive actions
- private data copied into examples
- decisions that require legal, medical, financial, or safety authority without expert review
- workflows where the source context is not visible or inspectable

## Build An AI Operator

1. Name the job in outcome language.
2. Create named input cells.
3. Add visible context with `@mentions`.
4. Add policy or tone with `@@hidden_context` when needed.
5. Generate one clear output shape.
6. Add a review cell.
7. Add an approval formula before any channel action.
8. Test with fake sample data.
9. Package the workflow only after the review path is clear.

## Formula Pattern

Create the draft:

```text
Write a renewal risk brief for @account_notes.
Use @usage_metrics.
@@renewal_policy
Return sections: risk, evidence, next action.
```

Add review:

```text
=INTERACT("Review @renewal_brief", "Ask the user to confirm unsupported claims")
```

Add approval:

```text
=CONFIRM("Approve this customer follow-up?", @reviewed_reply, "", "Approve follow-up")
```

For detailed `BRAINSTORM`, `PERSON`, `CONFIRM`, and `INTERACT` cases, read [AI Operator Formulas](../app-help-reference/ai-operator-formulas.md).

## Operator Roles

| Operator | Inputs | Output | Review |
| --- | --- | --- | --- |
| Support triage operator | support threads | issue table | owner checks urgency |
| Finance brief operator | metrics export | weekly brief | finance lead checks assumptions |
| Recruiting operator | resume and role notes | interview pack | recruiter checks fairness and relevance |
| Content operator | transcript and brand notes | draft posts | editor approves public copy |
| Customer success operator | notes and usage | renewal risk brief | CSM approves follow-up |

## Mentioning In Operators

Use mentions deliberately:

- `@request` for visible user input.
- `@A1:D20` for table context.
- `@source_file` for uploaded file content.
- `@@policy` for hidden AI context.
- `_@source_file` for raw file metadata when a formula needs source details.

The operator should not depend on context that a reviewer cannot inspect.

## Practice

Use [Example: Build And Review An AI Operator](./example-ai-operator-review.md).
