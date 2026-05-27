---
sidebar_position: 38
---

# Example: Summarize Notes Into A Decision Brief

Goal: turn messy meeting notes into a short decision brief.

## Steps

1. Create a sheet named `Decision Brief`.
2. Put raw notes in `A1`.
3. Name `A1` as `meeting_notes`.
4. In `B1`, set AI prompt mode to `Value`.
5. Enter this prompt:

```text
Summarize @meeting_notes into: decision, evidence, risks, next actions. Use short bullets.
```

6. Review the generated brief in `B1`.
7. Name `B1` as `decision_brief`.
8. In `C1`, create a DOCX file:

```text
=DOCX("decision-brief.docx", @decision_brief)
```

## Technique

The workflow keeps source notes and output separate. The mention `@meeting_notes` makes the source explicit.

## Next

Use [Mentioning](./mentioning.md) to replace `@meeting_notes` with a range or hidden policy context.
