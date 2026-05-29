---
sidebar_position: 46
---

# Example: Inspect And Review With Side Panels

Goal: use side panels to debug and approve a generated customer reply.

## Steps

1. Put a fake customer request in `A1`.
2. Name `A1` as `customer_request`.
3. In `B1`, create a draft with AI Value:

```text
Draft a short reply to @customer_request. Return only the reply text.
```

4. Name `B1` as `draft_reply`.
5. Open Cell Inspector on `B1`.
6. Check the prompt, displayed value, and resolved mention context.
7. In `C1`, add an approval gate:

```text
=CONFIRM("Approve this customer reply?", @draft_reply, "", "Approve reply")
```

8. Open the Requests side panel.
9. Review the request and origin.
10. Approve only if the draft is safe to send.

## Technique

Cell Inspector explains what a cell is using. Requests keeps human approval next to the workbook. Together they make AI output inspectable before action.

## Next

Read [Side Panels](./side-panels.md), [AI Assistant](./ai-assistant.md), and [Mentioning](./mentioning.md).
