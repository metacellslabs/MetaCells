---
sidebar_position: 39
---

# Example: Build A Support Triage Table

Goal: turn support threads into a table that a team can review.

## Steps

1. Paste sample support messages into `A2:A10`.
2. Name the range `support_threads`.
3. In `B1`, set AI prompt mode to `Table`.
4. Enter this prompt:

```text
Turn @support_threads into a table with columns: customer, issue, urgency, owner, next_step.
```

5. Review the table that spills from `B1`.
6. Add a manual `approved` column next to the generated table.
7. Mark rows that are safe to act on.
8. In another cell, create an export:

```text
=XLS("support-triage.xlsx", @B1:F10)
```

## Technique

Use range mentions for bulk input. Keep approval as a manual column so the workflow stays inspectable.

## Next

Use [Channels](./channels.md) when approved rows should create external replies or tasks.
