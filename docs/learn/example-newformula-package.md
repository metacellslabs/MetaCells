---
sidebar_position: 38
---

# Example: Package A Workflow With NEWFORMULA

Goal: turn a working review workflow into a reusable formula.

## Steps

1. Put fake source notes in `A1`.

```text
Customer says onboarding is slow. They need a concise reply and one escalation note.
```

2. Name `A1` as `customer_notes`.

3. Put the draft reply logic in `B1`.

```text
Write a concise support reply for @customer_notes.
```

4. Name `B1` as `draft_reply`.

5. Put the internal escalation logic in `C1`.

```text
Extract one internal escalation note from @customer_notes.
```

6. Name `C1` as `escalation_note`.

7. Add the `NEWFORMULA` definition in `D1`.

```text
=NEWFORMULA("support_review_pack", @customer_notes, [@draft_reply,@escalation_note])
```

8. Run the workflow and inspect `B1`, `C1`, and `D1` in Cell Inspector.

9. Add a review gate if the reply may be sent externally.

```text
=CONFIRM("Approve this support reply?", @draft_reply, "", "Approve reply")
```

10. Test the package with new fake notes before publishing or installing it on mobile.

## Result

The workbook now has a reusable runtime formula named `support_review_pack`.

The input is `customer_notes`.

The outputs are `draft_reply` and `escalation_note`.

## Technique

Use this pattern whenever a workbook has:

- one clear input boundary;
- one or more stable outputs;
- repeatable work that should become a package;
- a human review point before external use.

## Next

Read [NEWFORMULA](./newformula.md) for syntax and design rules.
