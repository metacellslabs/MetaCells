---
sidebar_position: 35
---

# NEWFORMULA

`NEWFORMULA` turns a working cell workflow into a reusable runtime formula.

Use it when the same workflow should be called again with new inputs, installed on mobile, exported as a package, or published through Hub.

If the workflow still mixes retrieval, review gates, file generation, schedules, and fallback logic, first design the pieces with [Advanced Formulas](./advanced-formulas.md).

## Shape

```text
=NEWFORMULA(name, inputs, outputs)
```

| Part | Meaning |
| --- | --- |
| `name` | Formula name users will call later. Use a short lowercase or uppercase name. |
| `inputs` | One cell, a range, a named cell, or an array of refs. |
| `outputs` | One output cell, an output range, a named report, or an array of output refs. |

Examples:

```text
=NEWFORMULA("summary_pack", @SourceNotes, @FinalSummary)
```

```text
=NEWFORMULA("price_check", [@SkuList,@CompetitorLinks], [@PriceTable,@RiskNotes])
```

```text
=NEWFORMULA("customer_report", @CustomerBrief, @report)
```

## What It Registers

The definition cell records a contract:

- which inputs the reusable workflow expects;
- which workbook cells or reports are considered outputs;
- how the runtime should package the workflow for reuse;
- what dependencies the run needs before it can complete.

The definition cell itself usually displays a formula badge. The useful result is in the declared output cell or report.

![NEWFORMULA definition cell and reusable package contract](/img/docs-ui/newformula-package.png)

## Good Input Design

Prefer named inputs:

```text
A1 = customer_notes
B1 = policy
C1 = target_tone
```

Then define the runtime formula:

```text
=NEWFORMULA("support_reply", [@customer_notes,@policy,@target_tone], @draft_reply)
```

Names make the package readable in Hub, mobile, AI Assistant plans, and future maintenance.

## Single Output

Use a single output when the workflow creates one final result.

```text
=NEWFORMULA("lead_summary", @LeadNotes, @LeadSummary)
```

Good for:

- summaries;
- classifications;
- final emails;
- one generated file;
- one report tab.

## Multiple Outputs

Use an output array when users need separate results.

```text
=NEWFORMULA("renewal_review", [@AccountNotes,@UsageExport], [@RiskScore,@NextSteps,@DraftEmail])
```

Keep each output cell focused. Do not pack unrelated results into one large text block if users will review, approve, or export them separately.

## Range Inputs

Use a range when the workflow reads a table.

```text
=NEWFORMULA("ticket_triage", @A2:F30, @TriageTable)
```

Range inputs are best when every row has the same shape. Use named ranges when the range will move.

## Report Outputs

Use a report output when the workflow is meant to be operated from a report surface.

```text
=NEWFORMULA("campaign_brief", @CampaignInputs, @campaign_report)
```

Pair this with report inputs such as `Input:@cell`, `File:@cell`, and `!@name` so the report can act as an operator screen.

## Runs

Calling a runtime formula creates a virtual formula run.

Inspect it through:

- the output cell status;
- Cell Inspector;
- Requests, if the workflow uses `CONFIRM` or `INTERACT`;
- `/runs` when a durable runtime run exists.

See [Runs](./runs.md) for run states and retry behavior.

## Publishing

`NEWFORMULA` definitions can be exported as portable formula packages.

Before publishing:

- remove private workbook data from sample inputs;
- replace real customer/provider data with fake examples;
- check that output cells contain reusable structure, not one-off private context;
- do not include tokens, API keys, OAuth secrets, webhook secrets, private keys, passwords, or local credential paths.

## When Not To Use It

Do not use `NEWFORMULA` for a one-off calculation.

Use a normal formula or AI cell when:

- the workflow will not be reused;
- the inputs are unclear;
- the output shape is still changing every run;
- the workflow depends on private local data that cannot be packaged safely.

## Practice

Use [Example: Package A Workflow With NEWFORMULA](./example-newformula-package.md).
