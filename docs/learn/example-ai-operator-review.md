---
sidebar_position: 44
---

# Example: Build And Review An AI Operator

Goal: create a customer success AI operator that drafts a renewal risk brief and asks for review.

## Steps

1. Create a sheet named `Renewal Operator`.
2. Put fake account notes in `A1` and name the cell `account_notes`.
3. Put fake usage metrics in `A2` and name the cell `usage_metrics`.
4. Put review policy in `A3` and name the cell `renewal_policy`.
5. In `B1`, set AI prompt mode to `Value`.
6. Enter this prompt:

```text
Write a renewal risk brief for @account_notes.
Use @usage_metrics.
@@renewal_policy
Return sections: risk, evidence, next action.
```

7. Name `B1` as `renewal_brief`.
8. In `C1`, add interactive review:

```text
=INTERACT("Review @renewal_brief", "Ask the user to confirm any unsupported claim")
```

9. Name `C1` as `reviewed_brief`.
10. In `D1`, add approval before external use:

```text
=CONFIRM("Approve this renewal follow-up?", @reviewed_brief, "", "Approve follow-up")
```

## Technique

The AI operator has a role, visible inputs, hidden policy context, a predictable output, interactive review, and approval before action.

## Next

Read [AI Operators](./ai-operators.md) and [Mentioning](./mentioning.md).
