---
sidebar_position: 36
---

# Channels

Channels connect workbook workflows to external systems.

Use channels after the workbook has produced a reviewed output.

## Channel Design Rule

Keep logic in the workbook.

Use the channel for the external action.

Good:

1. Clean input in cells.
2. Generate draft in cells.
3. Review draft with `CONFIRM`.
4. Send through a channel.

Weak:

1. Put all logic inside a channel action.
2. Send without a visible draft.

## Common Channel Roles

- Gmail: read requests, draft replies, send reviewed messages.
- Google Drive: fetch source files, store generated reports.
- Hub: package reusable workflows.
- Telegram: send notifications or updates.
- GitHub: work with issues, commits, or repo context.
- Mobile push: notify an operator about approval or completion.

## Setup Language

Docs should name setup requirements, not values.

Good:

```text
Requires Gmail channel connected for the operator account.
```

Bad:

```text
Paste a real OAuth token here.
```

## Human Gate

Put a review step before channel actions:

```text
=CONFIRM("Approve this outbound message?", @DraftMessage, "", "Approve message")
```

Use this for:

- email sends
- public posts
- CRM updates
- file deletes
- shell/code actions
- payment or billing actions

## Channel Workflow Shape

1. Receive or upload input.
2. Normalize the input.
3. Generate a draft.
4. Ask for approval.
5. Execute the channel action.
6. Store the result or status.

![Channel workflow with visible draft, approval gate, and server-side channel setup](/img/docs-ui/channels-approval.png)

## Practice

Use [Example: Draft and approve a channel message](./example-channel-approval.md).
