---
sidebar_position: 23
---

# Solution Best Practices

Use these practices when designing MetaCells automation guides for roles and recurring jobs.

## Concrete Example: Renewal Risk Review

Role: customer success manager.

Repeated job: review a renewal account, identify risk, draft a customer follow-up, and prepare a short internal brief.

Current pain:

- account notes, usage data, and playbook guidance live in separate places;
- draft quality depends on who does the review;
- approvals happen outside the workbook;
- the workflow is hard to reuse for the next account.

Automation goal: make the review visible, repeatable, approved before external use, and packageable as a reusable formula.

### Workbook Shape

Use fake sample data while building the solution.

| Cell or name | Purpose |
| --- | --- |
| `account_notes` | Sample notes about the renewal account. |
| `usage_export` | Small usage table or pasted export. |
| `playbook` | Internal renewal risk guidance. |
| `risk_summary` | AI or formula output that explains the risk. |
| `draft_email` | Customer-facing draft that needs approval. |
| `renewal_brief_pdf` | Optional generated PDF for internal review. |

![Workbook layout for renewal risk review](/img/solutions/best-practices-renewal-workbook.png)

### Formula Flow

Retrieve the closest playbook guidance:

```text
=VECSEARCH(@playbook, @account_notes)
```

Create an operator-safe fallback:

```text
=IFERROR(@risk_summary, "Needs review")
```

Generate an internal brief:

```text
=PDF("renewal-brief.pdf", @risk_summary)
```

Add a human gate before external use:

```text
=CONFIRM("Approve renewal email?", @draft_email, "", "Approve email")
```

Package the workflow only after the inputs and outputs are stable:

```text
=NEWFORMULA("renewal_risk_review", [@account_notes,@usage_export], [@risk_summary,@draft_email])
```

### Review State

The reviewer should see the approval request, generated artifact, and cell inputs before anything is sent externally.

![Approval and Cell Inspector state for renewal risk review](/img/solutions/best-practices-renewal-review.png)

### Package Shape

The package should expose clean inputs and predictable outputs.

![Hub package boundary for renewal risk review](/img/solutions/best-practices-renewal-package.png)

### Verification

Run the workflow with fake data and check:

1. `risk_summary` names the risk and cites the sample playbook context.
2. `draft_email` is customer-safe and does not invent commitments.
3. `renewal-brief.pdf` previews before use.
4. `CONFIRM` is pending before any channel action.
5. `NEWFORMULA` exposes only `account_notes` and `usage_export` as inputs.
6. The package contains no real customer data, credentials, provider payloads, or local file paths.

### Why This Example Follows The Practices

| Practice | How the example applies it |
| --- | --- |
| Start from work | It starts from a renewal review job, not from a feature list. |
| Keep workflow visible | Inputs, retrieval, risk summary, PDF, approval, and package boundary are separate cells. |
| Design for reuse | `NEWFORMULA` declares the package boundary after the workflow is stable. |
| Use small formulas | Each formula has one job and can be inspected. |
| Human gate | `CONFIRM` blocks external use until a reviewer approves. |
| Channel discipline | Gmail or CRM updates are optional and must come after approval. |
| Mobile-friendly | The final package can run from two clear inputs. |
| Verifiable | The success checklist can be repeated with fake data. |

## Start From Work, Not Features

Describe the job the role already repeats. A strong solution begins with a concrete business outcome, not with a product capability.

Good:

- renewal risk review for customer success
- candidate interview pack for recruiting
- weekly cash variance brief for finance
- support issue to product insight for support leads

Weak:

- AI assistant for sales
- summarize documents
- automate reports

## Keep The Workflow Visible

Prefer a workbook or formula layout where a builder can inspect every step:

- inputs in named cells
- intermediate transformations in visible cells or documented formula steps
- generated outputs in predictable cells or artifacts
- human review points before irreversible actions

Avoid hidden side effects when a cell, formula, or package can make the operation explicit.

## Design For Reuse

Write solution guides so the first workbook can become a reusable package:

- separate sample data from the reusable workflow
- name inputs clearly
- document required channels and optional channels
- define output shape before adding polish
- keep role-specific assumptions visible

## Use Small Formula Examples

Formula examples should be copyable, short, and safe:

```text
=NEWFORMULA("renewal_risk_review", @AccountNotes, @UsageExport)
```

```text
=CONFIRM("Approve this customer message?", @Draft, "", "Approve message")
```

```text
=RUN_ON("friday 15:00", @WeeklyPipelineReview)
```

Show enough context for the builder to understand the formula. Do not paste private prompts, customer data, provider payloads, API keys, OAuth tokens, or local workbook contents.

## Put Human Gates Before Risky Actions

Use approval or interaction steps before workflows:

- send external messages
- publish public content
- update customer records
- spend money
- submit forms
- delete or overwrite data
- call shell, code, or high-risk channel actions

Document who approves, what they see, and what happens after approval.

## Use Channels Deliberately

List required channels by business name and purpose. Explain what the channel does in the workflow, but keep setup values out of docs.

Example:

- Gmail: reads inbound customer requests and drafts replies.
- Google Drive: fetches source files and stores generated reports.
- Hub: packages the finished workflow for reuse.
- Mobile push: notifies operators about approvals and run completion.

## Make Mobile Runs Operator-Friendly

When a solution is meant for mobile operators:

- keep required inputs short and clearly labeled
- show what result the operator should expect
- avoid making mobile users edit workbook internals
- use approvals for decisions rather than requiring spreadsheet edits
- document return flows for OAuth, billing, and setup blockers

## Add Screenshots Where They Reduce Ambiguity

Use Puppeteer screenshots for UI states that a user needs to recognize:

- workbook setup
- formula result rendering
- approval cards
- run monitor states
- mobile/operator views
- Hub package preview

Screenshots must use fake data and placeholder accounts. Crop or recreate anything that could reveal private workbook content, credentials, local file paths, or provider payloads.

## Verify The Workflow

Every solution guide should explain how to know the automation worked:

- expected output shape
- cells or artifacts to inspect
- run monitor status
- approval state
- package install/run behavior
- mobile or Hub result behavior when applicable

Prefer verification steps that can be repeated with sample data.

## Document Limits

State what the automation should not do yet:

- manual review still required
- schedule support not implemented
- channel setup needed
- mobile flow not production-ready
- output quality depends on source data
- risky action remains human-controlled

Clear limits make the guide safer and easier to improve later.
