---
sidebar_position: 41
---

# Example: Draft And Approve A Channel Message

Goal: draft an outbound message and require review before sending or publishing.

## Steps

1. Put a fake customer request in `A1`.
2. Name `A1` as `customer_request`.
3. Put response rules in `A2`.
4. Name `A2` as `reply_rules`.
5. In `B1`, set AI prompt mode to `Value`.
6. Enter this prompt:

```text
Draft a short reply to @customer_request.
@@reply_rules
```

7. Name `B1` as `draft_reply`.
8. In `C1`, add an approval gate:

```text
=CONFIRM("Approve this outbound reply?", @draft_reply, "", "Approve reply")
```

9. After approval, run the relevant channel action from the reviewed output cell or package workflow.

## Technique

Visible context `@customer_request` shows what the user is replying to. Hidden context `@@reply_rules` adds policy or tone without cluttering the draft prompt.

## Guardrail

Do not connect an external send action until the draft and approval state are visible.
