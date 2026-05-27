---
sidebar_position: 26
---

# Client Implementation Guide

Use this guide to implement MetaCells for a client without turning the rollout into a black-box AI project.

The goal is a client-owned workflow that is visible, reviewable, reusable, and safe to operate.

## 1. Choose The First Workflow

Pick one workflow that happens often enough to justify automation.

Good criteria:

- the client can describe the current manual steps;
- inputs are available as cells, files, SaaS records, or channel messages;
- outputs are reviewable;
- a human can approve risky steps;
- success can be checked in one or two weeks.

Bad first workflow:

- unclear owner;
- no stable input source;
- no review process;
- broad autonomous action;
- sensitive data with no access policy.

## 2. Map Inputs And Outputs

Create a simple inventory:

| Item | Questions |
| --- | --- |
| Inputs | Which spreadsheets, files, forms, emails, CRM records, or folders are used? |
| Context | Which policies, examples, notes, or previous outputs should the AI mention? |
| Outputs | Is the result a cell value, report, email, document, image, video, website, or public link? |
| Review | Who approves the result? What must they check? |
| Systems | Which channels or SaaS tools need read/send access? |

Use placeholder data until the client approves real data access.

## 3. Build The Workbook Prototype

Create workbook sections:

1. Inputs
2. Source context
3. Drafts
4. Review
5. Outputs
6. Run log or status

Name important cells:

```text
account_notes
source_files
draft_reply
approval_status
final_report
public_website_url
```

Named cells make formulas and prompts easier to inspect:

```text
=WEBSITE(@landing_page_brief, @proof_points, @hero_image)
```

## 4. Add AI Workflows

Use AI cells for direct generation. Use formulas when the workflow needs structure, repeatability, artifacts, schedules, review, or packaging.

Typical formula choices:

- `=BRAINSTORM(...)` for structured ideation.
- `=IMAGE(prompt)` for generated image assets.
- `=VIDEO(prompt, [referenceImage], [durationSeconds])` for generated video drafts.
- `=DOCX(name, content)` for document packages.
- `=PDF(name, content)` for reviewable documents.
- `=WEBSITE(description, [context...])` for previewable static pages.
- `=CONFIRM(message, [media], [channel_action])` for human approval.
- `=SHORT(url)` and `=SHORT_STATS(shortlink, [full])` for campaign links.
- `=NEWFORMULA(name, inputs, outputs)` for reusable package boundaries.

## 5. Use Mentions Correctly

Use mentions to make context visible.

Examples:

```text
Summarize @source_files for the support lead.
```

```text
=PDF("renewal-brief.pdf", @renewal_summary)
```

```text
=CONFIRM("Approve this public page?", @website_page)
```

Use raw source mentions only when the workflow needs attachment metadata:

```text
=FILE("source-metadata.txt", _@source_file)
```

Do not paste private client data into public examples, screenshots, or Hub packages.

## 6. Add Review Gates

Any external or public action should have an approval step.

Require review before:

- sending email;
- posting to social channels;
- publishing a public website link;
- sharing media;
- exporting client-facing reports;
- running scheduled actions.

Example:

```text
=CONFIRM("Approve this client report?", @final_report_pdf)
```

## 7. Package Stable Workflows

After the client has used the workflow successfully, package the reusable part.

Use:

```text
=NEWFORMULA("renewal_risk_review", [@account_notes, @usage_export], [@risk_summary, @draft_email])
```

Package only:

- stable inputs;
- expected outputs;
- sample data;
- safe defaults;
- clear review steps;
- notes about required channels or providers.

Do not package private client data, real credentials, or customer-specific secrets.

## 8. Train Operators

Train client users on the operational surfaces:

- how to fill report inputs;
- how to run or rerun a workflow;
- how to inspect generated artifacts;
- how to approve or reject requests;
- how to use public links safely;
- how to report failures with enough context.

Use short role-specific exercises instead of long feature tours.

## 9. Handoff Checklist

Before handoff, confirm:

- the workflow has named inputs and outputs;
- formulas are readable;
- generated artifacts open in preview;
- approvals are required before external actions;
- public links are only created after review;
- sample data is separated from client data;
- the client knows who owns provider/channel settings;
- the workflow has a troubleshooting note;
- the client has licensing and distribution terms if the workflow is being rolled out broadly.

For distribution licensing, reseller terms, or client rollout licenses, contact [sales@metacells.dev](mailto:sales@metacells.dev).

## Related Docs

- [For Integrators And Consultants](./intro.md)
- [Solutions](../solutions/intro.md)
- [Mentioning](../learn/mentioning.md)
- [Reports](../learn/reports.md)
- [Runs](../learn/runs.md)
- [Share And Public Links](../app-help-reference/share-public-links.md)
