---
sidebar_position: 21
---

# Solution Blueprint Approach

MetaCells solution docs should start from a role and a recurring job, then map that job into a reusable automation.

## 1. Start With The Role

Name the role in everyday business language:

- sales operations manager
- recruiter
- customer support lead
- finance analyst
- marketing coordinator
- founder
- agency account manager

Describe what the role is accountable for, what they repeat weekly or daily, and where the work currently lives: spreadsheets, inboxes, CRM exports, docs, meeting notes, files, tickets, social channels, or payment systems.

## 2. Define The Job

Write the job as a concrete outcome:

- prepare a renewal risk review
- turn interview notes into a candidate pack
- generate a weekly business operations review
- triage support issues into product insights
- build a launch content variant matrix

Avoid documenting "use AI to help with work" as the job. The job should have a recognizable input, decision, output, and next action.

## 3. Map The Workflow

Document the workflow as a small pipeline:

1. Inputs: text, files, URLs, rows, channel objects, or uploaded media.
2. Transformations: spreadsheet formulas, AI formulas, lookup formulas, and file formulas.
3. Human gates: confirmations, interactions, review notes, or approvals.
4. Outputs: tables, documents, summaries, media, tickets, messages, or follow-up actions.
5. Reuse: workbook package, virtual formula package, mobile run, schedule, or Hub listing.

## 4. Pick Formula Examples

Include copyable formula examples when they help the builder understand the workflow. Keep them small and sanitized:

```text
=CONFIRM("Approve this renewal email?", @Draft, "", "Approve email")
```

```text
=NEWFORMULA("candidate_interview_pack", @Transcript, @RoleBrief)
```

```text
=RUN_ON("monday 09:00", @WeeklyOpsReview)
```

Use placeholder cell names and sample content. Do not copy private prompts, real customer data, provider payloads, tokens, or local workbook data.

## 5. Show The UI When It Helps

For role guides that describe visible flows, add Puppeteer screenshots from a local sanitized workbook:

- workbook setup
- formula autocomplete or formula result rendering
- approval or interaction request
- run monitor state
- mobile/operator-facing result
- Hub package preview

Screenshots should use fake data, placeholder accounts, and no secrets.

## 6. Make The Guide Actionable

Each solution guide should end with:

- what to build first
- what to verify
- what can be packaged for Hub
- what requires channel setup
- what should not be automated without review

The goal is a guide a builder can follow, not a marketing page.
