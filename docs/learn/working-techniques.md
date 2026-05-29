---
sidebar_position: 32
---

# Working Techniques

## Name Important Inputs

Give important cells names.

Good names:

- `customer_notes`
- `source_file`
- `approval_draft`
- `weekly_metrics`

Then mention them:

```text
@customer_notes
```

Named cells make formulas easier to reuse.

## Keep Stages Visible

Use one area for each stage:

- inputs
- cleanup
- generation
- review
- output

Do not hide important logic in one large prompt.

## Use Small Prompts

Ask for one job per cell.

Good:

```text
Summarize @meeting_notes into decisions, risks, and next actions.
```

Weak:

```text
Analyze everything and make it good.
```

## Put Review Before External Actions

Use review before anything leaves the workbook.

Example:

```text
=CONFIRM("Approve this customer reply?", @DraftReply, "", "Approve reply")
```

Use this before sending, publishing, updating records, deleting data, or spending money.

## Make Outputs Predictable

Tell the cell what shape to return.

Example:

```text
Return a table with columns: account, issue, urgency, next_step.
```

Predictable output is easier to inspect, filter, and package.

## Reuse By Separating Inputs From Logic

Put sample data in input cells.

Put workflow logic in formulas and prompts.

When the input changes, the workflow should still work.

## Use Reports For Operators

Use Report View when a user should run the workflow without editing the sheet.

Useful controls:

```text
Input:@brief:[Paste source notes]
```

```text
File:@source_file:[Upload source file]
```
